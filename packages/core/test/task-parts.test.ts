// Whether a Delivery that was sent back comes again as it was (packages/core/src/task-parts.ts), and what counts as one thing.
import assert from "node:assert/strict";
import test from "node:test";
import type { Reader, Task } from "@evoloop/contracts";
import { assertDeliveryParts, samePieces } from "../src/task-parts.js";

const projectId = "11111111-1111-4111-8111-111111111111";
const written = (letter: string, hash = letter) => { const id = `${letter.repeat(8)}-${letter.repeat(4)}-4${letter.repeat(3)}-8${letter.repeat(3)}-${letter.repeat(12)}`;
  return { artifactRef: `document:${id}@${id}`, artifactRevision: id, contentHash: hash.repeat(64) }; };
const install = written("a"), back = written("b"), post = { artifactRef: "https://example.test/post", artifactRevision: "2026-12-26" }, hash = "c".repeat(64);
const as = <T extends object>(kind: "document" | "link", name: string, piece: T) => ({ kind, name, ...piece });
const same = (a: Parameters<typeof samePieces>[0], b: Parameters<typeof samePieces>[1]) => { const there = samePieces(a, b, projectId); assert.equal(samePieces(b, a, projectId), there, "the other way round too"); return there; };

test("a link need not say its fingerprint: put first, or given one later, it is still the same link", () => {
  const first = { ...install, parts: [as("link", "帖子", post)] };
  assert.equal(same(first, { ...post, contentHash: hash, parts: [as("document", "装法", install)] }), true, "the main one and the other changed places");
  assert.equal(same(first, { ...install, parts: [as("link", "帖子", { ...post, contentHash: hash })] }), true, "only a fingerprint was added");
  assert.equal(same(first, { ...install, parts: [as("link", "帖子", { ...post, artifactRevision: "2026-12-27" })] }), false, "another version of the link");
  assert.equal(same(first, { ...install, parts: [as("link", "帖子", { ...post, artifactRef: "https://example.test/other" })] }), false, "another link");
  assert.equal(same(first, { ...back, parts: [as("link", "帖子", post)] }), false, "another document");
  assert.equal(same(first, { ...install, parts: [as("link", "帖子", post), as("document", "退回", back)] }), false, "one more piece");
  assert.equal(same({ ...install, parts: [as("link", "帖子", { ...post, contentHash: hash })] }, { ...install, parts: [as("link", "帖子", { ...post, contentHash: "d".repeat(64) })] }), false, "both say one, and they differ");
});

test("a single thing is told apart by its fingerprint, as before there were pieces", () => {
  const pr = { artifactRef: "https://example.test/o/r/pull/7", artifactRevision: "e".repeat(40), contentHash: hash };
  assert.equal(same(pr, { ...pr, artifactRef: `${pr.artifactRef}/files` }), true);
  assert.equal(same(pr, { ...pr, contentHash: "d".repeat(64) }), false);
  assert.equal(same(pr, { ...pr, artifactRevision: "f".repeat(40) }), false);
});

test("a document number in capitals is the same document", async () => {
  const loud = { ...install, artifactRef: install.artifactRef.toUpperCase().replace("DOCUMENT:", "document:"), artifactRevision: install.artifactRevision.toUpperCase() };
  const reader = { getTaskProposal: async () => null } as unknown as Reader;
  await assert.rejects(assertDeliveryParts(reader, { id: "t", projectId } as Task, { ...install, technicalResult: "passed", parts: [as("document", "退回", loud)] }), /是同一份，算不了两样/);
  assert.equal(same({ ...install, parts: [as("document", "退回", back)] }, { ...back, parts: [as("document", "装法", loud)] }), true);
});

test("an address is a pull request's by where the number stands, however it is written; a page that only has the same words is not", async () => {
  const reader = { getTaskProposal: async () => null } as unknown as Reader;
  const bring = (artifactRef: string) => assertDeliveryParts(reader, { id: "t", projectId } as Task, { ...install, technicalResult: "passed", parts: [as("link", "帖子", { artifactRef, artifactRevision: "2026-12-26" })] });
  for (const ref of ["https://github.com/o/r/pull/7", "https://github.com/o/r/pull/7/checks", "https://github.com/o/r/pull/7.diff", "https://github.com/o/r//pull/7/checks", "https://github.com/o/r/pulls/7", "https://GitHub.com/O/R/Pull/7/checks",
    "https://github.com\\o\\r\\pull\\7\\checks", "https://github.com/o/r/x/../pull/7/checks", "https://github.com/o/r/%70ull/7", "https://api.github.com/repos/o/r/pulls/7", "https://git.example.test/api/v3/repos/o/r/pulls/7/files", "https://patch-diff.githubusercontent.com/raw/o/r/pull/7.diff",
    // Behind another site's address, or an API that names the repository by its number.
    "https://vscode.dev/github/o/r/pull/7", "https://vscode.dev/github.com/o/r/pull/7", "https://web.archive.org/web/2026/https://github.com/o/r/pull/7", "https://git.example.test/api/v3/repositories/12/pulls/7",
    "https://web.archive.org/web/2026/https://www.github.com/o/r/pull/7", "https://web.archive.org/web/2026/https://git.example.test/o/r/pull/7", "https://web.archive.org/web/2026/https://api.github.com/repos/o/r/pulls/7"])
    await assert.rejects(bring(ref), /PR 只能当主件/, ref);
  for (const ref of ["https://example.test/guide/how-to/pages/pull/3", "https://example.test/pull/3", "https://example.test/docs/pull/7-ways", "https://example.test/o/r/pull/7-ways", "https://github.com/o/r/pulls", "https://example.test/a?next=/o/r/pull/7"]) await bring(ref);
  // As the main piece it may not: whoever shows the Task reads a number out of that address and would show pull request 3 in its place.
  for (const artifactRef of ["https://example.test/guide/how-to/pages/pull/3", "https://example.test/a?next=/o/r/pull/7", "https://example.test/a/b/c/pull/./3", "repo:docs/pull/3", "git:github.com/o/r/pull/7/checks"])
    await assert.rejects(assertDeliveryParts(reader, { id: "t", projectId } as Task, { ...install, technicalResult: "passed", artifactRef, artifactRevision: "2026-12-26", parts: [as("document", "退回", back)] }), /会被当成 PR/, artifactRef);
});
