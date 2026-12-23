/** What the stored facts of a Task say, for the card in a chat and the lines of 今天. Nothing here is guessed: a fact that is not there is not said. */
import type { TaskDetail } from "@evoloop/contracts";

export type Tone = "working" | "good" | "bad" | "idle";
export interface TaskStep { name: string; state: "done" | "now" | "bad" | "ahead"; at: string | null }
export interface TaskFacts {
  status: { words: string; tone: Tone };
  /** Of the newest delivery. */
  check: "通过" | "没通过" | null;
  /** Somebody who was to use it did. */
  used: boolean;
  /** Empty for a cancelled Task: there is no way left to go. */
  steps: TaskStep[];
}

const newest = <T extends { createdAt: string }>(items: readonly T[] | undefined): T | undefined =>
  items?.reduce<T | undefined>((best, item) => !best || item.createdAt >= best.createdAt ? item : best, undefined);

export function taskFacts(detail: Pick<TaskDetail, "task" | "proposal" | "deliveries" | "observations" | "closures">): TaskFacts {
  const { task } = detail, delivery = newest(detail.deliveries), closure = newest(detail.closures);
  // What was seen of an older delivery says nothing about a newer one.
  const seen = newest(detail.observations?.filter(item => !delivery || item.deliveryId === delivery.id));
  const used = seen?.result === "used", broke = seen?.result === "failed", checkFailed = delivery?.technicalResult === "failed";
  const done = task.state === "done";
  const status: TaskFacts["status"] = done ? { words: used ? "完成了，用过了" : "完成了", tone: "good" }
    : task.state === "cancelled" ? { words: "取消了", tone: "idle" }
    : broke ? { words: "用的时候出了问题", tone: "bad" }
    : checkFailed ? { words: "检查没过", tone: "bad" }
    : delivery ? { words: "交付了，等验收", tone: "working" }
    : task.state === "in_progress" ? { words: "在做", tone: "working" }
    : { words: "还没开始", tone: "idle" };
  const steps: TaskStep[] = [];
  const add = (name: string, passed: boolean, at: string | null = null, bad = false) =>
    steps.push({ name, state: bad ? "bad" : passed || done ? "done" : "ahead", at });
  if (task.state !== "cancelled") {
    add("开工", task.state !== "todo" || !!delivery);
    add("交付", !!delivery, delivery?.createdAt ?? null);
    add("检查", delivery?.technicalResult === "passed", null, checkFailed);
    if (detail.proposal?.useRequired || seen) steps.push({ name: "有人用过", state: used ? "done" : broke ? "bad" : "ahead", at: seen?.createdAt ?? null });
    add("完成", done, closure?.createdAt ?? null);
    const next = steps.find(step => step.state !== "done");
    if (next?.state === "ahead" && task.state === "in_progress") next.state = "now";
  }
  return { status, check: delivery ? checkFailed ? "没通过" : "通过" : null, used, steps };
}
