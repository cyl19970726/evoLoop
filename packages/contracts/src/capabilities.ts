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
export const capabilityName: Record<Capability, string> = {
  "edit-code": "读写代码", "run-commands": "跑命令", "see-images": "看图", "open-pages": "打开页面", "ask-in-turn": "当场提问",
};
export const capabilitySchema = z.enum(capabilities);
/** What a Role or a Task says it needs. Not written: nothing is needed, nothing is checked. */
export const capabilityNeedsSchema = z.array(capabilitySchema).min(1).max(capabilities.length)
  .refine(values => new Set(values).size === values.length, "Capabilities must be unique");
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
  /** Why, as a code: PASSED, WRONG_ANSWER, NO_ANSWER, SAID_CANNOT, NO_BROWSER_SKILL, ASK_IN_TURN_OFF, or what stood in the way. */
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
}

/** untried: no settled result for this key, and nothing under way. */
export type CapabilityStandingState = "has" | "lacks" | "untried" | "trying" | "unsure";
export interface CapabilityStanding {
  capability: Capability;
  name: string;
  state: CapabilityStandingState;
  neededBy: Array<"role" | "task">;
  /** The result the state rests on; null for untried and trying. */
  result: (CapabilityResult & { trialId: string }) | null;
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
  /** Empty while nothing is missing. */
  waysOut: CapabilityWayOut[];
  /** Other Sessions whose own results cover everything needed; read only when something is missing. */
  others: Array<{ sessionId: string; roleId: string }>;
}

const id = z.uuid();
export const capabilityViewQuerySchema = z.strictObject({ roleId: id.optional(), sessionId: id.optional(), taskId: id.optional() })
  .refine(value => !!value.roleId !== !!value.sessionId, "Name a Role or a Session, one of the two");
export const capabilityTrialsQuerySchema = z.strictObject({ roleId: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });
/** `operationId` is the trial's id: the same request sent twice is one trial. Without `capabilities`: what the Role and the Task need. */
export const capabilityTrialRequestSchema = z.strictObject({ operationId: id, roleId: id.optional(), sessionId: id.optional(), taskId: id.optional(),
  capabilities: capabilityNeedsSchema.optional() }).refine(value => !!value.roleId !== !!value.sessionId, "Name a Role or a Session, one of the two");
export type CapabilityTrialRequest = z.infer<typeof capabilityTrialRequestSchema>;
