// `evoloop group …`: the 群助手 harness from the group assistant's and the reviewer's side (docs/architecture/group-assistant-harness.md).
// Reads are plain GETs, except `find`, which is written down; each write is one POST whose result is printed, never retried here.
import { randomUUID } from "node:crypto";
import { CliApiError } from "./client.js";
import { GroupSendJournalError, groupSendOperationId, groupSendTextHash, type GroupGateMode, type GroupSendJournal, type GroupSendRecord, type GroupSendRun } from "./group-send.js";

export class GroupUsageError extends Error { readonly code = "INVALID_INPUT"; }
/**
 * SEND_BLOCKED: the gate stopped the message. SEND_FAILED: the send command failed. SEND_UNCERTAIN: this operation may already have been sent (an
 * earlier run started the command and was not seen to finish, or the coordinator has it pending and this machine has no journal of it).
 * GATE_UNAVAILABLE: the gate gave no verdict and this message is not sent without one. OPERATION_REUSE: the operation already sent other words.
 * JOURNAL_UNREADABLE: this operation's journal file is damaged. JOURNAL_UNWRITABLE: the journal could not be written before the command ran, so
 * nothing was sent.
 */
export class GroupSendError extends Error {
  constructor(readonly code: "SEND_BLOCKED" | "SEND_FAILED" | "SEND_UNCERTAIN" | "GATE_UNAVAILABLE" | "OPERATION_REUSE" | "JOURNAL_UNREADABLE" | "JOURNAL_UNWRITABLE" | "NOTICE_ALREADY_RELAYED", message: string, readonly data?: unknown) { super(message); }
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
   * EVOLOOP_GROUP_SEND_ON_GATE_ERROR: when the gate cannot be reached (no connection, a server error), open (the default) sends anyway only if
   * the gate's last verdict for this group on this machine, within GATE_MEMORY_MS, said the project only observes; closed never sends without a
   * verdict. A timeout is never sent through (the gate may have judged), nor is a refusal the gate gives (blocked, forbidden, unknown group).
   */
  onGateError?: string | undefined;
  now?: () => string;
}
type Judged = { outbound: { verdict: string; sendState: string | null; sendDetail?: string | null; findings: Array<{ rule: string; message: string }> }; conversationId?: string;
  mode?: GroupGateMode; repeated?: boolean };
/** How long the gate's last word on a project's mode is trusted for a send while it cannot be reached. */
export const GATE_MEMORY_MS = 24 * 3_600_000;
/** How long the journal keeps an operation whose result the coordinator has. */
export const GROUP_SEND_JOURNAL_DAYS = 14;
/** The gate gave no answer: no connection, or a server-side error. Its own refusals (4xx) are answers; a timeout is neither (it may have judged). */
const gateUnreachable = (error: unknown): boolean => error instanceof CliApiError && (error.status === 0 ? error.code === "TRANSPORT_UNKNOWN" : error.status >= 500);
const gateTimedOut = (error: unknown): boolean => error instanceof CliApiError && error.status === 0 && error.code === "TIMEOUT";
export interface GroupClient { get(path: string): Promise<unknown>; post(path: string, body: unknown): Promise<unknown> }
export interface GroupArgs { words: string[]; option(key: string): string | undefined; has(key: string): boolean }

