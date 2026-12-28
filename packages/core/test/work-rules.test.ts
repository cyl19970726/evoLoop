import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Document, DocumentDecision, DocumentRevision } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import { givenPages, givenPagesDetail, type GivenPage, type WorkRule } from "@evoloop/contracts/work-rules";
import { readRule, readRuleVersion } from "../src/work-rules.js";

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

test("one version is read as it was given out, whatever counts now; one that nobody ever agreed to is not", async () => {
  assert.deepEqual(await readRuleVersion(reader({ status: "archived", adoptedRevisionId: "r2" }), "d", "r1", hash), { body, contentHash: hash(body), agreedBy: "owner", agreedAt: "2026-12-28T01:00:00.000Z" });
  assert.equal(await readRuleVersion(reader({}, {}, null), "d", "r1", hash), null);
  assert.equal(await readRuleVersion(reader({}, { contentHash: "x" }), "d", "r1", hash), null);
});

test("what a Run was given to read is written once for people and once to be read back; only the second is read", () => {
  const code: GivenPage = { name: "method-sample", contentHash: "b".repeat(64), commit: "a".repeat(40) };
  const kept: GivenPage = { name: "method-prototype-ui", contentHash: "c".repeat(64), document: { documentId: "0b0f1c1e-0000-4000-8000-000000000001", revisionId: "0b0f1c1e-0000-4000-8000-000000000002" } };
  const detail = givenPagesDetail([{ title: "改软件", ...code }, { title: "照原型改界面", ...kept }]), [said, fixed] = detail.split("\n");
  assert.equal(said, "这一轮读的手册页：「改软件」、「照原型改界面」。"); assert.equal(detail.split("\n").length, 2);
  assert.deepEqual(givenPages(detail), [code, kept]);
  assert.deepEqual(givenPages(`别的话\n${fixed}`), [code, kept], "the words for people may change");
  // A title is anybody's text: it cannot pass for the line that is read.
  assert.deepEqual(givenPages(givenPagesDetail([{ title: "一\nmethod-other code x", ...code }])), [code]);
  for (const other of ["", said!, `${said}\n`, `${said}\n${fixed} 多的`, `${said}\nmethod-sample code ${"a".repeat(39)} ${"b".repeat(64)}`, `${detail}\n又一行`]) assert.equal(givenPages(other), null, other);
});
