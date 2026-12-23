import type { TaskReaderState } from "@evoloop/contracts";
import { actorText } from "./actorPresentation";
// Who acts next on a piece of work, and what they do, in the page's own words. The work index also carries
// `nextAction` and `responsible.label`, but those are written for agents working through the CLI: they name
// internal records and print raw identifiers. People read a next step per phase and a responsibility per kind,
// with the name read back separately; the identifier stays in the full-identifier layer.
import type { LeaderWorkPhase, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { AcceptanceRelayView } from "@evoloop/contracts/acceptance-relay";

// Used by 统筹安排 and the overview (moved here from 统筹安排's arrangementPresentation, #259).
const nextSteps: Record<LeaderWorkPhase, string> = {
  unassigned: "等 Leader 指定承接的智能体",
  awaiting_assignment: "等承接的智能体确认接手",
  ready: "可以开始，等统筹安排执行",
  running: "等这次执行结束；执行结束不等于验收通过",
  awaiting_delivery: "等执行的智能体提交结果；没有交付前不推定结果",
  awaiting_acceptance: "等验收者核对交付与实际使用",
  awaiting_live_use: "交了，等约定的使用者真用；不用派活",
  awaiting_prerequisite: "验收者已签 used，不需要再验收；等所列前置任务完成后关闭",
  awaiting_release: "验收者已签 used，不需要再验收；等发布责任者发布后关闭",
  awaiting_close: "验收者已签 used，不需要再验收；等负责关闭的责任者关闭",
  rework: "先核对失败的结果，再安排返工",
  blocked: "先解决依赖、待复核或暂停，再安排承接",
  unknown: "上次执行结果未知，先核对，不要重复派发",
  closed: "已关闭，可查看交付与关闭依据",
  cancelled: "已取消；要继续，先核对取消原因",
};

/** The next step for work in this phase. */
export function workNextStep(phase: LeaderWorkPhase): string {
  return nextSteps[phase] ?? "下一步待核对";
}

export type Responsible = LeaderWorkTask["responsible"];
type Assignment = Pick<NonNullable<LeaderWorkTask["assignment"]>, "targetKind" | "targetId"> | null;

/** What kind of party is responsible next. Actors have no name directory, so their kind is all the page can say. */
export function responsibleKind(responsible: Pick<Responsible, "kind" | "id">, assignment: Assignment): string {
  switch (responsible.kind) {
    case "role": return "职责";
    case "session": return assignment?.targetId === responsible.id && assignment.targetKind === "external" ? "外部智能体" : "智能体";
    case "consumer": return "指定验收者";
    case "leader": return "Leader";
    case "publisher": return "发布维护者";
    case "user": return "指定的人";
    case "task": return "前置任务";
    default: return "下一责任";
  }
}

/**
 * The name of a role, agent or task is read separately; until it is, the text says so and never shows the ID. An agent
 * without a registered name is named by its role and kind (“功能开发 · 外部接入的智能体”, agentDisplayName): that name
 * already says what kind of party it is (`describesKind`), so it is not prefixed with the kind again.
 */
export type NameRead = { state: "named"; name: string; describesKind?: boolean } | { state: "reading" } | { state: "unnamed" } | { state: "failed" }
  /** The owner is the placeholder a migration left behind: no Role was ever chosen, so there is no name to read. */
  | { state: "unassigned" }
  /** Read, and the record is not there (a 404 is an answer, not a failure). */
  | { state: "missing" };

/** The owner value migrations wrote for Tasks that never had a Role: it is not a Role, so its name is never "unreadable". */
export const MIGRATION_PLACEHOLDER_OWNER = "migration-unassigned";

/** Kinds whose name can be read back: a role's title, an agent's registered name, a task's title. */
export function responsibleHasName(kind: Responsible["kind"]): boolean {
  return kind === "role" || kind === "session" || kind === "task";
}

/** The next responsibility as one line. */
export function responsibleText(responsible: Pick<Responsible, "kind" | "id">, assignment: Assignment, name: NameRead): string {
  if (!responsible.id || responsible.kind === "unknown") return "下一责任未登记";
  const kind = responsibleKind(responsible, assignment);
  if (responsible.kind === "role" && responsible.id === MIGRATION_PLACEHOLDER_OWNER) return nameText(kind, { state: "unassigned" });
  if (!responsibleHasName(responsible.kind)) return kind;
  return nameText(kind, name);
}

/** "职责 · 开发职责", or "职责（名称待读取）" until the name is back. */
export function nameText(kind: string, name: NameRead): string {
  switch (name.state) {
    case "named": return name.describesKind ? name.name : `${kind} · ${name.name}`;
    case "reading": return `${kind}（名称待读取）`;
    case "unnamed": return `${kind}（未登记名称）`;
    case "missing": return `${kind}（未找到）`;
    case "unassigned": return `尚未分派到${kind}（迁移遗留），请由 Leader 分派`;
    default: return `${kind}（名称暂不可读）`;
  }
}

/** Just the name where it stands alone ("责任 开发职责"); otherwise the same placeholder as `nameText`. */
export function nameOnly(kind: string, name: NameRead): string {
  return name.state === "named" ? name.name : nameText(kind, name);
}

/** The session key the session workspace reads; owned unless the assignment names the same agent as external. */
export function responsibleSessionKey(responsible: Pick<Responsible, "kind" | "id">, assignment: Assignment): string | null {
  if (responsible.kind !== "session" || !responsible.id) return null;
  return `${assignment?.targetId === responsible.id ? assignment.targetKind : "owned"}:${responsible.id}`;
}

// Why blocked work is blocked. The service sets the phase from these facts (basis changes waiting for review,
// prerequisite tasks not yet accepted, a queue hold) but its next-action text names none of them; the page says
// which ones hold this task, and falls back to the phase's general step only when none is given.
const queueHolds: Record<string, string> = {
  not_adopted: "队列尚未采纳", task_changed: "任务修订已变化", task_unavailable: "任务不可承接", dependency: "依赖尚未放行",
  session_unready: "智能体尚未就绪", binding_changed: "职责绑定已变化", grant_revoked: "授权已撤销", occupied: "智能体已占用",
  run_in_flight: "运行仍在途", unknown: "运行结果未知", budget_exhausted: "尝试次数达到上限", manual_review: "等待人工复核",
};
type BlockFacts = Pick<LeaderWorkTask, "pendingImpactCount" | "dependencies" | "queueHold">;

/** The same blockers feed plain-language next steps and task links on the team page. */
export function taskBlockage(item: BlockFacts) {
  const impact = item.pendingImpactCount > 0 ? `${item.pendingImpactCount} 项依据变化待复核` : null;
  const waiting = item.dependencies.filter(dependency => !dependency.acceptanceSatisfied);
  const prerequisites = waiting.slice(0, 3).map(dependency => ({ taskId: dependency.taskId, title: dependency.title.trim() || "名称待读取" }));
  const remaining = waiting.length > prerequisites.length ? `等 ${waiting.length} 项` : "";
  // A dependency hold says the same as the prerequisites above; acceptance is not a block.
  const queue = item.queueHold && item.queueHold !== "awaiting_acceptance" && !(item.queueHold === "dependency" && waiting.length)
    ? `队列暂停：${queueHolds[item.queueHold] ?? "原因待核对"}` : null;
  return { impact, prerequisites, remaining, queue };
}

/** The words for a Task's next step. */
export function blockedReasons(item: BlockFacts): string[] {
  const { impact, prerequisites, remaining, queue } = taskBlockage(item);
  const named = prerequisites.map(dependency => `「${dependency.title}」`).join("");
  return [impact, named ? `等待前置任务${named}${remaining}通过验收` : null, queue].filter((reason): reason is string => reason !== null);
}

/** The next step for one piece of work: blocked work names what holds it, rework after the consumer's answer says so; every other phase uses `workNextStep`. */
export function readerNextText(reader: TaskReaderState | null | undefined, actorId?: string, canRespond = false) {
  if (!reader) return null;
  switch (reader.kind) {
    case "followed":
      if (reader.nextTask.state === "done") return "回看已完成";
      if (reader.nextTask.state === "cancelled") return "回看取消，负责方待跟进";
      return "接下来 · " + reader.nextTask.title;
    case "acceptance":
    case "opinion": {
      const action = reader.kind === "acceptance" ? "验收" : "给意见";
      if (reader.consumer !== actorId) return "等 " + actorText(reader.consumer) + " " + action;
      return canRespond ? "轮到你" + action : "当前账号只有查看权限";
    }
    case "answered": return "意见已收到，等负责人处理";
    case "missing-question": return "等负责人补问题";
    case "purpose-unspecified": return "交付已登记 · 用途待确认";
    case "waiting-delivery": return "等当前交付";
    case "waiting-precondition": return "等验收前置满足";
  }
}

export function workItemNextStep(item: BlockFacts & Pick<LeaderWorkTask, "phase" | "consumerAnswer" | "personalHandoff">): string {
  const handoff = item.personalHandoff;
  if (handoff?.reviewBy) {
    if (item.phase === "blocked") return "由派单人核对个人回应，处理阻断后再继续";
    return handoff.state === "submitted" ? "由派单人核对个人提交的证据" : "由派单人核对退回原因并重新安排";
  }
  if (handoff?.state === "assigned" && item.phase === "awaiting_assignment") return "等待指定成员接手";
  if (handoff?.state === "accepted" && item.phase === "ready") return "等待指定成员提交证据";
  // Rework that follows the declared consumer's answer is not "check a failed result": the delivery was judged, nobody is owed an acceptance (defect a29100df).
  if (item.phase === "rework" && item.consumerAnswer) return `验收者已判 ${item.consumerAnswer}，不需要再验收；先在原任务安排返工并重新交付，新交付登记后才回到待验收`;
  const reasons = item.phase === "blocked" ? blockedReasons(item) : [];
  return reasons.length ? `${reasons.join("；")}；处理后再安排承接` : workNextStep(item.phase);
}

/** Who the current stage waits on, by kind (the task timing's waitingFor has the same kinds as `responsible`). */
export function waitingText(waitingFor: Pick<Responsible, "kind" | "id">, assignment: Assignment): string {
  return waitingFor.kind === "unknown" ? "等待对象未登记" : `等待${responsibleKind(waitingFor, assignment)}`;
}

// Acceptance relay (the task page's 交付与使用): stage, state and each step in plain words. Raw keys, actor ids and
// server reasons stay in the full-identifier layer.
export const relayStageLabel: Record<AcceptanceRelayView["stage"], string> = { candidate: "候选验收", formal: "正式复验" };
export const relayStateLabel: Record<AcceptanceRelayView["state"], string> = {
  pending: "等待投递或接手", linked: "消息已入队", blocked: "投递受阻", superseded: "已被替代", released: "已释放",
};
export const relayModeLabel: Record<AcceptanceRelayView["mode"], string> = { human: "指定的人", leader: "Leader", session: "业务智能体" };
const messageStates: Record<string, string> = {
  queued: "已排队", processing: "处理中", replied: "已回复", completed_without_reply: "已处理，未回复", failed: "处理失败",
  unknown: "结果未知", cancelled: "已撤回", manual_pending: "等人工转交",
};
const processingStates: Record<string, string> = {
  dispatching: "正在派发", running: "正在处理", unknown: "结果未知", completed: "处理结束", failed: "处理失败",
};
const observationResults: Record<string, string> = { used: "已使用", failed: "使用失败", notUsed: "未使用" };

/** One line per acceptance relay step; a value the workbench does not know reads as 状态未识别, never as its code. */
export function relayProgress(item: Pick<AcceptanceRelayView, "messageState" | "processingState" | "readActorId" | "humanReadAt" | "observationResult">): string {
  const message = item.messageState ? messageStates[item.messageState] ?? "状态未识别" : "尚未投递";
  const processing = item.processingState ? processingStates[item.processingState] ?? "状态未识别" : "尚未开始";
  const read = item.readActorId || item.humanReadAt ? "已记录" : "未记录";
  const used = item.observationResult ? observationResults[item.observationResult] ?? "状态未识别" : "尚未关联";
  return `消息${message} · 处理${processing} · 本人读取${read} · 使用${used}`;
}

/** Who the relay hands the acceptance to, by kind; the recipient's identity is in the full-identifier layer. */
export function relayRecipient(item: Pick<AcceptanceRelayView, "mode">): string {
  const who = relayModeLabel[item.mode] ?? "接收方";
  return `交给${/^[A-Za-z]/.test(who) ? " " : ""}${who}`;
}
