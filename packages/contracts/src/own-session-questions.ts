import { z } from "zod";
import type { OwnSession } from "./own-sessions.js";

/** The owner asks somebody of the team one thing from an own Session; the answer comes back to it (docs/architecture/own-sessions.md §9). */
const id = /* @__PURE__ */ z.uuid();
/** A document goes along as one fixed revision. */
export interface OwnSessionQuestionDocument { documentId: string; revisionId: string }
export const ownSessionAskRequest = /* @__PURE__ */ z.strictObject({ operationId: id,
  /** The question's own ID, chosen by the client. What reaches the team has another. */
  id, seatId: id, text: /* @__PURE__ */ z.string().trim().min(1).max(15000),
  documents: /* @__PURE__ */ z.array(/* @__PURE__ */ z.strictObject({ documentId: id, revisionId: id })).max(8).default([]) });
export type OwnSessionAskRequest = z.infer<typeof ownSessionAskRequest>;

/**
 * Where a question is. `stopped`: the owner stopped that seat, and a question does not set it going again; `held`: something else keeps it
 * from the seat, as `reason` says; `queued`: it goes when the seat is done with what it has; `answering`; then one of the ends: `answered`,
 * `silent` (the Turn said nothing), `failed` (the Turn broke off), `too_long` (it answered, but more than is read back), `withdrawn`.
 */
export type OwnSessionQuestionState = "stopped" | "held" | "queued" | "answering" | OwnSessionQuestionOutcome;
export type OwnSessionQuestionOutcome = "answered" | "silent" | "failed" | "too_long" | "withdrawn";
export interface OwnSessionQuestion {
  id: string; seatId: string;
  /** Whom it was put to, by the name the seat has now. */
  name: string;
  text: string; documents: OwnSessionQuestionDocument[]; askedAt: string;
  state: OwnSessionQuestionState;
  /** Why it is not on its way, in words for the owner; null when there is nothing to say. */
  reason: string | null;
  /**
   * The owner can let that seat go on now: `runtime.session.recovery.resume` on `team.sessionId`, with `expectedVersion`, `expectedCauseId` and
   * `resumeMessageId` as that Session's recovery gate has them; it is refused with one of them missing or out of date.
   */
  canRelease: boolean;
  /** Other things that wait at that seat: they are done as well once it goes on. */
  alsoWaiting: number;
  /** The seat is a group assistant and is replying to a customer. */
  withCustomer: boolean;
  /** It has waited longer than anybody should without having been taken up. */
  tooLong: boolean;
  /** How it ended and when; `text` and `by` (the seat's name then) for an `answered` one. */
  end: { at: string; by: string | null; text: string | null;
    /** Other words were put into that Turn too: the answer may not be to this question alone. */
    mixed: boolean } | null;
  /**
   * The words at the seat. While `withdraw` is there they can be taken back: `seat` through the seat's own cancel, `session` through
   * `session.message.cancel`, each with this ID and version.
   */
  team: { sessionId: string | null; withdraw: { at: "seat" | "session"; messageId: string; version: number } | null };
}
/** A seat this owner can ask. One that cannot be reached is not in the list. */
export interface OwnSessionAskable { seatId: string; name: string; roleName: string }
export interface OwnSessionQuestions {
  /** Oldest first; the newest 200. */
  questions: OwnSessionQuestion[];
  seats: OwnSessionAskable[];
  /** The Task this Session's pull request was registered as, where there is one. */
  work?: OwnSession["work"];
}
