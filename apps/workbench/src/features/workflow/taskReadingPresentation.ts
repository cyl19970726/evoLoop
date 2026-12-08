// The words of a task page's reading column (the canvas drawing of 任务, its <main>): the steps of 谁交给谁 and where the task stands on them,
// the acceptance conditions one per line, the last verdict as a sentence, and short times. Pure, so the page and the tests read the same rules.
import type { LeaderWorkPhase } from "@evoloop/contracts/work-index";
import type { ConsumerObservation, TaskState } from "@evoloop/contracts";

export const relaySteps = ["提出", "安排", "执行", "验收", "关闭后"] as const;
export type RelayStep = typeof relaySteps[number];
export type RelayMark = "done" | "now" | "todo" | "unread" | "cancelled";

/** Which step the task is at: from the reader state when there is one (an acceptance, a follow-up), else from the reconciled phase. */
export function relayCurrent(input: { state: TaskState; phase: LeaderWorkPhase | null; reader: "followed" | "acceptance" | "other" | null }): RelayStep | null {
  const { state, phase, reader } = input;
  if (reader === "followed") return "关闭后";
  if (state === "done" || state === "cancelled") return null;
  if (reader === "acceptance") return "验收";
  switch (phase) {
    case "unassigned": case "awaiting_assignment": return "安排";
    case "ready": case "running": case "awaiting_delivery": case "rework": case "blocked": case "awaiting_prerequisite": return "执行";
    case "awaiting_acceptance": case "awaiting_close": case "awaiting_release": return "验收";
    default: return null;
  }
}

/**
 * Each step's mark: done before the current one, here at it, not yet after it. A closed task has done all four; a cancelled one was proposed and
 * then stopped, so every later step is 已取消 (its state is known, not unread); an unread phase marks only 提出.
 */
export function relayMarks(current: RelayStep | null, state: TaskState): RelayMark[] {
  if (current) {
    const at = relaySteps.indexOf(current);
    return relaySteps.map((_, index) => index < at ? "done" : index === at ? "now" : "todo");
  }
  if (state === "done") return ["done", "done", "done", "done", "todo"];
  if (state === "cancelled") return relaySteps.map((_, index) => index === 0 ? "done" : "cancelled");
  return relaySteps.map((_, index) => index === 0 ? "done" : "unread");
}

export const relayMarkWords: Readonly<Record<RelayMark, string>> = { done: "已完成", now: "现在在这", todo: "还没到", unread: "进度未读到", cancelled: "已取消" };

/** What the current step asks for, in the words of the phase. */
export function relayNowWhat(step: RelayStep, phase: LeaderWorkPhase | null): string {
  if (step === "安排") return phase === "awaiting_assignment" ? "等确认接手" : "安排人接手";
  if (step === "执行") return ({ rework: "返工并重新交付", running: "正在做", awaiting_delivery: "交出成果", ready: "开始做", blocked: "处理阻碍",
    awaiting_prerequisite: "等前置任务做完" } as Partial<Record<LeaderWorkPhase, string>>)[phase ?? "unknown"] ?? "做完并交付";
  if (step === "验收") return phase === "awaiting_close" ? "已验收，等关闭任务" : phase === "awaiting_release" ? "已验收，等发布" : "验收这一轮交付";
  if (step === "关闭后") return "跟进后续任务";
  return "登记任务";
}

/** How many times a delivery came back: each use that was not 采用. */
export function returnCount(observations: readonly Pick<ConsumerObservation, "result">[]): number {
  return observations.filter(item => item.result !== "used").length;
}

const listItem = /^(?:\d{1,9}[.)]|[-*+])\s+(\S.*)$/;

/**
 * The acceptance conditions one per line (each still Markdown, so its links and code read as written), numbered by the page: the top-level items of a plain list (an indented line joins its item), or the
 * statements of plain prose. Null when the text is structured otherwise (headings, tables, code): the page then shows it as written.
 */
export function conditionItems(text: string): string[] | null {
  const source = text.trim();
  if (!source) return [];
  const lines = source.split(/\r?\n/);
  if (listItem.test(lines[0]!.trim()) && !/^\s/.test(lines[0]!)) {
    const items: string[] = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      const match = /^\S/.test(line) ? listItem.exec(line.trim()) : null;
      if (match) { items.push(match[1]!.trim()); continue; }
      if (items.length && /^\s{2,}\S/.test(line) && !/^\s*(?:```|~~~)/.test(line)) { items[items.length - 1] += " " + line.trim().replace(/^(?:\d{1,9}[.)]|[-*+])\s+/, ""); continue; }
      return null;
    }
    return items;
  }
  // Prose around a list (a preamble, then items) is a contract of its own shape: shown as written, never split and counted.
  if (/^(?:\s*[#>|]|`{3}|~{3})/m.test(source) || /^\s*(?:\d{1,9}[.)]|[-*+])\s+\S/m.test(source)) return null;
  return source.split(/(?<=[。！？])|\n+/u).map(line => line.trim()).filter(Boolean);
}

/** The first sentence of a record's text (a reason, an evidence line); a leading “打回原因：…” line is the heading of the reason, not the reason. */
export function firstSentence(text?: string | null): string {
  return text?.replace(/^打回原因[:：][^\n]+\n/, "").trim().split(/(?<=[。！？])|(?<=[.!?])\s+|\r?\n/u, 1)[0]?.replace(/[。.]$/u, "") ?? "";
}

/** The part of a goal that names it: its text up to the first colon, semicolon or full stop. The whole goal stays one link away. */
export function goalName(outcome: string): string {
  const text = outcome.trim().replace(/\s+/g, " ");
  return text.split(/[：:；;。\n]/u, 1)[0]!.trim() || text;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** A recent time the way the page says it: 今天 04:04, 昨天 23:10, 12-06 09:30, or with the year when it is another year. */
export function shortTime(iso: string | null | undefined, now = new Date()): string {
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime())) return "时间未记录";
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000;
  const ago = day(now) - day(at);
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const date = `${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `${ago === 0 ? "今天" : ago === 1 ? "昨天" : at.getFullYear() === now.getFullYear() ? date : `${at.getFullYear()}-${date}`} ${clock}`;
}

/** 完成边界 said as a sentence (acceptanceConventionPresentation.completionBoundaryFact gives the fact); nothing for a task that closes on delivery. */
export function boundarySentence(fact: { value: string; tone: "ok" | "wait" | "unknown" | "plain" } | null): string | null {
  if (!fact || fact.tone === "plain") return null;
  const rest = fact.value.replace(/^(?:已满足|未满足|读不到)[:：]/u, "");
  if (fact.tone === "ok") return `${rest}，可以关闭。`;
  if (fact.tone === "wait") return `${rest}，合并后才能关闭。`;
  return fact.value.startsWith("读不到") ? `${rest}读不到，读不到时不能关闭。` : `${fact.value}；现在是否满足还没读回。`;
}
