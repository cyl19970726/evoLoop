import { quotaRecoveryText } from "../../shared/providerHoldPresentation";
// The words of the task's right column (docs/frontend/pages/tasks.md 右栏): who is doing the task and why it is not moving, what was delivered in
// this round and before, and what each related document is. Pure, read only from the records the column already has; where a record does not say,
// the words say so instead of guessing.
import type { ConsumerObservation, Delivery } from "@evoloop/contracts";
import type { LeaderWorkPhase, LeaderWorkRunFact } from "@evoloop/contracts/work-index";
import type { RuntimeRecordEvent } from "@evoloop/contracts/runtime";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import { assignmentKey } from "./taskFactsPresentation";
import { timingDuration } from "../../shared/taskTiming";

const numerals = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
/** 第一次, 第二次 … in words up to ten, then numerals; `amount` counts instead (交过两次, not 交过二次). */
export function countWord(value: number, amount = false): string {
  if (amount && value === 2) return "两";
  return value >= 0 && value <= 10 ? numerals[value]! : String(value);
}

const pad = (value: number) => String(value).padStart(2, "0");
/** A time of today as 04:27, any other day as 12-07 04:27 (the reader's own clock). Empty when the value is not a time. */
export function clockText(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return "";
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return "";
  const time = `${pad(value.getHours())}:${pad(value.getMinutes())}`;
  return value.toDateString() === now.toDateString() ? time : `${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${time}`;
}

/** Why the agent is or is not moving, one recorded reason at a time; `unrecorded` when no record says. */
export type WhoReason =
  | { kind: "closed" }
  | { kind: "checking" }
  | { kind: "moving" }
  | { kind: "starting" }
  | ({ kind: "stopped" } & StoppedWork)
  | { kind: "handed-over"; phase: "awaiting_acceptance" | "awaiting_close" | "awaiting_release" }
  | { kind: "prerequisite" }
  | { kind: "held"; category: string; quotaResetAt?: string | null; at: string | null }
  | { kind: "other-task"; title: string }
  | { kind: "old-revision" }
  | { kind: "not-acknowledged" }
  | { kind: "queued"; state: "queued" | "starting" | "suspended" }
  | { kind: "nobody" }
  | { kind: "unrecorded" };

export interface WhoFacts {
  taskId: string;
  closed: boolean;
  /** The work projection's phase; null when it is not read (or not registered). */
  phase: LeaderWorkPhase | null;
  /** The live assignment (released counts as none); `current` when it is fixed to the task's current revision. */
  assignment: { state: "assigned" | "accepted" | "checking" | "unrecorded"; current: boolean } | null;
  /** The Session line holding the task before a formal assignment. */
  line: { state: "queued" | "starting" | "suspended" } | null;
  run: { state: "loading" | "checking" | "failed" | "ready"; value: LeaderWorkRunFact | null };
  stopped?: StoppedWork | null;
  /** The assigned agent as the team space reads it. */
  agent: { status: string | null; busy: boolean | null; currentTask: { id: string; title: string } | null } | null;
  /** The held model service this agent runs on, when one is held. */
  hold: { provider: "codex" | "claude"; category: string; quotaResetAt?: string | null; openedAt: string | null } | null;
}

const assignedOnStart = /^Session line: assigned on the started revision \(entry ([a-f0-9-]{36})\)$/u;
const dispatchFreeze = "Runtime dispatch reserved with unchanged Task input";

function sameRecipient(left: TaskSessionAssignment, right: TaskSessionAssignment): boolean {
  return left.projectId === right.projectId && left.taskId === right.taskId &&
    assignmentKey(left) === assignmentKey(right) && left.recipientActorId === right.recipientActorId;
}

/** System records created when an acknowledged queue entry starts and freezes unchanged input. */
export function assignmentCarryover(earlier: TaskSessionAssignment, later: TaskSessionAssignment, requested?: TaskSessionAssignment): boolean | undefined {
  if (later.version !== earlier.version + 1 || later.state !== "assigned" || !sameRecipient(earlier, later)) return false;
  const entry = assignedOnStart.exec(later.reason)?.[1];
  if (entry) {
    if (!requested || requested.version !== earlier.version - 1) return undefined;
    return earlier.state === "accepted" && requested.state === "assigned" &&
      requested.taskRevisionId === earlier.taskRevisionId && sameRecipient(requested, earlier) &&
      requested.reason === `Session line: execution confirmation requested (entry ${entry})`;
  }
  return later.reason === dispatchFreeze && earlier.state === "assigned" && later.actorId === earlier.actorId;
}

