/** What an agent has listed to do in a Turn, as the service writes it: one line a step, "1. [completed] …", and words of its own beside them. */
export interface PlanStep { state: "pending" | "inProgress" | "completed" | "unknown"; words: string }

const line = /^\d+\.\s\[(pending|inProgress|completed|unknown)\]\s(.+)$/;

export function planOf(body: string): { steps: PlanStep[]; rest: string } {
  const lines = body.split("\n").map(each => each.trim());
  return { steps: lines.flatMap(each => { const match = line.exec(each); return match ? [{ state: match[1] as PlanStep["state"], words: match[2]! }] : []; }),
    rest: lines.filter(each => !line.test(each)).join("\n").trim() };
}
