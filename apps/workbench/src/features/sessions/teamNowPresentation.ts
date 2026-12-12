// What 统筹安排's two cards, its 业务层 table and the 团队现在 card on 今天 say, kept apart from rendering so each rule can be checked without a browser.
// Every number here is a reading: agents are counted by the one judgement the directory row makes (agentStatus), usage is the ledger's input tokens for the
// project's own "today", and a part that was not read is `null` (drawn dashed and said in words), never 0 and never 空闲.
import type { UsageOverview } from "@evoloop/contracts";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { IconName, StackedSegment, Tone } from "@evoloop/ui";
import { leaderPhaseLabel } from "../../shared/leaderWorkLoad";
import type { ArrangementRow } from "./arrangementModel";
import { queuePhaseText } from "./arrangementPresentation";
import { presenceGroupOf, type PresenceGroup } from "./agentLook";
import type { AgentStatusKind } from "./sessionStatusPresentation";
import { projectBudgetGauge, projectToday, tokenFullText } from "./usagePresentation";

export interface PresenceCounts { running: number; waiting: number; idle: number; other: number; total: number }

/** How many agents are in each of the three states the cards draw; `other` holds the rest (暂停, 不可用, 未读到 …), which is named and never drawn as free. */
export function presenceCounts(kinds: readonly AgentStatusKind[]): PresenceCounts {
  const counts: PresenceCounts = { running: 0, waiting: 0, idle: 0, other: 0, total: kinds.length };
  for (const kind of kinds) counts[presenceGroupOf(kind)] += 1;
  return counts;
}

const groupLabel: Record<PresenceGroup, string> = { running: "运行中", waiting: "等你", idle: "空闲", other: "待核对" };
const groupTone: Record<PresenceGroup, Tone> = { running: "running", waiting: "waiting", idle: "idle", other: "blocked" };

/** The stretches of 现在的状态: 运行中, 等你, 空闲, and 待核对 only when some agent is in none of the three. */
export function presenceSegments(counts: PresenceCounts): StackedSegment[] {
  const groups: PresenceGroup[] = counts.other ? ["running", "waiting", "idle", "other"] : ["running", "waiting", "idle"];
  return groups.map(group => ({ value: counts[group], tone: groupTone[group], label: groupLabel[group] }));
}

/** The same counts as one short sentence, for the 团队现在 card and for screen readers: 4 个在运行，1 个等你，4 个空闲. */
export function presenceSentence(counts: PresenceCounts): string {
  if (!counts.total) return "还没有智能体";
  const parts = [`${counts.running} 个在运行`, ...(counts.waiting ? [`${counts.waiting} 个等你`] : []), `${counts.idle} 个空闲`, ...(counts.other ? [`${counts.other} 个待核对`] : [])];
  return parts.join("，");
}

/** What the 团队现在 card read of the agent directory. */
export type TeamNowRead = { state: "loading" } | { state: "failed"; error: string }
  | { state: "ready"; counts: PresenceCounts; /** Names of the agents that wait for the reader. */ waiting: readonly string[]; /** The directory was not read to its end. */ more: boolean; /** A reread failed: this is the earlier answer. */ stale: boolean };

/**
 * The card's one sentence. Someone waiting for the reader comes first; else the counts. A directory that was not read to its end says so, and an earlier
 * answer kept after a failed reread says it is the earlier one (`staleLabel`): the card never passes old or partial numbers off as now.
 */
export function teamNowLine(read: TeamNowRead, staleLabel: string): string {
  if (read.state === "loading") return "正在读取智能体…";
  if (read.state === "failed") return `智能体目录这次没有读到（${read.error}）。`;
  const line = !read.counts.total ? "项目里还没有智能体。"
    : read.waiting.length ? `${read.waiting[0]}${read.waiting.length > 1 ? ` 等 ${read.waiting.length} 个` : ""}在等你回一个问题。`
      : `${presenceSentence(read.counts)}${read.more ? "（只数了已读到的）" : ""}。`;
  return read.stale ? `${line}${staleLabel}。` : line;
}

/** The chip at the card's corner: how many run, as a floor (至少) while the directory is not read to its end. */
export function teamNowChip(counts: PresenceCounts, more: boolean): string {
  return counts.running ? `${more ? "至少 " : ""}${counts.running} 个在运行` : more ? "已读到的都没在运行" : "没有在运行的";
}

/** A token count in 万 without the unit, as the figures of the cards and the table write it: 86, 8.6, 0.4, 0. */
export function wanFigure(tokens: number): string {
  const wan = tokens / 10_000;
  if (wan >= 100) return String(Math.round(wan));
  return String(Number(wan.toFixed(wan >= 10 ? 0 : 1)));
}

