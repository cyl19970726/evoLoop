// The squads of a team file (组) as the service acts on them: which squad a Task belongs to, and what a squad's leader may decide. The right comes from
// the team file and from nowhere else: take the squad out and nobody holds it. Nothing here gives a principal `decisions`; entries that ask for that keep
// refusing a leader.
import { hasDecisionAuthority, hasPermission, type Command, type Principal, type Task } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import { flowDurationMinutes } from "@evoloop/contracts/flow";
import type { LeaderNoticeKind } from "@evoloop/contracts/leader-notices";
import { squadDecides, squadLabel, squadPeople, squadUp, type Member, type Squad, type SquadRight, type Team } from "@evoloop/contracts/team-spec";

/** What a leader may be let through with, and what `decides` has to say for it. The two notice commands need no entry there: it is the leader's own post. */
const rightFor = { "task.start": "assign", "task.assignment.set": "assign", "task.assignment.release": "assign", "task.reopen": "rework", "task.close": "close",
  "leader.notice.handle": null, "leader.notice.raise": null } as const satisfies Partial<Record<Command["type"], SquadRight | null>>;
type LeaderCommand = Extract<Command, { type: keyof typeof rightFor }>;
const isLeaderCommand = (command: Command): command is LeaderCommand => Object.hasOwn(rightFor, command.type);
const inWords: Record<SquadRight, string> = { assign: "开工、派活、收回", rework: "退回重做", close: "关任务" };

export interface SquadLead { squad: Squad; lead: Member }
const fail = (message: string): never => { throw new DomainError("FORBIDDEN", message); };

/** The team as it is applied now. One this version cannot read gives nobody a right, and no leader any notice. */
export async function teamNow(reader: Reader): Promise<Team | null> {
  try { return (await reader.team?.current())?.spec ?? null; }
  catch (error) { if (error instanceof DomainError && error.code === "TEAM_UNREADABLE") return null; throw error; }
}
/** The squad this identity leads. The file lets no leader share an identity with another member, and nobody be in two squads. */
function ledBy(team: Team | null, principal: Principal): SquadLead | null {
  if (principal.origin === "hub") return null;
  for (const squad of team?.squads ?? []) {
    const lead = squad.lead === undefined ? undefined : team!.members.find(m => m.name === squad.lead);
    if (lead?.sessionId && lead.actorId === principal.actorId) return { squad, lead };
  }
  return null;
}
/** The leader of the squad this Session is in; null: in none, in one without a leader, or it is the leader's own. */
export function leaderOverSession(team: Team | null, sessionId: string): SquadLead | null {
  const member = team?.members.find(m => m.sessionId === sessionId), squad = member && team!.squads?.find(s => s.lead !== undefined && squadPeople(s).includes(member.name));
  const lead = squad && team!.members.find(m => m.name === squad.lead);
  return squad && lead?.sessionId && lead !== member ? { squad, lead } : null;
}
/** How long what stands still is the leader's before the coordinator is told too. */
export const stuckMinutes = (squad: Squad): number => flowDurationMinutes(squadUp(squad)!.stuck);
function squadOfAll(team: Team, members: readonly Member[]): Squad | null {
  const found = new Set(members.map(m => team.squads?.find(s => squadPeople(s).includes(m.name)) ?? null));
  return found.size === 1 ? [...found][0]! : null;
}

/** What says whose a Task is: its Role, the personal handoff as it stands, and the assignment. */
export interface TaskPlace {
  owner: string;
  handoff: { state: string; recipientActorId: string } | null;
  assignment: { state: string; target: { kind: string; sessionId?: string | undefined }; recipientActorId: string | null } | null;
}
/**
 * The one rule for which squad a Task belongs to: the squad of whoever does it now; nobody yet, the squad that all members of its Role are in.
 * null: none can be named (someone outside the team does it, or its Role is in two squads), so it is the coordinator's. `own`: it is the leader's
 * own work, which the coordinator decides about, not the leader. A member who was given another Session since still does it: the assignment keeps the
 * Session it was made for, so the identity that took it is asked next.
 */
