// The squads of a team file (组) as the service acts on them: which squad a Task belongs to, and what a squad's leader may decide. The right comes from
// the team file and from nowhere else: take the squad out and nobody holds it. Nothing here gives a principal `decisions`; entries that ask for that keep
// refusing a leader.
import { hasDecisionAuthority, hasPermission, type Command, type Principal, type Task } from "@evoloop/contracts";
import { DomainError, type Reader, type Transaction } from "@evoloop/contracts/ports";
import { squadDecides, squadLabel, squadPeople, type Member, type Squad, type SquadRight, type Team } from "@evoloop/contracts/team-spec";

/** What a leader may be let through with, and what `decides` has to say for it. `leader.notice.handle` needs no entry there: it is the leader's own post. */
const rightFor = { "task.start": "assign", "task.assignment.set": "assign", "task.assignment.release": "assign", "task.reopen": "rework", "task.close": "close",
  "leader.notice.handle": null } as const satisfies Partial<Record<Command["type"], SquadRight | null>>;
type LeaderCommand = Extract<Command, { type: keyof typeof rightFor }>;
const isLeaderCommand = (command: Command): command is LeaderCommand => Object.hasOwn(rightFor, command.type);
const inWords: Record<SquadRight, string> = { assign: "开工、派活、收回", rework: "退回重做", close: "关任务" };

export interface SquadLead { squad: Squad; lead: Member }
const fail = (message: string): never => { throw new DomainError("FORBIDDEN", message); };

/** The team as it is applied now. One this version cannot read gives nobody a right. */
async function teamNow(reader: Reader): Promise<Team | null> {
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
function squadOfAll(team: Team, members: readonly Member[]): Squad | null {
  const found = new Set(members.map(m => team.squads?.find(s => squadPeople(s).includes(m.name)) ?? null));
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * The one rule for which squad a Task belongs to: the squad of whoever does it now; nobody yet, the squad that all members of its Role are in.
 * null: none can be named (someone outside the team does it, or its Role is in two squads), so it is the coordinator's. `own`: it is the leader's
 * own work, which the coordinator decides about, not the leader.
 */
export async function squadOfTask(reader: Reader, team: Team, task: Pick<Task, "id" | "owner">): Promise<{ squad: Squad; own: boolean } | null> {
  const handoff = await reader.team?.handoff(task.id);
  const assignment = await reader.sessionAssignments?.getTaskSessionAssignment(task.id);
  const at = assignment && assignment.state !== "released" ? assignment.target : null;
  const members = team.members.filter(handoff?.state === "assigned" || handoff?.state === "accepted" ? m => !m.sessionId && m.actorId === handoff.recipientActorId
    : at ? m => at.kind === "owned" && m.sessionId === at.sessionId : m => m.roleId === task.owner);
  const squad = squadOfAll(team, members);
  return squad && { squad, own: members.some(m => m.name === squad.lead) };
}

/** Before the transaction, where nobody knows yet whose Task it is: whether this identity may be let on as a leader at all. */
export async function mayBeSquadLead(read: <T>(work: (reader: Reader) => Promise<T>) => Promise<T>, principal: Principal, command: Command): Promise<boolean> {
  return isLeaderCommand(command) && hasPermission(principal, command.projectId, "task") && !hasDecisionAuthority(principal, command.projectId, "task") &&
    !!ledBy(await read(teamNow), principal);
}

/** Under the project's lock, by the team and the Task as they are now: this leader may give this command, or it is said why not. */
export async function requireSquadLead(tx: Transaction, principal: Principal, input: Command): Promise<void> {
  const command = input as LeaderCommand, team = await teamNow(tx), led = ledBy(team, principal);
  if (!team || !led) return fail("团队文件里你不是组长了，这件事要有任务决定权的人来定。");
  const { squad, lead } = led, label = squadLabel(squad);
  if (command.type === "leader.notice.handle") {
    if (!command.packetId) return fail("组长处理通知要写明是哪一包：带上 packetId。");
    if ((await tx.leaderNoticePackets?.getLeaderNoticePacket(command.packetId))?.sessionId !== lead.sessionId) return fail("这一包通知不是送到你这里的，不能由你处理。");
    return;
  }
  const right = rightFor[command.type];
  if (!squadDecides(squad).includes(right)) return fail(`${label}的组长不能${inWords[right]}：团队文件里这个组的 decides 没有 ${right}。请统筹来定。`);
  const task = await tx.getTask(command.taskId);
  if (!task) throw new DomainError("NOT_FOUND", "Task was not found");
  const whose = await squadOfTask(tx, team, task);
  if (whose?.squad.name !== squad.name)
    return fail(`这件任务不归${label}，归${whose ? squadLabel(whose.squad) : "统筹"}。组长只能定自己组的任务；要别的组配合，建一件任务归给那个组。`);
  if (whose.own) return fail("这是你自己手里的活，由统筹定。");
  if (command.type !== "task.assignment.set") return;
  const { target } = command, people = squadPeople(squad);
  if (target.kind !== "owned" || !team.members.some(m => m.sessionId === target.sessionId && people.includes(m.name)))
    return fail(`只能派给${label}里绑了会话的人。要别的组配合，建一件任务归给那个组。`);
}

/** A leader does not bring another squad's Task, or the coordinator's, into the own squad by changing its Role; everybody else is as before. */
export async function assertNotTakenIntoSquad(tx: Transaction, principal: Principal, task: Pick<Task, "projectId" | "id" | "owner">, owner: string): Promise<void> {
  if (owner === task.owner || hasDecisionAuthority(principal, task.projectId, "task")) return;
  const team = await teamNow(tx), led = ledBy(team, principal);
  if (!team || !led || squadOfAll(team, team.members.filter(m => m.roleId === owner))?.name !== led.squad.name) return;
  if ((await squadOfTask(tx, team, task))?.squad.name !== led.squad.name)
    fail(`这件任务不归${squadLabel(led.squad)}，不能把职责改成你们组的。要接过来，请统筹改。`);
}
