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

/** `at`: when the list was last written. `before`: what was known of it; none: it is seen for the first time, and says nothing of when. */
export function timeSteps(before: StepTimes | undefined, steps: readonly PlanStep[], at: number): StepTimes {
  const next: StepTimes = { words: steps.map(step => step.words), state: steps.map(step => step.state), from: [], ms: [] };
  steps.forEach((step, index) => {
    // Another step where this one stood is not this one.
    const same = before?.words[index] === step.words, was = same ? before.state[index] : before ? "pending" : undefined;
    const from = was === "pending" && step.state === "inProgress" ? at : same ? before.from[index] ?? null : null;
    next.from.push(from);
    next.ms.push(step.state !== "completed" ? null : was !== "completed" && from !== null ? at - from : same ? before.ms[index] ?? null : null);
  });
  return next;
}
