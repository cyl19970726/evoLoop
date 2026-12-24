import { z } from "zod";
import type { RuntimeProvider, RuntimeUsage } from "./runtime.js";

/**
 * What a piece of work can need of whoever does it (DEC-075). A short fixed list: a name that is not here is refused. Each one is really
 * tried, with an answer the system can check; an agent saying "I can" is never a result.
 *
 * `ask-in-turn` is the engine's own question: the Turn stops, somebody answers, the same Turn goes on. Asking a person by a decision
 * request on the command line is another way, open to every seat, and is not on this list: a seat without `ask-in-turn` can still ask.
 */
export const capabilities = ["edit-code", "run-commands", "see-images", "open-pages", "ask-in-turn"] as const;
export type Capability = typeof capabilities[number];
export const capabilitySchema = z.enum(capabilities);
/**
 * What a Role or a Task says it needs. Not written: nothing is needed, nothing is checked. A Task keeps each one once, in the order of the list.
 * The workbench loads this with its first page: the words for people are in capability-names.ts, the requests in capability-requests.ts.
 */
export const capabilityNeedsSchema = z.array(capabilitySchema).min(1);
/** In the order of the list, each once. */
export const orderedCapabilities = (values: Iterable<Capability>): Capability[] => {
  const wanted = new Set(values);
  return capabilities.filter(item => wanted.has(item));
};

/** The skill that gives a seat a browser of its own (`.agents/skills/seat-browser`). */
export const browserSkill = "seat-browser";

/**
 * What one result is about. A result counts for exactly this: another engine version, instance version, model or setup is another key,
 * and has to be tried again. `model` is the one asked for; a gateway may answer with another without saying so.
 */
export interface CapabilityKey {
  roleId: string;
  provider: RuntimeProvider;
  engineVersion: string;
  instanceVersion: string;
  model: string | null;
  /** The Role's skills and whether it may ask in a Turn. */
  setupHash: string;
}
export interface CapabilityTarget extends CapabilityKey { sessionId: string | null }

/** has, lacks: tried and settled. unsure: could not be tried just now (no quota, login gone, timeout …), which says nothing about the ability. */
export type CapabilityOutcome = "has" | "lacks" | "unsure";
export interface CapabilityResult {
  capability: Capability;
  outcome: CapabilityOutcome;
  /** Why, as a code: PASSED, WRONG_ANSWER, NO_ANSWER, SAID_CANNOT, NO_BROWSER_SKILL, ASK_IN_TURN_OFF, NO_ASK_IN_TURN, or what stood in the way. */
  code: string;
  /** The same in words, for a person. */
  reason: string;
  at: string;
}
export interface CapabilityTrial extends CapabilityTarget {
  projectId: string;
  id: string;
  capabilities: Capability[];
  source: "manual" | "dispatch";
  requestedBy: string;
  requestedAt: string;
  state: "waiting" | "running" | "finished";
  startedAt: string | null;
  finishedAt: string | null;
  /** Turns it took; 0 when everything was settled without asking the engine. */
  rounds: number;
  usage: RuntimeUsage | null;
  results: CapabilityResult[];
  /** While it waits: what it waits for, in words. Set when read, not stored. */
  waitingFor?: string | null;
  /** What a "has" does not say. Set when one trial is read, not stored. */
  note?: string;
}

/** untried: no settled result for this key that still counts, and nothing under way. */
export type CapabilityStandingState = "has" | "lacks" | "untried" | "trying" | "unsure";
export interface CapabilityStanding {
  capability: Capability;
  name: string;
  state: CapabilityStandingState;
  neededBy: Array<"role" | "task">;
  /**
   * The last result, null when there is none. `countsUntil`: an engine that answered wrongly may have been another model that a gateway put in
   * its place, which nobody here can see; so such a "lacks" counts only until then and is tried again. Null: it counts as long as the key does.
   */
  result: (CapabilityResult & { trialId: string; countsUntil: string | null }) | null;
}
/** What can be done about a missing capability; one of the four is chosen, nothing is chosen for you. */
export interface CapabilityWayOut { way: "add" | "change-engine" | "change-person" | "stop"; words: string }
export interface CapabilityView {
  projectId: string;
  target: CapabilityTarget;
  taskId: string | null;
  /** The whole list, needed or not. */
  items: CapabilityStanding[];
  /** Needed and settled as lacking. */
  missing: Capability[];
  /** Needed and not settled yet. */
  open: Capability[];
  trial: CapabilityTrial | null;
  /** Something could not be tried just now: how often in a row, and when it is tried again by itself. An engine that works again is tried at once. */
  retry: { failures: number; at: string } | null;
  /** Empty while nothing is missing. */
  waysOut: CapabilityWayOut[];
  /** Other Sessions whose own results cover everything needed; read only when something is missing. */
  others: Array<{ sessionId: string; roleId: string }>;
  /** What a "has" does not say. */
  note: string;
}


/**
 * What the check before dispatch says. ready: everything needed was seen. lacks: something needed was tried and is not there. open: something
 * needed is not settled; `later` when it could not be tried just now, so work behind it may go first; `stuck` when a try failed (or none could
 * begin for a while) and the next one is not due, so work that already began steps aside too.
 */
export type CapabilityVerdict = { state: "ready" } | { state: "lacks"; words: string } | { state: "open"; later: boolean; stuck: boolean; words: string };
/** What is about to be given out: to a Session, to a named team member, by a batch queue, or a Task to whoever has it now. */
export type CapabilityDispatch = { sessionId: string; taskId: string } | { member: string; taskId: string } | { queueEntryId: string } | { taskId: string };
