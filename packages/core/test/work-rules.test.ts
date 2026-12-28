import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Document, DocumentDecision, DocumentRevision } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import type { WorkRule } from "@evoloop/contracts/work-rules";
import { readRule } from "../src/work-rules.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const rule: WorkRule = { name: "method-sample", documentId: "d", members: "all", asks: "user" };
const body = "---\nmetadata:\n  kind: task-method\n---\n";
function reader(document: Partial<Document> | null, revision: Partial<DocumentRevision> = {}, decision: Partial<DocumentDecision> | null = { actorId: "owner", createdAt: "2026-12-28T01:00:00.000Z" }): Reader {
  return { getDocument: async () => document && { projectId: "p", id: "d", title: "t", version: 3, currentRevisionId: "r2", adoptedRevisionId: "r1", kind: null, status: "published", ...document },
    getDocumentRevision: async (_: string, id: string) => ({ projectId: "p", documentId: "d", id, body, format: "markdown", contentHash: hash(body), author: "writer", ...revision }),
    documentDecision: async () => decision } as unknown as Reader;
}

test("a rule is the version that was agreed to, and whoever agreed to it; a newer one that nobody agreed to is not", async () => {
  assert.deepEqual(await readRule(reader({}), rule, hash), { state: "in_force", documentId: "d", revisionId: "r1", contentHash: hash(body), body, agreedBy: "owner", agreedAt: "2026-12-28T01:00:00.000Z" });
});
test("taken down, or never agreed to, is not the same as one that cannot be read", async () => {
  assert.deepEqual(await readRule(reader({ status: "archived" }), rule, hash), { state: "taken_down" });
  assert.deepEqual(await readRule(reader({ adoptedRevisionId: null, status: "draft" }), rule, hash), { state: "not_agreed" });
  for (const [document, revision, decision] of [[null], [{ kind: "task" }], [{ kind: "discussion" }], [{}, { format: "html", body: null }], [{}, { body: null }], [{}, { contentHash: "x" }],
    [{}, { documentId: "other" }], [{}, {}, null]] as const)
    assert.equal((await readRule(reader(document as never, revision as never, decision as never), rule, hash)).state, "unreadable", JSON.stringify([document, revision, decision]));
});