/** The receipt in this continuous assignment, null if pending, and undefined when a version is missing. */
export function assignmentAcceptance(assignment: TaskSessionAssignment, history: readonly TaskSessionAssignment[]): TaskSessionAssignment | null | undefined {
  if (assignment.state === "accepted") return assignment;
  let later = assignment;
  const rows = history.filter(row => row.projectId === assignment.projectId && row.taskId === assignment.taskId && row.version < assignment.version)
    .sort((a, b) => b.version - a.version);
  for (const [index, row] of rows.entries()) {
    if (row.version !== later.version - 1) return undefined;
    if (row.state === "released" || !sameRecipient(row, assignment)) return null;
    // A new task revision breaks continuity unless it was made by the same queue run.
    if (row.taskRevisionId !== later.taskRevisionId) {
      const carried = assignmentCarryover(row, later, rows[index + 1]);
      if (!carried) return carried === undefined ? undefined : null;
    }
    if (row.state === "accepted") return row;
    later = row;
  }
  return later.version === 1 ? null : undefined;
}

interface StoppedWork { acceptedAt: string; startedAt: string; stoppedAt: string }

export function assignmentRunEvents(assignment: TaskSessionAssignment, earliest: string, runId: string, events: readonly RuntimeRecordEvent[]) {
  if (assignment.target.kind !== "owned") return { start: undefined, end: undefined };
  const sessionId = assignment.target.sessionId;
  const sameRun = events.filter(event => event.projectId === assignment.projectId && event.runId === runId && event.sessionId === sessionId);
  const start = sameRun.find(event => event.kind === "run.bound" && !!event.nativeTurnId && event.createdAt >= earliest);
  const end = start ? sameRun.filter(event => event.nativeTurnId === start.nativeTurnId && event.createdAt >= start.createdAt &&
    (event.kind === "run.status" || event.kind === "run.reconciled") && /^(?:completed|failed|interrupted)\b/u.test(event.detail)).at(-1) : undefined;
  return { start, end };
}

export function stoppedWork(assignment: TaskSessionAssignment, acceptedAt: string, runId: string, events: readonly RuntimeRecordEvent[]): StoppedWork | null {
  const { start, end } = assignmentRunEvents(assignment, acceptedAt > assignment.updatedAt ? acceptedAt : assignment.updatedAt, runId, events);
  return start && end ? { acceptedAt, startedAt: start.createdAt, stoppedAt: end.createdAt } : null;
}

/** The first recorded reason, in the order a reader would act on it. */
export function whoReason(facts: WhoFacts): WhoReason {
  if (facts.closed) return { kind: "closed" };
  const { assignment, agent, run, phase } = facts;
  const runState = run.state === "ready" ? run.value?.state ?? null : null;
  if (runState === "running" || runState === "dispatching" || agent?.status === "working" && agent.currentTask?.id === facts.taskId) return { kind: "moving" };
  if (runState === "requested") return { kind: "starting" };
  if (phase === "awaiting_acceptance" || phase === "awaiting_close" || phase === "awaiting_release") return { kind: "handed-over", phase };
  if (phase === "awaiting_prerequisite") return { kind: "prerequisite" };
  if (facts.stopped && assignment?.current && assignment.state === "accepted") return { kind: "stopped", ...facts.stopped };
  if (!assignment) return facts.line ? { kind: "queued", state: facts.line.state } : { kind: "nobody" };
  if (phase === "unassigned" && !assignment.current) return { kind: "old-revision" };
  if (facts.hold) return { kind: "held", category: facts.hold.category, at: facts.hold.openedAt, quotaResetAt: facts.hold.quotaResetAt };
  if (agent?.busy && agent.currentTask && agent.currentTask.id !== facts.taskId) return { kind: "other-task", title: agent.currentTask.title };
  if (!assignment.current) return { kind: "old-revision" };
  if (assignment.state === "checking" || run.state === "loading" || run.state === "checking") return { kind: "checking" };
  if (assignment.state === "assigned") return { kind: "not-acknowledged" };
  return { kind: "unrecorded" };
}

