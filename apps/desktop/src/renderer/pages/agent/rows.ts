/**
 * The conversation as the rows the list draws. Pure: what is on screen follows from the timeline, what the person opened, and what they
 * answered. A row that did not change is the same object as last time, so the list only draws what moved.
 */
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { WorkspaceEntry, WorkspaceMessage, WorkspaceReasoning, WorkspaceRecord, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { ChatSegment } from "../../../shared/bridge";

export type Step = WorkspaceTool | WorkspaceReasoning;
export type StepKind = "read" | "search" | "command" | "edit" | "web" | "tool" | "thought";

/** What a step did, from the names the adapters give (Codex item types, Claude tool names). */
export function stepKind(step: Step): StepKind {
  if (step.kind === "reasoning") return "thought";
  const name = step.name;
  if (/^(Read file|Read|NotebookRead)$/.test(name)) return "read";
  if (/^(List files|Search|Grep|Glob|LS)$/.test(name)) return "search";
  if (/^(File change|Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return "edit";
  if (/^(Web search|WebSearch|WebFetch)$/.test(name)) return "web";
  if (step.nativeKind === "commandExecution" || /^(Command|Bash)$/.test(name)) return "command";
  return "tool";
}
export const stepVerbs: Record<StepKind, string> = { read: "读", search: "查", command: "运行", edit: "改", web: "搜网页", tool: "调用", thought: "想" };

/** What the step worked on. */
export function stepTarget(step: Step): string {
  if (step.kind === "reasoning") return step.body.split("\n")[0]?.replace(/[*#`]/g, "") ?? "";
  const summary = step.summary.replace(/^(Read file|List files in|Search in|Changed)\s+/, "");
  return step.preview || (summary !== step.name ? summary : "") || step.name;
}

export const failed = (step: Step): boolean => step.kind === "tool" && (step.state === "failed" || step.state === "declined" || (step.exitCode !== null && step.exitCode !== 0));

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "不到 1 秒";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分` : `${hours} 小时`;
}

/** From the first step's start to the last one's end; without times, the sum of what they took. */
export function spent(steps: readonly Step[]): number {
  let from = Infinity, to = -Infinity, sum = 0;
  for (const step of steps) {
    const took = step.kind === "tool" ? step.durationMs ?? 0 : 0;
    sum += took;
    const at = step.occurredAt ? Date.parse(step.occurredAt) : NaN;
    if (!Number.isFinite(at)) continue;
    from = Math.min(from, at); to = Math.max(to, at + took);
  }
  return to > from ? to - from : sum;
}

/** "读了 6 个文件，跑了 2 条命令，用时 1 分 12 秒". */
export function groupSummary(steps: readonly Step[], running: boolean): { words: string; failures: number } {
  const count = new Map<StepKind, number>();
  let files = 0, failures = 0;
  for (const step of steps) {
    const kind = stepKind(step);
    count.set(kind, (count.get(kind) ?? 0) + 1);
    if (failed(step)) failures += 1;
    if (kind === "edit" && step.kind === "tool") files += step.changeTotals?.files ?? 1;
  }
  const parts: string[] = [];
  const add = (kind: StepKind, words: (n: number) => string) => { const n = count.get(kind); if (n) parts.push(words(n)); };
  add("read", n => `读了 ${n} 个文件`);
  add("search", n => `查了 ${n} 次`);
  add("command", n => `跑了 ${n} 条命令`);
  if (files) parts.push(`改了 ${files} 个文件`);
  add("web", n => `搜了 ${n} 次网页`);
  add("tool", n => `用了 ${n} 次工具`);
  if (!parts.length) parts.push(`想了 ${count.get("thought") ?? 0} 次`);
  const took = spent(steps);
  if (!running && took >= 1000) parts.push(`用时 ${duration(took)}`);
  return { words: parts.join("，"), failures };
}

export interface Detail { state: "loading" | "failed" | "ready"; input: string | null; output: string | null; error: string | null; message: string | null }
export interface Receipt { id: string; at: string; question: string; answer: string }

/** Why a Turn stopped, in words; a category not listed here keeps what the service wrote. */
export const failures: Record<string, string> = {
  quota_exhausted: "模型额度用完了", authentication_failed: "模型账号的登录失效了", rate_limited: "被模型服务限流了", provider_unavailable: "模型服务不可用",
  provider_rejected: "模型服务拒绝了请求", connection_lost: "和模型服务的连接断了", context_window_exceeded: "对话太长，超过了上限", unsupported_model: "这个模型用不了",
  native_failure: "运行它的程序出错了", unreported: "停了，没有给出原因",
};

export type Row =
  | { kind: "handover"; id: string; at: string; by: string; reason: string }
  | { kind: "input"; id: string; sessionKey: SessionKey; entry: WorkspaceMessage }
  | { kind: "answer"; id: string; sessionKey: SessionKey; entry: WorkspaceMessage }
  | { kind: "group"; id: string; steps: Step[]; open: boolean; running: boolean }
  | { kind: "step"; id: string; sessionKey: SessionKey; step: Step; open: boolean; detail: Detail | null; last: boolean }
  | { kind: "record"; id: string; sessionKey: SessionKey; entry: WorkspaceRecord }
  | { kind: "failure"; id: string; turn: WorkspaceTurn; tried: Step[] }
  | { kind: "receipt"; id: string; receipt: Receipt }
  | { kind: "working"; id: string };

const isStep = (entry: WorkspaceEntry): entry is Step => entry.kind === "tool" || entry.kind === "reasoning" && entry.readable && entry.body.trim() !== "";
/** Nothing to show: reasoning nobody may read, and an answer that has not said a word and will not. */
const silent = (entry: WorkspaceEntry): boolean =>
  entry.kind === "reasoning" && (!entry.readable || entry.body.trim() === "") ||
  entry.kind === "message" && entry.role === "assistant" && entry.state !== "running" && entry.body === "" && !entry.media?.length;

export interface Opened { open: ReadonlySet<string>; details: ReadonlyMap<string, Detail> }

const same = (a: Row, b: Row): boolean => {
  if (a.kind !== b.kind) return false;
  const x = a as unknown as Record<string, unknown>, y = b as unknown as Record<string, unknown>, names = Object.keys(x);
  return names.length === Object.keys(y).length && names.every(name => {
    const left = x[name], right = y[name];
    return left === right || Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => item === right[index]);
  });
};

/** A builder remembers the rows it gave, to give the same ones again. */
export function rowBuilder() {
  let before = new Map<string, Row>();
  return (segments: readonly ChatSegment[], opened: Opened, receipts: readonly Receipt[], working: boolean): Row[] => {
    const rows: Row[] = [], times: Array<number | null> = [];
    const push = (row: Row, at: string | null) => { rows.push(row); times.push(at ? Date.parse(at) : null); };
    for (const segment of segments) {
      const { sessionKey, handover } = segment;
      if (handover) push({ kind: "handover", id: `handover:${sessionKey}`, ...handover }, handover.at);
      const turns = new Map(segment.turns.map(turn => [turn.id, turn]));
      const lastOf = new Map<string, number>();
      segment.entries.forEach((entry, index) => { if (entry.turnId) lastOf.set(entry.turnId, index); });
      let group: Step[] = [];
      const flush = () => {
        const first = group[0];
        if (!first) return;
        const id = `steps:${first.id}`, open = opened.open.has(id);
        const turn = first.turnId ? turns.get(first.turnId) : undefined;
        const running = group.some(step => step.state === "running") && turn?.state !== "interrupted";
        push({ kind: "group", id, steps: group, open, running }, first.occurredAt);
        if (open) group.forEach((step, index) => {
          const stepId = `step:${step.id}`;
          push({ kind: "step", id: stepId, sessionKey, step, open: opened.open.has(stepId), detail: opened.details.get(step.id) ?? null, last: index === group.length - 1 }, step.occurredAt);
        });
        group = [];
      };
      segment.entries.forEach((entry, index) => {
        if (isStep(entry)) {
          if (group.length && group[0]!.turnId !== entry.turnId) flush();
          group.push(entry);
        } else if (!silent(entry)) {
          flush();
          if (entry.kind === "message" && entry.role === "input") push({ kind: "input", id: entry.id, sessionKey, entry }, entry.occurredAt);
          else if (entry.kind === "message") push({ kind: "answer", id: entry.id, sessionKey, entry }, entry.occurredAt);
          else push({ kind: "record", id: entry.id, sessionKey, entry }, entry.occurredAt);
        }
        if (entry.turnId && lastOf.get(entry.turnId) === index) {
          const turn = turns.get(entry.turnId);
          if (turn?.failure) {
            flush();
            const tried = segment.entries.filter((item): item is Step => item.turnId === turn.id && item.kind === "tool" && failed(item));
            push({ kind: "failure", id: `failure:${turn.id}`, turn, tried }, turn.completedAt ?? entry.occurredAt);
          }
        }
      });
      flush();
    }
    // Each receipt where it happened: before the first row that is later.
    for (const receipt of receipts) {
      const at = Date.parse(receipt.at);
      let place = rows.length;
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const time = times[index];
        if (time !== null && time !== undefined && time <= at) break;
        if (time !== null && time !== undefined) place = index;
      }
      rows.splice(place, 0, { kind: "receipt", id: `receipt:${receipt.id}`, receipt }); times.splice(place, 0, at);
    }
    // Something is being done and nothing on screen says so yet.
    const segment = segments.at(-1), last = segment?.entries.at(-1);
    // Not after a Turn that has ended: the state of the Session can be a moment behind.
    const settled = !!last && !(last.kind === "message" && last.role === "input") && segment!.turns.some(turn => turn.id === last.turnId && turn.state !== "running");
    if (working && !settled && !(last && "state" in last && last.state === "running")) push({ kind: "working", id: "working" }, null);
    const next = new Map<string, Row>();
    const result = rows.map(row => {
      const old = before.get(row.id), kept = old && same(old, row) ? old : row;
      next.set(row.id, kept);
      return kept;
    });
    before = next;
    return result;
  };
}
