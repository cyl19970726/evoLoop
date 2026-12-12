// Words for 统筹安排. The server's `nextAction` is written for agents working through the CLI and names internal
// records; people see a next step per phase instead (`workNextStep` in shared/workPresentation.ts, shared with
// the overview). Read states decide what the page may conclude: a read that is still running or failed never becomes
// "free", "no conflict" or a count of 0, and a failed reread that keeps the previous answer on screen says so.
import type { ObservedTask, SessionDirectory } from "@evoloop/contracts/session-observation";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { Duties } from "../../shared/duties";
import { leaderPhaseLabel } from "../../shared/leaderWorkLoad";
import { workNextStep } from "../../shared/workPresentation";
import type { FreeCapacity, PersonalArrangement, QueuedWork } from "./arrangementModel";

/** A task's phase on the board. An assignment that would stop the next dispatch (`Arrangement.stale`) is not “待接手”. */
export function boardPhaseText(task: Pick<LeaderWorkTask, "phase">, stale?: "assigned" | "accepted" | null): string {
  return stale ? `${stale === "accepted" ? "接手" : "分派"}是按旧版任务做的 · 要重新指定` : leaderPhaseLabel[task.phase];
}

/** The same personal next step on the board and under 截止临近. The actor is a display name, never a raw ID. */
export function personalPhaseText({ task, state }: PersonalArrangement, name: string): string {
  if (state === "stale") return `任务已改版 · 先退回或撤销与${name}的原交接`;
  const other = !["unassigned", "awaiting_assignment", "ready"].includes(task.phase);
  const prefix = other ? `${leaderPhaseLabel[task.phase]} · ` : "";
  switch (state) {
    case "assigned": return other ? `${prefix}已指定${name}，尚未接手` : `等${name}确认接手`;
    case "accepted": return other ? `${prefix}${name}已接手` : `${name}已接手，待提交证据`;
    case "submitted": return `${prefix}已提交证据，待派单人核对 · ${name}`;
    case "returned": return `${prefix}已退回，待派单人核对原因并重新安排 · ${name}`;
  }
}

/** A line can be waiting for acknowledgement before there is an assignment. Starting is not a running Task. */
export function queuePhaseText(item: QueuedWork): string {
  const phase = item.phase;
  const status = phase === "unknown" ? workNextStep(phase)
    : phase && phase !== "ready" && phase !== "unassigned" ? `任务${leaderPhaseLabel[phase]}` : null;
  const position = item.line === "suspended" ? "队伍已暂停，等恢复后接手"
    : item.line === "starting" ? "已轮到，等确认接手"
    : item.position !== null ? `排队第 ${item.position} 位${item.held ? " · 暂停中" : ""}`
    : item.multiple ? null : "已排队，等按顺序接手";
  return [status, position, item.multiple ? "多个队列，先核对承接安排" : null].filter(Boolean).join(" · ");
}

const directoryRelations: Record<ObservedTask["relation"], string> = {
  accepted: "已接手",
  assigned: "已分派，待确认接手",
  claimed: "已从排队中领取",
  run: "有执行记录关联",
  "role-responsibility": "属于其职责，未确认接手",
};

/** The agent directory's own record of current work: only used while Tasks cannot be read, and labelled as such. */
export function directoryWorkCaption(relation: ObservedTask["relation"]): string {
  return `智能体目录记录：${directoryRelations[relation] ?? "关系待核对"} · 阶段未读取`;
}

/** loading: no answer yet; failed: no answer at all; stale: a reread failed and the previous answer is kept. */
export type ReadState = "loading" | "failed" | "stale" | "ready";

export function readStateOf(query: { data?: unknown; error?: unknown }): ReadState {
  if (query.data === undefined) return query.error ? "failed" : "loading";
  return query.error ? "stale" : "ready";
}

export const staleLabel = "上次读回，当前待核对";

export interface LeaderSeat { label: string; note: string; failed?: boolean }

/** An empty Leader seat can be confirmed only from the duties and the complete current directory. */
export function leaderSeat(duties: Pick<Duties, "roles" | "failed" | "stale">, directory: ReadState,
  page: Pick<SessionDirectory, "nextCursor" | "metadata"> | null | undefined): LeaderSeat {
  if (directory === "failed") return { label: "读取失败", note: "智能体目录暂不可读取", failed: true };
  if (directory === "stale" || duties.stale) return { label: "待核对", note: staleLabel };
  if (duties.failed) return { label: "读取失败", note: "Leader 职责暂不可读取", failed: true };
  if (!page || page.nextCursor || page.metadata?.partial) return { label: "待核对", note: "智能体目录没有读全，暂不能判断" };
  if (!duties.roles) return { label: "待核对", note: "正在读取 Leader 职责" };
  const established = duties.roles.some(role => role.proposal.templateKey === "lead"
    && (role.state === "trial" || role.state === "active" || role.state === "retirement-pending"));
  return established ? { label: "还没有智能体", note: "Leader 职责已建立，可以连接或建立智能体" }
    : { label: "未配置", note: "还没有已建立的 Leader 职责" };
}

/**
 * 空闲 is an agent's state (not running, not waiting for the reader), as its chip and the 现在的状态 card say it. Whether an agent could take new work is a
 * second question, answered from the Tasks and the queues: 手上没有任务. The two are worded differently so the page never gives two answers to "谁空闲".
 * Why nobody can be said to hold nothing yet, or null when the records are complete enough to judge.
 */
export function capacityUnknownReason(tasks: ReadState, tasksComplete: boolean, queues: ReadState): string | null {
  if (tasks === "loading") return "正在读取任务，暂不能判断谁手上没有任务。";
  if (tasks === "failed") return "任务暂不可读取，无法判断谁手上没有任务。";
  if (!tasksComplete) return "任务没有读全，无法确认谁手上没有任务。";
  if (queues === "loading") return "正在读取队列，暂不能判断谁手上没有任务。";
  if (queues === "failed") return "队列暂不可读取，无法确认谁手上没有任务。";
  return null;
}

/** The line under 空闲与过载 when nobody is listed as holding nothing. Only says "everyone has work" when every agent's work is on record. */
export function noFreeAgentText(capacity: FreeCapacity, directoryComplete = true): string {
  if (!directoryComplete) return "智能体目录没有读全，无法确认谁手上没有任务；先点“重新读取”或读完目录。";
  if (!capacity.others) return "Leader 以外还没有其他智能体。";
  if (capacity.unknown === capacity.others) return "各智能体的占用都待核对，暂不能确认谁手上没有任务。";
  if (capacity.unknown) return "没有可确认手上没有任务的智能体。";
  return capacity.others === 1 ? "没有手上空着的智能体：Leader 以外唯一的智能体有在做、已分派或排队的工作。"
    : "没有手上空着的智能体：Leader 以外的智能体都有在做、已分派或排队的工作。";
}

/** The line under 冲突与风险 when no risk is listed. */
export function noConflictText(tasks: ReadState, tasksComplete: boolean, error: string, listed = false): string {
  if (tasks === "loading") return "正在读取任务，暂不能判断冲突。";
  if (tasks === "failed") return `任务暂不可读取，无法判断冲突：${error}`;
  if (!tasksComplete) return "已读取的任务里没有看出冲突；其余任务还没核对。";
  // Rows above (a review that is due, an agent that waits) are not conflicts between Tasks: say what was checked, not that nothing is wrong.
  if (listed) return "任务之间没有看出冲突（重复承接、依赖、截止、验收责任）。";
  return "记录里没有看出冲突。总览文档里写的冲突以文档为准。";
}
