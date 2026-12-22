// `evoloop group …`: the 群助手 harness from the group assistant's and the reviewer's side (docs/architecture/group-assistant-harness.md).
// Reads are plain GETs; each write is one POST whose result is printed, never retried here.
import { randomUUID } from "node:crypto";
import { CliApiError } from "./client.js";
import { groupSendTextHash, type GroupSendJournal, type GroupSendRecord, type GroupSendRun } from "./group-send.js";

export class GroupUsageError extends Error { readonly code = "INVALID_INPUT"; }
/**
 * SEND_BLOCKED: the gate stopped the message. SEND_FAILED: the send command failed. SEND_UNCERTAIN: an earlier run of this operation started the
 * command and was not seen to finish, so it may have sent. GATE_UNAVAILABLE: the gate could not be reached and this machine does not send without
 * it. OPERATION_REUSE: the operation already sent other words.
 */
export class GroupSendError extends Error {
  constructor(readonly code: "SEND_BLOCKED" | "SEND_FAILED" | "SEND_UNCERTAIN" | "GATE_UNAVAILABLE" | "OPERATION_REUSE", message: string, readonly data?: unknown) { super(message); }
}
/** What `group send` needs from the machine it runs on: the text, the private send command (the text on its standard input) and its journal. */
export interface GroupSendIO {
  body(): Promise<string>;
  /** EVOLOOP_GROUP_SEND_COMMAND: a shell command that sends standard input to the conversation given as $1. */
  command: string | undefined;
  run(command: string, target: { conversationId: string; groupId: string }, text: string): Promise<GroupSendRun>;
  /** What each operation's send did on this machine, so that one operation never runs the command twice. */
  journal: GroupSendJournal;
  /**
   * EVOLOOP_GROUP_SEND_ON_GATE_ERROR: when the gate cannot be reached (no answer, a timeout, a server error), open (the default) sends anyway and
   * records it in the journal; closed does not send. A refusal the gate gives (blocked, forbidden, unknown group) is never overridden.
   */
  onGateError?: string | undefined;
  now?: () => string;
}
type Judged = { outbound: { verdict: string; sendState: string | null; sendDetail?: string | null; findings: Array<{ rule: string; message: string }> }; conversationId?: string };
/** The gate did not answer: no connection, a timeout, or a server-side error. Its own refusals (4xx) are answers. */
const gateUnreachable = (error: unknown): boolean => error instanceof CliApiError && (error.status === 0 ? ["TIMEOUT", "TRANSPORT_UNKNOWN"].includes(error.code) : error.status >= 500);
export interface GroupClient { get(path: string): Promise<unknown>; post(path: string, body: unknown): Promise<unknown> }
export interface GroupArgs { words: string[]; option(key: string): string | undefined; has(key: string): boolean }

export const groupHelp = [
  "group cards --project UUID [--all] (problem cards: platform rejections counted per error code across groups; --all adds superseded generations)",
  "group card CODE --project UUID [--version GENERATION] (one card with every occurrence)",
  "group takeovers --project UUID [--group UUID] [--session UUID] [--state open|answered] [--since ISO] (owner corrections, questions and take-overs)",
  "group takeover answer TAKEOVER_UUID --project UUID --cause TEXT (--practice TEXT [--keywords a,b] [--scope group|project] | --no-practice TEXT)",
  "group practices --project UUID [--group UUID (its own and the project-wide ones)] [--all (retired too)]",
  "group practice add --project UUID (--group UUID | --every-group) --text TEXT [--keywords a,b] [--source group_message|leader] [--source-ref TEXT] [--operation UUID]",
  "group practice retire PRACTICE_UUID --project UUID --reason TEXT",
  "group orders --project UUID [--group UUID] [--state open|done|all (default open)] [--stuck-hours N] (orders, longest at their step first)",
  "group order set ORDER --project UUID --group UUID [--step TEXT] [--waiting-on them|us|none] [--remind-at ISO|none] [--remind-note TEXT] [--note TEXT|none]",
  "group order done ORDER --project UUID --group UUID",
  "group reminders --project UUID [--group UUID] [--since ISO] (second failures, stalls and agreed reminder times the harness raised)",
  "group send --project UUID --group UUID (--file BODY.txt | --stdin | --text TEXT) [--daily-todo] [--operation UUID] [--conversation ID (used only if the gate cannot be reached)] (the send gate judges it; a message it lets through is sent once by EVOLOOP_GROUP_SEND_COMMAND)",
  "group outbound --project UUID [--group UUID] [--verdict pass|blocked|would_block] [--since ISO] (what the gate passed, stopped, or would have stopped while it only observes)",
  "group ledger --project UUID [--group UUID] [--session UUID (with --by turn)] [--since ISO] [--until ISO] [--by day|turn] [--time-zone IANA] (per-turn ledger: sent, with a result, blocked, around the gate, takeovers, platform writes and rejections)",
];
/** Option names the group commands take, for the CLI's option parser. */
export const groupValueOptions = ["cause", "practice", "no-practice", "keywords", "scope", "text", "group", "since", "source-ref", "step", "waiting-on", "remind-at", "remind-note", "note", "stuck-hours", "verdict", "until", "by", "time-zone", "conversation"] as const;
export const groupSwitches = ["all", "every-group", "daily-todo"] as const;

