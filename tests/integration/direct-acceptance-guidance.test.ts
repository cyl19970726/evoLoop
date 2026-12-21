import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { CommandResult, Principal } from "@evoloop/contracts";
import { runCli } from "../../apps/cli/src/application.js";
import { AcceptanceRelayService } from "../../apps/coordinator/src/acceptance-relay/service.js";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { fixtureRoleId } from "./role-fixture.test.js";
import { opinionFixture } from "./task-opinion-fixture.js";

function rejection(result: CommandResult, code: string) {
  assert.equal(result.status, "rejected", JSON.stringify(result));
  assert.equal(result.code, code);
  return result.message;
}

test("a declared agent can record direct use from either CLI read after removing the inapplicable baseline", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const consumer: Principal = { actorId: "daily-reader", identityKind: "agent", projectIds: [f.projectId], permissions: ["task"] };
  const token = randomUUID(), otherToken = randomUUID();
  const relay = new AcceptanceRelayService({ pool: f.pool, workflow: f.workflow, messages: {} as never,
    principals: async () => [consumer], canWrite: () => true, leaderSession: async () => null,
    qualify: async () => null, capabilities: async () => [] });
  const app = await buildServer({ service: f.workflow, acceptanceRelay: relay,
    credentials: [{ ...consumer, token }, { ...f.reviewer, token: otherToken }] });
  t.after(() => app.close());
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const stateDir = await mkdtemp(join(tmpdir(), "el-direct-acceptance-"));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const cli = async (args: string[]) => {
    let stdout = "", stderr = "";
    const code = await runCli(args, { EVOLOOP_API_URL: origin, EVOLOOP_TOKEN: token, EVOLOOP_PROJECT: f.projectId, EVOLOOP_STATE_DIR: stateDir },
      { stdout: value => { stdout += value; }, stderr: value => { stderr += value; } });
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout);
  };

  const taskId = randomUUID();
  await f.applied({ type: "task.create", taskId, title: "Daily report", content: "Read the fixed report.",
    acceptance: "1. Read the report.\n2. Compare the daily totals.", owner: fixtureRoleId(f.reviewer.actorId),
    consumer: consumer.actorId, acceptanceTarget: "named_agent", noStageReason: "Isolated fixture" });
  await f.applied({ type: "task.start", taskId, expectedVersion: 1, reason: "Pin the report criteria" });
  const delivery = await f.deliver(taskId, "Daily report fixture");
  const detail = await f.task(taskId, consumer);
  const observation = { type: "observation.record", projectId: f.projectId, operationId: randomUUID(), taskId,
    deliveryId: delivery.id, observer: consumer.actorId, observerKind: "agent", result: "used",
    evidence: "Read the report and compared the daily totals.", reason: "Independent use", conditionResults: [{ number: 1, result: "passed" }] };
  const mine = await cli(["work", "acceptance", "mine"]);
  const item = mine.direct.find((entry: { taskId: string }) => entry.taskId === taskId);
  assert.ok(item);
  const taskRead = await cli(["work", "acceptance", taskId]);
  assert.deepEqual(taskRead.direct, item);
  assert.deepEqual(item.observation, { type: "observation.record", observer: consumer.actorId, observerKind: "agent",
    conditionResults: { required: true, count: 2 }, omit: ["acceptanceBaseline", "opinionBaseline"] });
  const elsewhere = await app.inject({ url: `/api/projects/${f.projectId}/tasks/${taskId}/acceptance-relay?direct=1`,
    headers: { authorization: `Bearer ${otherToken}` } });
  assert.equal(elsewhere.statusCode, 200, elsewhere.body);
  assert.equal(elsewhere.json().direct, null);
  const unavailable = t.mock.method(relay, "directForTask", async () => { throw new Error("fixture read failed"); });
  try {
    const partial = await cli(["work", "acceptance", taskId]);
    assert.deepEqual(partial.items, taskRead.items);
    assert.equal(partial.canLinkObservation, taskRead.canLinkObservation);
    assert.equal(partial.directComplete, false);
    assert.equal(partial.directError, "DIRECT_UNAVAILABLE");
  } finally { unavailable.mock.restore(); }
  const schema = await cli(["command", "schema", "observation.record"]);
  assert.match(schema.properties.acceptanceBaseline.description, /formal acceptance.*declared human.*passed/);
  assert.match(schema.properties.opinionBaseline.description, /declared human.*requests an opinion/);

  const guide = item.observation;
  const input = { ...observation, operationId: randomUUID(), type: guide.type, taskId: item.taskId, deliveryId: item.deliveryId,
    observer: guide.observer, observerKind: guide.observerKind,
    conditionResults: Array.from({ length: guide.conditionResults.count }, (_, i) => ({ number: i + 1, result: "passed" })) };
  const rejected = await app.inject({ method: "POST", url: "/api/commands", headers: { authorization: `Bearer ${token}` },
    payload: { ...input, operationId: randomUUID(), acceptanceBaseline: { taskRevisionId: delivery.taskRevisionId, expectedVersion: detail.task.version } } });
  assert.equal(rejected.statusCode, 409, rejected.body);
  assert.match(rejection(rejected.json(), "TASK_ACCEPTANCE_UNAVAILABLE"), /智能体 daily-reader 直接验收.*acceptanceBaseline.*去掉该字段后重新提交/);
  assert.deepEqual((await f.task(taskId, consumer)).observations, []);
  const file = join(stateDir, "observation.json");
  await writeFile(file, JSON.stringify(input));
  assert.equal((await cli(["command", "run", file])).status, "applied");
  const recorded = (await f.task(taskId, consumer)).observations!;
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0]?.observer, consumer.actorId);
  assert.equal(recorded[0]?.conditionReview?.results.length, 2);
  assert.equal((await cli(["work", "acceptance", "mine"])).direct.some((entry: { taskId: string }) => entry.taskId === taskId), false);
  assert.equal((await cli(["work", "acceptance", taskId])).direct, null);
});

test("baseline rejections give different next steps for no opinion, an opinion, and a failed technical check", async t => {
  const f = await opinionFixture();
  t.after(f.cleanup);
  const formal = await f.create({ title: "Formal acceptance", acceptancePurpose: "acceptance" });
  await f.deliver(formal);
  const noOpinion = await f.opinion(formal, "I read the report.");
  assert.match(rejection(await f.issue(f.human, noOpinion), "TASK_OPINION_UNAVAILABLE"), /没有征求意见.*去掉 opinionBaseline/);

  const opinion = await f.create({ title: "Opinion request" });
  await f.deliver(opinion);
  async function useAcceptanceBaseline(taskId: string) {
    const { opinionBaseline, ...draft } = await f.opinion(taskId, "I read the report.");
    return rejection(await f.issue(f.human, { ...draft, acceptanceBaseline: opinionBaseline }), "TASK_ACCEPTANCE_UNAVAILABLE");
  }
  assert.match(await useAcceptanceBaseline(opinion), /征求意见.*opinionBaseline.*acceptanceBaseline/);

  const failed = await f.create({ title: "Failed technical check", acceptancePurpose: "acceptance" });
  await f.deliver(failed, "Failed fixture report", "failed");
  assert.match(await useAcceptanceBaseline(failed), /技术检查未通过.*acceptanceBaseline.*技术检查通过/);
});