/** The reason as one sentence; `handed-over` leaves the acceptor's name to the caller (it is read separately). */
export function whoReasonText(reason: WhoReason, now = new Date()): string {
  switch (reason.kind) {
    case "closed": return "任务已关闭，不再需要它动。";
    case "checking": return "正在核对它在不在动…";
    case "moving": return "正在做。";
    case "starting": return "刚派出一次运行，等它开始。";
    case "stopped": {
      const accepted = clockText(reason.acceptedAt, now);
      const started = clockText(reason.startedAt, now);
      const since = timingDuration(Math.max(0, +now - Date.parse(reason.stoppedAt)));
      const began = accepted === started ? `${accepted} 接手并开了工` : `${accepted} 接手，${started} 开了工`;
      return `没在动：${began}，之后没有交付。已停 ${since}，现在没在运行。`;
    }
    case "handed-over": return reason.phase === "awaiting_acceptance" ? "没在动：这一轮已经交付，在等验收。"
      : reason.phase === "awaiting_close" ? "没在动：这一轮已经验收，在等关闭任务。" : "没在动：这一轮已经验收，在等发布。";
    case "prerequisite": return "没在动：在等前置任务做完。";
    case "held": {
      const at = clockText(reason.at, now);
      return reason.category === "authentication_failed"
        ? `现在停着：模型服务的登录授权${at ? ` ${at} ` : ""}失效了，等你重新授权。`
        : `现在停着：模型服务的额度${at ? ` ${at} ` : ""}用完了，${quotaRecoveryText(reason.quotaResetAt, +now)}。`;
    }
    case "other-task": return `没在动：它正被另一项任务「${reason.title}」占着。`;
    case "old-revision": return "没在动：派给它时任务还是旧版，这一版还没重新派。";
    case "not-acknowledged": return "没在动：派给它了，等它确认接手。";
    case "queued": return reason.state === "starting" ? "正轮到它，等它确认接手。" : reason.state === "suspended" ? "没在动：它的队伍暂停了。" : "没在动：排在它的队里，等轮到。";
    case "nobody": return "没在动：还没派人。";
    case "unrecorded": return "没在运行，原因没有记录。";
  }
}

/** One delivery's result as the column says it. */
export type DeliveryResult = "passed" | "failed" | "not-used" | "waiting" | "check-failed";
export const deliveryResultText: Record<DeliveryResult, string> = {
  passed: "通过", failed: "没通过", "not-used": "没用上", waiting: "还没验收", "check-failed": "技术检查没通过",
};

