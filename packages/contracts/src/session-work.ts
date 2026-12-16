import { z } from "zod";

/** Stable project identity. External links never acquire owned-session control. */
export const sessionTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("owned"), sessionId: z.uuid() }),
  z.strictObject({ kind: z.literal("external"), linkId: z.uuid() }),
]);
export type SessionTarget = z.infer<typeof sessionTargetSchema>;
/** Opaque to clients; always URL-encode when used in a route. */
export type SessionKey = string;
export interface ObservationSource {
  kind: "session" | "host-link" | "role" | "task" | "run" | "queue" | "discussion" | "document" | "stage" | "delivery" | "consumer-observation" | "message" | "session-profile" | "task-assignment";
  id: string;
  revision: string | null;
  evidence: "project-record" | "session-statement" | "independent-use";
  href: string;
}
export interface ObservationMetadata {
  generatedAt: string;
  sourceObservedAt: string | null;
  partial: boolean;
  limitations: string[];
}
export interface SessionActionCapability {
  available: boolean;
  reason: string | null;
}
/** Snapshot-only execution projection. Saving a message never implies a native Turn is enabled. */
export interface OrdinaryMessageExecutionCapability {
  state: "disabled" | "blocked" | "unverified" | "manual" | "unknown";
  /** Stable machine-readable cause; unverified does not promise native policy qualification or a reply. */
  reasonCode: string;
  reason: string;
  observedAt: string;
  /** Present only after the exact grant and durable usage have been read. Null limit means unlimited. */
  messageBudget?: { used:number; limit:number|null; remaining:number|null };
}
export interface SessionCapabilities {
  observe: SessionActionCapability;
  /** Persistence capability only; runtime execution is described separately. */
  send: SessionActionCapability & { mode: "owned-conversation" | "manual-handoff" | "unavailable";
    /** Why a Session cannot take a message when `mode` is "unavailable": SESSION_NEEDS_WAKE (wake it first), SESSION_STARTING, SESSION_NO_THREAD, SESSION_CLOSING, SESSION_CLOSED, SESSION_STATE_UNKNOWN or LINK_ENDED (external link ended or revoked). */
    reasonCode?: string };
  /** Added by the coordinator on snapshots; older responses and directory items may omit it. */
  ordinaryExecution?: OrdinaryMessageExecutionCapability;
  open: SessionActionCapability & { ref: string | null };
  interrupt: SessionActionCapability;
  close: SessionActionCapability;
}
