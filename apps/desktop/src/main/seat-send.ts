/**
 * Words for a seat (docs/architecture/agent-seats.md, 发话). The service writes them down and then puts them into whichever Session holds
 * the seat; this computer only says them once and asks what became of them.
 */
import { randomUUID } from "node:crypto";
import type { SeatMessage } from "@evoloop/contracts/seats";
import type { ChatTarget, Failure, OutgoingMessage } from "../shared/bridge";
import { projectPath, ServiceError, type Api } from "./api";

export const seatIdOf = (target: string): string | null => {
  const read = JSON.parse(target) as ChatTarget;
  return "seatId" in read ? read.seatId : null;
};
const path = (projectId: string, seatId: string, rest = "") => projectPath(projectId, `/seats/${seatId}/messages${rest}`);

/** The same IDs again are the same words: the service keeps them once. */
export const sayToSeat = (api: Api, projectId: string, seatId: string, body: { operationId: string; messageId: string; content: string; whenBusy: "interject" | "queue"; attachmentIds?: string[] }): Promise<SeatMessage> =>
  api.write<SeatMessage>(path(projectId, seatId), body, 30_000);
export const readSeatMessage = (api: Api, projectId: string, seatId: string, messageId: string): Promise<SeatMessage> =>
  api.read<SeatMessage>(path(projectId, seatId, `/${messageId}`));

/** Takes back words the seat still keeps. */
export async function withdrawFromSeat(api: Api, projectId: string, seatId: string, messageId: string): Promise<SeatMessage> {
  for (let tries = 1; ; tries += 1) {
    const now = await readSeatMessage(api, projectId, seatId, messageId);
    if (now.state === "cancelled") return now;
    try { return await api.write<SeatMessage>(path(projectId, seatId, `/${messageId}/cancel`), { operationId: randomUUID(), expectedVersion: now.version, reason: "使用者撤回" }); }
    // It changed in between, as when the reason it is held for changes: read and asked again.
    catch (error) { if (tries === 3 || !(error instanceof ServiceError) || error.code !== "VERSION_CONFLICT") throw error; }
  }
}
export interface SeatOutcome {
  /** `gone`: withdrawn, nothing left to show. `read`: said into a running Turn and taken. */
  state: OutgoingMessage["state"] | "gone" | "read";
  error: Failure | null;
  /** The ID it has in the Session: the conversation shows it under this one. */
  as: string | null;
}
export function seatOutcome(message: SeatMessage): SeatOutcome {
  const as = message.sessionMessageId;
  if (message.state === "cancelled") return { state: "gone", error: null, as };
  if (message.unconfirmed) return { state: "unconfirmed", error: { code: message.unconfirmed.code, message: message.unconfirmed.reason }, as };
  if (message.sending) return { state: "sending", error: null, as };
  if (message.state === "sent" && message.delivery === "interjected") return { state: "read", error: null, as };
  // Why it is not read yet: kept for the seat, or waiting in the queue of the Session it was posted to.
  const why = message.held ?? message.waiting;
  return { state: "waiting", error: why ? { code: why.code, message: why.reason } : null, as };
}
