/**
 * What the card in a chat and the lines of 今天 say of a Task. Where it stands is the goal map's word alone, so that they and 目标与任务 say the
 * same; the rest is from its own record. Nothing here is guessed: a fact that is not there is not said.
 */
import type { TaskDetail } from "@evoloop/contracts";
import type { GoalMapTask, TaskPlace } from "../../shared/goal-map";
import { colourOf, placeOf } from "./goals/look";
import { acceptedNow } from "./task/model";

export interface TaskStep { name: string; state: "done" | "now" | "bad" | "ahead"; at: string | null }
export interface TaskFacts {
  /** `place`: whose colours it is in; null: the goal map has not said. */
  status: { words: string; place: TaskPlace | null };
  /** Of the newest delivery. */
  check: "通过" | "没通过" | null;
  /** Somebody really used it and it served: a passed acceptance is not that. */
  used: boolean;
  /** Empty for a cancelled Task: there is no way left to go. */
  steps: TaskStep[];
}

const newest = <T extends { createdAt: string }>(items: readonly T[] | undefined): T | undefined =>
  items?.reduce<T | undefined>((best, item) => !best || item.createdAt >= best.createdAt ? item : best, undefined);

export function taskFacts(detail: Pick<TaskDetail, "task" | "revision" | "proposal" | "deliveries" | "observations" | "closures" | "completion">,
  standing: Pick<GoalMapTask, "place" | "closed" | "forYou" | "again" | "stopped" | "waitingOn"> | null): TaskFacts {
  const { task } = detail, delivery = newest(detail.deliveries), closure = newest(detail.closures);
  const used = standing?.place === "used", checkFailed = delivery?.technicalResult === "failed";
  // What was tried of an older delivery says nothing about a newer one.
  const tried = newest(detail.completion?.liveUse?.records.filter(item => !delivery || item.deliveryId === delivery.id));
  const done = task.state === "done";
  const status: TaskFacts["status"] = standing ? { words: placeOf(standing), place: colourOf(standing) } : { words: "还没读到", place: null };
  const steps: TaskStep[] = [];
  const add = (name: string, passed: boolean, at: string | null = null, bad = false) =>
    steps.push({ name, state: bad ? "bad" : passed || done ? "done" : "ahead", at });
  if (task.state !== "cancelled") {
    add("开工", task.state !== "todo" || !!delivery);
    add("交付", !!delivery, delivery?.createdAt ?? null);
    add("检查", delivery?.technicalResult === "passed", null, checkFailed);
    // The acceptance and real use are two things: a Task may wait for the one with the other still far off.
    const wanted = (detail.completion?.boundary ?? detail.proposal?.completionBoundary) === "used" || used, unserved = tried?.result === "bad";
    // A delivery somebody really used was accepted before: sent back by that use, nobody is accepting it. One that asks only for delivery
    // is past it once the acceptance is on this delivery, as its page judges it, wherever the map says it waits next.
    const accepted = standing?.place === "handed_over" || used || unserved || acceptedNow(detail, standing);
    if (detail.proposal?.useRequired || wanted) add("验收", accepted, null, standing?.place === "rework" && !unserved);
    if (wanted) steps.push({ name: "真用过", state: used ? "done" : unserved ? "bad" : "ahead", at: tried?.usedAt ?? null });
    add("完成", done, closure?.createdAt ?? null);
    const next = steps.find(step => step.state !== "done");
    // Whose turn the acceptance is cannot be told while the map has not said where the Task stands.
    if (next?.state === "ahead" && task.state === "in_progress" && (standing || next.name !== "验收")) next.state = "now";
  }
  return { status, check: delivery ? checkFailed ? "没通过" : "通过" : null, used, steps };
}
