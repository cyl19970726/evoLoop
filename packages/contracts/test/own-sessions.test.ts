import assert from "node:assert/strict";
import test from "node:test";
import { ownSessionCreateRequest, ownSessionEndRequest, ownSessionMadeAgain, ownSessionUnsaved } from "../src/own-sessions.js";
import { terminalOpenRequest } from "../src/terminal.js";

const id = "11111111-1111-4111-8111-111111111111";
const create = { operationId: id, id, messageId: id, text: "看一下这个问题", model: "model-a" };

test("own session: each mode takes only what it can use", () => {
  const ok = (extra: object) => ownSessionCreateRequest.safeParse({ ...create, ...extra }).success;
  assert.equal(ok({ mode: "talk" }), true);
  assert.equal(ok({ mode: "talk", repositoryId: "repo" }), false);
  assert.equal(ok({ mode: "branch_new", repositoryId: "repo" }), true);
  assert.equal(ok({ mode: "branch_new" }), false);
  assert.equal(ok({ mode: "branch_new", repositoryId: "repo", branch: "topic" }), false);
  assert.equal(ok({ mode: "branch_existing", repositoryId: "repo", branch: "topic" }), true);
  assert.equal(ok({ mode: "branch_existing", repositoryId: "repo" }), false);
  assert.equal(ok({ mode: "look", repositoryId: "repo" }), true);
  assert.equal(ok({ mode: "look", repositoryId: "repo", branch: "topic" }), true);
  // The service chooses the working directory.
  assert.equal(ok({ mode: "talk", cwd: "/somewhere" }), false);
});

test("own session: ending says which tree was seen, or that there is none", () => {
  const end = { operationId: id, expectedVersion: 1, how: "keep" };
  assert.equal(ownSessionEndRequest.safeParse({ ...end, expectedTree: null }).success, true);
  assert.equal(ownSessionEndRequest.safeParse(end).success, false);
});

test("own session: what is built or installed again is known by its name alone, and only by a whole part of it", () => {
  for (const name of ["dist/", "packages/a/dist/index.js", "node_modules/", "web/.next/", ".vite/deps", "coverage/lcov.info", "a/.turbo/", "tools/__pycache__/x.pyc", "tsconfig.tsbuildinfo", "a/b.tsbuildinfo", ".DS_Store", "docs/.DS_Store"]) assert.equal(ownSessionMadeAgain(name), true, name);
  for (const name of [".env", "secrets/token", "dist.env", "distance/", "my-dist/", "coverage.md", "a.DS_Store", "tsbuildinfo", `node_modules/mine/（${ownSessionUnsaved}）`]) assert.equal(ownSessionMadeAgain(name), false, name);
});

test("terminal: the command is one line without control characters", () => {
  const ok = (command: string) => terminalOpenRequest.safeParse({ operationId: id, cols: 80, rows: 24, command }).success;
  assert.equal(ok("npm test -- --test-concurrency=4"), true);
  for (const command of ["a\nb", "a\tb", "a\u001b[0m", "a\u007f", "x".repeat(2001), "   "]) assert.equal(ok(command), false, JSON.stringify(command));
});
