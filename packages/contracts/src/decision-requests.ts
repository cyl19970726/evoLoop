import { z } from "zod";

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
export const decisionRequestCommands = [
  z.strictObject({ ...base, type: z.literal("decision.request.create"), requestId: id, requestedFrom: z.string().trim().min(1).max(240),
    taskId: id.optional(), subject: z.string().trim().min(1).max(240), question: text, options: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
    readerBrief: decisionReaderBriefSchema.nullable().optional() }),
  z.strictObject({ ...base, type: z.literal("decision.request.brief.set"), requestId: id, expectedVersion: z.number().int().positive(), readerBrief: decisionReaderBriefSchema }),
  z.strictObject({ ...base, type: z.literal("decision.request.answer"), requestId: id, expectedVersion: z.number().int().positive(), answer: text, reason: text }),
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
  state: "pending_recipient" | "open" | "answered" | "withdrawn"; answer: string | null; answerReason: string | null; answeredBy: string | null; answeredAt: string | null;
  withdrawnReason: string | null; version: number; createdAt: string; updatedAt: string;
}
export interface DecisionRequestTransaction {
  getDecisionRequest(id: string): Promise<DecisionRequest | null>;
  insertDecisionRequest(value: DecisionRequest): Promise<void>;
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
  | { kind: "decision_request"; id: string; title: string; detail: string; proposedBy: string; at: string; taskId: string | null; options: string[]; version: number; readerBrief?: DecisionReaderBrief | null };
/** Runtime attention displayed alongside the owner's other pending work; it is never counted as a decision. */
export interface SessionStallAttention {
  id: string; sessionId: string; reason: string; startedAt: string; causeMessageId: string | null; causeQueueEntryId?: string; nextStep: string;
}
export interface DecisionsForMe {
  items: DecisionItem[]; observedAt: string;
  pendingMethodReviews?: { id: string; taskId: string; requestedFrom: string; version: number; at: string }[];
  sessionAttention?: SessionStallAttention[];
}
