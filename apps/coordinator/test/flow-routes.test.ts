import assert from "node:assert/strict";
import test from "node:test";
import { mergeAcceptanceRoutes } from "../src/acceptance-relay/flow-routes.js";

const P = "00000000-0000-4000-8000-000000000001", S1 = "00000000-0000-4000-8000-000000000011", S2 = "00000000-0000-4000-8000-000000000012";

test("team routes send only Flow check items; an old route beside one keeps the declared items, the very same route sends both", () => {
  const flow = [{ projectId: P, recipient: "dev-check", sessionId: S1 }, { projectId: P, recipient: "dev-check", sessionId: S2 }];
  const senders = [{ projectId: P, sender: "flow-dispatcher" }];
  const alone = mergeAcceptanceRoutes({ flow, legacy: [], senders, leaderSenders: [] });
  assert.deepEqual(alone.routes.map(r => [r.sessionId, r.scope]), [[S1, "checks"], [S2, "checks"]]);
  assert.deepEqual(alone.overridden, []);

  const beside = mergeAcceptanceRoutes({ flow, legacy: [{ projectId: P, recipient: "dev-check", sessionId: S1, sender: "acceptance-bot" }], senders, leaderSenders: [] });
  assert.deepEqual(beside.routes.map(r => [r.sessionId, r.sender, r.scope]),
    [[S1, "flow-dispatcher", "checks"], [S2, "flow-dispatcher", "checks"], [S1, "acceptance-bot", "declared"]]);
  assert.deepEqual(beside.overridden, [P]);

  const same = mergeAcceptanceRoutes({ flow, legacy: [{ projectId: P, recipient: "dev-check", sessionId: S1, sender: "flow-dispatcher" }], senders, leaderSenders: [] });
  assert.deepEqual(same.routes.map(r => [r.sessionId, r.scope]), [[S1, undefined], [S2, "checks"]]);

  // A project without a team route keeps its old routes exactly.
  const other = { projectId: "00000000-0000-4000-8000-000000000002", recipient: "x", sessionId: S1, sender: "y" };
  assert.deepEqual(mergeAcceptanceRoutes({ flow, legacy: [other], senders, leaderSenders: [] }).routes.at(-1), other);
});
