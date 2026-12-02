import type { LegacyTaskDecision, Task } from "@evoloop/contracts";
import type { LeaderWorkPhase } from "@evoloop/contracts/work-index";
import type { IconName, StatusTone } from "@evoloop/ui";

const legacyStates: Record<LegacyTaskDecision["state"], string> = {
  proposed: "待判断", ready: "可做", active: "进行中", review: "待验收", blocked: "受阻", deferred: "暂缓",
};
const legacyJudgements: Record<NonNullable<LegacyTaskDecision["decision"]>, string> = {
  approve: "通过", needsEvidence: "需补证据", defer: "暂缓", reject: "拒绝",
};

export function legacyDecisionLabel(value: LegacyTaskDecision): string {
  return `此前${legacyStates[value.state]}${value.decision ? ` · 旧判断：${legacyJudgements[value.decision]}` : " · 旧判断未记录"}`;
}

/** A list hint, never an authorization or a substitute for the Task history. */
export function taskNextStep(state: Task["state"], legacyDecision?: LegacyTaskDecision | null): string {
  if (legacyDecision) return "先核对旧判断与理由，再确认当前范围和固定依据";
  switch (state) {
    case "todo": return "核对任务范围与固定依据后决定是否开始";
    case "in_progress": return "核对当前交付、使用记录和验收条件";
    case "done": return "查看交付、使用和验收记录";
    case "cancelled": return "查看取消理由；如需继续，先核对再重新打开";
  }
}

/**
 * The glyph at the start of a rail row (the design drawing's `.st`): the shape says the state as well as the colour does. The state word is its name
 * (`rowStatus` label), so nothing rests on colour or on a picture alone. Phases that share a colour still differ in shape: waiting for an acceptance is a
 * shield, for a delivery a box, back for rework a cycle, ready to close a tick, held by nobody a person, blocked the warning triangle. The icons are the ones
 * 统筹安排 uses for the same phases (features/sessions/teamNowPresentation.ts), so a phase looks the same in both lists.
 */
const phaseGlyph: Partial<Record<LeaderWorkPhase, IconName>> = {
  awaiting_acceptance: "shield-check", awaiting_delivery: "box", rework: "cycle", awaiting_close: "check", awaiting_prerequisite: "clock", awaiting_release: "clock",
  unassigned: "person", awaiting_assignment: "circle", blocked: "warning", unknown: "help",
};
const toneGlyph: Record<StatusTone, { icon: IconName; className: string }> = {
  progress: { icon: "progress", className: "text-running" },
  waiting: { icon: "clock", className: "text-warning" },
  blocked: { icon: "warning", className: "text-destructive" },
  done: { icon: "check", className: "text-done" },
  history: { icon: "circle", className: "text-muted-foreground opacity-60" },
  unknown: { icon: "help", className: "text-muted-foreground" },
  idle: { icon: "circle", className: "text-muted-foreground" },
};
/** The teal of 等你验收: the shield at a row's start and the chip on its second line. */
const acceptanceInk = "text-[var(--role-teal)]";
export function rowGlyph(tone: StatusTone, phase?: LeaderWorkPhase | null): { icon: IconName; className: string } {
  const look = toneGlyph[tone];
  // A finished or running row keeps its tone's shape; only the open, waiting kinds are told apart by phase.
  const byPhase = tone !== "done" && tone !== "history" && tone !== "progress" && phase;
  const icon = byPhase ? phaseGlyph[phase] ?? look.icon : look.icon;
  // Waiting for an acceptance is the drawing's teal shield, the colour of 等你验收 everywhere (今天's to-do, 统筹安排's 正在做), not the amber of waiting.
  return { icon, className: byPhase && phase === "awaiting_acceptance" ? acceptanceInk : look.className };
}
