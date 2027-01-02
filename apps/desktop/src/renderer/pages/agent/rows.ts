/**
 * The conversation as the rows the list draws. Pure: what is on screen follows from the timeline, what the person opened, and what they
 * answered. A row that did not change is the same object as last time, so the list only draws what moved.
 */
import { serviceWords, asksToGoOn } from "./words";
import type { Doing } from "./WorkingLine";
import type { SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { WorkspaceEntry, WorkspaceMessage, WorkspaceReasoning, WorkspaceRecord, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { ChatSegment, ChatTurn, OutgoingMessage } from "../../../shared/bridge";
import { dayOf, midnightOf, type Zone } from "../../../shared/day";
import { did } from "../../../shared/did";
import { isDrawing } from "./drawn";
import { foundNothing } from "../scene/command-name";
import { byService } from "./helping";
import { planOf } from "./plan";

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
  if (patched(step)) return "edit";
  if (isCommand(step)) return "command";
  return "tool";
}
const isCommand = (step: WorkspaceTool): boolean => step.nativeKind === "commandExecution" || /^(Command|Bash)$/.test(step.name);

/**
 * A change written as a command. The service tells a patch that is all there is to a command by the files it changes, `apply_patch cat.css` or
 * `apply_patch cat.css 等 3 个`, with none of its text. One that does not gives the line as it was written: then only `apply_patch` and nothing
 * else counts, the patch whole on the line. A line cut off with "…" cannot be told from a patch followed by another command, and is a command like
 * any other; so is one with anything before, between or after.
 */
function patched(step: Step): string[] | null {
  if (step.kind !== "tool" || !isCommand(step)) return null;
  const line = step.preview ?? "";
  // A line the service has cut down to names gives the first and how many: the others stand blank, as ones it keeps back.
  // A name begins with none of what an option, a redirection or a text handed over begins with, and holds none of what joins commands.
  const told = /^apply_patch ([^\s<>|&;'"$`*…-][^<>|&;'"$`…]*?)(?: 等 (\d+) 个)?$/.exec(line);
  if (told) return [told[1]!, ...Array<string>(Math.min(9999, Math.max(0, Number(told[2] ?? 1) - 1))).fill("")];
  const whole = /^apply_patch\s+(?:<<-?\s*(['"]?)(\w+)\1\s+\*\*\* Begin Patch (?:(?!\*\*\* End Patch).)*\*\*\* End Patch\s+\2|(['"])\*\*\* Begin Patch (?:(?!\*\*\* End Patch).)*\*\*\* End Patch\s*\3)$/.exec(line);
  if (!whole) return null;
  // A header begins a line, which here is after a space: one written inside an added line follows its "+".
  const headers = whole[0].matchAll(/ \*\*\* (?:Update File: (.+?)(?= @@| \*\*\*)|Add File: (.+?)(?= \+| \*\*\*)|Delete File: (.+?)(?= \*\*\*))/g);
  return [...headers].map(header => { const path = (header[1] ?? header[2] ?? header[3])!; return path.slice(path.lastIndexOf("/") + 1); });
}
/** Which of the line's kinds each kind of step is. */
const heads: Record<StepKind, Doing> = { read: "read", search: "read", web: "read", command: "command", tool: "command", edit: "edit", thought: "thinking" };
export const stepVerbs: Record<StepKind, string> = { read: "读", search: "查", command: "运行", edit: "改", web: "搜网页", tool: "调用", thought: "想" };

/** The service ends the line of a changed file with "+a −b", also where one side is 0: that side is not written. */
const noZeroSide = (line: string): string => line.replace(/^(\d+ 个文件.*?) · \+(\d+) −(\d+)$/, (_, head: string, added: string, removed: string) =>
  [head, [added !== "0" && `+${added}`, removed !== "0" && `−${removed}`].filter(Boolean).join(" ")].filter(Boolean).join(" · "));

/** What the step worked on. */
export function stepTarget(step: Step): string {
  if (step.kind === "reasoning") return step.body.split("\n")[0]?.replace(/[*#`]/g, "") ?? "";
  const files = patched(step);
  if (files) return files.length > 1 ? `${files[0]} 等 ${files.length} 个` : files[0] ?? "文件";
  const summary = step.summary.replace(/^(Read file|List files in|Search in|Changed)\s+/, "");
  return noZeroSide(step.preview ?? "") || (summary !== step.name ? summary : "") || step.name;
}

/** A search that found nothing ends with 1 and did not fail: the same as the list of commands says of it (scene/command-name.ts). */
export const nothingFound = (step: Step): boolean => step.kind === "tool" && isCommand(step)
  && foundNothing(step.commandStart?.replaceAll("\n", "\t") ?? step.preview ?? step.summary, step.exitCode);
export const failed = (step: Step): boolean => step.kind === "tool" && !nothingFound(step) && (step.state === "failed" || step.state === "declined" || (step.exitCode !== null && step.exitCode !== 0));

/** A command with a patch in it that did not go in: it is not told by how the command ended. */
export const patchTrouble = (step: Step): string | null => step.kind !== "tool" || !step.patch ? null : step.patch === "failed" ? "补丁没打上" : "补丁没全打上";

/** The files a line opens to. A command opens to what it printed, also one that is only a patch: why it did not go in stands there. */
export const listedFiles = (step: Step): WorkspaceTool["files"] => step.kind === "tool" && !isCommand(step) ? step.files : undefined;

/** Nothing says that it ended: it may have been left in the middle. */
export const unfinished = (step: WorkspaceTool): boolean => step.exitCode === null && step.state !== "completed" && !failed(step);
/** A command that was ended from outside, as the one at work is when the person stops: the engines write it down as one that failed, with no code of its own, or that of the signal. */
export const killed = (step: WorkspaceTool): boolean => step.nativeKind === "commandExecution" && step.state === "failed" && (step.exitCode === null || step.exitCode < 0 || [130, 137, 143].includes(step.exitCode));
/** The files a change names; "" for one the service keeps back. */
export const filesOf = (step: WorkspaceTool): string[] => step.files ? step.files.map(file => file.movedTo ?? file.path ?? "") : patched(step) ?? [];
/**
 * The files a Turn changed: as many as the service counted, else those its steps name and that went in. A change gives paths, but for those kept
 * back, of which it is only known how many one step had. A patch written as a command names files bare, and not always all of them: such a name
 * may be one already given by its path or one kept back, and is then not counted again; the command says how many there are at least.
 */
const changedBy = (turn: WorkspaceTurn, steps: readonly WorkspaceTool[]): number => {
  // What a command patched before it went on is changed also when the command failed, and is not in the engine's own count.
  const beside = (step: WorkspaceTool) => isCommand(step) && !!step.files, counted = turn.diffSummary?.filesChanged ?? 0;
  if (turn.diffSummary && !steps.some(beside)) return counted;
  const done = steps.filter(step => step.patch ? beside(step) : !failed(step) || beside(step)), base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const changes = done.filter(step => step.files).map(filesOf), commands = done.filter(step => !step.files).map(filesOf);
  const paths = new Set(changes.flat().filter(Boolean)), seen = new Set([...paths].map(base));
  const bare = new Set(commands.flat().filter(name => name && !seen.has(base(name))).map(base));
  return Math.max(counted, paths.size + Math.max(0, bare.size, ...changes.map(names => names.filter(name => !name).length)), ...commands.map(names => names.includes("") ? names.length : new Set(names).size));
};

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "不到 1 秒";
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} 小时 ${minutes % 60} 分` : `${hours} 小时`;
}

/** How long a command has been running, by the whole second. */
export const elapsed = (since: string, now: number): string => duration(Math.max(0, Math.floor((now - Date.parse(since)) / 1000) * 1000));

/** Claude tells of these neither when they were nor how long they took. They are over soon, or their length is not known anywhere. */
const untold = new Set<StepKind>(["read", "search", "edit", "thought"]);
/**
 * From the first step's start to the last one's end, so that steps at the same time count once. Null: it is not known when a step was that may
 * have taken long, or the group only thought, of which just the beginnings are told.
 */
function spent(steps: readonly Step[]): number | null {
  let from = Infinity, to = -Infinity, worked = false;
  for (const step of steps) {
    const at = step.occurredAt ? Date.parse(step.occurredAt) : NaN, took = step.kind === "tool" ? step.durationMs : null;
    if (!Number.isFinite(at)) {
      if (took === null && untold.has(stepKind(step))) continue;
      return null;
    }
    from = Math.min(from, at); to = Math.max(to, at + (took ?? 0)); worked ||= step.kind === "tool";
  }
  return worked ? to - from : null;
}

/** "读了 6 个文件，跑了 2 条命令，用时 1 分 12 秒". `cut`: the command that was at work when the Turn was stopped, which did not fail; the card says where it stopped. */
export function groupSummary(steps: readonly Step[], running: boolean, cut: string | null = null,
  /** Taken in a copy of the files: what was changed is said first, and of the copy. */
  copy = false): { words: string; failures: number } {
  const count = new Map<StepKind, number>();
  let files = 0, failures = 0;
  for (const step of steps) {
    const kind = stepKind(step);
    count.set(kind, (count.get(kind) ?? 0) + 1);
    if (failed(step) && step.id !== cut) failures += 1;
    if (kind === "edit" && step.kind === "tool") files += step.changeTotals?.files ?? (step.patch ? 0 : patched(step)?.length || 1);
    else if (step.kind === "tool" && isCommand(step)) files += step.changeTotals?.files ?? 0;
  }
  const parts: string[] = [];
  const add = (kind: StepKind, words: (n: number) => string) => { const n = count.get(kind); if (n) parts.push(words(n)); };
  add("read", n => `读了 ${n} 个文件`);
  add("search", n => `查了 ${n} 次`);
  add("command", n => `跑了 ${n} 条命令`);
  if (files) { if (copy) parts.unshift(`在副本里改了 ${files} 个文件`); else parts.push(`改了 ${files} 个文件`); }
  add("web", n => `搜了 ${n} 次网页`);
  add("tool", n => `用了 ${n} 次工具`);
  const trouble = parts.length ? null : steps.map(patchTrouble).find(words => words);
  if (!parts.length) parts.push(trouble ?? `想了 ${count.get("thought") ?? 0} 次`);
  const took = spent(steps);
  if (!running && took !== null && took >= 1000) parts.push(`用时 ${duration(took)}`);
  return { words: parts.join("，"), failures };
}

export interface Detail { state: "loading" | "failed" | "ready"; input: string | null; output: string | null; error: string | null; message: string | null }
/** `withdrawn`: words taken back before they got anywhere; `question` is the words. */
export interface Receipt { id: string; at: string; question: string; answer: string; withdrawn?: true;
  /** An undo of the person's, not an answer: how many files went back, and how many of them were put back since (null: not put back). */
  undone?: { files: number; restored: number | null };
  /** What became of the work outside the conversation: another AI looked at it. Pressed, it goes to the changes. */
  noted?: { words: string; found: number } }

/** Why a Turn stopped and what happens now, for the person. `retry`: saying "go on" can help. */
export interface Stopped { title: string; next: string; retry: boolean }
const goOn = "这一轮到此结束。可以接着做。";
const stops: Record<string, Stopped> = {
  quota_exhausted: { title: "模型额度用完了", next: "要给模型账号充值，或等额度恢复；在那之前再发也会停在这里。", retry: false },
  budget_exceeded: { title: "这次的预算用完了", next: "要放宽预算才能接着做。", retry: false },
  authentication_failed: { title: "模型账号的登录失效了", next: "要重新授权；在那之前再发也会停在这里。", retry: false },
  unsupported_model: { title: "这个账号用不了现在的模型", next: "要换一个模型才能接着做。", retry: false },
  rate_limited: { title: "被模型服务限流了", next: "过一会儿再接着做。", retry: true },
  connection_lost: { title: "连不上模型", next: goOn, retry: true },
  provider_unavailable: { title: "模型服务暂时不可用", next: goOn, retry: true },
  provider_rejected: { title: "模型服务没接受这次请求", next: "原因在详情里。可以换一种办法。", retry: true },
  context_window_exceeded: { title: "对话太长，超过了模型的上限", next: "接着做时会先压缩记忆。", retry: true },
  native_failure: { title: "运行它的程序出错了", next: goOn, retry: true },
  unreported: { title: "停了，没有给出原因", next: goOn, retry: true },
};
const timedOut: Stopped = { title: "等模型超时了", next: goOn, retry: true };
/** What stopped it in a few words, for when the service's sentence could not be read. */
export const stopTitle = (category: string | null | undefined): string | null => category ? stops[category]?.title ?? null : null;
const halted = "这一轮被停掉了", brokeOff = "这一轮没做完就中断了";
/**
 * What closed a Session in a few words, where its Turn is not read. Null: it is not told. One that broke off by itself is written down as `interrupted`
 * too; and that somebody asked for it to stop is not that it did: it may go on for all that is known, have come to its end, or never have begun.
 */
export function stopCause(known: { gate: Pick<SessionRecoveryGate, "causeState" | "failureCategory"> | null; halted?: boolean | undefined } | null | undefined): string | null {
  const gate = known?.gate;
  if (gate?.failureCategory) return stopTitle(gate.failureCategory);
  return known?.halted && (gate?.causeState === "failed" || gate?.causeState === "interrupted") ? halted : null;
}
/** `byYou`: the person pressed "停下" on this Turn. `asked`: what holds the Session says somebody asked for the stop. */
export function stoppedWords(turn: Pick<WorkspaceTurn, "state" | "failure">, byYou = false, asked = false): Stopped {
  const failure = turn.failure;
  if (byYou && !failure && turn.state === "interrupted") return { title: "你让它停下了", next: "说一句，它就接着做。", retry: true };
  // Broken off with nothing said of why: an engine that died is written down so too, and so reads a stop once nothing holds the Session any more.
  // "Stopped" only where somebody is known to have asked; otherwise words that are true of either.
  if (!failure) return turn.state === "interrupted" ? { title: asked ? halted : brokeOff, next: "做到一半停下，不会自己接着做。", retry: true } : stops.unreported!;
  if ((failure.category === "connection_lost" || failure.category === "native_failure") && /tim(ed? ?|e)out|ETIMEDOUT/i.test(failure.message ?? "")) return timedOut;
  return stops[failure.category] ?? stops.native_failure!;
}
/** A failure saved with a message reads "category：words"; the category is said in words. */
export function messageFailure(reason: string | null | undefined): string {
  const category = /^([a-z_]+)[：:]/.exec(reason ?? "")?.[1];
  return category ? stops[category]?.title ?? "" : /[\u4e00-\u9fff]/.test(reason ?? "") ? reason! : "";
}
const waits: Record<string, string> = { RUNTIME_NOT_READY: "对方的运行环境还没准备好", SESSION_BUSY: "对方正忙", MESSAGE_GRANT_MISSING: "缺少消息授权，补上之前不会送达", DRAINING: "服务正在收尾，稍后送到" };
/**
 * Why a saved message still waits: the known codes in words; other reasons as written when a person can read them. `releasable`: there is a
 * button to set it going; without one, a reason that asks for the button says only that it stands. `own`: the reader stopped it, which
 * the card of that stop says.
 */
export function waitReason(code: string | null | undefined, reason: string | null | undefined, releasable = true, own = false): string {
  if (own && code === "RECOVERY_BLOCKED") return "";
  if (code && waits[code]) return waits[code];
  const said = serviceWords(code, reason);
  return !releasable && asksToGoOn(reason) ? "它停着" : said;
}

export type Row =
  /** `day`: the line between two days falls here, so this line says the date: a time of the day that begins. */
  | { kind: "handover"; id: string; at: string; by: string; reason: string; day: string | null }
  /** The line between two days: the date that begins (`YYYY-MM-DD`). What it is called, 今天 or 昨天, is found when it is drawn. */
  | { kind: "day"; id: string; date: string }
  | { kind: "gap"; id: string }
  /** `stopped`: its Turn ended badly and a card at the answer's place says so. */
  /** `waits`: a saved message known to be queued, not merely not picked up yet. */
  /** `at`: when it was said: its own time, else when its Turn began; null: not known. */
  | { kind: "input"; id: string; sessionKey: SessionKey; entry: WorkspaceMessage; stopped: boolean; waits: boolean; at: string | null }
  /** Words just sent, placed where the record will have them: above the Turn they began. */
  | { kind: "sending"; id: string; message: OutgoingMessage }
  | { kind: "answer"; id: string; sessionKey: SessionKey; entry: WorkspaceMessage; at: string | null; running: boolean }
  /** `live`: its Turn is running, so what is at work in it can be timed. */
  | { kind: "group"; id: string; steps: Step[]; open: boolean; running: boolean; live: boolean; cut: string | null }
  | { kind: "step"; id: string; sessionKey: SessionKey; step: Step; open: boolean; detail: Detail | null; last: boolean; live: boolean }
  | { kind: "record"; id: string; sessionKey: SessionKey; entry: WorkspaceRecord; /** How its Turn stands; null: not among those read. */ turn: WorkspaceTurn["state"] | null; /** A list of steps unfolded where it stands. */ open?: boolean }
  /** `last`: its last step. `at`: what it was at when it stopped. `plan`: what it had listed to do; null for none. `said`: the last line of what it said; "" for none.
   * `changed`: how many files the Turn changed. `tries`: how many times these words were sent to the model so far; null: not known. `again`: the saved
   * message the service sends again by itself, null for none; `retryAt`: when, null: not said. */
  | { kind: "failure"; id: string; turn: WorkspaceTurn; last: WorkspaceTool | null; at: WorkspaceEntry | null; plan: WorkspaceRecord | null; changed: number; tries: number | null; again: string | null; retryAt: string | null; done: boolean }
  /** A Task this stretch of the chat is about. The changes are what its Turns here report; null when they report none. */
  | { kind: "task"; id: string; taskId: string; files: number | null; added: number | null; removed: number | null }
  | { kind: "receipt"; id: string; receipt: Receipt }
  /** The one line at the bottom while it is busy, and once its last Turn is done. `since`: when the command it names began; null: no command, or not known. */
  | { kind: "working"; id: string; state: Doing; doing: string; target: string; since: string | null; noTime?: true }
  /** The card of a Session that is held with no stopped Turn to say it on. */
  | { kind: "held"; id: string };

const isStep = (entry: WorkspaceEntry): entry is Step => entry.kind === "tool" || entry.kind === "reasoning" && entry.readable && entry.body.trim() !== "";
/**
 * The service's own bookkeeping, which means nothing to the person: an input it could not tie to a sender (the saved message is listed on
 * its own), a wait, a record no page can draw, and the marker that a Turn stopped (the card for the Turn says that).
 */
const internal = new Set(["Wait", "Unsupported native item", "Turn failed", "Turn interrupted"]);
/** The saved message whose words began this Turn. One the model had no room for is sent again as it is, and each try is a Turn. */
const wordsOf = (turn: WorkspaceTurn): string | null => turn.origin?.kind === "message" ? turn.origin.id : null;
const badly = (turn: WorkspaceTurn | undefined): boolean => !!turn && (!!turn.failure || turn.state === "failed" || turn.state === "interrupted");
const saysHelper = (row: Row | undefined): boolean => row?.kind === "record" && row.entry.kind === "notice" && row.entry.label === "Subagent activity";
/** Nothing to show: bookkeeping, reasoning nobody may read, and an answer that has not said a word and will not. */
const silent = (entry: WorkspaceEntry): boolean =>
  entry.kind === "notice" && (entry.nativeKind === "userMessage" || internal.has(entry.label)) ||
  entry.kind === "reasoning" && (!entry.readable || entry.body.trim() === "") ||
  // Words the service wrote and then took back, for the person had spoken meanwhile.
  byService(entry) && entry.outcome === "cancelled" ||
  entry.kind === "message" && entry.role === "assistant" && entry.state !== "running" && entry.body === "" && !entry.media?.length;

/**
 * What is being done now, from the last entry still at work that a page draws: what the line at the bottom and the head of a chat say. A thought
 * nobody may read is not drawn, and what it goes with is said instead.
 */
export function doingNow(entries: readonly WorkspaceEntry[]): { state: Doing; doing: string; target: string; since: string | null; /** A command whose start is not known: no time is made up for it. */ noTime?: true } {
  const at = entries.findLast(entry => (isStep(entry) || entry.kind === "message" && entry.role === "assistant") && entry.state === "running");
  // Thinking is timed from the first of the thoughts it is at, one after another; the words it thinks in are not written.
  let from = entries.length;
  while (from > 0 && entries[from - 1]!.kind === "reasoning") from -= 1;
  const thought = entries[from]?.occurredAt ?? null;
  if (!at || !isStep(at)) return { state: at ? "writing" : "thinking", doing: at ? "正在回答" : "正在想", target: "", since: at ? null : thought };
  const kind = stepKind(at);
  if (patched(at)?.length === 0) return { state: "edit", doing: "正在改文件", target: "", since: null };
  return { state: heads[kind], doing: `正在${stepVerbs[kind]}`, target: kind === "thought" ? "" : stepTarget(at), since: kind === "command" ? at.occurredAt : kind === "thought" ? thought : null, ...kind === "command" && !at.occurredAt && { noTime: true } };
}

export interface Opened { open: ReadonlySet<string>; details: ReadonlyMap<string, Detail> }

const same = (a: Row, b: Row): boolean => {
  if (a.kind !== b.kind) return false;
  const x = a as unknown as Record<string, unknown>, y = b as unknown as Record<string, unknown>, names = Object.keys(x);
  return names.length === Object.keys(y).length && names.every(name => {
    const left = x[name], right = y[name];
    return left === right || Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => item === right[index]);
  });
};

/** Whether the last Turn here got done and none runs: that is known here a moment before the state of the Session says so. */
export const doneIn = (segment: ChatSegment | undefined): boolean =>
  !!segment && !segment.turns.some(turn => turn.state === "running") && segment.turns.some(turn => turn.id === segment.entries.at(-1)?.turnId && turn.state === "completed" && !turn.failure);

/**
 * A list of steps has no time of its own and can be handed over ahead of the words that began its Turn: it stands after them. Only when those words
 * are the next of the Turn and nothing of it is before the list: words put in later are not what began it.
 */
function afterWords(entries: readonly WorkspaceEntry[]): readonly WorkspaceEntry[] {
  const move = new Map<WorkspaceEntry, WorkspaceEntry>(), begun = new Set<string>(), early = new Map<string, WorkspaceEntry>();
  for (const entry of entries) {
    const turn = entry.turnId;
    if (!turn) continue;
    if (entry.kind === "plan") { if (!begun.has(turn)) early.set(turn, entry); continue; }
    // Words whose sender is not known yet are words all the same.
    const words = entry.kind === "message" && entry.role === "input" || entry.kind === "notice" && entry.nativeKind === "userMessage";
    const plan = early.get(turn);
    if (!begun.has(turn) && words && plan) move.set(entry, plan);
    begun.add(turn);
  }
  if (!move.size) return entries;
  const moved = new Set(move.values());
  return entries.flatMap(entry => moved.has(entry) ? [] : move.has(entry) ? [entry, move.get(entry)!] : [entry]);
}

/** A builder remembers the rows it gave, to give the same ones again. */
export function rowBuilder() {
  let before = new Map<string, Row>();
  /** `more`: there is more above than what is in `segments`. `zone`: the project's; with none heard of, no line between days. `rests`: nothing
   * waits, neither words nor a question: once its last Turn is done the line stays, and says so. `helpers`: those it opened are still at work,
   * which is said once its own Turn is over. */
  return (segments: readonly ChatSegment[], opened: Opened, receipts: readonly Receipt[], working: boolean, more = false, zone: Zone = null, rests = false, helpers = false): Row[] => {
    const rows: Row[] = [], times: Array<number | null> = [];
    // A fold keeps its name when older steps of its Turn are read in above: the place on screen and what was opened go by it.
    const named = new Map([...before.values()].flatMap(row => row.kind === "group" ? row.steps.map(step => [step.id, row.id] as const) : [])), taken = new Set<string>();
    const push = (row: Row, at: string | null) => { rows.push(row); times.push(at ? Date.parse(at) : null); };
    // One card for each Task, where the chat first turns to it.
    const carded = new Set<string>(), changes = new Map<string, { files: number; added: number; removed: number; turns: number }>();
    for (const turn of segments.flatMap(segment => segment.turns)) {
      const taskId = turn.origin?.taskId;
      if (!taskId || !turn.changes) continue;
      const sum = changes.get(taskId) ?? { files: 0, added: 0, removed: 0, turns: 0 };
      changes.set(taskId, { files: sum.files + turn.changes.files, added: sum.added + turn.changes.added, removed: sum.removed + turn.changes.removed, turns: sum.turns + 1 });
    }
    const card = (taskId: string, at: string | null) => {
      carded.add(taskId);
      const sum = changes.get(taskId);
      // The same file changed in two Turns would be counted twice, so the files are only counted for one.
      push({ kind: "task", id: `task:${taskId}`, taskId, files: sum?.turns === 1 ? sum.files : null, added: sum?.added ?? null, removed: sum?.removed ?? null }, at);
    };
    // When a question was answered: what was done before stands above its card, what was done after under it, so the steps part there.
    const answered = receipts.filter(receipt => !receipt.withdrawn && !receipt.undone && !receipt.noted).map(receipt => Date.parse(receipt.at));
    const parted = (from: string | null | undefined, to: string | null) => !!from && !!to && answered.some(at => Date.parse(from) <= at && at < Date.parse(to));
    // Where the row of each message stands.
    const sent = new Map<string, number>();
    const since = more ? segments[0]?.entries.find(entry => entry.occurredAt !== null)?.occurredAt ?? null : null;
    // Of the tries of one message, the last one that broke: only that one has a card.
    const cards = new Map<string, WorkspaceTurn>();
    for (const segment of segments) {
      const { sessionKey, handover } = segment, entries = afterWords(segment.entries), current = segment === segments.at(-1);
      if (handover) push({ kind: "handover", id: `handover:${sessionKey}:${handover.at}`, ...handover, day: null }, handover.at);
      if (segment.unreadable) push({ kind: "gap", id: `gap:${sessionKey}:${handover?.at ?? ""}` }, handover?.at ?? null);
      const turns = new Map(segment.turns.map(turn => [turn.id, turn]));
      const lastOf = new Map<string, number>();
      entries.forEach((entry, index) => { if (entry.turnId) lastOf.set(entry.turnId, index); });
      for (const turn of segment.turns) {
        const words = badly(turn) && lastOf.has(turn.id) && wordsOf(turn), known = words && cards.get(words);
        if (words && !(known && (known.startedAt ?? "") > (turn.startedAt ?? ""))) cards.set(words, turn);
      }
      let group: Step[] = [];
      const flush = () => {
        const first = group[0];
        if (!first) return;
        const id = group.map(step => named.get(step.id)).find(name => name !== undefined && !taken.has(name)) ?? `steps:${first.id}`, open = opened.open.has(id);
        taken.add(id);
        const turn = first.turnId ? turns.get(first.turnId) : undefined;
        const running = group.some(step => step.state === "running") && turn?.state !== "interrupted", live = turn?.state === "running";
        const ends = turn && badly(turn) ? segment.entries.findLast(item => item.turnId === turn.id && did(item)) : undefined;
        const cut = ends?.kind === "tool" && killed(ends) && group.includes(ends) ? ends.id : null;
        push({ kind: "group", id, steps: group, open, running, live, cut }, first.occurredAt);
        if (open) group.forEach((step, index) => {
          const stepId = `step:${step.id}`;
          push({ kind: "step", id: stepId, sessionKey, step, open: opened.open.has(stepId), detail: opened.details.get(step.id) ?? null, last: index === group.length - 1, live }, step.occurredAt);
        });
        group = [];
      };
      entries.forEach((entry, index) => {
        const taskId = entry.origin?.taskId ?? (entry.turnId ? turns.get(entry.turnId)?.origin?.taskId : null);
        const brings = !!taskId && !carded.has(taskId) && (isStep(entry) || !silent(entry));
        const input = entry.kind === "message" && entry.role === "input";
        if (brings && !input) { flush(); card(taskId!, entry.occurredAt); }
        if (isStep(entry)) {
          if (group.length && (group[0]!.turnId !== entry.turnId || parted(group.findLast(step => step.occurredAt)?.occurredAt, entry.occurredAt))) flush();
          group.push(entry);
        } else if (!silent(entry)) {
          flush();
          const spoke = entry.occurredAt ?? (entry.turnId ? turns.get(entry.turnId)?.startedAt : null) ?? null;
          // Saved and not picked up yet is not queued: that takes a reason from the service, or a Turn that was running when the words came.
          if (entry.kind === "message" && entry.role === "input") {
            const row: Extract<Row, { kind: "input" }> = { kind: "input", id: entry.id, sessionKey, entry, at: spoke, stopped: badly(entry.turnId ? turns.get(entry.turnId) : undefined),
              waits: !!entry.blockedCode || !!entry.blockedReason || !entry.occurredAt || segment.turns.some(turn => turn.state === "running" && !!turn.startedAt && turn.startedAt <= entry.occurredAt!) };
            // A message the service tries again comes back with every try: one row, where the first try had it, saying what the latest says. It
            // carries its own identity; words put into a Turn name the same message as their origin and are not it.
            const drawn = entry.id.startsWith("message:") ? sent.get(entry.id) : undefined;
            if (drawn === undefined) { sent.set(entry.id, rows.length); push(row, entry.occurredAt); }
            else rows[drawn] = { ...row, at: (rows[drawn] as typeof row).at };
          }
          else if (entry.kind === "message") {
            // A Turn can end without a final update to the answer it was writing.
            const turn = turns.get(entry.turnId ?? "");
            const running = working && current && entry.state === "running" && turn?.state === "running" && !turn.failure;
            push({ kind: "answer", id: entry.id, sessionKey, entry, at: spoke, running }, entry.occurredAt);
          }
          // Each word that passes between it and a helper is a record of its own, and they say the same: one line for those one after another.
          else if (!(entry.kind === "notice" && entry.label === "Subagent activity" && saysHelper(rows.at(-1))))
            push({ kind: "record", id: entry.id, sessionKey, entry, turn: turns.get(entry.turnId ?? "")?.state ?? null, ...entry.kind === "plan" && { open: opened.open.has(entry.id) } }, entry.occurredAt);
          // The words that handed the Task over come first, the card under them.
          if (brings && input) card(taskId!, entry.occurredAt);
        }
        if (entry.turnId && lastOf.get(entry.turnId) === index) {
          const turn = turns.get(entry.turnId);
          const from = turn ? wordsOf(turn) : null;
          if (turn && badly(turn)) flush();
          if (turn && badly(turn) && !(from && cards.get(from) !== turn)) {
            const words = from ? segment.entries.findLast((item): item is WorkspaceMessage => item.id === `message:${from}` && item.kind === "message") : undefined;
            // Back in the queue they go again by themselves, whatever they wait for by now; when, is told only while it is the provider they wait for.
            const again = words?.state === "pending", limited = again && words.blockedCode === "RATE_LIMITED", begun = words?.sentAt ?? words?.occurredAt;
            // Counted only where nothing of it can be further up.
            const tries = from && begun && (!more || since !== null && Date.parse(since) < Date.parse(begun)) ? segment.turns.filter(item => wordsOf(item) === from && badly(item)).length : null;
            const done = !!from && segment.turns.some(item => wordsOf(item) === from && item.state === "completed" && !badly(item) && (item.startedAt ?? "") > (turn.startedAt ?? ""));
            const its = segment.entries.filter(item => item.turnId === turn.id), tools = its.filter(item => item.kind === "tool"), last = tools.at(-1) ?? null;
            // A command or a picture left open is what was cut off, also where it went on talking meanwhile. Of any other step "not known how it ended" says nothing: a
            // search of the web never says, nor does any step of a Claude Turn that did not get done.
            // What it did last comes first, where that was cut off itself.
            const end = its.findLast(did), broken = end?.kind === "tool" && (killed(end) || unfinished(end) && stepKind(end) !== "web");
            const at = (turn as ChatTurn).cutAt ?? (broken ? end : its.findLast(item => item === last ? last.nativeKind === "commandExecution" && unfinished(last) : isDrawing(item) && item.state === "running" && !item.media?.length)) ?? end ?? null;
            push({ kind: "failure", id: `failure:${turn.id}`, turn, last, at, plan: its.findLast((item): item is WorkspaceRecord => item.kind === "plan" && planOf(item.body).steps.length > 0) ?? null,
              changed: changedBy(turn, tools),
              tries, again: again ? from : null, retryAt: limited ? words.retryAt ?? null : null, done }, turn.completedAt ?? entry.occurredAt);
          }
        }
      });
      flush();
    }
    // Words back in the queue stand at the end where the record does not name their tries: the card of the last one goes under them.
    // Not past another stop: that one is the latest.
    for (const [words, turn] of cards) {
      const from = rows.findIndex(row => row.id === `failure:${turn.id}`), to = from < 0 ? -1 : rows.findIndex(row => row.id === `message:${words}`);
      if (to > from && !rows.slice(from + 1, to).some(row => row.kind === "failure")) { rows.splice(to, 0, ...rows.splice(from, 1)); times.splice(to, 0, ...times.splice(from, 1)); }
    }
    // Each receipt where it happened: before the first row that is later. One from before what has been read waits until that is read.
    // An undo goes by the Turns as well where a row has no time of its own: Claude Code gives its replies and the files it changed none.
    const begun = new Map(segments.flatMap(segment => segment.turns.map(turn => [turn.id, turn.startedAt ? Date.parse(turn.startedAt) : null] as const)));
    const startOf = (turnId: string | null | undefined) => turnId ? begun.get(turnId) ?? null : null;
    const turnOf = (row: Row) => row.kind === "input" || row.kind === "answer" || row.kind === "record" ? row.entry.turnId : row.kind === "group" ? row.steps[0]?.turnId
      : row.kind === "step" ? row.step.turnId : row.kind === "failure" ? row.turn.id : null;
    const earliest = segments[0]?.entries.map(entry => entry.occurredAt ? Date.parse(entry.occurredAt) : startOf(entry.turnId)).find(time => time !== null) ?? null;
    for (const receipt of receipts) {
      const at = Date.parse(receipt.at);
      if (receipt.undone ? more && (earliest === null || at < earliest) : since !== null && at < Date.parse(since)) continue;
      let place = rows.length;
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const time = times[index] ?? (receipt.undone ? startOf(turnOf(rows[index]!)) : null);
        if (time !== null && time !== undefined && time <= at) break;
        if (time !== null && time !== undefined) place = index;
      }
      rows.splice(place, 0, { kind: "receipt", id: `receipt:${receipt.id}`, receipt }); times.splice(place, 0, at);
    }
    // While anything is being done, one line at the bottom says what.
    const segment = segments.at(-1), last = segment?.entries.at(-1);
    // Not after a Turn that has ended: the state of the Session can be a moment behind.
    const settled = !!last && !(last.kind === "message" && last.role === "input") && segment!.turns.some(turn => turn.id === last.turnId && turn.state !== "running");
    if (working && (!settled || segment!.turns.some(turn => turn.state === "running"))) {
      // What a Turn that has ended left marked as running is not what is being done.
      const over = new Set(segment?.turns.filter(turn => turn.state !== "running").map(turn => turn.id));
      push({ kind: "working", id: "working", ...doingNow(segment?.entries.filter(entry => !entry.turnId || !over.has(entry.turnId)) ?? []) }, null);
    } else if (helpers) push({ kind: "working", id: "working", state: "command", doing: "帮手还在干", target: "", since: null }, null);
    else if (rests && doneIn(segment))
      push({ kind: "working", id: "working", state: "done", doing: "做完了", target: "", since: null }, null);
    // A line where the day turns. A row with no time goes with the one before; what is part of a Turn's work (a step, its stop) begins no day.
    // Above the first row only when all that is above has been read, so that reading older ones in moves no line and renames none.
    const lined: Row[] = [];
    // `until`: the moment the day after `day` begins. A date in a zone is slow to work out, so it is done once a day, not once a row.
    let day: string | null = null, until = -Infinity;
    rows.forEach((row, index) => {
      const time = times[index];
      let drawn = row;
      if (zone && typeof time === "number" && Number.isFinite(time) && time >= until && row.kind !== "step" && row.kind !== "failure") {
        const here = dayOf(time, zone);
        if (day === null ? !more : here > day) {
          const before = lined.at(-1);
          // Where a change of session stands next to it, one line says both.
          if (row.kind === "handover") drawn = { ...row, day: here };
          else if (before?.kind === "handover") lined[lined.length - 1] = { ...before, day: here };
          else lined.push({ kind: "day", id: `day:${here}`, date: here });
        }
        if (day === null || here > day) {
          day = here;
          // A day and a half after its first moment is inside the next one, however the clocks change.
          until = midnightOf(midnightOf(time, zone).getTime() + 36 * 3_600_000, zone).getTime();
        }
      }
      lined.push(drawn);
    });
    const next = new Map<string, Row>();
    const result = lined.map(row => {
      const old = before.get(row.id), kept = old && same(old, row) ? old : row;
      next.set(row.id, kept);
      return kept;
    });
    before = next;
    return result;
  };
}

/** What the head of a chat says its last Turn broke on. Null: it did not break, or none is read. */
export function brokeOn(segments: readonly ChatSegment[]): string | null {
  const segment = segments.at(-1), id = segment?.entries.findLast(entry => entry.turnId)?.turnId;
  const turn = segment?.turns.find(each => each.id === id);
  return turn && (turn.failure || turn.state === "failed") ? stoppedWords(turn).title : null;
}

const turnOf = (row: Row): string | null => row.kind === "input" || row.kind === "answer" || row.kind === "record" ? row.entry.turnId
  : row.kind === "step" ? row.step.turnId : row.kind === "group" ? row.steps[0]!.turnId : row.kind === "failure" ? row.turn.id : null;

/** What the chat had when words just sent were first seen: the Turns, and whether one of them was running. */
export interface SentAt { turns: ReadonlySet<string>; idle: boolean }

/** That card stands after what was done, and before the words that wait for the Session to be let go. */
export function withHeld(rows: readonly Row[]): Row[] {
  const waits = (row: Row) => row.kind === "day" || row.kind === "input" && row.entry.state === "pending";
  let at = rows.length;
  while (at > 0 && waits(rows[at - 1]!)) at -= 1;
  return [...rows.slice(0, at), { kind: "held", id: "held" }, ...rows.slice(at)];
}

/**
 * Words sent to an agent with nothing running begin a Turn, and its steps are read before the words are. They stand above it from the start,
 * where the record will have them, so nothing moves when it arrives. Not above a Turn known to be somebody else's: one with words of its own,
 * one whose origin names something else, or one that began before these were sent. Then they stay at the end.
 */
export function placeSending(rows: readonly Row[], turns: ReadonlyMap<string, WorkspaceTurn>, sending: ReadonlyArray<{ message: OutgoingMessage; at: SentAt }>): { rows: Row[]; left: OutgoingMessage[] } {
  const placed = [...rows], left: OutgoingMessage[] = [];
  const spoken = new Set(rows.flatMap(row => row.kind === "input" && row.entry.turnId ? [row.entry.turnId] : []));
  for (const { message, at } of sending) {
    const theirs = (id: string): boolean => {
      const turn = turns.get(id), origin = turn?.origin;
      // A second of slack: some runtimes say when a Turn began to the second only.
      return spoken.has(id) || !!origin && !(origin.kind === "message" && origin.id === message.messageId)
        || !!turn?.startedAt && Date.parse(turn.startedAt) < Date.parse(message.createdAt) - 1000;
    };
    const fresh = [...turns.keys()].filter(id => !at.turns.has(id));
    const place = placed.findIndex(row => {
      const turn = turnOf(row);
      return turn ? !at.turns.has(turn) && !theirs(turn) : row.kind === "working" && at.idle && !fresh.some(theirs);
    });
    if (place < 0) left.push(message);
    else placed.splice(place, 0, { kind: "sending", id: `sending:${message.operationId}`, message });
  }
  return { rows: placed, left };
}
