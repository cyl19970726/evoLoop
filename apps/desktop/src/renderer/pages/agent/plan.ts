/** What an agent has listed to do in a Turn, as the service writes it: one line a step, "1. [completed] …", and words of its own beside them. */
export interface PlanStep { state: "pending" | "inProgress" | "completed" | "unknown"; words: string }

const line = /^\d+\.\s\[(pending|inProgress|completed|unknown)\]\s(.+)$/;

export function planOf(body: string): { steps: PlanStep[]; rest: string } {
  const lines = body.split("\n").map(each => each.trim());
  return { steps: lines.flatMap(each => { const match = line.exec(each); return match ? [{ state: match[1] as PlanStep["state"], words: match[2]! }] : []; }),
    rest: lines.filter(each => !line.test(each)).join("\n").trim() };
}

/** When each step of a list was seen to begin and how long it took. What was not seen to begin has no time of its own: none is made up. */
export interface StepTimes { words: string[]; state: PlanStep["state"][]; from: Array<number | null>; ms: Array<number | null> }

/**
 * `at`: when the list was last written. `before`: what was known of it; none: it is seen for the first time, and says nothing of when. A step is known
 * by its words, wherever it stands. Two steps done since the last look: writes went by unseen, and `at` is not when either began or ended.
 */
export function timeSteps(before: StepTimes | undefined, steps: readonly PlanStep[], at: number): StepTimes {
  const next: StepTimes = { words: steps.map(step => step.words), state: steps.map(step => step.state), from: [], ms: [] };
  const taken = new Set<number>();
  const found = steps.map(step => {
    const index = before ? before.words.findIndex((words, at) => words === step.words && !taken.has(at)) : -1;
    if (index >= 0) taken.add(index);
    return index;
  });
  // The one under way is gone by its words: a new one may be the same step said otherwise, and did not begin now.
  const reworded = !!before && before.state.some((state, index) => state === "inProgress" && !taken.has(index));
  const was = found.map(index => index >= 0 ? before!.state[index] : before && !reworded ? "pending" : undefined);
  const missed = steps.filter((step, index) => step.state === "completed" && was[index] !== undefined && was[index] !== "completed").length > 1;
  steps.forEach((step, index) => {
    const old = found[index]!, began = was[index] === "pending" && step.state === "inProgress";
    const from = began ? missed ? null : at : old >= 0 ? before!.from[old] ?? null : null;
    const ended = step.state === "completed" && was[index] !== "completed";
    next.from.push(from);
    next.ms.push(step.state !== "completed" ? null : ended ? from !== null && !missed ? at - from : null : old >= 0 ? before!.ms[old] ?? null : null);
  });
  return next;
}
