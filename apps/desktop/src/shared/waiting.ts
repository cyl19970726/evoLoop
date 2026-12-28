/**
 * How many things wait for a person, worked out one way for 今天, the number beside it, the project menu and the application's icon.
 */
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { Freshness } from "./bridge";
import type { GoalMapTask } from "./goal-map";
import type { ResourceTypes } from "./resources";
import { waitingCount } from "./team";

/** What of a Task the counting needs. */
export type Counted = Pick<GoalMapTask, "id" | "place" | "since" | "forYou">;
interface Reading<T> { data: T | null; freshness: Freshness }
type Missing = { code: string } | null | undefined;

/** The goal map says it waits for the person, or is for them now. */
export const forThePerson = (task: Pick<GoalMapTask, "place" | "forYou">): boolean => task.place === "waiting_you" || task.forYou;

/** The Tasks a decision or a question is listed for, each with when the first of them was asked: it stands there as the card of it. */
export function carded(decisions: DecisionsForMe | null | undefined): Map<string, string> {
  const asked = new Map<string, string>();
  for (const item of decisions?.items ?? []) if ((item.kind === "task_question" || item.kind === "decision_request") && item.taskId && !(asked.get(item.taskId)! <= item.at)) asked.set(item.taskId, item.at);
  return asked;
}

/**
 * The Tasks that wait for the person and are not already on the list: those the goal map says wait for them or are for them now (real use
 * agreed with them, its day come), without the ones a decision or a question about them is listed for. A question a Turn stopped to ask names no Task, so it takes none off the list.
 */
export function waitingTasks<T extends Counted>(map: { tasks: T[] } | null | undefined, decisions: DecisionsForMe | null | undefined): T[] {
  const listed = carded(decisions);
  // The longest wait first; one the service gives no time for comes last.
  return (map?.tasks ?? []).filter(task => forThePerson(task) && !listed.has(task.id)).sort((a, b) => (a.since ?? "9999").localeCompare(b.since ?? "9999"));
}

/**
 * The Tasks to list, given those listed before. The two readings arrive one after the other, and either alone misleads: the map that is in
 * first may hold a Task whose decision is still on its way, and the decisions may be in without the question just answered while the map is
 * from before the answer. So a Task is added only when the decisions are not being read and the map is the newest; until then what was
 * listed stays, less what is listed as a decision now. The first list waits for both to be read or to be known not to be. Null: not yet.
 */
export function settledTasks<T extends Counted>(before: readonly string[] | undefined, decisions: Reading<DecisionsForMe & { unconfirmed?: boolean }>, map: Reading<{ tasks: T[] }>): T[] | null {
  const all = waitingTasks(map.data, decisions.data);
  // `unconfirmed` (see `countable`): the Task of what was taken off is not waiting until the service says so.
  if (decisions.freshness !== "checking" && !decisions.data?.unconfirmed && (before ? map.freshness === "current" : map.freshness !== "checking")) return all;
  return before ? all.filter(task => before.includes(task.id)) : null;
}

/**
 * Whether a number may be given of what waits: all of it was read. A service that has no goal map is counted as before it had one.
 * `tasks`: null while the first list is not there yet.
 */
export function countable(decisions: (DecisionsForMe & { unconfirmed?: boolean }) | null, tasks: readonly unknown[] | null, map: { data: { truncated: boolean } | null; error?: Missing }, old: { decisions: boolean; map: boolean }): boolean {
  // `unconfirmed`: one was taken off here because its time is over by this computer's clock, and the service has not said so.
  if (!decisions || decisions.unconfirmed || old.decisions || !tasks) return false;
  return map.data ? !old.map && !map.data.truncated : map.error?.code === "HTTP_404" || map.error?.code === "FORBIDDEN";
}

/** The decisions and questions listed, the Tasks listed with them, and the stops to end. Null: no number is given. */
export const todayCount = (decisions: DecisionsForMe | null, tasks: readonly unknown[] | null, map: { data: { truncated: boolean } | null; error?: Missing }, old: { decisions: boolean; map: boolean }, stops: number): number | null =>
  countable(decisions, tasks, map, old) ? waitingCount(decisions!) + tasks!.length + stops : null;

/** `words`: the one signed in stopped it, and what they say next sets it going. Nothing is to be pressed. */
export type StopState = "words" | "provider" | "stuck" | "outdated" | "unreleasable" | "unpermitted" | "ready";

/** `code`: what the service answers to words said straight into the Session. Quota or login paused (`PROVIDER_HELD`) is not a thing a release ends. */
export function stopState(code: string | null, causeState: string | null, mayRelease: boolean | undefined, canRelease?: boolean | null): StopState {
  if (code === "PROVIDER_HELD") return "provider";
  // The service refuses to release over an outcome nobody knows.
  if (causeState === "unknown") return "stuck";
  if (canRelease === null) return "outdated";
  // A release is offered only on the service's word that it would do something: it may recover by itself, or that word was not read.
  if (canRelease !== true) return "unreleasable";
  return mayRelease === false ? "unpermitted" : "ready";
}

/**
 * What a reading says of a stop the team speaks of. An older one that does not say "stopped" is from before it, and says nothing: released,
 * stopped again and not read since looks like that.
 */
export const sinceStop = (read: Reading<ResourceTypes["recovery"]> | undefined): ResourceTypes["recovery"] | null =>
  read?.data && (read.freshness === "current" || read.data.gate?.phase === "blocked") ? read.data : null;

/** It comes back by itself, or is doing so: marked by the service while it is held, and plain without a mark in the three phases it is coming back in. */
export const comingBack = (phase: string | undefined, blocked: boolean, recovers: boolean | undefined): boolean =>
  blocked && !!recovers || phase === "retrying" || phase === "reworking" || phase === "message_pending";

/** What can be done about a stop, from what is read of it since. Null: not read. */
export function stateOfStop(known: ResourceTypes["recovery"] | null, mayRelease: boolean | undefined): StopState | null {
  if (!known) return null;
  if (known.onWords && known.gate?.phase === "blocked") return "words";
  if (known.unread) return null;
  // Who may not speak to it is told nothing of what holds it, only who can set it going.
  if (!known.hold && mayRelease === false && known.gate?.causeState !== "unknown") return "unpermitted";
  return stopState(known.hold?.code ?? null, known.gate?.causeState ?? null, mayRelease, known.hold?.canRelease);
}

/** That it stands still, and what stopped it in a few words: the one sentence for every place in 团队, and for a Task. Without a cause it says no more than that. */
export const stopWords = (cause: string | null | undefined): string => cause ? `停住了：${cause.replace(/^停了，/u, "")}` : "停住了";
