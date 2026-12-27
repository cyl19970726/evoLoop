import { z } from "zod";
import type { OutsideTrouble } from "./routine-health.js";

const id = z.uuid();
const text = z.string().trim().min(1).max(4000);
const base = { projectId: id, operationId: id };

const lineBreak = /[\r\n\u0085\u2028\u2029]/u;
const readerLine = (limit: number) => z.string()
  .refine(value => !lineBreak.test(value), "Reader brief text must fit on one line")
  .trim().min(1).max(limit);

export const decisionReaderBriefSchema = z.strictObject({
  question: readerLine(96),
  facts: z.array(readerLine(100)).max(3),
});
export type DecisionReaderBrief = z.infer<typeof decisionReaderBriefSchema>;

/**
 * A structured request for a named identity to decide something (待我决定). A Task writer creates it. The bound recipient answers with current Task decision authority.
 * The requester or a Task decision authority may withdraw it. It is what 待我处理 lists, not a conversation message.
 */
/**
 * spend: money moves; outbound: words go out in the user's name; irreversible: cannot be undone; routine (普通事项): none of these, an ordinary
 * choice. Only a routine request can be answered in a group (群里作答); a request with no category is not taken as routine.
 */
export const decisionCategories = ["spend", "outbound", "irreversible", "routine"] as const;
export type DecisionCategory = (typeof decisionCategories)[number];

export const decisionRequestCommands = [
  z.strictObject({ ...base, type: z.literal("decision.request.create"), requestId: id, requestedFrom: z.string().trim().min(1).max(240),
    taskId: id.optional(), subject: z.string().trim().min(1).max(240), question: text, options: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
    readerBrief: decisionReaderBriefSchema.nullable().optional(),
    /** The Session that raised the request. Omitted: taken from the caller's single `sessionIds` entry, or from the one Session of this identity that is in the middle of a Turn. */
    sessionId: id.optional(),
    /** The native Turn it was raised in, for opening the conversation at that place. Omitted: the Session's running Turn, when there is one. */
    turnId: text.optional(),
    /** An ISO date-time with offset (checked by the service, not here, to keep the schema out of the first page load). Both or neither, and only with `routine`: any other request is refused with them. When the time passes unanswered the request becomes `expired` and the default is applied and delivered. */
    expiresAt: text.optional(), defaultAnswer: text.optional(),
    category: z.enum(decisionCategories).optional() }),
  z.strictObject({ ...base, type: z.literal("decision.request.brief.set"), requestId: id, expectedVersion: z.number().int().positive(), readerBrief: decisionReaderBriefSchema }),
  z.strictObject({ ...base, type: z.literal("decision.request.answer"), requestId: id, expectedVersion: z.number().int().positive(), answer: text, reason: text.optional() }),
  z.strictObject({ ...base, type: z.literal("decision.request.withdraw"), requestId: id, expectedVersion: z.number().int().positive(), reason: text }),
  z.strictObject({ ...base, type: z.literal("decision.request.recipient.resolve"), requestId: id, expectedVersion: z.number().int().positive(), reason: text }),
] as const;
export type DecisionRequestCommand = z.infer<(typeof decisionRequestCommands)[number]>;

/** Eligibility of a remote subject, checked locally again at admission. */
export interface DecisionRecipientProof {
  projectId: string;
  actorId: string;
  subject: string;
  isCurrent(): boolean;
}

export function hubRecipientSubject(origin: string, machine: string, kind: "human" | "service", id: string): string {
  return JSON.stringify(["hub", origin, machine, kind, id]);
}

export function recipientProofMessage(machine: string, query: string, kind: string, id: string, expiresAt: number): string {
  return JSON.stringify(["evoloop-decision-recipient-v2", machine, query, kind, id, expiresAt]);
}

export interface DecisionRequest {
  recipientSubjects: string[] | null;
  requesterSubject: string | null;
  projectId: string; id: string; requestedBy: string; requestedFrom: string; taskId: string | null; subject: string; question: string; options: string[]; readerBrief: DecisionReaderBrief | null;
  state: "pending_recipient" | "open" | "answered" | "withdrawn" | "expired"; answer: string | null; answerReason: string | null; answeredBy: string | null; answeredAt: string | null;
  withdrawnReason: string | null; version: number; createdAt: string; updatedAt: string;
  /** The Session (and native Turn) that raised it. Null: raised by an identity that was not in a Session. */
  sessionId: string | null; turnId: string | null;
  expiresAt: string | null; defaultAnswer: string | null; category: DecisionCategory | null;
  /** Set when the time passed unanswered: when the request was closed and what was applied instead of an answer. */
  expiredAt: string | null; expiryNote: string | null;
  /**
   * Set when the answer was given in a group and recorded by someone else (代录): who answered there, at which message, and who recorded it.
   * Null or absent: the answering identity gave the answer itself through the service (workbench, CLI).
   */
  answerRelay?: DecisionAnswerRelay | null;
}

