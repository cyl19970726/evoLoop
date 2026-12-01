// The agent page's header and right column in figures (docs/frontend/pages/sessions.md 页头、右栏): where the current Task
// stands on 承接 → 进行 → 交付 → 验收, what kind of thing each delivery is, and a trial as a span of time (today's use as
// figures is in usagePresentation.ts). Pure, so the page and its tests
// agree; every figure comes from a reading, and a reading that is missing is null here, never 0.
import type { SessionResult } from "@evoloop/contracts/session-observation";
import type { LeaderWorkPhase } from "@evoloop/contracts/work-index";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { IconName, Tone } from "@evoloop/ui";
import type { DeliveryTarget } from "../../shared/deliveryPresentation";
import { calendarDaysBetween } from "../../shared/duties";
import type { SessionClass } from "./sessionDirectoryPresentation";

/** The caption under the agent's name. */
export const layerCaption: Record<SessionClass, string> = { business: "业务层的智能体", system: "系统层的智能体", unclassified: "待归类的智能体" };
/** The layer chip in the identity block. */
export const layerChip: Record<SessionClass, string> = { business: "业务层", system: "系统层", unclassified: "待归类" };

/** A Task's four steps (docs/frontend/visual-language-design.md 进度). */
export const taskSteps = [{ label: "承接" }, { label: "进行" }, { label: "交付" }, { label: "验收" }] as const;

/**
 * Where a Task stands on the four steps, from its reconciliation phase. `at` gives the step in progress (4: all done);
 * `unread` is a phase not read yet or 结果未知 (the bar is drawn with no step lit and says so); `none` is a cancelled Task,
 * which has no place on the bar.
 */
export type TaskStep = { kind: "at"; current: number } | { kind: "unread" } | { kind: "none" };
const stepOfPhase: Partial<Record<LeaderWorkPhase, number>> = {
  unassigned: 0, awaiting_assignment: 0,
  ready: 1, running: 1, rework: 1, blocked: 1,
  awaiting_delivery: 2,
  awaiting_acceptance: 3,
  // The consumer has signed `used`: acceptance is over, what is left (close, release, a prerequisite) is past the four steps.
  awaiting_close: 4, awaiting_release: 4, awaiting_prerequisite: 4, closed: 4,
};
export function taskStepOf(phase: LeaderWorkPhase | null | undefined): TaskStep {
  if (phase === "cancelled") return { kind: "none" };
  const current = phase ? stepOfPhase[phase] : undefined;
  return current === undefined ? { kind: "unread" } : { kind: "at", current };
}

/** What kind of thing a delivery is, for its icon tile: the reference says it, nothing is guessed from the title. */
export interface ResultKind { label: string; icon: IconName; tone: Tone }
export function resultKind(artifactRef: string, target: Pick<DeliveryTarget, "kind">): ResultKind {
  const ref = artifactRef.trim();
  if (/\/(?:pull|pulls|merge_requests)\/\d+/i.test(ref) || /^(?:pr|mr):/i.test(ref)) return { label: "合并请求", icon: "merge", tone: "violet" };
  if (/^(?:git|commit):/i.test(ref)) return { label: "代码修订", icon: "merge", tone: "violet" };
  if (target.kind === "document" || target.kind === "knowledge" || /\.(?:md|markdown|txt|pdf|docx?)(?:[?#]|$)/i.test(ref)) return { label: "文档", icon: "document", tone: "blue" };
  if (/\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/i.test(ref)) return { label: "图片", icon: "image", tone: "teal" };
  return { label: "其他成果", icon: "box", tone: "sky" };
}

/** The use state at the end of a delivery's row: what the consumer last recorded, or that nothing was recorded. */
export function resultUse(result: Pick<SessionResult, "latestUse">): { text: string; failed: boolean } {
  if (!result.latestUse) return { text: "没有使用记录", failed: false };
  const text = ({ used: "已使用", failed: "使用失败", notUsed: "未使用" } as Record<string, string>)[result.latestUse.result];
  return text ? { text, failed: result.latestUse.result === "failed" } : { text: "使用待核对", failed: false };
}

/** The latest deliveries first (the order latestSessionResult picks the latest by). */
export function recentResults(results: readonly SessionResult[], count = 3): SessionResult[] {
  return [...results].sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || b.deliveryId.localeCompare(a.deliveryId)).slice(0, count);
}

/**
 * Before the review date, how far a trial has come from its start towards that date, 0–100; null when the start is not
 * recorded or the review date is not ahead of it. (After the review date `trialSpan` in shared/duties.ts places it.)
 */
export function trialElapsed(role: Pick<RoleRecord, "trialStartedAtUtc" | "reviewAtUtc">, now: number): number | null {
  const start = role.trialStartedAtUtc ? Date.parse(role.trialStartedAtUtc) : Number.NaN;
  const review = Date.parse(role.reviewAtUtc);
  if (!Number.isFinite(start) || !Number.isFinite(review) || review <= start) return null;
  return Math.max(0, Math.min(100, ((now - start) / (review - start)) * 100));
}

/** The words beside a trial's bar: how far the review date is, in calendar days. */
export function trialLine(role: Pick<RoleRecord, "reviewAtUtc">, now: number): { text: string; overdue: boolean } | null {
  const review = Date.parse(role.reviewAtUtc);
  if (!Number.isFinite(review)) return null;
  const days = calendarDaysBetween(review, now);
  if (days > 0) return { text: `回看日已过 ${days} 天`, overdue: true };
  if (days === 0) return { text: "今天是回看日", overdue: false };
  return { text: `还有 ${-days} 天到回看日`, overdue: false };
}
