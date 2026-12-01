// A Task's four steps, 承接 → 进行 → 交付 → 验收 (docs/frontend/visual-language-design.md 进度), and where a Task stands on
// them from its reconciliation phase. Shared: the agent's page draws the step of its current Task, the Task's own page
// draws the bar under its title, and both must place the same phase on the same step.
import type { LeaderWorkPhase } from "@evoloop/contracts/work-index";

/** A Task's four steps. */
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
