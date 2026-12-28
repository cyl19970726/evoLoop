/** What stands beside a Task spread over the window: whose turn it is, who has to do with it, and whether its first words are set larger. */
import { pullRequestUrl } from "@evoloop/contracts";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import type { GoalMap, GoalMapTask } from "../../../shared/goal-map";
import { signedName, stillWaiting, type Identities, type TeamMember } from "../../../shared/team";
import { askedOf } from "../today/order";
import type { Facts } from "./model";

export interface Turn { who: string; /** What the person is to do, when it is theirs and something says what. */ what: string | null; mine: boolean; /** Another Task that is waited for. */ taskId: string | null;
  /** Where it is done, when that is not where the two columns already stand. */ side?: "chat" }

/** Where a question that waits for me stands: a card of this page, or one in the conversation of the seat that has the Task. */
export type Asked = "card" | "chat" | null;

/**
 * Whether that conversation draws a question that is this Task's. Only one that says so: a conversation may be about many things, and what was
 * asked without naming a Task is shown in today's list and in that conversation, not here.
 */
export function askedInChat(decisions: DecisionsForMe | null | undefined, sessions: ReadonlyArray<string>, taskId: string, now: Date): boolean {
  if (!decisions) return false;
  const mine = new Set(sessions);
  return (stillWaiting(decisions, now).sessionQuestions ?? []).some(question => question.taskId === taskId && mine.has(question.sessionId) && question.questions.length > 0);
}

/** The pull request address in a hand-in, cut after the number: whatever stands behind it, it is that one, of that repository. */
export const addressIn = (artifactRef: string): string | null => pullRequestUrl(/^.*?\/pull\/\d+/i.exec(artifactRef.trim())?.[0] ?? "");

export const repository = (address: string) => address.replace(/^https?:\/\//i, "").split("/").slice(0, 3).join("/").toLowerCase();

/** The Task's linked pull requests. The service reads each by number in this Project's repository: one the hand-ins name of another's is not it. */
export function linkedOf(items: ReadonlyArray<{ number: number; snapshot: { url: string } | null }>, deliveries: ReadonlyArray<{ artifactRef: string }>): Array<{ number: number; url: string | null }> {
  return items.map(item => ({ number: item.number, url: item.snapshot?.url ?? null })).filter(({ number, url }) => {
    const named = deliveries.filter(each => pullRequestNumberOf(each.artifactRef) === number).map(each => addressIn(each.artifactRef));
    return !url || !named.length || !named.every(address => !!address && repository(address) !== repository(url));
  });
}

const identifier = /[0-9a-f]{8}-[0-9a-f]{4}-/i;

/** The map falls back to an identifier where it has no name: written into a sentence, that is 别人. */
export const named = (standing: GoalMapTask | null): GoalMapTask | null =>
  standing?.waitingOn && identifier.test(standing.waitingOn) ? { ...standing, waitingOn: "别人" } : standing;

/**
 * One only, the first that holds. `standing` is the goal map's entry, null when the map is not read or older than the Task: then nothing is said.
 * `asked`: a question or a decision of this Task waits for an answer, and where.
 */
export function whoseTurn(detail: Facts, me: string, standing: GoalMapTask | null, titleOf: (taskId: string) => string | undefined, asked: Asked,
  /** As `stepsOf` takes it: the bar and this say the same of a try. */ tried?: string | null): Turn | null {
  const { state } = detail.task;
  if (!standing || state === "done" || state === "cancelled" || standing.closed || standing.place === "used" || standing.place === "cancelled") return null;
  // A question waits for me wherever the map has the Task: sent back, it says the turn is somebody else's.
  if (asked) return { who: "你", what: "回答问题", mine: true, taskId: null, ...(asked === "chat" ? { side: "chat" as const } : {}) };
  if (standing.forYou) {
    const todo = askedOf(detail, me, standing), look = todo === "验收" || todo === null;
    return { who: "你", what: look && detail.proposal?.acceptancePurpose === "opinion" ? "给意见" : todo, mine: true, taskId: null };
  }
  if (tried !== undefined) return tried ? { who: tried, what: null, mine: false, taskId: null } : null;
  const other = standing.waitingTaskId ? titleOf(standing.waitingTaskId) : undefined;
  if (other) return { who: other, what: null, mine: false, taskId: standing.waitingTaskId };
  // A real use of mine whose day has not come is nobody's turn yet: the step says when and where, and my own name is not waited for.
  if (standing.place === "handed_over" && detail.completion?.liveUse?.plan?.by === me) return null;
  // The map falls back to the identifier where it has no name.
  return standing.waitingOn && !identifier.test(standing.waitingOn) ? { who: standing.waitingOn, what: null, mine: false, taskId: null } : null;
}

/** As the sidebar calls it. Null: nobody here answers to it, and an identifier is not written. */
export function knownName(id: string, me: string, members: ReadonlyArray<Pick<TeamMember, "name" | "roleId" | "sessionIds">>, file?: Identities | null): string | null {
  if (id === me) return "你";
  // One identity may be several seats': then nobody is named, rather than the wrong one. A Session is one seat's.
  const sat = members.filter(each => each.sessionIds.includes(id)), answering = sat.length ? sat : members.filter(each => each.roleId === id);
  if (answering.length) return answering.length === 1 ? answering[0]!.name : null;
  // A schedule writes under an identifier of its own.
  if (id.startsWith("schedule:")) return "日程";
  return signedName(id, members, file) ?? (identifier.test(id) ? null : id.replace(/^(?:role|agent)-/, ""));
}

/** Who wrote it down (by the first wording: not read, not told), who does it, who is to try it. A row without a name is left out. */
export function peopleOf(detail: Facts, revisions: ReadonlyArray<{ actorId: string }> | null, name: (id: string) => string | null): Array<[string, string]> {
  const rows: Array<[string, string | undefined | null]> = [["登记", revisions?.[0]?.actorId], ["做", detail.task.owner], ["来试", detail.proposal?.consumer]];
  return rows.flatMap(([label, id]) => { const who = id ? name(id) : null; return who ? [[label, who] as [string, string]] : []; });
}

/** One short paragraph at the start is set larger, where it stands; nothing is summed up for anybody. */
export function leadFirst(content: string): boolean {
  const first = content.trim().split(/\n\s*\n/)[0] ?? "";
  return first.length > 0 && first.length <= 80 && !first.includes("\n") && !/^(#|[-*+] |\d+[.)、] ?|>|```|~~~|\||!\[|<)/.test(first);
}

/** What a Task waits for and what waits for it, as the goal map has them. `unread`: how many it waits for are not in the map; `more`: the map
 *  did not read all, so there may be others waiting for it. */
export interface Neighbours { before: GoalMapTask[]; unread: number; after: GoalMapTask[]; more: boolean }

/** Null: there is nothing on either side to show, or the service does not say (one from before), which is not that there are none. */
export function neighboursOf(map: GoalMap | null | undefined, taskId: string): Neighbours | null {
  const here = map?.tasks.find(task => task.id === taskId);
  if (!map || !here?.dependsOn) return null;
  const byId = new Map(map.tasks.map(task => [task.id, task]));
  const before = here.dependsOn.flatMap(id => byId.get(id) ?? []), unread = here.dependsOn.length - before.length;
  const after = map.tasks.filter(task => task.dependsOn?.includes(taskId));
  return before.length || unread || after.length || map.truncated ? { before, unread, after, more: map.truncated } : null;
}
