/**
 * Three layers of done (DEC-073): acceptance items, the `used` completion boundary, "handed over" and live use.
 * The rules are in docs/architecture/contracts.md.
 */
import { z } from "zod";

const line = z.string().trim().min(1).max(600);
const actor = z.string().trim().min(1).max(100);
const reason = z.string().trim().min(1).max(4000);
const id = z.uuid();
const common = { projectId: id, operationId: id };

export const taskSizeSchema = z.enum(["small", "normal", "hard"]);
export type TaskSize = z.infer<typeof taskSizeSchema>;

/**
 * One acceptance condition: how to try it and what one should see. Either side may be missing when the Task is written down;
 * the Task then cannot be dispatched or started, and the refusal names the item and the missing side.
 */
export const acceptanceItemSchema = z.strictObject({ how: line.optional(), expect: line.optional() });
export type AcceptanceItem = z.infer<typeof acceptanceItemSchema>;
export const acceptanceItemsSchema = z.array(acceptanceItemSchema).min(1).max(20);
/** What would look like a pass and is not one. Required to dispatch a `normal` or `hard` Task that has items. */
export const notPassSchema = z.string().trim().min(1).max(1000);

export const liveUsePlanSchema = z.strictObject({
  /** Exact actor identifier of who really tries it, as `consumer` is written. */
  by: actor,
  dueAt: z.iso.datetime({ offset: true }),
  where: line,
});
export type LiveUsePlan = z.infer<typeof liveUsePlanSchema>;

export const liveUseResultSchema = z.enum(["good", "bad"]);
export type LiveUseResult = z.infer<typeof liveUseResultSchema>;

export const liveUseCommands = [
  z.strictObject({ ...common, type: z.literal("task.liveUse.plan"), taskId: id, ...liveUsePlanSchema.shape, reason }),
  // Who used it is the authenticated actor, never a field of the command.
  z.strictObject({ ...common, type: z.literal("task.liveUse.record"), taskId: id, deliveryId: id,
    usedAt: z.iso.datetime({ offset: true }), where: line, seen: z.string().trim().min(1).max(4000), result: liveUseResultSchema }),
] as const;
export type LiveUseCommand = z.infer<(typeof liveUseCommands)[number]>;

/** The service's finding that one Delivery is handed over. It counts only while that Delivery is current and no use of it is `bad`. */
export interface TaskHandover {
  projectId: string;
  taskId: string;
  deliveryId: string;
  taskRevisionId: string;
  pullRequest: number | null;
  head: string | null;
  mainCommit: string | null;
  handedOverAt: string;
}

export interface LiveUseRecord {
  projectId: string;
  id: string;
  taskId: string;
  taskRevisionId: string;
  deliveryId: string;
  actorId: string;
  usedAt: string;
  where: string;
  seen: string;
  result: LiveUseResult;
  createdAt: string;
}

/** Added to `GET /tasks/:id`'s `completion` for a `used` Task. */
export interface TaskLiveUseView {
  /** The handover in force for the current Delivery, or null: not handed over, or a `bad` use withdrew it. */
  handedOver: TaskHandover | null;
  plan: LiveUsePlan | null;
  /** Oldest first, over all Deliveries. */
  records: LiveUseRecord[];
}

/** One `used` Task that is handed over and has no good record of use yet. */
export interface LiveUseWaiting {
  taskId: string;
  title: string;
  deliveryId: string;
  handedOverAt: string;
  /** Null while nobody has been agreed to use it: whoever arranges the work owes that (task.liveUse.plan). */
  plan: LiveUsePlan | null;
  planVersion: number | null;
}

/** `GET /live-use`: everything waiting for real use, due first. A passed date stays here; nothing is counted or closed by it. */
export interface LiveUseWaitingView {
  observedAt: string;
  items: (LiveUseWaiting & { due: boolean; forYou: boolean })[];
  truncated: boolean;
}

