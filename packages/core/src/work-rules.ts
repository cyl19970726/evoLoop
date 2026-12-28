/** The rules of a project that are kept as documents (docs/architecture/contracts.md, 规矩当文档存). What one says now is read here, and nowhere else. */
import type { Document, DocumentRevision } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import type { RuleNow, WorkRule } from "@evoloop/contracts/work-rules";

/** The text of a Task starts to count when the Task begins, and what is said in a discussion counts for nobody: neither is agreed to by anyone. */
const NOT_A_RULE = new Set(["task", "discussion"]);
export const cannotBeRule = (document: Pick<Document, "kind">, revision: Pick<DocumentRevision, "format" | "body">): string | null =>
  NOT_A_RULE.has(document.kind ?? "") ? "任务正文和讨论不能当规矩" : revision.format !== "markdown" || revision.body === null ? "点头的那一版不是直接写在文档里的 Markdown" : null;

/** The version somebody agreed to. The document, its version and the hash of its text have to fit together; where they do not, it is said that it cannot be read. */
export async function readRule(reader: Pick<Reader, "getDocument" | "getDocumentRevision" | "documentDecision">, rule: Pick<WorkRule, "documentId">, hash: (text: string) => string): Promise<RuleNow> {
  const no = (why: string): RuleNow => ({ state: "unreadable", why }), document = await reader.getDocument(rule.documentId);
  if (!document) return no("没有这份文档");
  if (NOT_A_RULE.has(document.kind ?? "")) return no("任务正文和讨论不能当规矩");
  if (document.status === "archived") return { state: "taken_down" };
  if (!document.adoptedRevisionId) return { state: "not_agreed" };
  const revision = await reader.getDocumentRevision(document.id, document.adoptedRevisionId);
  if (!revision || revision.id !== document.adoptedRevisionId || revision.documentId !== document.id) return no("点过头的那一版不在了");
  const wrong = cannotBeRule(document, revision);
  if (wrong) return no(wrong);
  if (hash(revision.body!) !== revision.contentHash) return no("点过头的那一版，原文和指纹对不上");
  const decision = await reader.documentDecision(document.id, revision.id);
  if (!decision) return no("查不到是谁点的头");
  return { state: "in_force", documentId: document.id, revisionId: revision.id, contentHash: revision.contentHash, body: revision.body!, agreedBy: decision.actorId, agreedAt: decision.createdAt };
}

/** One version as it was given out, whatever counts now; null: it cannot be read, or nobody ever agreed to it. */
export async function readRuleVersion(reader: Pick<Reader, "getDocumentRevision" | "documentDecision">, documentId: string, revisionId: string, hash: (text: string) => string):
  Promise<{ body: string; contentHash: string; agreedBy: string; agreedAt: string } | null> {
  const revision = await reader.getDocumentRevision(documentId, revisionId), decision = revision && await reader.documentDecision(documentId, revisionId);
  if (!revision || !decision || revision.id !== revisionId || revision.documentId !== documentId || revision.format !== "markdown" || revision.body === null || hash(revision.body) !== revision.contentHash) return null;
  return { body: revision.body, contentHash: revision.contentHash, agreedBy: decision.actorId, agreedAt: decision.createdAt };
}
