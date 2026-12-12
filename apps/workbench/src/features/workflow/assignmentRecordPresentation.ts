import { nativeFailureClass } from "@evoloop/contracts/runtime";
import type { RuntimeRecordEvent, RuntimeRunRecord } from "@evoloop/contracts/runtime";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import { assignmentKey } from "./taskFactsPresentation";
import { assignmentCarryover, assignmentRunEvents } from "./taskSidePresentation";

export interface AssignmentRound {
  rows: TaskSessionAssignment[];
  dispatch?: TaskSessionAssignment;
  receipt?: TaskSessionAssignment;
  release?: TaskSessionAssignment;
}

export function assignmentRunWindow(round: AssignmentRound, next?: AssignmentRound) {
  const target = round.rows[0]?.target;
  const from = round.receipt?.ack?.at ?? round.receipt?.updatedAt;
  if (target?.kind !== "owned" || !from) return null;
  const before = [round.release?.updatedAt, next?.dispatch?.updatedAt ?? next?.rows[0]?.updatedAt]
    .filter((at): at is string => !!at).sort()[0];
  return { from, before, sessionId: target.sessionId };
}

/** Reservation timestamps narrow the event reads. The bound Turn supplies the actual start. */
export function couldStartInAssignment(run: RuntimeRunRecord, window: NonNullable<ReturnType<typeof assignmentRunWindow>>): boolean {
  return run.sessionId === window.sessionId && !!run.nativeTurnId && run.updatedAt >= window.from &&
    (!window.before || run.createdAt < window.before);
}

export function runInAssignment(round: AssignmentRound, next: AssignmentRound | undefined, run: RuntimeRunRecord, events: readonly RuntimeRecordEvent[]) {
  const window = assignmentRunWindow(round, next);
  const assignment = round.rows[0];
  if (!window || !assignment || !couldStartInAssignment(run, window)) return null;
  const turn = events.filter(event => event.nativeTurnId === run.nativeTurnId);
  const { start, end } = assignmentRunEvents(assignment, window.from, run.id, turn);
  if (!start || window.before && start.createdAt >= window.before) return null;
  return { run, start, end };
}

export type AssignmentRun = NonNullable<ReturnType<typeof runInAssignment>>;

/** Each actual assignment starts a new round. Start and dispatch bookkeeping stay with the queue entry. */
export function assignmentRounds(history: readonly TaskSessionAssignment[]): AssignmentRound[] {
  const rounds: AssignmentRound[] = [];
  const ascending = [...history].sort((left, right) => left.version - right.version);
  for (const row of ascending) {
    const round = rounds.at(-1);
    const previous = round?.rows.at(-1);
    const joins = round && previous && row.version === previous.version + 1 && previous.state !== "released" &&
      (row.state === "assigned" ? assignmentCarryover(previous, row, round.dispatch) :
        assignmentKey(row) === assignmentKey(previous) && row.recipientActorId === previous.recipientActorId &&
        row.taskRevisionId === previous.taskRevisionId);
    const entry = joins ? round! : { rows: [], ...(row.state === "assigned" ? { dispatch: row } : {}) };
    if (!joins) rounds.push(entry);
    entry.rows.push(row);
    if (row.state === "accepted") entry.receipt = row;
    if (row.state === "released") entry.release = row;
  }
  return rounds.reverse();
}

const beijing = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function assignmentTime(iso?: string | null): string {
  if (!iso) return "时间未读到";
  const time = new Date(iso);
  if (!Number.isFinite(+time)) return "时间未读到";
  const parts = Object.fromEntries(beijing.formatToParts(time).map(part => [part.type, part.value]));
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function assignmentRecordMeaning(row: TaskSessionAssignment): string {
  if (row.reason.startsWith("Session line: execution confirmation requested")) return "已派出，请执行者确认";
  if (row.reason.startsWith("Session line: assigned on the started revision")) return "在开工后的版本补记同一轮分派";
  if (row.reason === "Runtime dispatch reserved with unchanged Task input") return "已为本轮安排运行，任务内容和执行者没有变";
  if (row.state === "accepted") return row.ack?.method === "direct" ? "执行者本人确认接手" : "负责人记录接手";
  if (row.state === "released") return "这次分派已释放";
  return "登记了一次分派";
}

/** Only recorded failure categories with a known translation are paraphrased for the default view. */
export function stoppedReason(category?: string | null, detail = ""): string {
  if (category === "quota_exhausted") return "模型服务的额度或余额用完了";
  if (category === "authentication_failed") return "模型服务的登录授权失效";
  if (nativeFailureClass(category) === "context_too_long") return "对话内容超出了模型可处理的长度";
  if (nativeFailureClass(category) === "connection") return "无法连接模型服务";
  const explanation = detail.replace(/^(?:failed|interrupted)(?:; completedAtUtc=[0-9T:.\-]+Z)?(?::\s*)?/u, "").trim();
  return category && category !== "unknown" || explanation ? "具体原因见排查信息" : "没有记下原因";
}
