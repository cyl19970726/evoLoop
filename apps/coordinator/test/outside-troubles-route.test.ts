/** What runs outside the service and has been wrong for an hour is given with what waits for the person the project belongs to, and to nobody else. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { OutsideTrouble } from "@evoloop/contracts/routine-health";
import type { WorkflowService } from "@evoloop/core";
import { authConfigSchema } from "../src/auth.js";
import { buildServer } from "../src/server.js";

const projectId = randomUUID(), tokens = { owner: "a".repeat(40), session: "b".repeat(40), other: "c".repeat(40), few: "d".repeat(40) };
const one = (actorId: string, token: string, identityKind: "human" | "agent") => ({ token, actorId, projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true, identityKind });
const credentials = authConfigSchema.parse([one("owner", tokens.owner, "human"), one("owners-session", tokens.session, "agent"), one("another-person", tokens.other, "human"), { ...one("owner-too", tokens.few, "human"), permissions: ["task", "document"] }]);
// The server takes these from the service when it is built.
const queries = { listRoles: async () => ({ items: [], nextCursor: null }), listRoleRevisions: async () => [], listRoleReviews: async () => [], listRoleHandoffs: async () => [],
  listRoleSessionBindings: async () => [], listSchedules: async () => [], listScheduleRevisions: async () => [], listScheduleOccurrences: async () => [], getProject: async () => ({ id: projectId }) };
const trouble: OutsideTrouble = { id: "backup", title: "每天备份", keeper: "值守", what: "missed", dueAtUtc: "2026-12-27T05:30:00.000Z", foundAtUtc: "2026-12-27T06:31:00.000Z", toldAtUtc: null };

test("the owner gets it beside what waits, uncounted; an agent and another person do not, and nothing is even read for them", async () => {
  const decisions = { items: [], observedAt: "2026-12-27T08:00:00.000Z" }, asked: string[] = [];
  let answer: () => Promise<OutsideTrouble[] | undefined> = async () => [trouble], broken = false;
  const app = await buildServer({ credentials, service: queries as unknown as WorkflowService, decisionsForMe: async () => decisions,
    isSessionAttentionOwner: async (project, actorId) => { if (broken) throw new Error("made up"); return project === projectId && actorId !== "another-person"; }, outsideTroubles: async project => { asked.push(project); return answer(); } });
  try {
    const read = async (token: string) => { const response = await app.inject({ url: `/api/projects/${projectId}/decisions-for-me`, headers: { authorization: `Bearer ${token}` } }); assert.equal(response.statusCode, 200, response.body); return response.json(); };
    assert.deepEqual(await read(tokens.owner), { ...decisions, outsideTroubles: [trouble] });
    assert.deepEqual([await read(tokens.session), await read(tokens.other), asked], [decisions, decisions, [projectId]]);
    // None is an answer; that it is not known is another, and what waits is given all the same.
    answer = async () => []; assert.deepEqual((await read(tokens.owner)).outsideTroubles, []);
    answer = async () => undefined; assert.deepEqual(await read(tokens.owner), decisions);
    answer = async () => { throw new Error("made up"); }; assert.deepEqual(await read(tokens.owner), decisions);
    answer = async () => [trouble]; assert.deepEqual((await read(tokens.few)).outsideTroubles, [trouble]); broken = true; assert.deepEqual(await read(tokens.few), decisions, "nobody can read whose project it is");
  } finally { await app.close(); }
});
