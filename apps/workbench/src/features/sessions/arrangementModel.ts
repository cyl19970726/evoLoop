// The 统筹安排 board: who works on what, who is free, and the conflicts the records themselves prove.
// Pure functions so the rules can be tested without a browser. Nothing here guesses: a Session whose
// occupation is unknown stays unknown, a read that is missing or incomplete never turns into "free",
// and only open Leader-index Tasks are counted.
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import type { ResidentQueue, QueueHoldCode } from "@evoloop/contracts/queues";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { queuePosition } from "./queuePresentation";

/** `unusable`: the coordinator judged the Session unable to start a Run (no identity, no thread …); it is never spare capacity. */
export type AgentLoad = "overloaded" | "busy" | "idle" | "unusable" | "unknown";

/** What the page managed to read. Free capacity needs every open Task and the queues. */
export interface ArrangementEvidence {
  /** Every open Task was read: all pages, none partial. */
  tasksComplete: boolean;
  /** The resident queues were read. */
  queuesRead: boolean;
  /** A failed reread kept a previous answer. It cannot rule out a new placement. */
  queuesStale?: boolean;
  tasksStale?: boolean;
  /** The whole current agent directory was read (no page left). */
  directoryComplete: boolean;
}

export interface QueuedWork {
  taskId: string;
  title: string;
  /** One-based for display. Only timed tasks normally carry a position in a Session line. */
  position: number | null;
  line?: NonNullable<LeaderWorkTask["sessionLine"]>["state"];
  queueId?: string;
  phase?: LeaderWorkTask["phase"] | undefined;
  multiple?: boolean;
  held: boolean;
  holdCode: QueueHoldCode | null;
}

export interface ArrangementRow {
  session: ObservedSession;
  /** Assigned Tasks the Leader index reports as running. */
  running: LeaderWorkTask[];
  /** Other open Tasks assigned to this Session (waiting to start, delivery, acceptance …). */
  assigned: LeaderWorkTask[];
  /** Waiting in a Session line or an adopted resident queue, never also assigned or running. */
  queued: QueuedWork[];
  load: AgentLoad;
}

/** Tasks assigned to a target that is not among the agents read (closed, historical, external or beyond the pages read). */
export interface ElsewhereGroup {
  target: string;
  label: string;
  tasks: LeaderWorkTask[];
}

export type RiskKind = "parallel" | "dependency" | "overdue" | "no_acceptor" | "stale_assignment" | "stale_handoff";

export interface ArrangementRisk {
  kind: RiskKind;
  title: string;
  detail: string;
  taskIds: string[];
  sessionKey: string | null;
  /** The due time for overdue risks, formatted by the page. */
  at?: string;
}

/** Personal work reserves a Task, never a Session. For a reply, the dispatcher has the next step. */
export interface PersonalArrangement {
  task: LeaderWorkTask;
  state: "assigned" | "accepted" | "submitted" | "returned" | "stale";
  actorId: string;
}

export interface Arrangement {
  rows: ArrangementRow[];
  elsewhere: ElsewhereGroup[];
  personal: ReadonlyMap<string, PersonalArrangement>;
  waiting: ReadonlyMap<string, QueuedWork>;
  /** Apparently ready or unassigned, but the current queue placement still needs checking. */
  checkQueue: ReadonlySet<string>;
  unassigned: LeaderWorkTask[];
  risks: ArrangementRisk[];
  /** Open Tasks due within `dueSoonMs`, earliest first; overdue ones are risks instead. */
  dueSoon: LeaderWorkTask[];
  leader: ObservedSession | null;
  /** Tasks placed under an agent because a resident-queue entry claimed them, not through an assignment. */
  claimed: ReadonlySet<string>;
  /** Open Tasks whose assignment would stop their next dispatch (`staleAssignment`), by what is stale. */
  stale: ReadonlyMap<string, "assigned" | "accepted">;
  evidence: ArrangementEvidence;
}

