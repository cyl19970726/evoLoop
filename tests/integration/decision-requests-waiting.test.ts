import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { readDecisionRequest, readDecisionRequestsWaitingAt } from "@evoloop/adapter-postgres/decisions-for-me";
import { WorkflowService } from "@evoloop/core";
import type { Principal } from "@evoloop/contracts";
import type { DecisionRequestsWaitingAt } from "@evoloop/contracts/decision-requests";
import { buildServer } from "../../apps/coordinator/src/server.js";

test("recovers decision waits at two cutoffs, pages the evidence and keeps the original read boundary", async t => {
  const url = process.env.TEST_DATABASE_URL!;
  const schema = `el_decision_wait_${randomUUID().replaceAll("-", "")}`;
  await migrate(url, schema);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
  const projectId = randomUUID();
  const project = { projectIds: [projectId], permissions: ["task"] as Principal["permissions"] };
  const leader: Principal = { ...project, actorId: "leader", decisionSubject: "local-leader" };
  const requirements: Principal = { ...project, actorId: "requirements", decisionSubject: "local-requirements", decisions: true };
  const evocation: Principal = { ...requirements, actorId: "evocation", decisionSubject: "local-evocation" };
  const uninvolved: Principal = { ...project, actorId: "uninvolved", decisionSubject: "local-uninvolved" };
  const people = [leader, requirements, evocation, uninvolved];
  const firstCutoff = "2026-12-17T00:00:00.000Z";
  const secondCutoff = "2026-12-17T01:00:00.000Z";
  const start = "2026-12-16T07:21:00.000Z";
  let now = start;
  const workflow = new WorkflowService({
    uow: new PostgresUnitOfWork(pool), clock: { now: () => now }, ids: { next: randomUUID },
    decisionRequestRecipients: people, hasher: { hash: s => createHash("sha256").update(s).digest("hex") },
  });
  const credentials = people.map(({ actorId, projectIds, permissions, decisions }) => ({
    actorId, projectIds, permissions, ...(decisions ? { decisions } : {}), token: randomUUID(),
  }));
  const app = await buildServer({ service: workflow, credentials,
    decisionRequest: (p, principal, id) => readDecisionRequest(pool, p, principal, id),
    decisionRequestsWaitingAt: (p, principal, query) => readDecisionRequestsWaitingAt(pool, p, principal, query),
  });
  t.after(async () => {
    await app.close();
    await pool.end();
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',$2)", [projectId, now]);
  const send = async (principal: Principal, command: Record<string, unknown>) => {
    const result = await workflow.execute(principal, { projectId, operationId: randomUUID(), ...command } as never);
    assert.equal(result.status, "applied", JSON.stringify(result));
  };
  const ask = async (requestedFrom = requirements.actorId, extras: Record<string, unknown> = {}) => {
    const requestId = randomUUID();
    await send(leader, { type: "decision.request.create", requestId, requestedFrom, subject: "PRIVATE subject", question: "PRIVATE body", ...extras });
    return requestId;
  };
  const answer = (requestId: string) => send(requirements, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "PRIVATE reply" });
  const withdraw = (requestId: string) => send(leader, { type: "decision.request.withdraw", requestId, expectedVersion: 1, reason: "PRIVATE reason" });
  const first = await ask();
  now = "2026-12-16T08:00:00.000Z";
  const answerAfter = await ask(), withdrawAfter = await ask(), answerBefore = await ask(), withdrawAt = await ask();
  const methodReview = await ask(evocation.actorId);
  await send(evocation, { type: "decision.request.create", requestId: randomUUID(), requestedFrom: requirements.actorId,
    subject: "Different sender", question: "Check the sender filter" });
  await ask(requirements.actorId, { expiresAt: firstCutoff, defaultAnswer: "defer", category: "routine" });
  const open = [];
  for (let minute = 0; minute < 15; minute++) {
    now = new Date(Date.parse("2026-12-16T09:00:00.000Z") + 60000 * minute).toISOString();
    open.push(await ask());
  }
  now = "2026-12-16T15:00:00.000Z";
  await answer(answerBefore);
  now = firstCutoff;
  await withdraw(withdrawAt);

  const legacy = randomUUID(), held = randomUUID();
  await pool.query(`
    INSERT INTO decision_request(project_id,request_id,requested_by,requested_from,subject,question,state,version,
      created_at,updated_at,requester_subject,recipient_subjects,recipient_resolution)
    VALUES ($1,$2,'leader','requirements','PRIVATE legacy','PRIVATE body','open',1,$4,$4,NULL,NULL,NULL),
      ($1,$3,'leader','requirements','PRIVATE held','PRIVATE body','open',2,$4,$5::text::timestamptz,'local-leader',
        ARRAY['local-requirements'], jsonb_build_object('at',$5::text))
  `, [projectId, legacy, held, "2026-12-16T06:00:00.000Z", "2026-12-17T00:45:00.000Z"]);
  const get = (path: string, actorId = requirements.actorId) => app.inject({ url: path,
    headers: { authorization: `Bearer ${credentials.find(credential => credential.actorId === actorId)!.token}` } });
  const base = `/api/projects/${projectId}/decision-requests/waiting-at?requestedBy=leader&requestedFrom=requirements&asOf=`;
  const read = async (cutoff: string, suffix = "", actorId = requirements.actorId) => {
    const res = await get(base + encodeURIComponent(cutoff) + suffix, actorId);
    assert.equal(res.statusCode, 200, res.body);
    assert.doesNotMatch(res.body, /PRIVATE|local-leader|local-requirements/);
    return res.json() as DecisionRequestsWaitingAt;
  };

  const before = await read(firstCutoff);
  assert.equal(before.waitingCount, 18);
  assert.deepEqual(before.coverage, { source: "decision_requests", matchedRequests: 23, gaps: 1, countKind: "lower_bound" });
  assert.deepEqual(before.longest, { id: first, link: `/api/projects/${projectId}/decision-requests/${first}`,
    since: start, waitSeconds: 59940 });
  assert.deepEqual(before.items.find(item => item.id === legacy), {
    kind: "gap", id: legacy, link: `/api/projects/${projectId}/decision-requests/${legacy}`,
    reason: "missing_participant_binding", createdAt: "2026-12-16T06:00:00.000Z",
  });
  const ids = [];
  let after: string | null = null;
  do {
    const page: DecisionRequestsWaitingAt = await read(firstCutoff, `&limit=5${after ? `&after=${after}` : ""}`, leader.actorId);
    assert.deepEqual(page.coverage, before.coverage);
    assert.deepEqual(page.longest, before.longest);
    ids.push(...page.items.map(item => item.id));
    assert.ok(ids.length <= before.items.length, "paging must stop");
    after = page.nextAfter;
  } while (after);
  assert.deepEqual(ids, before.items.map(item => item.id));
  assert.deepEqual(new Set(ids), new Set([first, answerAfter, withdrawAfter, ...open, legacy]));
  assert.ok(!ids.includes(methodReview));
  assert.equal((await get(base + firstCutoff, uninvolved.actorId)).statusCode, 404);
  assert.equal((await get(before.longest!.link, uninvolved.actorId)).statusCode, 404);
  assert.equal((await get(before.longest!.link)).json().createdAt, start);

  now = "2026-12-17T00:30:00.000Z";
  await answer(answerAfter);
  await withdraw(withdrawAfter);
  await send(requirements, { type: "decision.request.withdraw", requestId: legacy, expectedVersion: 1, reason: "PRIVATE legacy reason" });
  assert.deepEqual(await read("2026-12-17T08:00:00+08:00"), before);
  const second = await read(secondCutoff);
  assert.equal(second.waitingCount, 17);
  assert.deepEqual(second.coverage, { ...before.coverage, gaps: 0, countKind: "exact" });
  assert.deepEqual(second.items.find(item => item.id === held), {
    id: held, link: `/api/projects/${projectId}/decision-requests/${held}`, kind: "waiting", since: "2026-12-17T00:45:00.000Z",
  });
  assert.equal((await get(`/api/projects/${projectId}/decision-requests/${held}`)).json().recipientVerifiedAt, "2026-12-17T00:45:00.000Z");
  const future = await get(base + "2099-01-01T00:00:00Z");
  assert.equal(future.statusCode, 409);
  assert.equal(future.json().code, "INVALID_WINDOW");
  const invalidCursor = await get(base + firstCutoff + "&after=" + randomUUID());
  assert.equal(invalidCursor.statusCode, 409);
  assert.equal(invalidCursor.json().code, "INVALID_CURSOR");
});
