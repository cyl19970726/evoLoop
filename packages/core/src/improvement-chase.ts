/**
 * When an 改进任务 stands still past its day, who is told next (docs/architecture/contracts.md). No store, and nothing kept: where it stands is worked
 * out again from the Task and from what was really sent, so a restart neither repeats a message nor loses one.
 */
export const DAY_MS = 86_400_000;

/** `install`: it is not in place. `look`: nobody came back to look, or nothing was concluded. `undo`: it was found bad and is still there. */
export type ChaseStage = "install" | "look" | "undo";
export interface ChaseFacts {
  /** The day it goes in, `YYYY-MM-DD`, and the zone that day is counted in. */
  installBy: string | null; timeZone: string;
  /** Since when whoever has to move next has had it. */
  heldSince: string;
  handedOver: boolean;
  /** When somebody was to come back and look. */
  dueAt: string | null;
  /** When its newest Delivery was found bad. */
  badAt: string | null;
}

/** 09:00 of a calendar day in a zone. */
function nine(day: string, timeZone: string): number {
  const wanted = Date.parse(`${day}T09:00:00Z`);
  const shown = (at: number) => Date.parse(`${new Intl.DateTimeFormat("sv-SE", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(at)).replace(" ", "T")}Z`);
  const near = wanted - (shown(wanted) - wanted);
  return near - (shown(near) - wanted); // Once more, for a zone whose clock is changed that night.
}

/** What it waits for, and from when somebody is told; null: nothing to wait for that has a day. */
export function chaseFrom(facts: ChaseFacts, everyMs = DAY_MS): { stage: ChaseStage; from: string } | null {
  const at = (stage: ChaseStage, ms: number) => ({ stage, from: new Date(ms).toISOString() });
  if (facts.badAt) return at("undo", Date.parse(facts.badAt) + everyMs);
  if (facts.handedOver) return facts.dueAt ? at("look", Date.parse(facts.dueAt)) : null;
  if (!facts.installBy) return null;
  const after = nine(new Date(Date.parse(facts.installBy) + DAY_MS).toISOString().slice(0, 10), facts.timeZone);
  // Whoever got it late has the usual time with it before anybody says so.
  return at("install", Math.max(after, Date.parse(facts.heldSince) + everyMs));
}

export interface ChaseStep {
  step: "first" | "leader" | "user";
  /** Where they are told: a Session, or the user. Null: nobody is known for it, or nothing reaches them now. */
  to: string | null;
  sentAt: string | null;
}
/**
 * The one step to take now, or null. Each waits from when the one before it was really sent, so a service that stood still for days takes one
 * step and not all. Whoever cannot be reached is passed over at once, and told as soon as they can be; nobody is told twice.
 */
export function nextChase<Step extends ChaseStep>(from: string, steps: readonly Step[], now: string, everyMs = DAY_MS): Step | null {
  if (Date.parse(now) < Date.parse(from)) return null;
  const sent = steps.filter(step => step.sentAt !== null), last = steps.findLastIndex(step => step.sentAt !== null);
  const open = (step: Step) => step.to !== null && step.sentAt === null && !sent.some(other => other.to === step.to);
  const passedOver = steps.slice(0, Math.max(last, 0)).find(open);
  if (passedOver) return passedOver;
  if (sent.length && Date.parse(now) < Math.max(...sent.map(step => Date.parse(step.sentAt!))) + everyMs) return null;
  return steps.slice(last + 1).find(open) ?? null;
}