/** The latest acceptance answer of a delivery, else what the technical check said. */
export function deliveryResult(delivery: Pick<Delivery, "id" | "technicalResult">, observations: readonly ConsumerObservation[]): DeliveryResult {
  const answer = observations.filter(item => item.deliveryId === delivery.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
  if (answer) return answer.result === "used" ? "passed" : answer.result === "failed" ? "failed" : "not-used";
  return delivery.technicalResult === "failed" ? "check-failed" : "waiting";
}

export function usedDespiteFailedCheck(delivery: Delivery | null | undefined, observations: readonly ConsumerObservation[]): boolean {
  return delivery?.technicalResult === "failed" && deliveryResult(delivery, observations) === "passed";
}

export interface DeliveryRound { id: string; number: number; at: string; result: DeliveryResult }
/** Every delivery numbered by when it came (第一次, 第二次 …), split into this round's (`current`) and the earlier ones. */
export function deliveryRounds(deliveries: readonly Delivery[], observations: readonly ConsumerObservation[], currentId: string | null): { current: DeliveryRound | null; earlier: DeliveryRound[] } {
  const rounds = [...deliveries].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((item, index): DeliveryRound => ({ id: item.id, number: index + 1, at: item.createdAt, result: deliveryResult(item, observations) }));
  return { current: rounds.find(item => item.id === currentId) ?? null, earlier: rounds.filter(item => item.id !== currentId) };
}

/** This round's sentence: delivered or not, and if so when and with what result. */
export function currentRoundText(current: DeliveryRound | null, options: { closed: boolean; rework: boolean; usedDespiteFailedCheck?: boolean }, now = new Date()): string {
  if (!current) return options.closed ? "这一轮没有交付。" : options.rework ? "这一轮返工还没有交付。" : "这一轮还没有交付。";
  const at = clockText(current.at, now);
  const result = options.usedDespiteFailedCheck ? "成果已使用，交付检查没通过"
    : current.result === "waiting" ? "还在等验收" : current.result === "check-failed" ? "技术检查没通过" : `验收${deliveryResultText[current.result]}`;
  return `这一轮已交付（第${countWord(current.number)}次${at ? `，${at}` : ""}），${result}。`;
}

/** The earlier deliveries in one sentence: how many, and each result (one word for all when they agree). */
export function earlierRoundsText(earlier: readonly DeliveryRound[]): string {
  if (!earlier.length) return "以前没有交过。";
  const results = new Set(earlier.map(item => item.result));
  const word = (result: DeliveryResult) => result === "waiting" ? "没有验收" : result === "check-failed" ? "技术检查没通过" : `验收${deliveryResultText[result]}`;
  if (earlier.length === 1) return `之前交过一次，${word(earlier[0]!.result)}。`;
  if (results.size === 1) {
    const [only] = results;
    const all = only === "passed" ? "验收都通过了" : only === "failed" ? "验收都没通过" : only === "not-used" ? "验收者都没用上" : only === "waiting" ? "都没有验收" : "技术检查都没通过";
    return `之前交过${countWord(earlier.length, true)}次，${all}。`;
  }
  return `之前交过${countWord(earlier.length, true)}次：${earlier.map(item => `第${countWord(item.number)}次${deliveryResultText[item.result]}`).join("，")}。`;
}

const uuid = "[\\da-f]{8}(?:-[\\da-f]{4}){3}-[\\da-f]{12}";
/** The acceptance report an answer points to: a link into this project's documents, or the "报告文档 <文档>@<修订>" line acceptors write. */
export function reportDocument(projectId: string, evidence: string): { documentId: string; revisionId: string } | null {
  const path = evidence.match(new RegExp(`/p/(${uuid})/documents/(${uuid})\\?revision=(${uuid})`, "i"));
  if (path && path[1] === projectId) return { documentId: path[2]!, revisionId: path[3]! };
  const line = evidence.match(new RegExp(`报告文档\\s*(${uuid})@(${uuid})`, "i"));
  return line ? { documentId: line[1]!, revisionId: line[2]! } : null;
}

export interface AcceptanceReport { documentId: string; revisionId: string; number: number; result: DeliveryResult; label: string }
/** Each acceptance answer that names its report, as "第二次验收报告：没通过" (the delivery's number, the answer's result); one row per document. */
export function acceptanceReports(projectId: string, deliveries: readonly Delivery[], observations: readonly ConsumerObservation[]): AcceptanceReport[] {
  const numbers = new Map([...deliveries].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((item, index) => [item.id, index + 1] as const));
  const reports = new Map<string, AcceptanceReport>();
  for (const answer of [...observations].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const document = reportDocument(projectId, answer.evidence ?? "");
    const number = numbers.get(answer.deliveryId);
    if (!document || !number) continue;
    const result: DeliveryResult = answer.result === "used" ? "passed" : answer.result === "failed" ? "failed" : "not-used";
    reports.set(document.documentId, { ...document, number, result, label: `第${countWord(number)}次验收报告：${deliveryResultText[result]}` });
  }
  return [...reports.values()].sort((a, b) => a.number - b.number);
}

/**
 * What a related document is, in the reader's words: the task's own text, the page's current and target drawings, an acceptance report with its round
 * and result; any other document by its own title. Never the record's type words.
 */
export function documentLabel(row: { relation: "content" | "visual" | "link" | "basis" | "delivery" | "report"; report?: string | undefined }, document: { kind?: string | null; title?: string | null } | null | undefined): string | null {
  if (row.relation === "content") return "任务正文";
  if (row.relation === "visual") return "当前图和目标图";
  if (row.relation === "delivery") return "这一轮交付的文档";
  if (row.report) return row.report;
  if (!document?.title) return null;
  if (document.kind === "spec" && document.title.includes("当前图和目标图")) return "当前图和目标图";
  return document.title;
}