export const dueSoonMs = 3 * 24 * 60 * 60 * 1000;
const startedPhases = new Set<LeaderWorkTask["phase"]>(["running", "awaiting_delivery", "awaiting_acceptance", "awaiting_prerequisite", "awaiting_release", "awaiting_close", "rework"]);

export function targetKeyOf(target: ObservedSession["target"]): string {
  return target.kind === "owned" ? `owned:${target.sessionId}` : `external:${target.linkId}`;
}

function assignmentKey(task: LeaderWorkTask): string | null {
  const assignment = task.assignment;
  if (!assignment || assignment.state === "released") return null;
  return `${assignment.targetKind}:${assignment.targetId}`;
}

/** Phases whose next step is a dispatch: 待接手, 可开始, 返工. */
const dispatchPhases = new Set<LeaderWorkTask["phase"]>(["awaiting_assignment", "ready", "rework", "unassigned"]);

/**
 * The assignment has to be made again: the server would refuse what comes next for it. Two of the server's rules, by state.
 * - 已分派 (`assigned`), owned or external: taking it on is refused once the task has moved to another revision —
 *   `acknowledgedRevision` in packages/core/src/session-assignments/index.ts answers `BASELINE_CHANGED` to an observed
 *   acceptance and to any external target. Its one exception: the owned recipient may acknowledge the revision its own
 *   reserved run froze, which happens when a queue claim dispatched the run (a queue claim skips the dispatch check below).
 *   So an owned assignment with a queue claim, or with the queues unread, is not concluded.
 * - 已接手 (`accepted`), owned only: the next dispatch is refused with `ASSIGNMENT_STALE` (`requireAssignedSession` in
 *   packages/core/src/session-assignments/dispatch.ts) unless it comes from an established queue claim. Judged only where
 *   the next step is that dispatch (待接手, 可开始, 返工). Elsewhere a new revision with the acceptance left behind is the
 *   normal flow: `delivery.record` makes a revision (`newTaskRevision` in packages/core/src/workflow.ts) and a reserved run
 *   moves only an unacknowledged assignment along (packages/core/src/runtime/reserve.ts). An accepted external assignment
 *   is never dispatched by evoLoop and nothing on the server refuses it, so it is not concluded either.
 * Null when the read does not say which revision the assignment is fixed to (older servers).
 */
export function staleAssignment(task: Pick<LeaderWorkTask, "assignment" | "currentRevisionId" | "phase">,
  queue: { read: boolean; claimed: boolean } = { read: true, claimed: false }): "assigned" | "accepted" | null {
  const assignment = task.assignment;
  if (!assignment || assignment.state === "released" || !assignment.taskRevisionId) return null;
  if (assignment.taskRevisionId === task.currentRevisionId) return null;
  const claimFree = queue.read && !queue.claimed;
  if (assignment.state === "assigned") return assignment.targetKind === "external" || claimFree ? "assigned" : null;
  return assignment.targetKind === "owned" && dispatchPhases.has(task.phase) && claimFree ? "accepted" : null;
}

function isOpen(task: LeaderWorkTask): boolean {
  return task.taskState !== "done" && task.taskState !== "cancelled" && task.phase !== "closed" && task.phase !== "cancelled";
}

/** Same rule as the queue panel and the overview: only the adopted current version dispatches. */
export function queueAdopted(queue: Pick<ResidentQueue, "adoptedVersion" | "version">): boolean {
  return queue.adoptedVersion !== null && queue.adoptedVersion === queue.version;
}

function quoted(title: string): string {
  return `「${title}」`;
}

export function isLeaderSession(session: Pick<ObservedSession, "roles">): boolean {
  return session.roles.some(role => role.templateKey === "lead");
}

