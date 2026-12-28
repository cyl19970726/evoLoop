/** What a Task waits for and from whom, as a line of 今天 says it (canvas board 124): 协作's words, with the name in them, to be pressed. */
import type { OpenWork } from "../../../shared/resources";
import type { GoalMapTask } from "../../../shared/goal-map";
import type { Item, Waits } from "../../../shared/steps";
import { named } from "../task/side";
import { besides, waitWords } from "../team/handed";

/** `name` null: nobody is named, and `before` says it all. */
export interface Awaits { before: string; name: string | null; after: string; /** What of them it is. */ waits: Waits | "answer" | null }
const then: Partial<Record<Waits | "answer", string>> = { try: "试", release: "上线", close: "关掉", assign: "派人", again: "重做", take: "接", check: "核对", answer: "回答" };

export function awaitsOf(task: OpenWork["tasks"][number], standing: GoalMapTask, titleOf: (id: string) => string | undefined): Awaits {
  const at = task.at, name = named(standing)!.waitingOn;
  if (!at) return name ? { before: "等", name, after: "", waits: null } : { before: "等别人", name: null, after: "", waits: null };
  // Something was asked of somebody besides the step it is at: as 协作 has it.
  const asked = standing.place === "waiting_other" && !standing.waitingTaskId && !!name && !at.person && at.why !== "unsound" && ["work", "turn", "hand", "again", "lead"].includes(at.waits);
  const waits = asked ? "answer" : at.waits, item: Item = { ...at, waits, key: task.id, taskId: task.id, title: task.title, yours: false, going: false, over: false };
  // What was sent back is to be made again, unless something else has to happen first: as 协作 has it.
  const after = !asked && at.back && !besides(item) ? "重做" : then[waits];
  if (name && !at.task && after) return { before: "等", name, after, waits };
  return { before: waitWords(item, name ? { name, it: name } : null, id => titleOf(id) ?? (id === standing.waitingTaskId ? name ?? undefined : undefined), false), name: null, after: "", waits };
}

/**
 * What comes next of one left alone, where that can be said without guessing (canvas board 124, on the page of the Task). `who`: whom it waits
 * for; `checks`: how many lines of acceptance the page lists under this; `releases`: whether it goes up once tried.
 */
export function nextStep(awaited: Awaits, at: NonNullable<OpenWork["tasks"][number]["at"]>, who: string | null, checks: number, releases: boolean): string | null {
  // It waits for another Task: gone on with once that one is done, where it still can be.
  if (at.task) return at.task.over || !at.task.title ? null : `“${at.task.title}”办完以后接着做`;
  if (!who) return null;
  const waits = awaited.after === "重做" ? "again" : awaited.waits;
  if (waits === "try") return checks ? `${who}照下面 ${checks} 条试一遍${releases ? "，都过了就上线" : ""}` : `${who}试一遍${releases ? "，过了就上线" : ""}`;
  // What could not be told to be done is looked at first: not said to be made again.
  const does = waits && !(waits === "again" && at.why === "unsound") ? comes[waits] : undefined;
  return does ? who + does : null;
}
const comes: Partial<Record<Waits | "answer", string>> = { release: "上线", close: "关掉", assign: "派给做的人", again: "重做", take: "接手", check: "核对", answer: "回答",
  work: "接着做", turn: "接着做", hand: "把做好的交上来" };