/** What a project settled about 改进任务: the Role its Leader notices go to, the user, and the zone its days are counted in. */
export interface ImprovementSettings { leaderRoleId: string | null; owner: string | null; timeZone: string;
  /** Whose name the service writes in when one stands still or has to be agreed to by the user; absent: it says nothing by itself. */
  sender?: string | null; /** How long each one who was told has before the next one is. */ everyMs?: number }

/** An 改进任务 that is not closed, with its newest Delivery. */
export interface OpenImprovement {
  taskId: string; createdAt: string;
  /** How often it was put into a Session line, and when it was last taken out of one before anybody started. */
  line: { entries: number; leftAt: string | null };
  delivery: { id: string; createdAt: string;
    /** `handed_in`: waits to be checked. `none`: it says nothing about now, for it failed, was sent back, or the Task went on since. */
    now: "handed_in" | "handed_over" | "none";
    concluded: boolean; bad: { id: string; createdAt: string } | null } | null;
}

/** The store behind a `used` Task. Optional on a Reader: a store without it cannot take such a Task. */
export interface LiveUseStore {
  getLiveUsePlan(taskId: string): Promise<(LiveUsePlan & { version: number }) | null>;
  appendLiveUsePlan(entry: LiveUsePlan & { projectId: string; taskId: string; version: number; actorId: string; reason: string; createdAt: string }): Promise<void>;
  /** The handover that counts now: on the latest Delivery of the current revision, with nothing that sent it back since. */
  handoverInForce(taskId: string): Promise<TaskHandover | null>;
  /** The handover row of one Delivery, in force or not. */
  getHandover(deliveryId: string): Promise<TaskHandover | null>;
  insertHandover(value: TaskHandover): Promise<void>;
  /** Oldest first, over all Deliveries. */
  listLiveUses(taskId: string): Promise<LiveUseRecord[]>;
  insertLiveUse(value: LiveUseRecord): Promise<void>;
  /** Handed over and waiting for a good record, earliest agreed date first. */
  waiting(limit: number): Promise<LiveUseWaiting[]>;
  /** Open `used` Tasks whose latest Delivery passed and has no handover yet: what the periodic check looks at. */
  handoverCandidates(limit: number, after: string | null): Promise<string[]>;
  /** The Tasks of this method that take up their place: started and not found good yet, and then those that wait in a Session line to be started. */
  onTrial(method: string): Promise<{ taskId: string; title: string; content: string; started: boolean }[]>;
  /**
   * The Tasks of this method that are not closed, oldest first. And since the oldest of them, in order: `freed`, each time that one gave up its place, with what it
   * said while it had it and who was in the team when it did, null when there was none; `moved`, each time that one nobody had started was written anew or cancelled, with what it said before.
   */
  improvements(method: string): Promise<{ open: OpenImprovement[]; freed: { taskId: string; content: string; at: string; members: { name: string; sessionId?: string }[] | null }[];
    moved: { taskId: string; createdAt: string; content: string; at: string }[] }>;
  /** Every effective acceptance arrangement of the Delivery has its linked use (what the closure trigger asks). */
  acceptanceRelaysUsed(taskId: string, deliveryId: string): Promise<boolean>;
}

/** New refusal codes. `STALE_DELIVERY` and `ACCEPTANCE_PRECONDITION_CONFLICT` are the existing ones. */
export const liveUseRejectionCodes = [
  "ACCEPTANCE_ITEMS_CONFLICT",
  "ACCEPTANCE_ITEMS_OWNED",
  "ACCEPTANCE_ITEMS_TOO_LONG",
  "ACCEPTANCE_ITEM_INCOMPLETE",
  "NOT_PASS_REQUIRED",
  "CONDITION_SEEN_REQUIRED",
  "LIVE_USE_NOT_EXPECTED",
  "LIVE_USE_NOT_HANDED_OVER",
  "LIVE_USE_BY_AUTHOR",
  "LIVE_USE_NOT_ALLOWED",
  "LIVE_USE_MISSING",
] as const;
export type LiveUseRejectionCode = (typeof liveUseRejectionCodes)[number];