export function agentLoad(session: ObservedSession, running: number,
  evidence: Pick<ArrangementEvidence, "tasksComplete" | "queuesRead" | "tasksStale" | "queuesStale">): AgentLoad {
  if (running > 1) return "overloaded";
  if (running === 1 || session.busy === true) return "busy";
  if (session.kind === "owned" && session.dispatch?.usable === false) return "unusable";
  // Without every open Task and the queues, "nothing found" is not "nothing there".
  if (!evidence.tasksComplete || !evidence.queuesRead || evidence.tasksStale || evidence.queuesStale) return "unknown";
  // Closing, reserved or a lifecycle still to be checked is not spare capacity.
  if (session.kind === "owned" && session.runtimeState !== "ready") return "unknown";
  if (session.busy === false) return "idle";
  return "unknown";
}

function personalArrangement(task: LeaderWorkTask): PersonalArrangement | null {
  const handoff = task.personalHandoff;
  if (!handoff) return null;
  const current = handoff.taskRevisionId === task.currentRevisionId;
  if (handoff.state === "assigned" || handoff.state === "accepted")
    return { task, state: current ? handoff.state : "stale", actorId: handoff.recipientActorId };
  // Only the server can say a reply still needs review. Older replies remain on the Task as history.
  if (current && handoff.reviewBy && (handoff.state === "submitted" || handoff.state === "returned"))
    return { task, state: handoff.state, actorId: handoff.reviewBy };
  return null;
}

