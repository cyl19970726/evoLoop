import { z } from "zod";

const id = z.uuid();
const text = z.string().trim().min(1).max(4000);
const base = { projectId: id, operationId: id };

const lineBreak = /[\r\n\u0085\u2028\u2029]/u;
const technicalReference = /https?:\/\/|(?:^|[\s（(：:])(?:\.{0,2}\/|~\/|[A-Za-z]:\\)[^\s）)。]+|\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b[0-9a-f]{40,64}\b|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\bHTTP[ \t]*[1-5][0-9]{2}\b/iu;
const readerLine = (limit: number) => z.string()
  .refine(value => !lineBreak.test(value), "Reader brief text must fit on one line")
  .trim().min(1).max(limit)
  .refine(value => !technicalReference.test(value), "Reader brief text must not contain internal references");

export const decisionReaderBriefSchema = z.strictObject({
  question: readerLine(96),
  facts: z.array(readerLine(100)).max(3),
});
export type DecisionReaderBrief = z.infer<typeof decisionReaderBriefSchema>;

/**
 * A structured request for a named identity to decide something (待我决定). The Leader (or anyone with review) creates it; only the
 * identity it names answers it; the creator can withdraw it. It is what 待我处理 lists, not a conversation message.
 */
export const decisionRequestCommands = [
  z.strictObject({ ...base, type: z.literal("decision.request.create"), requestId: id, requestedFrom: z.string().trim().min(1).max(240),
    taskId: id.optional(), subject: z.string().trim().min(1).max(240), question: text, options: z.array(z.string().trim().min(1).max(500)).max(10).default([]),
    readerBrief: decisionReaderBriefSchema.nullable().optional() }),
  z.strictObject({ ...base, type: z.literal("decision.request.brief.set"), requestId: id, expectedVersion: z.number().int().positive(), readerBrief: decisionReaderBriefSchema }),
  z.strictObject({ ...base, type: z.literal("decision.request.answer"), requestId: id, expectedVersion: z.number().int().positive(), answer: text, reason: text }),
  z.strictObject({ ...base, type: z.literal("decision.request.withdraw"), requestId: id, expectedVersion: z.number().int().positive(), reason: text }),
] as const;
export type DecisionRequestCommand = z.infer<(typeof decisionRequestCommands)[number]>;

export interface DecisionRequest {
  projectId: string; id: string; requestedBy: string; requestedFrom: string; taskId: string | null; subject: string; question: string; options: string[]; readerBrief: DecisionReaderBrief | null;
  state: "open" | "answered" | "withdrawn"; answer: string | null; answerReason: string | null; answeredBy: string | null; answeredAt: string | null;
  withdrawnReason: string | null; version: number; createdAt: string; updatedAt: string;
}
export interface DecisionRequestTransaction {
  getDecisionRequest(id: string): Promise<DecisionRequest | null>;
  insertDecisionRequest(value: DecisionRequest): Promise<void>;
  updateDecisionRequest(value: DecisionRequest, expectedVersion: number): Promise<void>;
  setDecisionReaderBrief(id: string, brief: DecisionReaderBrief, expectedVersion: number, updatedAt: string): Promise<void>;
  listOpenDecisionRequests(requestedFrom: string): Promise<DecisionRequest[]>;
}

/** One line of 待我决定. `where` says which page decides it; the app builds the link. */
export type DecisionItem =
  | { kind: "role_proposal"; id: string; title: string; detail: string; proposedBy: string; at: string; roleId: string; version: number }
  | { kind: "stage_proposal"; id: string; title: string; detail: string; proposedBy: string; at: string; stageId: string; version: number }
  | { kind: "task_question"; id: string; title: string; detail: string; proposedBy: string; at: string; taskId: string; discussionId: string; eventId: string }
  | { kind: "decision_request"; id: string; title: string; detail: string; proposedBy: string; at: string; taskId: string | null; options: string[]; version: number; readerBrief?: DecisionReaderBrief | null };
export interface DecisionsForMe { items: DecisionItem[]; observedAt: string }