const uuid = (value: string | undefined, label: string): string => {
  if (!value || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new GroupUsageError(`${label} must be a UUID.`);
  return value;
};
const list = (value: string | undefined): string[] => value ? value.split(",").map(item => item.trim()).filter(Boolean) : [];
const query = (entries: Record<string, string | undefined>): string => {
  const q = new URLSearchParams(Object.entries(entries).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return q.size ? `?${q}` : "";
};

export async function groupCommand(args: GroupArgs, client: GroupClient, projectId: string, send?: GroupSendIO): Promise<unknown> {
  const [, noun, verb, target] = args.words;
  const base = `/api/projects/${projectId}/group-harness`;
  if (noun === "cards") return client.get(`${base}/problem-cards${query({ includeSuperseded: args.has("all") ? "true" : undefined })}`);
  if (noun === "card") {
    if (!verb) throw new GroupUsageError("group card requires an error code.");
    return client.get(`${base}/problem-cards/${encodeURIComponent(verb)}${query({ generation: args.option("version") })}`);
  }
  if (noun === "takeovers")
    return client.get(`${base}/takeovers${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), sessionId: args.option("session") && uuid(args.option("session"), "Session"),
      state: args.option("state"), since: args.option("since") })}`);
  if (noun === "takeover" && verb === "answer") {
    const id = uuid(target, "Takeover");
    const cause = args.option("cause"), practice = args.option("practice"), none = args.option("no-practice");
    if (!cause) throw new GroupUsageError("takeover answer requires --cause TEXT (the root cause: which rule, practice or missing step made you act so).");
    if (!practice === !none) throw new GroupUsageError("takeover answer requires --practice TEXT or --no-practice TEXT, not both.");
    const scope = args.option("scope") ?? "group";
    if (scope !== "group" && scope !== "project") throw new GroupUsageError("--scope takes group or project.");
    return client.post(`${base}/takeovers/${id}/answer`, { cause, ...(practice ? { practice: { text: practice, keywords: list(args.option("keywords")), scope } } : { noPracticeReason: none }) });
  }
  if (noun === "practices")
    return client.get(`${base}/practices${query({ forGroup: args.option("group") && uuid(args.option("group"), "Group"), includeRetired: args.has("all") ? "true" : undefined })}`);
  if (noun === "practice" && verb === "add") {
    const text = args.option("text");
    if (!text) throw new GroupUsageError("practice add requires --text TEXT.");
    const every = args.has("every-group"), group = args.option("group");
    if (every === !!group) throw new GroupUsageError("practice add requires --group UUID or --every-group, not both.");
    const source = args.option("source") ?? "group_message";
    if (source !== "group_message" && source !== "leader") throw new GroupUsageError("--source takes group_message or leader.");
    const operation = args.option("operation");
    return client.post(`${base}/practices`, { practiceId: operation ? uuid(operation, "Operation") : randomUUID(), groupId: every ? null : uuid(group, "Group"), text,
      keywords: list(args.option("keywords")), sourceKind: source, sourceRef: args.option("source-ref") ?? null });
  }
  if (noun === "practice" && verb === "retire") {
    const reason = args.option("reason");
    if (!reason) throw new GroupUsageError("practice retire requires --reason TEXT.");
    return client.post(`${base}/practices/${uuid(target, "Practice")}/retire`, { reason });
  }
  if (noun === "orders")
    return client.get(`${base}/orders${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), state: args.option("state") === "all" ? undefined : args.option("state") ?? "open",
      stuckHours: args.option("stuck-hours") })}`);
  if (noun === "reminders")
    return client.get(`${base}/order-reminders${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), since: args.option("since") })}`);
  if (noun === "order" && (verb === "set" || verb === "done")) {
    if (!target) throw new GroupUsageError(`order ${verb} requires the order number.`);
    const groupId = uuid(args.option("group"), "Group");
    if (verb === "done") return client.post(`${base}/orders/done`, { groupId, orderRef: target });
    const cleared = (key: string): string | null | undefined => { const value = args.option(key); return value === undefined ? undefined : value === "none" ? null : value; };
    const waitingOn = cleared("waiting-on");
    if (waitingOn !== undefined && waitingOn !== null && waitingOn !== "them" && waitingOn !== "us") throw new GroupUsageError("--waiting-on takes them, us or none.");
    const remindAt = cleared("remind-at");
    if (remindAt && Number.isNaN(Date.parse(remindAt))) throw new GroupUsageError("--remind-at takes an ISO time with its offset, such as 2026-12-22T15:00:00+08:00, or none.");
    const body = Object.fromEntries(Object.entries({ step: cleared("step"), waitingOn, remindAt, remindNote: cleared("remind-note"), note: cleared("note") }).filter(([, value]) => value !== undefined));
    if (!Object.keys(body).length) throw new GroupUsageError("order set needs at least one of --step, --waiting-on, --remind-at, --remind-note, --note.");
    return client.post(`${base}/orders`, { groupId, orderRef: target, ...body });
  }
  if (noun === "ledger") {
    const by = args.option("by");
    if (by !== undefined && by !== "day" && by !== "turn") throw new GroupUsageError("--by takes day or turn.");
    if (args.option("session") && by !== "turn") throw new GroupUsageError("--session reads Turns: add --by turn.");
    return client.get(`${base}/ledger${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), sessionId: args.option("session") && uuid(args.option("session"), "Session"),
      since: args.option("since"), until: args.option("until"), by, timeZone: args.option("time-zone") })}`);
  }
  if (noun === "outbound")
    return client.get(`${base}/outbound${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), verdict: args.option("verdict"), since: args.option("since") })}`);
  if (noun === "send") {
    if (!send) throw new GroupUsageError("group send is not available here.");
    const groupId = uuid(args.option("group"), "Group");
    if (!send.command?.trim()) throw new GroupUsageError("Set EVOLOOP_GROUP_SEND_COMMAND in the private environment: a command that sends its standard input to the conversation $1.");
    const operation = args.option("operation");
    const outboundId = operation ? uuid(operation, "Operation") : randomUUID();
    const onGateError = send.onGateError?.trim() || "open";
    if (onGateError !== "open" && onGateError !== "closed") throw new GroupUsageError("EVOLOOP_GROUP_SEND_ON_GATE_ERROR takes open or closed.");
    const text = (await send.body()).trim();
    if (!text || text.length > 2000) throw new GroupUsageError("The message must be 1..2000 characters.");
    const now = send.now ?? (() => new Date().toISOString());
    const textHash = groupSendTextHash(text);
    const resultPath = `${base}/outbound/${outboundId}/result`;
    // Give the coordinator the result it is missing; a failure here never sends again, the journal keeps it for the next run.
    const recordResult = async (entry: GroupSendRecord): Promise<{ recorded: unknown } | null> => {
      if (entry.resultRecorded || (entry.state !== "sent" && entry.state !== "failed" && entry.state !== "uncertain")) return null;
      try { const recorded = await client.post(resultPath, { sent: entry.state === "sent", detail: entry.detail }); await send.journal.update(outboundId, { resultRecorded: true }); return { recorded }; }
      catch { return null; }
    };
    // This operation already started the command on this machine: report what it did, never run it again.
    const settle = async (entry: GroupSendRecord): Promise<unknown> => {
      if (entry.textHash !== textHash) throw new GroupSendError("OPERATION_REUSE", `操作 ${outboundId} 已经发过另一段话；换一个新的 --operation。`, { outboundId });
      const recorded = await recordResult(entry);
      const latest = await send.journal.get(outboundId) ?? entry;
      const result = { outboundId, sendState: latest.state, detail: latest.detail, gate: latest.gate, resultRecorded: latest.resultRecorded, ...(recorded ? { recorded: recorded.recorded } : {}) };
      if (latest.state === "sent") return result;
      if (latest.state === "failed")
        throw new GroupSendError("SEND_FAILED", `这条（${outboundId}）上次发送失败：${latest.detail ?? "没有输出"}。核对群里确实没发出后，换一个新的 --operation 重发。`, result);
      throw new GroupSendError("SEND_UNCERTAIN", `这条（${outboundId}）上次已经开始发送，没看到结束（${latest.detail ?? "进程中断，或另一次运行正在发送"}），可能已经发出。先核对群里，没发出再换一个新的 --operation 重发。`, result);
    };
    const prior = await send.journal.get(outboundId);
    if (prior) return settle(prior);

    let judged: Judged | null = null, gateError: string | null = null;
    try { judged = await client.post(`${base}/outbound`, { outboundId, groupId, text, kind: args.has("daily-todo") ? "daily_todo" : "message" }) as Judged; }
    catch (error) {
      if (!gateUnreachable(error)) throw error;
      gateError = (error as CliApiError).message;
      if (onGateError === "closed")
        throw new GroupSendError("GATE_UNAVAILABLE", `发送闸连不上（${gateError}），本机设成出错不发（EVOLOOP_GROUP_SEND_ON_GATE_ERROR=closed），这条（${outboundId}）没有发出。`, { outboundId });
    }
    let conversationId: string;
    if (judged) {
      // would_block: the gate only observes in this project; the message is sent, and what it would have stopped is in the printed result.
      if (judged.outbound.verdict === "blocked")
        throw new GroupSendError("SEND_BLOCKED", `发送闸拦下（${outboundId}）：${judged.outbound.findings.map(f => `[${f.rule}] ${f.message}`).join(" ")}`, judged);
      // The coordinator already has a result for this operation, written from another machine or before this journal existed.
      if (judged.outbound.sendState === "sent") return judged;
      if (judged.outbound.sendState === "failed")
        throw new GroupSendError("SEND_FAILED", `这条（${outboundId}）上次发送失败：${judged.outbound.sendDetail ?? "没有输出"}。核对群里确实没发出后，换一个新的 --operation 重发。`, judged);
      conversationId = judged.conversationId!;
      await send.journal.rememberTarget(groupId, conversationId).catch(() => {});
    } else {
      const fallback = args.option("conversation")?.trim() || await send.journal.target(groupId);
      if (!fallback) throw new GroupSendError("GATE_UNAVAILABLE", `发送闸连不上（${gateError}），本机也没有这个群的会话记录；这条（${outboundId}）没有发出。用 --conversation 指定会话后重试。`, { outboundId });
      conversationId = fallback;
    }

    const entry: GroupSendRecord = { outboundId, groupId, conversationId, textHash, state: "sending", detail: null, gate: judged ? "judged" : "unavailable",
      ...(gateError ? { gateError } : {}), resultRecorded: false, startedAt: now(), endedAt: null };
    if (!await send.journal.begin(entry)) return settle((await send.journal.get(outboundId))!);
    const ran = await send.run(send.command, { conversationId, groupId }, text);
    const ended = await send.journal.update(outboundId, { state: ran.exitCode === 0 ? "sent" : ran.timedOut ? "uncertain" : "failed", detail: ran.detail, endedAt: now() });
    // With the gate unreachable there may be no record to write to; the journal keeps the send, and a later run of this operation retries.
    const recorded = await recordResult(ended);
    const result = { outboundId, sendState: ended.state, detail: ended.detail, gate: ended.gate, ...(gateError ? { gateError } : {}), resultRecorded: recorded !== null,
      ...(judged ? { findings: judged.outbound.findings, verdict: judged.outbound.verdict } : {}), ...(recorded ? { recorded: recorded.recorded } : {}) };
    if (ended.state === "failed") throw new GroupSendError("SEND_FAILED", `发送命令失败（退出码 ${ran.exitCode ?? "无"}）：${ran.detail ?? "没有输出"}`, result);
    if (ended.state === "uncertain") throw new GroupSendError("SEND_UNCERTAIN", `${ran.detail ?? "发送命令没有结束"}。先核对群里，没发出再换一个新的 --operation 重发（${outboundId}）。`, result);
    return result;
  }
  throw new GroupUsageError(`Use one of: ${groupHelp.map(line => line.split(" --")[0]).join("; ")}.`);
}
