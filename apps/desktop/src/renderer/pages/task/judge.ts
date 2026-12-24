/** What the marks of the places are recorded as. */
import type { TaskDetail } from "@evoloop/contracts";
import type { TaskMarks } from "../../../shared/task-check";
import type { Place } from "./model";

/** A place as the person marked it: `wrong` null is "seen", else their own words. */
export interface Said { number: number; wrong: string | null }

/** A place as it stands on the page. */
export type Looked = Place & { recorded: boolean; state: "passed" | "failed" | null };

/**
 * How the places stand, and what a hand-in would carry. `writing`: the place whose words are being typed. `taken`: recorded by the service
 * and not yet in what is read.
 */
export function handInOf(places: readonly Place[], marks: TaskMarks | null, writing: number | null, taken: ReadonlyMap<number, string | null> | null = null) {
  const looked: Looked[] = places.map(place => {
    const recorded = !!place.mine || !!taken?.has(place.number), marked = marks?.[place.number];
    const state = place.mine ?? (taken?.has(place.number) ? taken.get(place.number) === null ? "passed" as const : "failed" as const
      : marked?.seen ? "passed" as const : marked && marked.words.trim() && writing !== place.number ? "failed" as const : null);
    const words = place.said ?? taken?.get(place.number) ?? (marked && !marked.seen ? marked.words : null);
    return { ...place, recorded, state, said: state === "failed" ? words : null };
  });
  // Sent back once, the delivery is the author's again: there is nothing more to say of it.
  const closed = looked.some(place => place.recorded && place.state === "failed") || looked.every(place => place.recorded);
  const said: Said[] = looked.filter(place => place.state && !place.recorded).map(place => ({ number: place.number, wrong: place.state === "failed" ? place.said : null }));
  // Words typed for a place and not yet said to be wrong: that is said one way or the other first, or they would be left out and lost.
  const unsaid = looked.filter(place => {
    const marked = marks?.[place.number];
    return !place.state && writing === place.number && !!marked && !marked.seen && !!marked.words.trim();
  }).map(place => place.number);
  return { looked, closed, said, unsaid };
}

/**
 * The one record a hand-in makes. Nothing wrong and every place seen: that is the acceptance. Something wrong: a failure with the person's
 * words, and the service sends the work back to its author — once for a delivery. Neither: there is nothing to hand in. A record of "only
 * partly looked at" is never made, for a Task that goes through a flow takes it as sent back. Number 0: the Task has nothing written to try.
 */
export function observationOf(detail: Pick<TaskDetail, "task" | "proposal">, delivery: { id: string }, places: readonly Place[], me: string, said: readonly Said[]) {
  const { task, proposal } = detail, line = (words: string) => words.replace(/\s+/g, " ").trim();
  const wrong = new Map(said.flatMap(item => item.wrong === null ? [] : [[item.number, line(item.wrong)] as const]));
  const seen = new Set(said.filter(item => item.wrong === null).map(item => item.number));
  const all = !wrong.size && places.every(place => seen.has(place.number) || place.mine === "passed");
  if (!wrong.size && !all) return null;
  const reason = wrong.size ? [...wrong].map(([number, words]) => places.length > 1 && number ? `第 ${number} 处：${words}` : words).join("；")
    : places.length ? `${places.length} 处都看到了` : "看到了";
  return {
    type: "observation.record" as const, taskId: task.id, deliveryId: delivery.id, observer: me, observerKind: "human" as const,
    result: wrong.size ? "failed" as const : "used" as const,
    evidence: "在客户端任务页逐处看的", reason,
    ...places.length ? { conditionResults: places.map(place => wrong.has(place.number) ? { number: place.number, result: "failed" as const, reason: wrong.get(place.number)! }
      : { number: place.number, result: all || seen.has(place.number) ? "passed" as const : "notChecked" as const }) } : {},
    // A named person's formal acceptance is of this revision of the Task, as it stood when it was read.
    ...proposal?.acceptanceMode === "human_required" ? { acceptanceBaseline: { taskRevisionId: task.currentRevisionId, expectedVersion: task.version } } : {},
  };
}