export function squadOfPlace(team: Team, place: TaskPlace): { squad: Squad; own: boolean } | null {
  const members = membersAt(team, place), squad = squadOfAll(team, members);
  return squad && { squad, own: members.some(m => m.name === squad.lead) };
}
/** Who does it now, by that same rule: one member, or everybody of its Role while nobody has it. */
export function membersAt(team: Team, { owner, handoff, assignment }: TaskPlace): Member[] {
  const at = assignment && assignment.state !== "released" ? assignment.target : null;
  return team.members.filter(handoff?.state === "assigned" || handoff?.state === "accepted" ? m => !m.sessionId && m.actorId === handoff.recipientActorId
    : !at ? m => m.roleId === owner
    : at.kind !== "owned" ? () => false
    : team.members.some(m => m.sessionId === at.sessionId) ? m => m.sessionId === at.sessionId : m => m.actorId === assignment!.recipientActorId);
}
export async function squadOfTask(reader: Reader, team: Team, task: Pick<Task, "id" | "owner">): Promise<{ squad: Squad; own: boolean } | null> {
  return squadOfPlace(team, { owner: task.owner, handoff: await reader.team?.handoff(task.id) ?? null, assignment: await reader.sessionAssignments?.getTaskSessionAssignment(task.id) ?? null });
}

/** Before the transaction, where nobody knows yet whose Task it is: whether this identity may be let on as a leader at all. */
export async function mayBeSquadLead(read: <T>(work: (reader: Reader) => Promise<T>) => Promise<T>, principal: Principal, command: Command): Promise<boolean> {
  return isLeaderCommand(command) && hasPermission(principal, command.projectId, "task") && !hasDecisionAuthority(principal, command.projectId, "task") &&
    !!ledBy(await read(teamNow), principal);
}

/**
 * By the team and the Task as they are now: this leader may give this command, or it is said why not. Asked twice: before anything is done for the
 * command (a dispatch may start trying an ability, which is a real Turn), and again under the project's lock, which is what counts.
 */
export async function requireSquadLead(reader: Reader, principal: Principal, input: Command): Promise<void> {
  const command = input as LeaderCommand, team = await teamNow(reader), led = ledBy(team, principal);
  if (!team || !led) return fail(command.type === "leader.notice.raise" ? "只有组长能把通知交给统筹：团队文件里你不是组长。" : "团队文件里你不是组长了，这件事要有任务决定权的人来定。");
  const { squad, lead } = led, label = squadLabel(squad);
  if (command.type === "leader.notice.handle" || command.type === "leader.notice.raise") {
    if (!command.packetId) return fail("组长处理通知要写明是哪一包：带上 packetId。");
    if ((await reader.leaderNoticePackets?.getLeaderNoticePacket(command.packetId))?.sessionId !== lead.sessionId) return fail("这一包通知不是送到你这里的，不能由你处理。");
    return;
  }
  const right = rightFor[command.type];
  if (!squadDecides(squad).includes(right)) return fail(`${label}的组长不能${inWords[right]}：团队文件里这个组的 decides 没有 ${right}。请统筹来定。`);
  const task = await reader.getTask(command.taskId);
  if (!task) throw new DomainError("NOT_FOUND", "Task was not found");
  const whose = await squadOfTask(reader, team, task);
  if (whose?.squad.name !== squad.name)
    return fail(`这件任务不归${label}，归${whose ? squadLabel(whose.squad) : "统筹"}。组长只能定自己组的任务；要别的组配合，建一件任务归给那个组。`);
  if (whose.own) return fail("这是你自己手里的活，由统筹定。");
  // Sending back is not taking back: what was called off stays off until the one who may call it off says otherwise.
  if (command.type === "task.reopen" && task.state === "cancelled") return fail("这件任务取消了，要不要重开由统筹定。");
  if (command.type === "task.close") {
    const deliveries = await reader.listDeliveries(task.id), delivery = deliveries.find(d => d.id === command.deliveryId) ?? deliveries.at(-1);
    if (delivery && (delivery.submittedByActorId ?? delivery.actorId) === principal.actorId) return fail("这一份是你自己交的，由统筹来关。");
  }
  if (command.type !== "task.assignment.set") return;
  const { target, recipientActorId } = command, people = squadPeople(squad);
  if (target.kind !== "owned" || !team.members.some(m => m.sessionId === target.sessionId && people.includes(m.name) && (recipientActorId ?? m.actorId) === m.actorId))
    return fail(`只能派给${label}里绑了会话的人。要别的组配合，建一件任务归给那个组。`);
}