export function buildArrangement(sessions: readonly ObservedSession[], tasks: readonly LeaderWorkTask[],
  queues: readonly ResidentQueue[], now: number, evidence: ArrangementEvidence): Arrangement {
  const open = tasks.filter(isOpen);
  const byId = new Map(tasks.map(task => [task.taskId, task]));
  const claimedBy = new Map<string, string>();
  // Only claims are unique across resident queues. Keep every placement until the Task has a concrete owner.
  const placements = new Map<string, (QueuedWork & { target: string })[]>();
  const unconfirmed = new Set<string>();
  for (const queue of queues) for (const entry of queue.entries) {
    const target = `owned:${entry.sessionId}`;
    const task = byId.get(entry.taskId);
    if (task && !isOpen(task)) continue;
    // A kept queue snapshot must not override a current personal review or a new Session line.
    if (evidence.queuesStale && !evidence.tasksStale && task && (task.sessionLine || personalArrangement(task))) continue;
    if (entry.state === "claimed") claimedBy.set(entry.taskId, target);
    if (entry.state !== "queued" && entry.state !== "held") continue;
    if (!queueAdopted(queue) || (task && entry.taskRevisionId !== task.currentRevisionId)) {
      unconfirmed.add(entry.taskId);
      continue;
    }
    const items = placements.get(entry.taskId) ?? [];
    items.push({ target, queueId: queue.id, taskId: entry.taskId, title: task?.title ?? "任务名称待核对", phase: task?.phase,
      position: queuePosition(entry.position), held: entry.state === "held", holdCode: entry.holdCode });
    placements.set(entry.taskId, items);
  }
  const byTarget = new Map<string, LeaderWorkTask[]>();
  const personal = new Map<string, PersonalArrangement>();
  const unassigned: LeaderWorkTask[] = [];
  const checkQueue = new Set<string>();
  const claimed = new Set<string>();
  for (const task of open) {
    let key = assignmentKey(task);
    if (!key && claimedBy.has(task.taskId)) { key = claimedBy.get(task.taskId)!; claimed.add(task.taskId); }
    // A concrete assignment or claim wins. A Session line can exist before either, even after a personal reply.
    if (key) {
      placements.delete(task.taskId);
      byTarget.set(key, [...byTarget.get(key) ?? [], task]);
      continue;
    }
    const line = task.sessionLine;
    if (line && !(evidence.tasksStale && !evidence.queuesStale && placements.has(task.taskId)))
      placements.set(task.taskId, [{ taskId: task.taskId, title: task.title, phase: task.phase, target: `owned:${line.sessionId}`,
        position: line.position ?? null, line: line.state, held: line.state === "suspended", holdCode: null }]);
    if (!placements.has(task.taskId)) {
      const person = personalArrangement(task);
      if (person) personal.set(task.taskId, person);
      else {
        unassigned.push(task);
        if ((task.phase === "ready" || task.phase === "unassigned") &&
            (!evidence.queuesRead || evidence.queuesStale || evidence.tasksStale || unconfirmed.has(task.taskId))) checkQueue.add(task.taskId);
      }
    }
  }
  const queuedBySession = new Map<string, QueuedWork[]>();
  const waiting = new Map<string, QueuedWork>();
  for (const [taskId, entries] of placements) {
    const task = byId.get(taskId);
    const multiple = entries.length > 1;
    // Deadlines are per Task. A conflict has no single rank, while each agent still shows its own queue position.
    waiting.set(taskId, multiple ? { taskId, title: entries[0]!.title, phase: task?.phase,
      multiple, position: null, held: false, holdCode: null } : entries[0]!);
    for (const entry of entries) {
      const items = queuedBySession.get(entry.target) ?? [];
      items.push({ ...entry, multiple });
      queuedBySession.set(entry.target, items);
    }
    if (task) for (const target of new Set(entries.map(entry => entry.target)))
      byTarget.set(target, [...byTarget.get(target) ?? [], task]);
  }
  const known = new Set<string>();
  const rows = sessions.map(session => {
    // Work may be recorded against any attachment of the same agent.
    const keys = [...new Set([session.target, ...session.aliases].map(targetKeyOf))];
    for (const key of keys) known.add(key);
    const mine = [...new Map(keys.flatMap(key => byTarget.get(key) ?? []).map(task => [task.taskId, task])).values()]
      .filter(task => !waiting.has(task.taskId));
    const running = mine.filter(task => task.phase === "running");
    const assigned = mine.filter(task => task.phase !== "running");
    const queued = keys.flatMap(key => queuedBySession.get(key) ?? [])
      .sort((a, b) => (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER));
    return { session, running, assigned, queued, load: agentLoad(session, running.length, evidence) };
  });
  const where = evidence.directoryComplete ? "不在当前目录" : "未读到";
  const elsewhere = [...byTarget].filter(([key]) => !known.has(key)).map(([target, items]) => ({
    target, tasks: items,
    label: target.startsWith("external:") ? `外部接入 · ${where}` : `受管智能体 · ${where}`,
  }));
  const risks: ArrangementRisk[] = [];
  for (const row of rows) if (row.running.length > 1) risks.push({
    kind: "parallel", sessionKey: row.session.key, taskIds: row.running.map(task => task.taskId),
    title: `${agentDisplayName(row.session)} 同时有 ${row.running.length} 项进行中的任务`,
    detail: row.running.map(task => quoted(task.title)).join("、"),
  });
  for (const group of elsewhere) {
    const running = group.tasks.filter(task => task.phase === "running" && !waiting.has(task.taskId));
    if (running.length > 1) risks.push({
      kind: "parallel", sessionKey: null, taskIds: running.map(task => task.taskId),
      title: `${group.label}的承接者同时有 ${running.length} 项进行中的任务`,
      detail: running.map(task => quoted(task.title)).join("、"),
    });
  }
  const stale = new Map<string, "assigned" | "accepted">();
  for (const task of open) {
    const kind = staleAssignment(task, { read: evidence.queuesRead, claimed: claimedBy.has(task.taskId) });
    if (kind) stale.set(task.taskId, kind);
  }
  for (const task of open) {
    if (personal.get(task.taskId)?.state === "stale") risks.push({
      kind: "stale_handoff", sessionKey: null, taskIds: [task.taskId],
      title: `${quoted(task.title)}的旧版个人交接要先退回或撤销`, detail: "任务已改版，原交接不能再接手或提交证据",
    });
    const kind = stale.get(task.taskId);
    if (kind) risks.push({
      kind: "stale_assignment", sessionKey: null, taskIds: [task.taskId],
      title: `${quoted(task.title)}的${kind === "accepted" ? "接手" : "分派"}是按旧版任务做的，要重新指定`,
      detail: kind === "assigned" ? "任务修订已变化，按原来的分派确认接手会被拒绝" : "任务修订已变化，按原来的接手派发会被拒绝",
    });
    // The server's own gate: a dependency counts once its current revision is accepted, not when its state says done.
    const pending = task.dependencies.filter(dependency => !dependency.acceptanceSatisfied);
    if (pending.length && (startedPhases.has(task.phase) || task.dates.startedAt)) risks.push({
      kind: "dependency", sessionKey: null, taskIds: [task.taskId, ...pending.map(dependency => dependency.taskId)],
      title: `${quoted(task.title)}已开始，但依赖还没通过验收`,
      detail: pending.length === 1 ? `依赖${quoted(pending[0]!.title)}` : `依赖${quoted(pending[0]!.title)}等 ${pending.length} 项`,
    });
    const due = task.plan?.dueAt ? Date.parse(task.plan.dueAt) : NaN;
    if (Number.isFinite(due) && due < now) risks.push({
      kind: "overdue", sessionKey: null, taskIds: [task.taskId],
      title: `${quoted(task.title)}已过截止时间`, detail: "", at: task.plan!.dueAt!,
    });
    if (task.phase === "awaiting_acceptance" && (task.responsible.kind === "unknown" || !task.responsible.id)) risks.push({
      kind: "no_acceptor", sessionKey: null, taskIds: [task.taskId],
      title: `${quoted(task.title)}待验收，但下一责任未登记`, detail: "",
    });
  }
  const dueSoon = open.filter(task => {
    const due = task.plan?.dueAt ? Date.parse(task.plan.dueAt) : NaN;
    return Number.isFinite(due) && due >= now && due - now <= dueSoonMs;
  }).sort((a, b) => Date.parse(a.plan!.dueAt!) - Date.parse(b.plan!.dueAt!));
  // Agents with work first (busiest first), then the free ones; ties keep the directory order.
  const rank: Record<AgentLoad, number> = { overloaded: 0, busy: 1, unusable: 2, unknown: 2, idle: 3 };
  const withWork = (row: ArrangementRow) => row.running.length + row.assigned.length + row.queued.length > 0 ? 0 : 1;
  const ordered = rows.map((row, index) => ({ row, index }))
    .sort((a, b) => withWork(a.row) - withWork(b.row) || rank[a.row.load] - rank[b.row.load] || a.index - b.index)
    .map(item => item.row);
  return { rows: ordered, elsewhere, personal, waiting, checkQueue, unassigned, risks, dueSoon, leader: sessions.find(isLeaderSession) ?? null, claimed, stale, evidence };
}

/** Free capacity: no work in flight and nothing assigned or queued. Unknown occupation is never free. */
export function freeAgents(arrangement: Arrangement): ArrangementRow[] {
  return arrangement.rows.filter(row => row.load === "idle" && !row.assigned.length && !row.queued.length && !isLeaderSession(row.session));
}

export interface FreeCapacity {
  /** False while Tasks or queues are missing or incomplete; then nobody is called free. */
  judged: boolean;
  free: ArrangementRow[];
  /** Agents other than the Leader. */
  others: number;
  /** Agents other than the Leader whose occupation stays unknown. */
  unknown: number;
  /** Agents other than the Leader that cannot start a Run (no business identity, no native thread …): never counted as free. */
  unusable: number;
}

export function freeCapacity(arrangement: Arrangement): FreeCapacity {
  const { tasksComplete, queuesRead, tasksStale, queuesStale } = arrangement.evidence;
  const others = arrangement.rows.filter(row => !isLeaderSession(row.session));
  return {
    judged: tasksComplete && queuesRead && !tasksStale && !queuesStale, free: freeAgents(arrangement), others: others.length,
    unknown: others.filter(row => row.load === "unknown").length,
    unusable: others.filter(row => row.load === "unusable").length,
  };
}
