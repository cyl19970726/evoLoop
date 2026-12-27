// The document list (Task afe7e585): newest current revision first with a (time, id) cursor, server-side type, relation and
// title filters, the brief kind, and the migration that moves only 每日简报 reports. Needs a dedicated evoloop_*_test database.
import "../../../scripts/test-database-guard.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { WorkflowService } from "@evoloop/core";
import type { Document, DocumentListKind, DocumentStatusFilter, Principal } from "@evoloop/contracts";
import { migrate, PostgresUnitOfWork } from "../src/index.ts";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
const schema = `el_doclist_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
const uow = new PostgresUnitOfWork(pool);
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const workflow = new WorkflowService({ uow, clock: { now: () => new Date().toISOString() }, ids: { next: randomUUID }, hasher: { hash } });
const p = randomUUID(), role = randomUUID(), roleRev = randomUUID();
const lead: Principal = { actorId: "lead", projectIds: [p], permissions: ["task", "document", "session", "management"], decisions: true };

before(async () => {
  await migrate(url!, schema);
  await workflow.execute(lead, { type: "project.create", projectId: p, operationId: randomUUID(), title: "Document list" });
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO role_definition(project_id,role_id,version,current_revision_id,state,proposed_by,created_at_utc,review_at_utc,trial_started_at_utc)
      VALUES($1,$2,1,$3,'trial','lead',now(),now()+interval '1 day',now())`, [p, role, roleRev]);
    await c.query(`INSERT INTO role_revision(project_id,role_id,revision_id,version,state,proposal,actor_id,reason,created_at_utc,review_at_utc)
      VALUES($1,$2,$3,1,'trial','{}'::jsonb,'lead','trial',now(),now()+interval '1 day')`, [p, role, roleRev]);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
});
after(async () => {
  await pool.end();
  const c = new pg.Client({ connectionString: url }); await c.connect();
  try { await c.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await c.end(); }
});

async function apply(command: Record<string, unknown>) {
  const result = await workflow.execute(lead, { projectId: p, operationId: randomUUID(), ...command } as never);
  assert.equal(result.status, "applied", JSON.stringify(result));
  return result as typeof result & { revisionId?: string };
}
const list = (...args: Parameters<WorkflowService["listDocuments"]> extends [unknown, unknown, ...infer rest] ? rest : never) =>
  workflow.listDocuments(lead, p, ...args);
