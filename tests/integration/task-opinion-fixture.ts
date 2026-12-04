import "../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { migrate, PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { WorkflowService } from "@evoloop/core";
import type { AcceptancePurpose, CommandInput, Principal } from "@evoloop/contracts";
import { fixtureRoleId, seedFixtureRole } from "./role-fixture.test.js";

export const divisionPrompt = [
  "## 请你给意见", "",
  "决定：流程改进由现有开发负责、文档随每次代码一同修改、架构评审先按需安排。", "",
  "问题：你希望哪一项改为专人负责，为什么？", "",
  "## 背景", "", "这份合成样本用于交流分工。",
].join("\n");

export async function opinionFixture() {
  const database = process.env.TEST_DATABASE_URL;
  if (!database) throw new Error("TEST_DATABASE_URL must name the isolated fixture database");
  const schema = "opinion_" + randomUUID().replaceAll("-", "");
  await migrate(database, schema);
  const pool = new pg.Pool({ connectionString: database, options: "-c search_path=" + schema });
  const projectId = randomUUID();
  const reviewer: Principal = { actorId: "fixture-author", identityKind: "agent", projectIds: [projectId],
    permissions: ["task", "document", "session", "management"], decisions: true };
  const human: Principal = { actorId: "fixture-reader", identityKind: "human", projectIds: [projectId], permissions: ["task", "document"] };
  const other: Principal = { ...human, actorId: "fixture-other" };
  const workflow = new WorkflowService({ uow: new PostgresUnitOfWork(pool), clock: { now: () => new Date().toISOString() },
    ids: { next: randomUUID }, hasher: { hash: value => createHash("sha256").update(value).digest("hex") } });
  const issue = (actor: Principal, command: Record<string, unknown>) =>
    workflow.execute(actor, { operationId: randomUUID(), projectId, ...command } as CommandInput);
  const applied = async (command: Record<string, unknown>) => {
    const result = await issue(reviewer, command);
    assert.equal(result.status, "applied", JSON.stringify(result));
    return result;
  };
  await applied({ type: "project.create", title: "意见交互隔离样本" });
  const owner = fixtureRoleId(reviewer.actorId);
  await seedFixtureRole(pool, projectId, owner, { title: "产品开发" });
  const task = (taskId: string, actor = human) => workflow.getTask(actor, projectId, taskId);
  async function create({ title, content = divisionPrompt, acceptance = "使用者亲读固定成果并给意见。", acceptancePurpose = "opinion", precondition = "none" }: {
    title: string; content?: string; acceptance?: string; acceptancePurpose?: AcceptancePurpose | null; precondition?: "none" | "release";
  }) {
    const taskId = randomUUID();
    await applied({ type: "task.create", taskId, title, content, acceptance,
      owner, consumer: human.actorId, acceptanceTarget: "human", acceptanceMode: "human_required",
      ...(acceptancePurpose ? { acceptancePurpose } : {}), acceptancePrecondition: precondition, completionBoundary: "delivered", noStage: true, noStageReason: "隔离样本" });
    await applied({ type: "task.start", taskId, expectedVersion: 1, basis: [], reason: "固定样本材料" });
    return taskId;
  }
  async function deliver(taskId: string, title = "分工调整 · 固定报告") {
    const documentId = randomUUID();
    const body = "# " + title + "\n\n每次代码改动一起维护相关文档。现在先保持各职责的安排。";
    const report = await applied({ type: "document.create", documentId, title, body });
    await applied({ type: "document.adopt", documentId, expectedVersion: 1, revisionId: report.revisionId, reason: "公开合成报告" });
    await applied({ type: "delivery.record", taskId, expectedVersion: (await task(taskId)).task.version,
      artifactRef: "document:" + documentId + "@" + report.revisionId, artifactRevision: report.revisionId,
      contentHash: createHash("sha256").update(body).digest("hex"), technicalResult: "passed",
      technicalEvidence: "样本报告可读", reason: "提供固定成果" });
    return (await task(taskId)).deliveries!.at(-1)!;
  }
  async function opinion(taskId: string, words: string) {
    const detail = await task(taskId);
    return { type: "observation.record", taskId, deliveryId: detail.deliveries!.at(-1)!.id,
      opinionBaseline: { taskRevisionId: detail.revision.id, expectedVersion: detail.task.version },
      observer: human.actorId, observerKind: "human", result: "used", evidence: words, reason: "读了成果，提供意见。" };
  }
  async function cleanup() {
    await pool.end();
    const client = new pg.Client({ connectionString: database });
    await client.connect();
    try { await client.query('DROP SCHEMA "' + schema + '" CASCADE'); }
    finally { await client.end(); }
  }
  return { pool, projectId, workflow, reviewer, human, other, create, deliver, task, opinion, issue, applied, cleanup };
}
