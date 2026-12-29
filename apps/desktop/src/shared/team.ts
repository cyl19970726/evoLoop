import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { ChatTarget } from "./bridge";
import type { GoalMap } from "./goal-map";
import { signedBy, type TeamFile } from "./heard";

/** One row of 团队 in the sidebar: one resident agent. */
export interface TeamMember {
  /** Stable for this list: the seat, or for a role without one, the role. */
  id: string;
  name: string;
  roleId: string;
  /** Null: there is nobody to talk to yet. */
  chat: ChatTarget | null;
  /** The Session the chat reaches now. */
  sessionId: string | null;
  /** Null: not known. */
  state: ProjectSessionState | null;
  /** All open Sessions of this row, the one above included. */
  sessionIds: string[];
  /** What is wrong with how the engine works in the Session above, when it was last read. Absent when nothing is, or from an older service. */
  troubles?: SessionTrouble[];
  /** When the service asks the model again for what the Session above was told. Absent when nothing waits for that, or from an older service. */
  retryAt?: string;
  /** What the Session above runs on. Absent when the service does not say. */
  runtime?: { provider: "codex" | "claude"; model: string | null };
  /** The one who gives the others their work. */
  lead?: true;
  /** The Role's name, of a seat: several may share the Role. */
  roleName?: string;
}
/** The one row `id` stands for: a Session is one row's, and a Role only where one row has it. */
export function rowFor<M extends Pick<TeamMember, "roleId" | "sessionIds">>(id: string, members: readonly M[]): M | undefined {
  const sat = members.find(each => each.sessionIds.includes(id));
  if (sat) return sat;
  const of = members.filter(each => each.roleId === id);
  return of.length === 1 ? of[0] : undefined;
}
/** What the team file tells of identities: who is written with which, and the one the service's own notices are sent with. */
export type Identities = Pick<TeamFile, "members" | "sender">;
/**
 * What an identity is called, by the team file: the one who signs with it, by their row, else by the name written; of several of one duty, the duty;
 * of the service's notices, 系统. Undefined: not told. Only for one written as a word for the service: one that reads as a name already, as 走查 does,
 * stands as it is, and the name in the file is not put in its place.
 */
export function signedName(id: string, members: ReadonlyArray<Pick<TeamMember, "name" | "roleId" | "sessionIds">>, file: Identities | null | undefined): string | undefined {
  if (!file || !/^[\w.:-]+$/.test(id)) return undefined;
  if (id === file.sender) return "系统";
  const [first, ...others] = file.members.filter(one => one.actorId === id), list = members as readonly TeamMember[];
  if (!first) return undefined;
  if (!others.length) { const [row] = signedBy(list, file).get(id) ?? []; return list.find(each => each.id === row)?.name ?? first.name; }
  if (!others.every(one => one.roleId === first.roleId)) return undefined;
  // A role without a seat is one row under the role's own name.
  const of = list.find(each => each.roleId === first.roleId);
  return of && (of.roleName ?? (of.id === of.roleId ? of.name : undefined));
}
/** Whom the goal map writes by identity, where the service has no name for it: each such Task, and who that is. */
export function signedWaits(map: GoalMap, members: ReadonlyArray<Pick<TeamMember, "name" | "roleId" | "sessionIds">>, file: Identities | null | undefined): Array<[string, string]> {
  return map.tasks.flatMap(task => {
    const name = task.waitingActorId && task.waitingOn === task.waitingActorId ? signedName(task.waitingActorId, members, file) : undefined;
    return name ? [[task.id, name] as [string, string]] : [];
  });
}
/** The map with those names said; the very same one where there is none to say. */
export function withWaits(map: GoalMap, waits: ReadonlyArray<readonly [string, string]>): GoalMap {
  if (!waits.length) return map;
  const names = new Map(waits);
  return { ...map, tasks: map.tasks.map(task => names.has(task.id) ? { ...task, waitingOn: names.get(task.id)! } : task) };
}
/** What `id` is called here: by its row; a Role that several share by its own name, never by one of them or by its number; an identity as the
 *  team file has it. Undefined: not told. */
export function nameOf(id: string, members: ReadonlyArray<Pick<TeamMember, "name" | "roleId" | "sessionIds" | "roleName">>, file?: Identities | null): string | undefined {
  const row = rowFor(id, members);
  if (row) return row.name;
  // A list kept from before rows had the Role's name has none to give until it is read again.
  const of = members.find(each => each.roleId === id);
  return of ? of.roleName ?? "智能体" : signedName(id, members, file);
}
/** Whose model that is. One whose name says nothing here is called by it; without a name the engine's own is meant. */
export function vendorOf({ provider, model }: NonNullable<TeamMember["runtime"]>): string {
  const known = ([[/^(gpt|codex|o\d)/i, "ChatGPT"], [/claude|^(opus|sonnet|haiku|fable)/i, "Claude"], [/kimi|moonshot/i, "Kimi"], [/deepseek/i, "DeepSeek"]] as const).find(([name]) => model && name.test(model));
  return known?.[1] ?? model ?? (provider === "codex" ? "ChatGPT" : "Claude");
}
export interface TeamView { members: TeamMember[] }

/** The Sessions that wait for this person: they asked something and it is not answered. */
export function sessionsWaitingForYou(decisions: DecisionsForMe | null): Set<string> {
  const waiting = new Set<string>();
  for (const question of decisions?.sessionQuestions ?? []) waiting.add(question.sessionId);
  for (const item of decisions?.items ?? []) if (item.kind === "decision_request" && item.sessionId) waiting.add(item.sessionId);
  return waiting;
}
/** What waits for the person in these sessions, each by its id. */
export const waitingIn = (decisions: DecisionsForMe | null, sessions: readonly string[]): string[] => [
  ...(decisions?.sessionQuestions ?? []).filter(question => sessions.includes(question.sessionId)).map(question => question.id),
  ...(decisions?.items ?? []).flatMap(item => item.kind === "decision_request" && item.sessionId && sessions.includes(item.sessionId) ? [item.id] : []),
];
/** The questions of running Turns that have something to answer. */
export const askedNow = (decisions: DecisionsForMe) => (decisions.sessionQuestions ?? []).filter(question => question.questions.length > 0);
/** How many things wait for this person: the number beside 今天, and what 今天 draws under 等你. */
export const waitingCount = (decisions: DecisionsForMe): number => decisions.items.length + askedNow(decisions).length;
/** Without the requests whose time has passed: the service settles those by their default. */
export const stillWaiting = (decisions: DecisionsForMe, now: Date): DecisionsForMe =>
  ({ ...decisions, items: decisions.items.filter(item => item.kind !== "decision_request" || !item.expiresAt || Date.parse(item.expiresAt) > now.getTime()) });