async function save(title: string, kind: string | null, extra: Record<string, unknown> = {}) {
  const documentId = randomUUID();
  const created = await apply({ type: "document.create", documentId, title, body: `# ${title}`, kind, ...extra });
  return { documentId, revisionId: created.revisionId! };
}
/** Pin each document's current revision to a distinct instant, so the order under test does not depend on the clock. */
async function stamp(entries: Array<{ documentId: string; at: string }>) {
  const c = await pool.connect();
  try {
    await c.query("ALTER TABLE document_revision DISABLE TRIGGER immutable_document_revision");
    for (const { documentId, at } of entries)
      await c.query("UPDATE document_revision SET created_at=$3::timestamptz WHERE project_id=$1 AND document_id=$2", [p, documentId, at]);
    await c.query("ALTER TABLE document_revision ENABLE TRIGGER immutable_document_revision");
  } finally { c.release(); }
}
async function readAll(...args: [kind?: DocumentListKind, status?: DocumentStatusFilter, search?: string]): Promise<Document[]> {
  const out: Document[] = []; let cursor: string | undefined;
  do {
    const page = await workflow.listDocuments(lead, p, 3, cursor, ...args);
    out.push(...page.items); cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

test("the default order is the newest current revision first; pages neither repeat nor skip; a new revision moves a document to the front", async () => {
  const docs = [];
  for (let i = 0; i < 8; i += 1) docs.push(await save(`列表文档 ${i}`, "spec"));
  // Two documents share one instant: the id breaks the tie, and the cursor still never repeats or skips.
  await stamp(docs.map((d, i) => ({ documentId: d.documentId, at: `2026-01-0${i < 6 ? i + 1 : 5}T00:00:00.123456Z` })));
  const all = await readAll(undefined, undefined);
  const ours = all.filter(d => d.title.startsWith("列表文档"));
  assert.equal(ours.length, 8);
  assert.equal(new Set(all.map(d => d.id)).size, all.length, "no document twice");
  const times = ours.map(d => d.updatedAt!);
  assert.deepEqual([...times].sort().reverse(), times, "newest first");
  // Move the oldest forward with a real revision.
  const oldest = docs[0]!;
  await apply({ type: "document.revise", documentId: oldest.documentId, expectedVersion: 1, body: "# 新的修订", reason: "更新" });
  const first = await list(3);
  assert.equal(first.items[0]!.id, oldest.documentId);
  assert.ok(first.items[0]!.updatedAt, "every row carries its time");
});

test("a cursor from before the time-ordered list is refused instead of read as something else", async () => {
  await assert.rejects(() => list(3, randomUUID()), /游标无效|INVALID_CURSOR/);
});

test("the brief kind: saved through the command with an origin; an unknown kind is refused", async () => {
  const brief = await save("每日简报 2026-11-20", "brief");
  assert.equal((await workflow.getDocument(lead, p, brief.documentId)).document.kind, "brief");
  await assert.rejects(() => apply({ type: "document.create", documentId: randomUUID(), title: "x", body: "# x", kind: "digest" }), /kind|Invalid/);
});

test("type filters: 简报, 交付报告 (a Delivery names it) and 其他报告 (a report that is not), counted by the server", async () => {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "交付的工作", content: "# Work", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  const delivered = await save("交付报告甲", "report", { origin: { taskId } });
  const plain = await save("没有被交付的报告", "report");
  const task = (await uow.read(p, r => r.getTask(taskId)))!;
  await apply({ type: "delivery.record", taskId, expectedVersion: task.version, artifactRef: `document:${delivered.documentId}@${delivered.revisionId}`,
    artifactRevision: delivered.revisionId, contentHash: hash("# 交付报告甲"), technicalResult: "passed", technicalEvidence: "ok", reason: "deliver" });
  const ids = async (kind: string) => (await readAll(kind as never, undefined)).map(d => d.id);
  assert.ok((await ids("delivery_report")).includes(delivered.documentId));
  assert.ok(!(await ids("delivery_report")).includes(plain.documentId));
  assert.ok((await ids("other_report")).includes(plain.documentId));
  assert.ok(!(await ids("other_report")).includes(delivered.documentId), "a delivered report is not an 其他报告");
  assert.ok((await readAll("brief" as never, undefined)).every(d => d.kind === "brief"));
  // The count the table shows is the server's: the sum over delivery_report + other_report covers every report, with no overlap.
  const reports = await ids("report"), delivery = await ids("delivery_report"), other = await ids("other_report");
  assert.equal(other.length, reports.filter(id => !delivery.includes(id)).length);
});

/** A Task whose Delivery names this report as what it hands in. */
async function deliver(report: { documentId: string; revisionId: string }, body: string) {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "写日报", content: "# Work\n\n关闭后下一步：无", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  const task = (await uow.read(p, r => r.getTask(taskId)))!;
  await apply({ type: "delivery.record", taskId, expectedVersion: task.version, artifactRef: `document:${report.documentId}@${report.revisionId}`,
    artifactRevision: report.revisionId, contentHash: hash(body), technicalResult: "passed", technicalEvidence: "ok", reason: "deliver" });
}
const refused = async (command: Record<string, unknown>, who: Principal = lead) =>
  await workflow.execute(who, { projectId: p, operationId: randomUUID(), ...command } as never) as { status: string; code?: string; message?: string };

test("没写种类: the documents that say no kind and that no Task handed in, page by page", async () => {
  const kindless = [];
  for (let i = 0; i < 4; i += 1) kindless.push(await save(`没写种类 ${i}`, null));
  const handed = await save("没写种类的交付", null);
  await deliver(handed, "# 没写种类的交付");
  const report = await save("没写种类里不该有的报告", "report"), brief = await save("没写种类里不该有的简报", "brief");
  const all = await readAll("unkinded"), ids = all.map(d => d.id);
  for (const made of kindless) assert.ok(ids.includes(made.documentId));
  assert.equal(new Set(ids).size, ids.length, "pages of three neither repeat");
  assert.equal(ids.length, (await readAll()).filter(d => d.kind === null).length - 1, "nor skip: every one without a kind but the one handed in");
  assert.ok(all.every(d => d.kind === null), "no report, no brief, no Task's own text");
  for (const other of [handed, report, brief]) assert.ok(!ids.includes(other.documentId));
  assert.ok((await readAll("delivery_report")).some(d => d.id === handed.documentId), "what was handed in is listed there");
});

test("日报: the reports that say which day they are of, the latest day first, every one of a day, delivered or not, and in no other report list", async () => {
  const days = ["2026-12-20", "2026-12-23", "2026-12-24", "2026-12-23", "2026-12-22", "2026-12-23"];
  const made = [];
  for (const [i, reportDay] of days.entries()) made.push(await save(`日报 ${i}`, "report", { reportDay }));
  const untold = await save("日报 2026-12-23 的核对记录", "report");
  // Written in another order than their days. Of three of one day the later written comes first, and a page (three rows) ends between them.
  await stamp(made.map((d, i) => ({ documentId: d.documentId, at: `2026-12-2${9 - i}T00:00:00.5Z` })));
  await deliver(made[1]!, "# 日报 1");
  const daily = await readAll("daily_report");
  assert.deepEqual(daily.map(d => [d.title, d.reportDay]), [["日报 2", "2026-12-24"], ["日报 1", "2026-12-23"], ["日报 3", "2026-12-23"],
    ["日报 5", "2026-12-23"], ["日报 4", "2026-12-22"], ["日报 0", "2026-12-20"]]);
  assert.deepEqual((await readAll("daily_report", undefined, "日报 3")).map(d => d.title), ["日报 3"]);
  const titles = async (kind: "report" | "delivery_report" | "other_report") => (await readAll(kind)).map(d => d.title).filter(title => /^日报 /.test(title));
  assert.deepEqual([await titles("delivery_report"), await titles("other_report")], [[], ["日报 2026-12-23 的核对记录"]]);
  assert.equal((await titles("report")).length, 7, "they are reports all the same");
  assert.equal((await workflow.getDocument(lead, p, made[0]!.documentId)).document.reportDay, "2026-12-20");
  assert.equal("reportDay" in (await workflow.getDocument(lead, p, untold.documentId)).document, false);
  // A place in one list is no place in the other: their orders differ.
  const [ordinary, byDay] = [(await list(1)).nextCursor!, (await list(1, undefined, "daily_report")).nextCursor!];
  await assert.rejects(() => list(1, ordinary, "daily_report"), { code: "INVALID_CURSOR" });
  await assert.rejects(() => list(1, byDay), { code: "INVALID_CURSOR" });
});

test("a daily report handed in still needs the line for the next time", async () => {
  await save("少一行的日报", "report", { reportDay: "2026-12-19" });
  const check = (body: string) => workflow.checkRequiredLines({ type: "delivery.record", projectId: p, contentHash: hash(body) });
  await assert.rejects(check("# 少一行的日报"), { code: "REPORT_NEXT_TIME_LINE_REQUIRED" });
});

test("only a report says which day it is of", async () => {
  for (const kind of ["issue", "brief", "spec", null]) {
    const answer = await refused({ type: "document.create", documentId: randomUUID(), title: "不是报告", body: "# x", kind, reportDay: "2026-12-23" });
    assert.deepEqual([answer.status, answer.code], ["rejected", "REPORT_DAY_NOT_A_REPORT"], String(kind));
    assert.match(answer.message!, /报告/);
  }
  const brief = await save("说明图", "brief");
  assert.equal((await refused({ type: "document.reportDay.set", documentId: brief.documentId, expectedVersion: 1, reportDay: "2026-12-23", reason: "补上" })).code, "REPORT_DAY_NOT_A_REPORT");
  for (const reportDay of ["2026-02-30", "12-23", "今天"])
    await assert.rejects(refused({ type: "document.create", documentId: randomUUID(), title: "x", body: "# x", kind: "report", reportDay }), { code: "INVALID_COMMAND" });
  await assert.rejects(pool.query("UPDATE process_document SET version=version+1,report_day='2026-12-23' WHERE project_id=$1 AND document_id=$2", [p, brief.documentId]), /document_report_day_on_reports/);
});

test("the day of a report is added, changed and taken away with a reason and the right to decide: no new revision, and what was delivered stays", async () => {
  const report = await save("旧的日报", "report"), { documentId } = report;
  await deliver(report, "# 旧的日报");
  const set = (reportDay: string | null, expectedVersion: number) => ({ type: "document.reportDay.set", documentId, expectedVersion, reportDay, reason: "补上是哪一天的" });
  const where = async () => { const found: string[] = [];
    for (const kind of ["daily_report", "delivery_report", "other_report"] as const) if ((await readAll(kind)).some(d => d.id === documentId)) found.push(kind);
    return found; };
  assert.deepEqual(await where(), ["delivery_report"]);
  await assert.rejects(refused(set("2026-12-18", 1), { ...lead, actorId: "writer", decisions: false }), { code: "FORBIDDEN" });
  await assert.rejects(refused({ ...set("2026-12-18", 1), reason: " " }), { code: "INVALID_COMMAND" });
  const before = (await workflow.getDocument(lead, p, documentId)).document;
  await apply(set("2026-12-18", 1));
  assert.deepEqual(await where(), ["daily_report"]);
  assert.deepEqual((await workflow.getDocument(lead, p, documentId)).document, { ...before, version: 2, reportDay: "2026-12-18" });
  assert.equal((await refused(set("2026-12-18", 2))).code, "INVALID_STATE");
  assert.equal((await refused(set("2026-12-17", 1))).code, "VERSION_CONFLICT");
  await apply(set("2026-12-17", 2));
  // Everything else that happens to it leaves the day alone.
  await apply({ type: "document.archive", documentId, expectedVersion: 3, reason: "收起来" });
  await apply({ type: "document.restore", documentId, expectedVersion: 4, reason: "拿回来" });
  assert.equal((await workflow.getDocument(lead, p, documentId)).document.reportDay, "2026-12-17");
  await apply(set(null, 5));
  assert.deepEqual(await where(), ["delivery_report"]);
  assert.equal((await refused(set(null, 6))).code, "INVALID_STATE");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM document_revision WHERE project_id=$1 AND document_id=$2", [p, documentId])).rows[0].n, 1);
  await apply(set("2026-12-16", 6));
  await apply({ type: "document.revise", documentId, expectedVersion: 7, body: "# 改过的日报", reason: "补数字" });
  assert.equal((await workflow.getDocument(lead, p, documentId)).document.reportDay, "2026-12-16");
});

test("a database of before: no report gets a day from its title, and every list is what it was", async () => {
  const old = `${schema}_old`, dir = fileURLToPath(new URL("../migrations/", import.meta.url));
  const names = readdirSync(dir).filter(name => /^\d{3}_.*\.mjs$/.test(name)).sort();
  const step = (count: number) => runner({ databaseUrl: url!, dir, migrationsTable: "pgmigrations", schema: old, createSchema: true, createMigrationsSchema: true,
    direction: "up", singleTransaction: true, count, log: () => {} });
  const db = new pg.Pool({ connectionString: url, options: `-c search_path=${old}` }), project = randomUUID(), ids = [randomUUID(), randomUUID()].sort();
  try {
    await step(names.findIndex(name => /_report_day\.mjs$/.test(name)));
    const oldUow = new PostgresUnitOfWork(db), at = "2026-12-01T00:00:00.000Z";
    await oldUow.transaction(project, async tx => {
      await tx.insertProject({ id: project, title: "old", createdAt: at });
      for (const [i, id] of ids.entries()) {
        const revisionId = randomUUID(), body = `# ${i}`;
        await tx.insertDocument({ projectId: project, id, title: `日报 2026-12-0${i + 1}`, version: 1, currentRevisionId: revisionId, adoptedRevisionId: null, kind: i ? "brief" : "report", status: "draft" });
        await tx.insertDocumentRevision({ projectId: project, documentId: id, id: revisionId, body, format: "markdown", mediaType: "text/markdown", originalName: "old.md", payloadRef: null,
          entrypoint: null, assetsManifest: [], contentHash: hash(body), author: "lead", createdAt: at, previousRevisionId: null, reason: "Initial draft" });
      }
    });
    const rows = async () => (await db.query("SELECT to_jsonb(d) - 'report_day' AS row FROM process_document d ORDER BY document_id")).rows;
    const before = await rows();
    await migrate(url!, old);
    assert.deepEqual(await rows(), before);
    const of = (kind: "daily_report" | "other_report" | "brief") => oldUow.read(project, async r => (await r.listDocuments(10, undefined, kind)).items.map(d => d.id));
    assert.deepEqual([await of("daily_report"), await of("other_report"), await of("brief")], [[], [ids[0]], [ids[1]]]);
  } finally { await db.query(`DROP SCHEMA IF EXISTS "${old}" CASCADE`); await db.end(); }
});

test("search covers every document by title, combines with a type as an intersection, and treats % and _ as plain text", async () => {
  const oldest = await save("只在最旧一页的独特标题", "spec");
  await stamp([{ documentId: oldest.documentId, at: "2001-01-01T00:00:00Z" }]);
  for (let i = 0; i < 4; i += 1) await save(`填充 ${i}`, "spec");
  const found = await readAll(undefined, undefined, "独特标题");
  assert.deepEqual(found.map(d => d.id), [oldest.documentId]);
  assert.deepEqual((await readAll("report" as never, undefined, "独特标题")), [], "search and type intersect");
  assert.equal((await readAll(undefined, undefined, "独特标题")).length, 1);
  await save("百分之100%完成", "spec"); await save("百分之100X完成", "spec");
  assert.deepEqual((await readAll(undefined, undefined, "100%")).map(d => d.title), ["百分之100%完成"]);
  assert.equal((await readAll(undefined, undefined, "ＤＯＥＳ不存在")).length, 0);
});

test("the references the list shows are the ones the document page shows (delivery and origin included)", async () => {
  const taskId = randomUUID();
  await apply({ type: "task.create", taskId, title: "产出文档的任务", content: "# Work", acceptance: "ok", owner: role });
  await apply({ type: "task.start", taskId, expectedVersion: 1, reason: "start" });
  const made = await save("只有产出关系的报告", "report", { origin: { taskId } });
  const alone = await save("没有任何关系的文档", "spec");
  const { readLeaderWorkDocuments } = await import("../src/work-index.ts");
  const pageRefs = async (documentId: string) => (await workflow.listDocumentTaskReferences(lead, p, documentId, 50)).items.map(i => ({ id: i.id, relations: i.relations }));
  const indexRefs = async (documentId: string) => {
    const client = await pool.connect();
    try {
      let cursor: string | undefined;
      for (;;) {
        const result = await readLeaderWorkDocuments(client as never, p, { limit: 100, cursor, includeClosed: true } as never);
        const hit = result.items.find(item => item.documentId === documentId);
        if (hit) return hit.references.map(r => ({ id: r.taskId, relations: r.relations }));
        if (!result.nextCursor) return [];
        cursor = result.nextCursor;
      }
    } finally { client.release(); }
  };
  assert.deepEqual(await indexRefs(made.documentId), await pageRefs(made.documentId));
  assert.deepEqual(await indexRefs(made.documentId), [{ id: taskId, relations: ["origin"] }]);
  assert.deepEqual(await indexRefs(alone.documentId), []);
  assert.deepEqual(await pageRefs(alone.documentId), []);
});