/** The owned Session id a directory key stands for (`owned:{uuid}`), or null for an external agent: only owned Sessions have a usage ledger. */
export const ownedIdOf = (key: string): string | null => key.startsWith("owned:") ? key.slice("owned:".length) : null;

/**
 * Each agent's input tokens for the project's "today". Null: the agent has no ledger row for today (or none at all), which is no record and not a 0.
 * The map holds every Session the usage read lists, so an agent that is absent from it reads as null too.
 */
export function usageTodayBySession(usage: UsageOverview | null | undefined): Map<string, number | null> {
  const result = new Map<string, number | null>();
  if (!usage) return result;
  const today = projectToday(usage.observedAt, usage.timeZone);
  for (const session of usage.sessions) {
    const recorded = session.recorded && !!today && session.days.some(day => day.day === today) && session.today.day === today;
    result.set(session.sessionId, recorded ? session.today.inputTokens : null);
  }
  return result;
}

export interface UsageCard {
  /** The big figure, in 万; null when today has no ledger row for the project. */
  figure: string | null;
  /** What follows the figure: 万 token，用了 39%. */
  after: string;
  /** The line at the right of the heading: 上限 800 万, 未设上限 … */
  limit: string;
  /** The exact numbers, for a tooltip. */
  exact: string | null;
  /** What the full width of the bar stands for, in tokens: the daily limit when it is in input tokens, else today's total. */
  total: number | null;
  /** Today's input tokens for the whole project, or null without a ledger row. The agents listed may account for less than this. */
  used: number | null;
  state: "ok" | "warning" | "exhausted" | "plain";
}

/** 今天的用量 for the project: today's input tokens, and how much of the daily limit that is when the limit is in input tokens. */
export function usageCard(usage: UsageOverview): UsageCard {
  const today = projectToday(usage.observedAt, usage.timeZone);
  const day = today ? usage.daily.find(item => item.day === today) ?? null : null;
  const gauge = projectBudgetGauge(usage.budget, today ? !!day : null);
  const { budget } = usage;
  const tokenLimit = budget.configured && budget.limitKind === "input_tokens" && budget.limit !== null && budget.limit > 0 ? budget.limit : null;
  const limit = !budget.configured ? "未设每日上限" : tokenLimit !== null ? `上限 ${wanFigure(tokenLimit)} 万`
    : budget.limitKind === "cost_usd" && budget.limit !== null ? `费用上限 $${budget.limit.toFixed(2)}` : "上限没有读到";
  if (!day) return { figure: null, after: "今天没有用量记录，不按 0 计", limit, exact: null, total: tokenLimit, used: null, state: "plain" };
  const percent = tokenLimit !== null ? Math.round((day.inputTokens / tokenLimit) * 100) : null;
  const state = budget.state === "exhausted" ? "exhausted" : budget.state === "warning" ? "warning" : budget.configured ? "ok" : "plain";
  const after = `万 token 输入${percent !== null ? `，用了 ${percent}%` : budget.limitKind === "cost_usd" && gauge.ratio !== null ? `，费用用了 ${Math.round(gauge.ratio * 100)}%` : ""}`
    + (state === "exhausted" ? "，已达上限" : state === "warning" ? "，接近上限" : "");
  return { figure: wanFigure(day.inputTokens), after, limit, exact: tokenFullText(day.inputTokens), total: tokenLimit ?? day.inputTokens, used: day.inputTokens, state };
}

export interface UsageShare { key: string; name: string; tone: Tone; tokens: number }

/**
 * The stretches of the usage bar: one per agent that used something today, largest first, each in its duty's colour. What the project used beyond the
 * agents listed (an agent of the history fold, one beyond the pages read) is one grey stretch at the end, so the bar is as long as the figure says.
 */
export function usageSegments(shares: readonly UsageShare[], used: number | null = null): StackedSegment[] {
  const parts: StackedSegment[] = [...shares].filter(share => share.tokens > 0).sort((a, b) => b.tokens - a.tokens)
    .map(share => ({ value: share.tokens, tone: share.tone, label: share.name }));
  const rest = used === null ? 0 : used - shares.reduce((sum, share) => sum + Math.max(0, share.tokens), 0);
  return rest > 0 ? [...parts, { value: rest, tone: "idle", label: "未列出的智能体" }] : parts;
}

/** The largest reading among the agents, so the table's bars are drawn against it; 0 when nobody has a reading. */
export function largestUsage(values: Iterable<number | null>): number {
  let most = 0;
  for (const value of values) if (value !== null && value > most) most = value;
  return most;
}

export interface DoingLine {
  icon: IconName;
  tone: Tone;
  /** What the icon means, read out before the text: 进行中, 待验收 … */
  phase: string;
  /** The task's title, or the sentence when there is no task (在回复消息, 在等你回一个问题). */
  text: string;
  taskId: string | null;
  /** How many more are listed in the row's detail: 另有 2 项. */
  more: number;
}

