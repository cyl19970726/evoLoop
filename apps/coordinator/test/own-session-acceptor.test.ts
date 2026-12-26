// Whether the one who tries the pull requests would get the work, asked before a Task is registered for it (own-sessions.md §7).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { RuntimeSessionRecord } from "@evoloop/contracts";
import { acceptorUnreachable, type AcceptorDeps } from "../src/own-sessions/acceptor.js";

const route = { projectId: "p", recipient: "tester", sessionId: "s", sender: "notices" };
const asked: unknown[] = [];
const deps = (over: Partial<AcceptorDeps>) => acceptorUnreachable({ routes: async () => [route], session: async () => ({ id: "s" }) as RuntimeSessionRecord,
  problems: async input => { asked.push(input); return []; }, ...over });

test("a Session that takes the work: nothing is in the way, and it is judged as the one the dispatch would use", async () => {
  assert.equal(await deps({})("p", "tester"), null);
  assert.deepEqual(asked, [{ projectId: "p", session: { id: "s" }, senderActorId: "notices", receiverActorId: "tester" }]);
});
test("no way there: none at all, one of somebody else or of another project, and one that only takes a Flow's checks", async () => {
  for (const routes of [[], [{ ...route, recipient: "other" }], [{ ...route, projectId: "q" }], [{ ...route, scope: "checks" as const }]])
    assert.match((await deps({ routes: async () => routes })("p", "tester"))!, /没有给它送活的路/);
  assert.equal(await deps({ routes: async () => [{ ...route, scope: "declared" }] })("p", "tester"), null);
});
test("what is wrong with its Session is said in words, and a code without any is said as it is", async () => {
  assert.equal(await deps({ session: async () => null })("p", "tester"), "它的会话没开着。");
  assert.equal(await deps({ problems: async () => ["RECIPIENT_BINDING_MISSING", "MESSAGE_GRANT_MISSING", "SOMETHING_NEW"] })("p", "tester"),
    "它的会话没有绑定它自己的身份；没有让服务给它发活的授权；SOMETHING_NEW。");
});
