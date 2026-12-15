// The agent page's own words (owner-approved drawing of 2026-12-15, reports/agent-detail-1215): when the work in hand counts as stuck and
// whom it waits on, what comes after the current step, the label of a finished delivery, and the coloured strip that stands for a round's
// steps. Pure, so the page and tests read the same sentences.
import type { SessionResult } from "@evoloop/contracts/session-observation";
import type { StatusTone } from "@evoloop/ui";

/** Work in hand that has not moved for this long, while the agent is not working on it, reads as 卡住. */
export const stuckAfterMs = 2 * 60 * 60 * 1000;

export interface Waiting { kind: string; id?: string | null }

/** Whom the stage waits on, in owner words: never "等待 智能体". `self` is this agent's own session id. */
export function waitWho(waiting: Waiting | null | undefined, self: string | null, nameOf: (actorId: string) => string | null): string {
  if (!waiting) return "没读到在等谁";
  switch (waiting.kind) {
    case "session": return waiting.id && self && waiting.id === self ? "它自己（还没交出）" : "另一个智能体";
    case "leader": return "统筹";
    case "consumer": return "验收的人";
    case "publisher": return "发布维护者";
    case "role": return "负责这项任务的职责";
    case "task": return "前置任务先完成";
    case "user": return (waiting.id && nameOf(waiting.id)) || "指定的人";
    default: return "没读到在等谁";
  }
}

const long = (ms: number | null | undefined) => typeof ms === "number" && Number.isFinite(ms) && ms >= stuckAfterMs;

/**
 * Stuck: a Task in hand, the agent not working or replying, the stage unchanged past the threshold, and nothing else from the agent past the
 * threshold either — no activity, no delivery since the stage began. A standing task keeps its stage for days while its seat delivers every
 * day; such a seat is not stuck. When a reading is missing it is not stuck either: 卡住 is said only when every reading agrees.
 */
export function isStuck({ hasTask, working, elapsedMs, sinceActivityMs, deliveredSinceStage }: {
  hasTask: boolean; working: boolean; elapsedMs: number | null | undefined; sinceActivityMs: number | null | undefined; deliveredSinceStage: boolean;
}): boolean {
  return hasTask && !working && !deliveredSinceStage && long(elapsedMs) && long(sinceActivityMs);
}

/**
 * The agent's last sign of life, never older than the start of what it is doing: an activity before the stage began is the stage's start.
 * A running round is not itself a sign: a long command can sit silent, so the time since its last event is told as it is.
 */
export function sinceActivity(sinceProgressMs: number | null, elapsedMs: number | null): number | null {
  if (sinceProgressMs === null) return null;
  return elapsedMs !== null ? Math.min(sinceProgressMs, elapsedMs) : sinceProgressMs;
}

/** What follows the step the Task is at (承接 → 进行 → 交付 → 验收), in the process's own terms. */
export function afterStep(step: number | null): string {
  if (step === null) return "步骤没读到";
  return ["开工后进入「进行」", "做完交付，转去验收", "等验收", "验收结论回到统筹"][step] ?? "这件已走完";
}

/** A finished delivery's label in the 最近做完 card: what became of it, not the technical words. */
export function doneTag(result: Pick<SessionResult, "technicalResult" | "latestUse">): { label: string; tone: StatusTone } {
  if (result.technicalResult && result.technicalResult !== "passed") return { label: "没通过", tone: "blocked" };
  const use = result.latestUse?.result;
  if (use === "used") return { label: "已用上", tone: "done" };
  if (use === "failed") return { label: "被打回", tone: "blocked" };
  if (use === "notUsed") return { label: "没用上", tone: "history" };
  return { label: "等验收", tone: "waiting" };
}

export type StripMark = "done" | "failed" | "running" | "other";
/** One mark per step, at most `limit` (the latest), for the one-line fold and the 现在 card. */
export function stepStrip(states: readonly StripMark[], limit = 12): StripMark[] {
  return states.length > limit ? states.slice(-limit) : [...states];
}

/** "做了 27 步 · 1 步失败已重试" / "做了 4 步 · 1 步失败" / "正在做第 6 步": the fold line of a round's steps. */
export function stepsLine({ total, failed, retried, running }: { total: number; failed: number; retried: boolean; running: boolean }): string {
  const head = running ? `正在做第 ${total} 步` : `做了 ${total} 步`;
  if (!failed) return head;
  return `${head} · ${failed} 步失败${retried ? "已重试" : ""}`;
}

/** What the conversation tells the page about its latest round, for the 现在 card (SessionTimeline reports it). */
export interface RoundStats { total: number; failed: number; retried: boolean; running: boolean; marks: StripMark[]; startedAt: string | null }
/** What the composer tells the page about the ways to reach the agent now, for 你能对它做什么 (SessionComposer reports it). */
export interface ComposerSummary { send: { ok: boolean; text: string }; steer: { ok: boolean; text: string }; stop: { ok: boolean; text: string } }
