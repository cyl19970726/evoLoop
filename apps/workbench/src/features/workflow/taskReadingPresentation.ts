// The words of a task page's reading column (the canvas drawing of 任务, its <main>): the steps of 谁交给谁 and where the task stands on them,
// the acceptance conditions one per line, the last verdict as a sentence, and short times. Pure, so the page and the tests read the same rules.
import type { LeaderWorkPhase } from "@evoloop/contracts/work-index";
import { acceptanceLayout, type ConditionReview, type ConsumerObservation, type TaskState } from "@evoloop/contracts";
import { dayKeyOf, shortWhen } from "../../shared/dayTime";
import { reasonSentence } from "../../shared/readerText";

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

/**
 * The first sentence of a record's text in the task detail's compact brief.
 */
export function firstSentence(text?: string | null): string {
  return reasonSentence(text);
}

/** The part of a goal that names it: its text up to the first colon, semicolon or full stop. The whole goal stays one link away. */
export function goalName(outcome: string): string {
  const text = outcome.trim().replace(/\s+/g, " ");
  return text.split(/[：:；;。\n]/u, 1)[0]!.trim() || text;
}

/** A recent time the way the page says it: 今天 04:04, 昨天 23:10, 12-06 09:30, or with the year when it is another year (shared/dayTime). */
export function shortTime(iso: string | null | undefined, now = new Date()): string {
  return shortWhen(iso, dayKeyOf(now), "时间未记录");
}

/** The body without the acceptance table the service generates between its two markers; the page lists those items on their own. */
export const withoutAcceptanceBlock = (content: string) =>
  content.replace(/^\[\/\/\]: # \(evoloop:acceptance\)$[\s\S]*?^\[\/\/\]: # \(\/evoloop:acceptance\)$/gm, "").trimEnd();

/** The paragraph the text gives as its reason: a “为什么做” paragraph, else the first paragraph that is more than a title line. */
export function whyParagraph(content: string) {
  const paragraphs = withoutAcceptanceBlock(content).trim().split(/\n\s*\n/).map(item => item.replace(/^#{1,6}\s+[^\n]*(?:\n|$)/, "").trim()).filter(Boolean);
  const titleLine = (item: string) => !item.includes("\n") && (/^(?:\*\*|__).+(?:\*\*|__)$/.test(item) || item.length < 40 && !/[。！？]/u.test(item));
  // A paragraph that starts from the person the work is for (使用者…, 你…) says why before one that records a decision or a sample.
  const why = paragraphs.find(item => /^(?:\*\*)?为什么做/.test(item)) ?? paragraphs.find(item => /^(?:使用者|你)/u.test(item))
    ?? paragraphs.find(item => !titleLine(item)) ?? paragraphs[0];
  return why?.replace(/^(?:\*\*)?为什么做[。:：]?\s*(?:\*\*)?\s*/, "") || "正文没有写明缘由";
}

/** 完成边界 said as a sentence (acceptanceConventionPresentation.completionBoundaryFact gives the fact); nothing for a task that closes on delivery. */
export function boundarySentence(fact: { value: string; tone: "ok" | "wait" | "unknown" | "plain"; note?: string; used?: boolean } | null, canClose = false): string | null {
  if (!fact || fact.tone === "plain") return null;
  // Waiting on real use is not waiting on a merge: the service's own sentence says who, when and where.
  if (fact.used && fact.tone === "wait") return fact.note!;
  const rest = fact.value.replace(/^(?:已满足|未满足|读不到)[:：]/u, "");
  if (fact.tone === "ok") return `${rest}${canClose ? "，可以关闭" : ""}。`;
  if (fact.tone === "wait") return `${rest}，合并后才能关闭。`;
  return fact.value.startsWith("读不到") ? `${rest}读不到，读不到时不能关闭。` : `${fact.value}；现在是否满足还没读回。`;
}

type ReviewedCondition = ConditionReview["results"][number];

export const wholeConditionReviewNote = "这一次验收是按整段记的，没有逐条结果";

export function isWholeConditionReview(observation: ConsumerObservation): boolean {
  const review = observation.conditionReview;
  if (!review || review.format || review.results.length !== 1) return false;
  const [recorded] = review.results;
  const { before, after, items } = acceptanceLayout(recorded!.condition);
  // The old parser stored a mixed list as one string. It also stored a whole prose
  // clause as not checked when the overall use was signed ahead of a later step.
  return !!(before || after) || (
    observation.result === "used" && recorded!.result === "notChecked" && items[0] === recorded!.condition
  );
}

export function conditionReviewSummary(results: readonly (ReviewedCondition | undefined)[]): string {
  let passed = 0, failed = 0, notChecked = 0;
  for (const item of results) {
    if (item?.result === "passed") passed++;
    if (item?.result === "failed") failed++;
    if (item?.result === "notChecked") notChecked++;
  }
  const unrecorded = results.length - passed - failed - notChecked;
  const details = [
    passed && `${passed} 条过了`, failed && `${failed} 条没过`, notChecked && `${notChecked} 条没核`,
    unrecorded && `${unrecorded} 条没有这次的结果`,
  ].filter(Boolean);
  return details.length ? `${results.length} 条里 ${details.join("，")}` : "";
}

/** Match recorded results by exact condition text. Indistinguishable duplicates with changed counts stay in history. */
export function matchConditionResults(conditions: readonly string[], recorded: readonly ReviewedCondition[] = []) {
  const byText = new Map<string, { results: ReviewedCondition[]; next: number }>();
  for (const item of recorded) {
    const matches = byText.get(item.condition);
    if (matches) matches.results.push(item);
    else byText.set(item.condition, { results: [item], next: 0 });
  }
  const counts = new Map<string, number>();
  for (const condition of conditions) counts.set(condition, (counts.get(condition) ?? 0) + 1);
  const current = conditions.map(condition => {
    const matches = byText.get(condition);
    return matches && matches.results.length === counts.get(condition) ? matches.results[matches.next++] : undefined;
  });
  const consumed = new Set(current);
  return { current, history: recorded.filter(result => !consumed.has(result)) };
}
