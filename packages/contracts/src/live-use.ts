/**
 * Three layers of done (DEC-073): acceptance items, the `used` completion boundary, "handed over" and live use.
 * Interface only: these commands are not in `commandSchema` yet, and `completionBoundarySchema` has no `used` yet, so nothing
 * here changes what the service accepts. The design and the rules are in docs/architecture/contracts.md.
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
export const acceptanceItemSchema = z.strictObject({ how: line.optional(), expect: line.optional() })
  .refine(item => !!item.how || !!item.expect, "an acceptance item needs how or expect");
export type AcceptanceItem = z.infer<typeof acceptanceItemSchema>;
export const acceptanceItemsSchema = z.array(acceptanceItemSchema).min(1).max(20);
/** What would look like a pass and is not one. Required to dispatch a `normal` or `hard` Task that has items. */
export const notPassSchema = z.string().trim().min(1).max(1000);

export const liveUsePlanSchema = z.strictObject({
  by: actor.describe("Exact actor identifier of who really tries it, as `consumer` is written"),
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