export const groupHelp = [
  "group notice --project UUID --groups UUID,UUID… --operation KEY (--text TEXT | --file BODY | --stdin) (one notice to several groups: each group's assistant gets it once, as you wrote it; the same KEY again changes nothing)",
  "group notice NOTICE_UUID --project UUID (what became of each group's copy: delivered to the assistant, handled, sent into the group)",
  "group notices --project UUID [--limit 1..100] (the notices, newest first)",
  "group notice-retry NOTICE_UUID --project UUID --group UUID [--again] (post one group's copy again: a refused one; or one delivered to a Session the group has left (a copy still waiting there is cancelled first; one still in hand there is refused until it is done); one already relayed into the group only with --again)",
  "group cards --project UUID [--all] (problem cards: platform rejections counted per error code across groups; --all adds superseded generations)",
  "group card CODE --project UUID [--version GENERATION] (one card with every occurrence)",
  "group takeovers --project UUID [--group UUID] [--session UUID] [--state open|answered] [--since ISO] (owner corrections, questions and take-overs; without --group for a project manager only)",
  "group takeover answer TAKEOVER_UUID --project UUID --cause TEXT (--practice TEXT [--keywords a,b] [--scope group|project] | --no-practice TEXT)",
  "group practices --project UUID [--group UUID (its own and the project-wide ones)] [--all (retired too)]",
  "group practice add --project UUID (--group UUID | --every-group) --text TEXT [--keywords a,b] [--source group_message|leader] [--source-ref TEXT] [--operation UUID]",
  "group practice retire PRACTICE_UUID --project UUID --reason TEXT",
  "group orders --project UUID [--group UUID] [--state open|done|all (default open)] [--stuck-hours N] (orders, longest at their step first)",
  "group order set ORDER --project UUID --group UUID [--step TEXT] [--waiting-on them|us|none] [--remind-at ISO|none] [--remind-note TEXT] [--note TEXT|none]",
  "group order done ORDER --project UUID --group UUID",
  "group reminders --project UUID [--group UUID] [--since ISO] (second failures, stalls and agreed reminder times the harness raised)",
  "group send --project UUID --group UUID --operation KEY (--file BODY.txt | --stdin | --text TEXT) [--daily-todo] [--for-notice NOTICE_UUID [--again (relay a notice this machine relayed to the group before)]] (the send gate judges it; --for-notice: it relays that group notice; a message it lets through is sent once by EVOLOOP_GROUP_SEND_COMMAND; KEY is a UUID or 1-100 letters, digits and ._:- naming this one message, reused unchanged on a retry)",
  "group late --project UUID --group UUID (record this group's sends made while the send gate was away, now that it answers; group send also does it for a few each time)",
  "group outbound --project UUID [--group UUID] [--verdict pass|blocked|would_block] [--since ISO] (what the gate passed, stopped, or would have stopped while it only observes; without --group for a project manager only)",
  "group find --project UUID --has WORD [--group UUID] [--since ISO (default 7 days before)] [--until ISO] [--limit 1..50] [--after NEXT (as the last answer gave it, with the same --since and --until)] (按词找: what was said with this word in it, by the group assistants and by the people in the groups, over every group whose Session you may read, at most 30 days, 20 at a time; only for whom the private configuration names, and each time is written down; keys and passwords are covered; an order number is a word too; turnId goes to work timeline --turn-id)",
  "group ledger --project UUID [--group UUID] [--session UUID (with --by turn)] [--since ISO] [--until ISO] [--by day|turn] [--time-zone IANA] (per-turn ledger: sent, with a result, blocked, around the gate, takeovers, platform writes and rejections)",
  "group answer --project UUID --group UUID (--cursor CURSOR | --outbound OUTBOUND_UUID) [--request SHORT_ID (what you think it answers: checked, never used to pick)] [--no-send] (群里作答: this group message answers a decision request of the person who wrote it. The service reads the sender and the words from the group's own records; it closes the one request it answers, or asks 是指哪一条 once, or refuses; a question or a one-line hint on how to answer goes to the group through the send gate here, once per message, unless --no-send. A message not yet stored is settled when its Turn's reads are, and you are told)",
  "group answers --project UUID [--group UUID] [--state waiting|answered|clarify|resolved|lapsed|refused] [--since ISO] (the answers pointed at in groups and what became of each; without --group for a project manager only)",
  "group plan --project UUID (--like GROUP_UUID | --like-session SESSION_UUID | --session SESSION_UUID) --conversation ID --label NAME --operation KEY [--short NAME (a new Session)] [--session SESSION_UUID (the group already has its assistant's Session: none is opened)] [--private] [--audience agency|customer|internal] [--owner ACTOR] [--owners NAME=SENDER_ID,...] [--reply-minutes N] [--provider NAME] [--connection ID] [--wake doorbell|connector] [--reporter ACTOR (who reports its health; needed when the template group is not registered)] [--superior MEMBER] [--member NAME] [--cwd PATH] [--resume PLAN_UUID (carry on from a plan voided halfway: its Session and registered group are used)] (add a group like an existing one: the seven steps, and one question to the project owner; nothing else is written, and nothing is to be changed, the private lines neither, until the owner agrees. Sender ids stay in the lines printed here, never sent)",
  "group plan PLAN_UUID --project UUID (the plan, each step looked at again now: what is done, what waits, the lines to add, how to undo)",
  "group plans --project UUID [--limit N]",
  "group apply PLAN_UUID --project UUID (once the owner agreed: open the Session, register the group, add the member and its channels; each as your own command, done ones skipped)",
];
/** Option names the group commands take, for the CLI's option parser. */
export const groupValueOptions = ["has", "after", "resume", "like", "like-session", "wake", "reporter", "short", "conversation", "label", "audience", "owner", "owners", "reply-minutes", "connection", "superior", "member", "cwd", "cause", "practice", "no-practice", "keywords", "scope", "text", "group", "since", "source-ref", "step", "waiting-on", "remind-at", "remind-note", "note", "stuck-hours", "verdict", "until", "by", "time-zone", "groups", "for-notice", "outbound", "request"] as const;
export const groupSwitches = ["all", "every-group", "daily-todo", "private", "again", "no-send"] as const;