/**
 * 群里作答: the asked identity answered in a group, and another identity recorded it. `answeredBy` on the request stays the asked identity (it is
 * their answer); this says it was not given by them in the workbench. The messages are the group's own records, read by the service: an incoming
 * message by its cursor (a registered sender of that group, never a display name), or a message the asked identity sent itself through the send gate.
 */
export interface DecisionAnswerRelay {
  channel: "group";
  groupId: string; groupLabel: string | null;
  /** The message that carried the answer, then the one that named the request after a 是指哪一条 question (when there was one). */
  messages: Array<{ kind: "incoming"; cursor: string; senderLabel: string | null } | { kind: "outbound"; outboundId: string }>;
  /** The submission (claim) that recorded it, and who submitted it, when. */
  claimId: string; recordedBy: string; recordedAt: string;
}

/**
 * What happened after the request was answered or expired: the Session was told (`deliveredAt`: the message entered its queue) and it
 * started the Turn that handles the message (`readAt`). `reachedOrigin` is false when the message went to a successor or the Leader
 * because the raising Session was gone; `targetSessionId` says which one.
 */
export interface DecisionDelivery {
  state: "pending" | "posted" | "blocked" | "skipped"; kind: "answered" | "expired";
  targetSessionId: string | null; reachedOrigin: boolean | null; messageId: string | null;
  deliveredAt: string | null; readAt: string | null; reason: string | null;
}
/** The request as the single-read interface gives it: its facts and its delivery. */
export interface DecisionRequestView extends Omit<DecisionRequest, "recipientSubjects" | "requesterSubject"> {
  delivery: DecisionDelivery | null;
  /** When a previously held request was opened for its verified recipient. */
  recipientVerifiedAt?: string;
}

export interface DecisionRequestsWaitingQuery {
  asOf: string;
  requestedBy: string;
  requestedFrom: string;
  limit: number;
  after?: string;
}

export type DecisionRequestWaitingEvidence = {
  id: string;
  link: string;
} & ({ kind: "waiting"; since: string } | {
  kind: "gap";
  createdAt: string;
  reason: "missing_participant_binding" | "missing_recipient_time" | "missing_close_time";
});

/** Historical read of one actor pair. Counts cover all matching stored rows, independently of evidence paging. */
export interface DecisionRequestsWaitingAt {
  asOf: string;
  requestedBy: string;
  requestedFrom: string;
  coverage: { source: "decision_requests"; matchedRequests: number; gaps: number; countKind: "exact" | "lower_bound" };
  waitingCount: number;
  longest: { id: string; link: string; since: string; waitSeconds: number } | null;
  items: DecisionRequestWaitingEvidence[];
  nextAfter: string | null;
}

export interface DecisionRequestTransaction {
  getDecisionRequest(id: string): Promise<DecisionRequest | null>;
  insertDecisionRequest(value: DecisionRequest): Promise<void>;
  /** Which Session and Turn raised a request from this identity, for a request that did not name them. Null when not exactly one. */
  resolveRequestOrigin?(actorId: string, sessionId: string | null, turnId: string | null, callerSessionIds: readonly string[] | undefined): Promise<{ sessionId: string; turnId: string | null } | null>;
  updateDecisionRequest(value: DecisionRequest, expectedVersion: number): Promise<void>;
  setDecisionReaderBrief(id: string, brief: DecisionReaderBrief, expectedVersion: number, updatedAt: string): Promise<void>;
  resolveDecisionRecipient(id: string, expectedVersion: number, subjects: string[],
    evidence: { actorId: string; reason: string; at: string }): Promise<void>;
}

/** One line of 待我决定. `where` says which page decides it; the app builds the link. */
export type DecisionItem =
  | { kind: "role_proposal"; id: string; title: string; detail: string; proposedBy: string; at: string; roleId: string; version: number }
  | { kind: "stage_proposal"; id: string; title: string; detail: string; proposedBy: string; at: string; stageId: string; version: number }
  | { kind: "task_question"; id: string; title: string; detail: string; proposedBy: string; at: string; taskId: string; discussionId: string; eventId: string }
  | { kind: "decision_request"; id: string; title: string; detail: string; proposedBy: string; at: string; taskId: string | null; options: string[]; version: number; readerBrief?: DecisionReaderBrief | null;
    sessionId?: string | null; turnId?: string | null; expiresAt?: string | null; defaultAnswer?: string | null; category?: DecisionCategory | null };