// One colour per phase, the same on the task list (inventory F-15). The drawings (TeamE, WorkE) draw three: 进行中 in the running blue, 等你验收 in
// teal, and a row that is not moving (WorkE's 待办) in the idle grey. The rest follow docs/frontend/foundations.md (状态的视觉表达): amber is for what
// waits on the reader (等你), red for 受阻 and 待返工. 待交付, 待接手, 未分派, 等前置, 等发布, 等关闭 wait on an agent, the Leader or another task,
// not on the reader, so they take the idle grey with 可开始; 未识别 too (a glyph is a graphic: the graphic grey, its question mark tells it apart).
// Phases that share a colour differ in shape.
const phaseIcon: Partial<Record<LeaderWorkTask["phase"], { icon: IconName; tone: Tone }>> = {
  running: { icon: "progress", tone: "running" },
  awaiting_acceptance: { icon: "shield-check", tone: "teal" },
  awaiting_delivery: { icon: "box", tone: "idle" },
  rework: { icon: "cycle", tone: "blocked" },
  blocked: { icon: "warning", tone: "blocked" },
  awaiting_prerequisite: { icon: "clock", tone: "idle" },
  awaiting_release: { icon: "clock", tone: "idle" },
  awaiting_close: { icon: "check", tone: "idle" },
  awaiting_assignment: { icon: "circle", tone: "idle" },
  // Held by nobody: the person, as the task list draws it (taskListPresentation's rowGlyph), so a phase has one shape on both pages (inventory B24;
  // TeamE draws neither).
  unassigned: { icon: "person", tone: "idle" },
  ready: { icon: "circle", tone: "idle" },
  unknown: { icon: "help", tone: "idle" },
};

/**
 * The one line of 正在做 in a row of the 业务层 table: the task in progress first; none in progress, the agent's own state when it is answering or
 * waiting for the reader; then the first task it holds, with that task's phase. Null when the row has nothing: the cell then says so (or that tasks
 * were not read). `tasksRead` false keeps the line to what the directory itself knows.
 */
/**
 * `unusable`: the agent's 不可用 label with its first reason (unusableLabel), when the coordinator judged it unable to start a Run; with no Task in
 * progress the line says that, so the reason is in sight on every screen and not only in the state chip's hint.
 */
export function doingLine(row: Pick<ArrangementRow, "running" | "assigned" | "queued">, kind: AgentStatusKind, tasksRead: boolean, unusable: string | null = null): DoingLine | null {
  const held = row.running.length + row.assigned.length + row.queued.length;
  const first = tasksRead ? row.running[0] ?? null : null;
  if (first) return { icon: "progress", tone: "running", phase: row.running.length > 1 ? `同时做 ${row.running.length} 项` : "进行中", text: first.title, taskId: first.taskId, more: held - 1 };
  if (unusable) return { icon: "warning", tone: "blocked", phase: "不可用", text: unusable, taskId: null, more: tasksRead ? held : 0 };
  if (kind === "waiting") return { icon: "message", tone: "waiting", phase: "等你回复", text: "在等你回一个问题", taskId: null, more: tasksRead ? held : 0 };
  if (kind === "replying") return { icon: "message", tone: "running", phase: "进行中", text: "在回复消息", taskId: null, more: tasksRead ? held : 0 };
  const next = tasksRead ? row.assigned[0] ?? null : null;
  if (next) {
    const look = phaseIcon[next.phase] ?? { icon: "circle" as IconName, tone: "idle" as Tone };
    return { ...look, phase: leaderPhaseLabel[next.phase], text: next.title, taskId: next.taskId, more: held - 1 };
  }
  const queued = tasksRead ? row.queued[0] ?? null : null;
  if (queued) return { icon: "clock", tone: "idle", phase: queuePhaseText(queued), text: queued.title, taskId: queued.taskId, more: held - 1 };
  return null;
}

/** The three fixed positions of the system layer (DEC-055): Leader, 复盘 (Evocation) and 需求 (Human Requirement). */
export interface SystemSlots {
  leader: ObservedSession | null;
  /** System-layer agents that are not the Leader, as the directory lists them, under their own duty's name. */
  others: ObservedSession[];
}

export function systemSlots(system: readonly ObservedSession[], isLeader: (session: ObservedSession) => boolean): SystemSlots {
  const leader = system.find(isLeader) ?? null;
  return { leader, others: system.filter(session => session !== leader) };
}

/** What each fixed position is for, in the reader's words; the 复盘 and 需求 positions have no agent of their own in the workbench yet. */
export const slotPurpose = {
  leader: "任务顺序、依赖、承接与验收安排",
  review: "每日简报，分工是否合理",
  requirement: "按需澄清方向，结论回到任务和文档",
} as const;