const uuid = (value: string | undefined, label: string): string => {
  if (!value || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new GroupUsageError(`${label} must be a UUID.`);
  return value;
};
const list = (value: string | undefined): string[] => value ? value.split(",").map(item => item.trim()).filter(Boolean) : [];
const query = (entries: Record<string, string | undefined>): string => {
  const q = new URLSearchParams(Object.entries(entries).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return q.size ? `?${q}` : "";
};

/** A refusal the coordinator will give again for the same result: retrying it would only block the entries behind it. */
const refusedForGood = (error: unknown): error is CliApiError => error instanceof CliApiError && [400, 403, 404, 409, 422].includes(error.status);
/**
 * Give the coordinator a result it is missing: through /result for a judged message, through /late for one sent while the gate was away (it has
 * no record of that one yet). An uncertain send is not written: it stays pending there rather than read as not sent. A failure the coordinator
 * would repeat (a 4xx) is kept as gaveUp and not offered again; any other failure keeps the entry for a later run. Never sends again.
 */
async function recordSendResult(client: GroupClient, base: string, journal: GroupSendJournal, entry: GroupSendRecord): Promise<{ recorded: unknown } | { gaveUp: string } | null> {
  // A send whose end was never seen is recorded too when the gate was away (the coordinator has no record of it at all): with no result, as
  // possibly in the group. A judged one already waits there with no result.
  if (entry.resultRecorded || entry.gaveUp !== undefined) return null;
  if (entry.state !== "sent" && entry.state !== "failed" && !(entry.state === "uncertain" && entry.gate === "unavailable")) return null;
  try {
    const recorded = entry.gate === "unavailable"
      ? await client.post(`${base}/outbound/${entry.outboundId}/late`, { groupId: entry.groupId, text: entry.text, kind: entry.kind, sent: entry.state === "uncertain" ? null : entry.state === "sent",
        detail: entry.detail?.slice(0, 450) ?? null, sentAt: entry.endedAt ?? entry.startedAt, ...(entry.noticeId ? { noticeId: entry.noticeId } : {}) })
      : await client.post(`${base}/outbound/${entry.outboundId}/result`, { sent: entry.state === "sent", detail: entry.detail });
    await journal.update(entry.outboundId, { resultRecorded: true });
    return { recorded };
  } catch (error) {
    if (!refusedForGood(error)) return null;
    const gaveUp = `${error.code} (HTTP ${error.status})`;
    await journal.update(entry.outboundId, { gaveUp }).catch(() => {});
    return { gaveUp };
  }
}
/** This group's sends made while the gate was away and not yet recorded: offer each to the coordinator once more. */
async function recordLateSends(client: GroupClient, base: string, journal: GroupSendJournal, projectId: string, groupId: string, skip?: string) {
  const list = (await journal.unrecorded(projectId, groupId, 20)).filter(r => r.outboundId !== skip);
  const results = await Promise.all(list.map(entry => recordSendResult(client, base, journal, entry)));
  return { recorded: results.filter(r => r && "recorded" in r).length, gaveUp: results.filter(r => r && "gaveUp" in r).length, left: results.filter(r => r === null).length };
}

/**
 * `--owners 名字=发言人标识,…`: the labels go to evoLoop; the WeChat sender identifiers stay here, put into the printed config lines only
 * (they belong in the private configuration, never in evoLoop's records).
 */
export function groupOwners(value: string | undefined): Array<{ label: string; senderId: string | null }> {
  return list(value).map(item => {
    const at = item.lastIndexOf("=");
    const label = (at > 0 ? item.slice(0, at) : item).trim(), senderId = at > 0 ? item.slice(at + 1).trim() : null;
    if (!label || label.length > 100) throw new GroupUsageError("--owners: NAME=SENDER_ID, each name 1 to 100 characters.");
    if (senderId !== null && !/^[^\s\x00-\x1f\x7f]{1,200}$/.test(senderId)) throw new GroupUsageError(`--owners: the sender id of ${label} has spaces or control characters.`);
    return { label, senderId };
  });
}
/** The plan as the coordinator returned it, with the sender identifiers this run was given put into its printed lines. */
function withSenderIds(view: unknown, owners: Array<{ label: string; senderId: string | null }>): unknown {
  if (!owners.some(o => o.senderId)) return view;
  let text = JSON.stringify(view);
  // The coordinator's placeholder for a sender id (group-add/config-changes.ts senderPlaceholder): the label, spaces as _.
  for (const owner of owners) if (owner.senderId) text = text.split(JSON.stringify(`<${owner.label.replace(/\s+/g, "_")}的发言人标识>`).slice(1, -1)).join(JSON.stringify(owner.senderId).slice(1, -1));
  return JSON.parse(text);
}

export async function groupCommand(args: GroupArgs, client: GroupClient, projectId: string, send?: GroupSendIO): Promise<unknown> {
  const [, noun, verb, target] = args.words;
  const plans = `/api/projects/${projectId}/group-plans`;
  if (noun === "plans") return client.get(`${plans}${query({ limit: args.option("limit") })}`);
  if (noun === "apply") return client.post(`${plans}/${uuid(verb, "Plan")}/apply`, {});
  if (noun === "plan" && verb) return client.get(`${plans}/${uuid(verb, "Plan")}`);
  if (noun === "plan") {
    const required = (name: string) => args.option(name) ?? (() => { throw new GroupUsageError(`group plan needs --${name}.`); })();
    const key = required("operation"), owners = groupOwners(args.option("owners"));
    const minutes = args.option("reply-minutes");
    if (minutes !== undefined && !/^\d{1,4}$/.test(minutes)) throw new GroupUsageError("--reply-minutes is a whole number of minutes.");
    const audience = args.option("audience");
    if (audience !== undefined && !["agency", "customer", "internal"].includes(audience)) throw new GroupUsageError("--audience is agency, customer or internal.");
    const like = args.option("like"), likeSession = args.option("like-session"), session = args.option("session");
    if (!like && !likeSession && !session) throw new GroupUsageError("group plan needs a template: --like GROUP, --like-session SESSION, or --session for a group whose Session exists.");
    const wake = args.option("wake");
    if (wake !== undefined && !["doorbell", "connector"].includes(wake)) throw new GroupUsageError("--wake is doorbell or connector.");
    const input = { conversationId: required("conversation"), label: required("label"),
      conversationKind: args.has("private") ? "private" : "group", ownerLabels: owners.map(o => o.label),
      ...(like ? { like: uuid(like, "--like") } : {}), ...(likeSession ? { likeSession: uuid(likeSession, "--like-session") } : {}), ...(session ? { session: uuid(session, "--session") } : {}),
      ...Object.fromEntries(([["shortName", args.option("short")], ["audience", audience], ["ownerActorId", args.option("owner")], ["provider", args.option("provider")],
        ["connectionId", args.option("connection")], ["wake", wake], ["reporter", args.option("reporter")], ["superior", args.option("superior")],
        ["member", args.option("member")], ["cwd", args.option("cwd")]] as const).filter(([, value]) => value !== undefined)),
      ...(args.option("resume") ? { resume: uuid(args.option("resume"), "--resume") } : {}),
      ...(minutes !== undefined ? { replyLimitMinutes: Number(minutes) } : {}) };
    return withSenderIds(await client.post(plans, { operationId: groupSendOperationId(projectId, "group-plan", key), input }), owners);
  }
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
  if (noun === "find") {
    const has = args.option("has")?.trim();
    if (!has) throw new GroupUsageError("group find needs --has WORD: the word to look for.");
    const group = args.option("group"), limit = args.option("limit"), since = args.option("since"), until = args.option("until"), after = args.option("after");
    return client.post(`${base}/find`, { has, ...group ? { groupId: uuid(group, "Group") } : {}, ...since ? { since } : {}, ...until ? { until } : {}, ...after ? { after } : {}, ...limit ? { limit: Number(limit) } : {} });
  }
  if (noun === "outbound")
    return client.get(`${base}/outbound${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), verdict: args.option("verdict"), since: args.option("since") })}`);
  if (noun === "late") {
    if (!send) throw new GroupUsageError("group late is not available here.");
    const groupId = uuid(args.option("group"), "Group");
    return { groupId, ...await recordLateSends(client, base, send.journal, projectId, groupId) };
  }
  // One notice to several groups (§5.8 of the harness design): the routes live beside the harness's, under /group-notices.
  const notices = `/api/projects/${projectId}/group-notices`;
  if (noun === "notices") return client.get(`${notices}${query({ limit: args.option("limit") })}`);
  if (noun === "notice-retry") return client.post(`${notices}/${uuid(verb, "Notice")}/retry`, { groupId: uuid(args.option("group"), "Group"), again: args.has("again") });
  if (noun === "notice" && verb) return client.get(`${notices}/${uuid(verb, "Notice")}`);
  if (noun === "notice") {
    if (!send) throw new GroupUsageError("group notice is not available here.");
    const groups = (args.option("groups") ?? "").split(",").map(value => value.trim()).filter(Boolean);
    if (!groups.length) throw new GroupUsageError("group notice needs --groups UUID,UUID… (the groups whose assistants get it).");
    const operation = args.option("operation")?.trim();
    if (!operation || !/^[A-Za-z0-9._:-]{1,100}$/.test(operation))
      throw new GroupUsageError("group notice needs --operation KEY: a UUID, or 1-100 letters, digits and ._:- that name this one notice; writing it again with the same KEY changes nothing.");
    const text = (await send.body()).trim();
    if (!text || text.length > 4000) throw new GroupUsageError("The notice must be 1..4000 characters.");
    return client.post(notices, { operationId: groupSendOperationId(projectId, "group-notice", operation), groupIds: groups.map(group => uuid(group, "Group")), text });
  }
  if (noun === "send") {
    if (!send) throw new GroupUsageError("group send is not available here.");
    const groupId = uuid(args.option("group"), "Group");
    if (!send.command?.trim()) throw new GroupUsageError("Set EVOLOOP_GROUP_SEND_COMMAND in the private environment: a command that sends its standard input to the conversation $1.");
    const operation = args.option("operation")?.trim();
    if (!operation || !/^[A-Za-z0-9._:-]{1,100}$/.test(operation))
      throw new GroupUsageError("group send needs --operation KEY: a UUID, or 1-100 letters, digits and ._:- that name this one message; a retry of the same message reuses it unchanged.");
    const outboundId = groupSendOperationId(projectId, groupId, operation);
    const onGateError = send.onGateError?.trim() || "open";
    if (onGateError !== "open" && onGateError !== "closed") throw new GroupUsageError("EVOLOOP_GROUP_SEND_ON_GATE_ERROR takes open or closed.");
    const text = (await send.body()).trim();
    if (!text || text.length > 2000) throw new GroupUsageError("The message must be 1..2000 characters.");
    const kind = args.has("daily-todo") ? "daily_todo" as const : "message" as const;
    const now = send.now ?? (() => new Date().toISOString());
    const textHash = groupSendTextHash(text);
    const journal = send.journal;
    const readJournal = async <T>(work: () => Promise<T>): Promise<T> => {
      try { return await work(); }
      catch (error) { if (error instanceof GroupSendJournalError) throw new GroupSendError("JOURNAL_UNREADABLE", error.message, { outboundId }); throw error; }
    };
    const recordResult = async (entry: GroupSendRecord): Promise<{ recorded: unknown } | null> => {
      const outcome = await recordSendResult(client, base, journal, entry);
      return outcome && "recorded" in outcome ? outcome : null;
    };
    // This operation already started the command on this machine: report what it did, never run it again.
    const settle = async (entry: GroupSendRecord): Promise<unknown> => {
      const recorded = await recordResult(entry);
      const latest = await journal.get(outboundId) ?? entry;
      const result = { outboundId, sendState: latest.state, detail: latest.detail, gate: latest.gate, resultRecorded: latest.resultRecorded, ...(recorded ? { recorded: recorded.recorded } : {}) };
      if (latest.state === "sent") return result;
      if (latest.state === "failed")
        throw new GroupSendError("SEND_FAILED", `这条（${outboundId}）上次发送失败：${latest.detail ?? "没有输出"}。核对群里确实没发出后，换一个新的 --operation 重发。`, result);
      throw new GroupSendError("SEND_UNCERTAIN", `这条（${outboundId}）上次已经开始发送，没看到结束（${latest.detail ?? "进程中断，或另一次运行正在发送"}），可能已经发出。先核对群里，没发出再换一个新的 --operation 重发。`, result);
    };
    const prior = await readJournal(() => journal.get(outboundId));
    if (prior && (prior.textHash !== textHash || prior.groupId !== groupId))
      throw new GroupSendError("OPERATION_REUSE", `操作 ${operation} 已经用来发过${prior.groupId !== groupId ? "别的群" : "另一段话"}；换一个新的 --operation。`, { outboundId });
    if (prior && prior.state !== "asked") return settle(prior);
    await journal.prune(new Date(Date.parse(now()) - GROUP_SEND_JOURNAL_DAYS * 86_400_000).toISOString()).catch(() => 0);
    // Written before the gate is asked: a later run that finds the coordinator holding this operation, pending, with no such entry here, cannot
    // tell whether a run on another machine (or before this journal was cleared) sent it.
    // --for-notice: this message relays a group notice this group's assistant was given; its send then counts as that notice reaching the group.
    // Kept in the journal from the start, so a send made while the gate was away is recorded later against the notice too.
    const forNotice = args.option("for-notice");
    const noticeId = forNotice === undefined ? undefined : uuid(forNotice, "Notice");
    // Relayed before from this machine, possibly not recorded yet (sent while the gate was away, or its end never seen): the coordinator cannot
    // know, so this is where a second relay into the group is stopped. --again when the group really is to get it once more.
    // An operation only asked about before (never sent) is checked too: another operation may have relayed the notice since.
    if (noticeId && !args.has("again")) {
      const before = (await readJournal(() => journal.relayedNotice(projectId, groupId, noticeId))).filter(r => r.outboundId !== outboundId);
      if (before.length)
        throw new GroupSendError("NOTICE_ALREADY_RELAYED", `这条通知（${noticeId}）本机已经往这个群转过（${before.map(r => `${r.outboundId}：${r.state === "sent" ? "已发出" : "可能已经发出"}${r.resultRecorded ? "" : "，还没补记到协调者"}`).join("；")}）。先核对群里，确实要再发一次，加 --again；一条通知分几段发的，第二段起每段都要加 --again。`,
          { outboundId, earlier: before.map(r => r.outboundId) });
    }
    if (!prior) await readJournal(() => journal.ask({ outboundId, projectId, groupId, conversationId: null, kind, text, textHash, state: "asked", detail: null, gate: "judged",
      resultRecorded: false, startedAt: now(), endedAt: null, ...(noticeId ? { noticeId } : {}) }));

    let judged: Judged | null = null, gateError: string | null = null;
    try { judged = await client.post(`${base}/outbound`, { outboundId, groupId, text, kind, ...(noticeId ? { noticeId } : {}) }) as Judged; }
    catch (error) {
      if (gateTimedOut(error))
        throw new GroupSendError("GATE_UNAVAILABLE", `发送闸 ${(error as CliApiError).message}：它可能已经判过这条（${outboundId}），所以没有发出。用同一个 --operation 重试，会拿到它的判定。`, { outboundId });
      if (!gateUnreachable(error)) throw error;
      gateError = (error as CliApiError).message;
    }
    let conversationId: string;
    if (judged) {
      if (judged.conversationId && judged.mode) await journal.rememberTarget(groupId, { conversationId: judged.conversationId, mode: judged.mode, at: now() }).catch(() => {});
      // would_block: the gate only observes in this project; the message is sent, and what it would have stopped is in the printed result.
      if (judged.outbound.verdict === "blocked")
        throw new GroupSendError("SEND_BLOCKED", `发送闸拦下（${outboundId}）：${judged.outbound.findings.map(f => `[${f.rule}] ${f.message}`).join(" ")}`, judged);
      // The coordinator already has a result for this operation, written from another machine or before this journal existed.
      if (judged.outbound.sendState === "sent") return judged;
      if (judged.outbound.sendState === "failed")
        throw new GroupSendError("SEND_FAILED", `这条（${outboundId}）上次发送失败：${judged.outbound.sendDetail ?? "没有输出"}。核对群里确实没发出后，换一个新的 --operation 重发。`, judged);
      // Judged before, still pending, and this machine never asked about it: another machine, or a run before this journal was cleared, may have sent it.
      if (judged.repeated && !prior)
        throw new GroupSendError("SEND_UNCERTAIN", `这条（${outboundId}）之前已经判过、还没有发送结果，本机的发送日志里却没有它（在别的机器上发过，或日志被清掉了），可能已经发出。先核对群里，没发出再换一个新的 --operation 重发。`, judged);
      conversationId = judged.conversationId!;
    } else {
      // Without a verdict a message goes out only where it could not have been stopped: the gate's last word here, not older than a day, was observe.
      const remembered = await journal.target(groupId).catch(() => null);
      const fresh = remembered && Date.parse(now()) - Date.parse(remembered.at) <= GATE_MEMORY_MS;
      const why = onGateError === "closed" ? "本机设成出错不发（EVOLOOP_GROUP_SEND_ON_GATE_ERROR=closed）"
        : !remembered ? "本机没有这个群经发送闸发过的记录"
        : !fresh ? "本机上次拿到这个群的判定已经超过 24 小时，不知道项目现在是不是只观察"
        : remembered.mode !== "observe" ? "这个项目的发送闸是拦截（enforce）模式，没有判定不发" : null;
      if (why) throw new GroupSendError("GATE_UNAVAILABLE", `发送闸连不上（${gateError}），${why}；这条（${outboundId}）没有发出。闸门恢复后用同一个 --operation 重试。`, { outboundId });
      conversationId = remembered!.conversationId;
    }

    if (!await journal.start(outboundId)) return settle((await journal.get(outboundId))!);
    try { await journal.update(outboundId, { state: "sending", conversationId, gate: judged ? "judged" : "unavailable", ...(gateError ? { gateError } : {}), startedAt: now() }); }
    catch (error) {
      throw new GroupSendError("JOURNAL_UNWRITABLE", `写本机发送日志失败（${error instanceof Error ? error.message.slice(0, 200) : "未知错误"}），发送命令没有运行，这条（${outboundId}）没有发出。同一个 --operation 再跑会报 SEND_UNCERTAIN：核对群里确实没有后，换一个新的 --operation。`, { outboundId });
    }
    const ran = await send.run(send.command, { conversationId, groupId }, text);
    let ended: GroupSendRecord;
    try { ended = await journal.update(outboundId, { state: ran.exitCode === 0 ? "sent" : ran.timedOut ? "uncertain" : "failed", detail: ran.detail, endedAt: now() }); }
    catch (error) {
      // The command ran; only its record was lost. Report it as possibly sent, never as an ordinary error a caller might answer with a new key.
      throw new GroupSendError("SEND_UNCERTAIN", `发送命令已经运行（退出码 ${ran.exitCode ?? "无"}），但写本机发送日志失败（${error instanceof Error ? error.message.slice(0, 200) : "未知错误"}），可能已经发出。先核对群里，不要换新的 --operation 重发（${outboundId}）。`,
        { outboundId, exitCode: ran.exitCode, detail: ran.detail });
    }
    const recorded = await recordResult(ended);
    // Sends made earlier while the gate was away: now that it answers, record them there (a few each run).
    // Only this group's own entries: the other groups' assistants may share this journal, and their sends are theirs to record.
    // Stopped by a signal: report and end, without more calls to the coordinator.
    const late = judged && !ran.interrupted ? await recordLateSends(client, base, journal, projectId, groupId, outboundId).then(r => r.recorded).catch(() => 0) : 0;
    const result = { outboundId, sendState: ended.state, detail: ended.detail, gate: ended.gate, ...(gateError ? { gateError } : {}), resultRecorded: recorded !== null,
      ...(judged ? { findings: judged.outbound.findings, verdict: judged.outbound.verdict, mode: judged.mode } : {}), ...(late ? { lateRecorded: late } : {}), ...(recorded ? { recorded: recorded.recorded } : {}) };
    if (ended.state === "failed") throw new GroupSendError("SEND_FAILED", `发送命令失败（退出码 ${ran.exitCode ?? "无"}）：${ran.detail ?? "没有输出"}`, result);
    if (ended.state === "uncertain") throw new GroupSendError("SEND_UNCERTAIN", `${ran.detail ?? "发送命令没有结束"}。先核对群里，没发出再换一个新的 --operation 重发（${outboundId}）。`, result);
    return result;
  }
  if (noun === "answers")
    return client.get(`${base}/decision-answers${query({ groupId: args.option("group") && uuid(args.option("group"), "Group"), state: args.option("state"), since: args.option("since") })}`);
  if (noun === "answer") {
    const groupId = uuid(args.option("group"), "Group");
    const cursor = args.option("cursor")?.trim(), outbound = args.option("outbound");
    if (!cursor === !outbound) throw new GroupUsageError("group answer needs exactly one of --cursor CURSOR (an incoming message, as the group read printed it) or --outbound UUID (a message sent through the send gate).");
    const request = args.option("request")?.trim();
    if (request !== undefined && (!/^[0-9a-fA-F-]{8,64}$/.test(request) || request.replace(/-/g, "").length < 8)) throw new GroupUsageError("--request is a short id (8 or more hex digits) or the whole request id.");
    const answered = await client.post(`${base}/decision-answers`, { groupId, ...(cursor ? { cursor } : { outboundId: uuid(outbound, "--outbound") }), ...(request ? { requestRef: request } : {}) }) as
      { send?: { text: string; operation: string } } & Record<string, unknown>;
    // 是指哪一条: asked once, through the send gate, with the submission as the operation; asking again sends nothing new.
    if (!answered.send || args.has("no-send") || !send?.command?.trim()) return answered;
    const question = answered.send;
    try {
      const sent = await groupCommand({ words: ["group", "send"], option: key => key === "group" ? groupId : key === "operation" ? question.operation : undefined, has: () => false },
        client, projectId, { ...send, body: async () => question.text });
      return { ...answered, sent };
    } catch (error) {
      if (error instanceof GroupSendError) throw new GroupSendError(error.code, `群里作答已记下，但要发到群里的那一句（“是指哪一条”的问句，或答复提示）没有发出：${error.message}`, { answer: answered, send: error.data });
      throw error;
    }
  }
  throw new GroupUsageError(`Use one of: ${groupHelp.map(line => line.split(" --")[0]).join("; ")}.`);
}