/**
 * Whom each kind of notice goes to first. `coordinator`: the leader has no right to mend it (a line or schedule that stopped, a Session that keeps failing,
 * nobody who can try the work), or it asks for the owner. The others go to the squad's leader and differ in how long that may take. A new kind has to be
 * put somewhere here before it compiles.
 */
const noticeClass: Record<LeaderNoticeKind, "coordinator" | "work" | "stuck" | "again" | "used"> = {
  task_todo: "work", delivery: "work", observation: "work", close_ready: "work",
  run_without_submission: "stuck", run_submission_blocked: "stuck", task_blocker: "stuck", task_question: "stuck", line_confirmation_returned: "stuck",
  task_attention: "stuck", check_not_started: "stuck", check_not_recorded: "stuck",
  observation_failed: "again", condition_failed_repeatedly: "again", rework_not_converging: "again",
  observation_used: "used",
  line_entry_suspended: "coordinator", direct_dispatch_blocked: "coordinator", direct_circuit_open: "coordinator", schedule_skips_escalated: "coordinator",
  session_repeated_failure: "coordinator", acceptance_blocked: "coordinator", review_needs_owner: "coordinator", squad_raised: "coordinator",
};
export const leaderHearsFirst = (kind: LeaderNoticeKind): boolean => noticeClass[kind] !== "coordinator";
/** The kinds that say a Task stands still, whoever hears of it first. */
export const standsStillKinds: readonly LeaderNoticeKind[] = [...(Object.keys(noticeClass) as LeaderNoticeKind[]).filter(kind => noticeClass[kind] === "stuck"),
  "line_entry_suspended", "direct_dispatch_blocked", "session_repeated_failure", "acceptance_blocked", "review_needs_owner"];
export const squadNoticeKinds = (Object.keys(noticeClass) as LeaderNoticeKind[]).filter(leaderHearsFirst);
const WORK_HOURS = 4, UNREACHABLE_SECONDS = 10 * 60;
/**
 * Whether the coordinator is told of a leader's notice now, and as what. `out`: the leader has not been reachable for ten minutes and never got it.
 * `squad` is null when the team has it no longer (or it has no leader any more): what that leader still held is due by the times nobody set.
 */
export function raiseNow(notice: { kind: LeaderNoticeKind; waitedSeconds: number }, squad: Squad | null, out: boolean): "unhandled" | "unreachable" | "used" | null {
  const of = noticeClass[notice.kind], up = (squad && squadUp(squad)) ?? { stuck: "1h", again: "daily", done: "daily" };
  if (of === "coordinator") return null;
  if (of === "used") return up.done === "now" ? "used" : null;
  const minutes = of === "stuck" ? flowDurationMinutes(up.stuck) : of === "again" && up.again !== "daily" ? flowDurationMinutes(up.again) : WORK_HOURS * 60;
  if (notice.waitedSeconds >= minutes * 60) return out ? "unreachable" : "unhandled";
  return out && of === "stuck" && notice.waitedSeconds >= UNREACHABLE_SECONDS ? "unreachable" : null;
}

/**
 * Nobody in a squad that has a leader brings another squad's Task, or the coordinator's, into it by changing the Role: the leader could then decide about
 * it. Not the leader's members either, whom the leader can always ask. Giving a Task away, and whoever has decision authority, is as before.
 */
export async function assertNotTakenIntoSquad(reader: Reader, principal: Principal, command: Extract<Command, { type: "task.update" }>): Promise<void> {
  const task = await reader.getTask(command.taskId);
  if (!task || command.owner === task.owner || hasDecisionAuthority(principal, command.projectId, "task")) return;
  const team = await teamNow(reader), into = team && squadOfAll(team, team.members.filter(m => m.roleId === command.owner));
  if (!into || into.lead === undefined || !team.members.some(m => m.actorId === principal.actorId && squadPeople(into).includes(m.name))) return;
  if ((await squadOfTask(reader, team, task))?.squad.name !== into.name)
    fail(`这件任务不归${squadLabel(into)}，不能把职责改成你们组的。要接过来，请统筹改。`);
}
