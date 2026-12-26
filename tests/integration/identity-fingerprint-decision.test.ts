import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { readDecisionRequest } from "@evoloop/adapter-postgres/decisions-for-me";
import { WorkflowService } from "@evoloop/core";
import { finishKey, newKey } from "../../apps/cli/src/identity-key.js";
import { localDecisionPrincipal, readIdentities } from "../../apps/coordinator/src/auth.js";
import { buildServer } from "../../apps/coordinator/src/server.js";

test("an open question is still answered with the same key once the file keeps only its fingerprint, and not with another key", async t => {
  const url = process.env.TEST_DATABASE_URL!, schema = `el_identity_print_${randomUUID().replaceAll("-", "")}`;
  await migrate(url, schema);
  const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` }), closing: Array<() => Promise<unknown>> = [];
  t.after(async () => {
    for (const close of closing) await close();
    await pool.end();
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); }
  });
  const projectId = randomUUID(), key = "o".repeat(43), agentKey = "a".repeat(43);
  await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Fixture',now())", [projectId]);
  const fingerprint = (token: string) => ({ tokenFingerprint: createHash("sha256").update("decision-recipient-v1\0").update(token).digest("hex") });
  const owner = { actorId: "owner", projectIds: [projectId], permissions: ["task", "management"], identityKind: "human" };
  /** The service as it starts with this file. */
  const started = async (text: string) => {
    const credentials = readIdentities(text);
    const service = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID },
      decisionRequestRecipients: credentials.map(localDecisionPrincipal), hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
    const app = await buildServer({ service, credentials, decisionRequest: (project, principal, id) => readDecisionRequest(pool, project, principal, id) });
    closing.push(() => app.close());
    const send = async (token: string, command: object) => app.inject({ method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${token}` },
      payload: { projectId, operationId: randomUUID(), ...command } });
    return { ask: async () => { const requestId = randomUUID(), reply = await send(agentKey, { type: "decision.request.create", requestId, requestedFrom: "owner", subject: "which", question: "which one" });
      assert.equal(reply.json().status, "applied", reply.body); return requestId; },
      answer: (token: string, requestId: string) => send(token, { type: "decision.request.answer", requestId, expectedVersion: 1, answer: "this one" }) };
  };
  const file = (value: object) => JSON.stringify([{ ...owner, ...value }, { token: agentKey, actorId: "agent", projectIds: [projectId], permissions: ["task"] }]);
  const before = await started(file({ token: key })), first = await before.ask(), second = await before.ask();

  const kept = await started(file(fingerprint(key))), answered = await kept.answer(key, first);
  assert.equal(answered.json().status, "applied", answered.body);
  assert.equal((await kept.answer(fingerprint(key).tokenFingerprint, second)).statusCode, 401, "the fingerprint is no key");

  // Why the command asks to have them answered first: what was asked of the old key is not for the new one.
  const dir = await mkdtemp(join(tmpdir(), "evoloop-identity-print-")), path = join(dir, "auth.json");
  closing.push(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path, file(fingerprint(key)), { mode: 0o600 });
  let another = "", held = "";
  const person = (word: string) => ({ tell: () => {}, ask: async () => word, copy: async (text: string) => { if (text) another = text; held = text; }, clipboard: async () => held });
  await newKey(path, "owner", person("做好了"));
  const both = await started(await readFile(path, "utf8")), refused = await both.answer(another, second);
  assert.match(refused.body, /NOT_THE_DECIDER/);
  assert.equal((await both.answer(key, second)).json().status, "applied", "the old key answers it as long as it is there");
  await finishKey(path, "owner", person("登进去了"));
  const third = await both.ask(), only = await started(await readFile(path, "utf8"));
  assert.equal((await only.answer(another, third)).json().status, "applied", "what was asked while both were there is for the new one too");
  assert.equal((await only.answer(key, third)).statusCode, 401, "the old key is out");
});