/**
 * A question a Session asked in the middle of a Turn. The Turn waits for it; answer it with `session.input.reply` (inputRequestId = id, expectedVersion = version).
 * Listed apart from `items` so the kinds the pages already switch on stay as they are; the page orders it before requests that have no deadline.
 */
export interface SessionQuestion {
  id: string; title: string; detail: string; proposedBy: string; at: string; sessionId: string; turnId: string | null; version: number;
  /** The Task whose Run started the Turn that asks. Null: a message started it, and no Task is known. A service from before has no such field. */
  taskId?: string | null;
  questions: { id: string; header: string; question: string; options: { label: string; description: string }[] | null; isOther: boolean }[];
}
/** A request that closed in the last day: answered by the owner, or expired: a routine one by its default, any other with no answer. Not counted among what waits. */
export interface ClosedDecision {
  id: string; title: string; question: string; state: "answered" | "expired"; proposedBy: string; taskId: string | null; sessionId: string | null; turnId: string | null;
  answer: string | null; reason: string | null; answeredBy: string | null; at: string; expiresAt: string | null; defaultAnswer: string | null; expiryNote: string | null;
  category: DecisionCategory | null; delivery: DecisionDelivery | null;
  /** When it was asked; `at` is when it was closed. A service from before has no such field. */
  askedAt?: string;
  /** Answered in a group and recorded by someone else: shown as such, never as the answerer's own answer in the workbench. */
  answerRelay?: DecisionAnswerRelay | null;
}
/** Runtime attention displayed alongside the owner's other pending work; it is never counted as a decision. */
export interface SessionStallAttention {
  id: string; sessionId: string; reason: string; startedAt: string; causeMessageId: string | null; causeQueueEntryId?: string; nextStep: string;
}
export interface DecisionsForMe {
  items: DecisionItem[]; observedAt: string;
  /** Questions Turns are blocked on, for the identity that may answer them. Not counted in `items`. */
  sessionQuestions?: SessionQuestion[];
  /** Answered or expired in the last 24 hours, newest first. */
  recentlyAnswered?: ClosedDecision[]; recentlyExpired?: ClosedDecision[];
  pendingMethodReviews?: { id: string; taskId: string; requestedFrom: string; version: number; at: string }[];
  sessionAttention?: SessionStallAttention[];
  /** Only for the person the project belongs to, and not counted in `items`. Not there: this service cannot say, or does not know yet. */
  outsideTroubles?: OutsideTrouble[];
}

/** The group message a recorder points at: an incoming message by its cursor, or a message sent through the send gate by its id. */
export type GroupAnswerEvidence = { kind: "incoming"; cursor: string } | { kind: "outbound"; outboundId: string };
/**
 * One submission of 群里作答: a group message pointed at as an answer, and what the service made of it. `waiting`: the message is not in the
 * group's records yet; `answered`: it closed `requestId`; `clarify`: it fits several requests (`candidates`) and waits for the reply to one
 * 是指哪一条 question (`question` is that question when this submission asked it; `askedIn` names the submission that did; on a refusal,
 * `question` is the one hint for the group, when one is due); `resolved`: a reply
 * settled it; `lapsed`: the question went unanswered for a day, or every request it listed closed; `refused`: it answers nothing (`refusal`).
 */
export interface DecisionGroupAnswer {
  claimId: string; groupId: string; evidence: GroupAnswerEvidence; requestRef: string | null; submittedBy: string; submittedAt: string;
  state: "waiting" | "answered" | "clarify" | "resolved" | "lapsed" | "refused";
  speaker: string | null; speakerLabel: string | null; messageAt: string | null;
  requestId: string | null; answer: string | null;
  candidates: string[]; answerText: string | null; question: string | null; askedIn: string | null; resolvedBy: string | null;
  refusal: { code: string; message: string } | null; settledAt: string | null;
  notice: { needed: boolean; messageId: string | null; at: string | null; refusal: string | null };
  /** 1, and one more each time the same message is pointed at again after a refusal for MESSAGE_NOT_VERIFIED (it starts over as waiting), at most 5. */
  attempt: number;
  /** While waiting: `message` (not in the group's records yet) or `plain_read` (there, but not yet read by a plain read of this group). */
  waitingFor: "message" | "plain_read" | null;
  version: number;
}
