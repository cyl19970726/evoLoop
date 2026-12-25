import { z } from "zod";
import { capabilityNeedsSchema } from "./capabilities.js";

// What the service accepts about trials. Apart from the list itself, which the workbench loads with its first page.
const id = z.uuid();
export const capabilityViewQuerySchema = z.strictObject({ roleId: id.optional(), sessionId: id.optional(), taskId: id.optional() })
  .refine(value => !(value.roleId && value.sessionId) && !!(value.roleId || value.sessionId || value.taskId), "Name a Role or a Session, not both, or only a Task");
export const capabilityTrialsQuerySchema = z.strictObject({ roleId: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });
/** `operationId` is the trial's id: the same request sent twice is one trial. Without `capabilities`: what the Role and the Task need. */
export const capabilityTrialRequestSchema = z.strictObject({ operationId: id, roleId: id.optional(), sessionId: id.optional(), taskId: id.optional(),
  capabilities: capabilityNeedsSchema.optional() }).refine(value => !!value.roleId !== !!value.sessionId, "Name a Role or a Session, one of the two");
export type CapabilityTrialRequest = z.infer<typeof capabilityTrialRequestSchema>;
