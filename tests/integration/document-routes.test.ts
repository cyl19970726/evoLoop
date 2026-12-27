// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import pg from "pg";
import { WorkflowService } from "@evoloop/core";
import { PostgresUnitOfWork, migrate } from "@evoloop/adapter-postgres";
import { LocalBlobStore } from "@evoloop/adapter-local-blobs";
import { registerDocumentRoutes } from "../../apps/coordinator/src/documents/routes.js";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";

const url = process.env.TEST_DATABASE_URL;
if (!url || !/\/evoloop_document_test(?:\?|$)/.test(url)) throw new Error("Use dedicated evoloop_document_test database");
const hash = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

test("authenticated document route uploads fixed bytes and reports damaged originals", async (t) => {
  await migrate(url!);
  const pool = new pg.Pool({ connectionString: url });
  const uow = new PostgresUnitOfWork(pool);
  const workflow = new WorkflowService({ uow, clock: { now: () => new Date().toISOString() },
    ids: { next: randomUUID }, hasher: { hash } });
  const projectId = randomUUID(), documentId = randomUUID(), revisionId = randomUUID(), mainId = randomUUID();
  const principal: Principal = { actorId: "route-owner", projectIds: [projectId], permissions: ["task", "document", "session", "management"], decisions: true };
  const token = "route-token-".padEnd(40, "x");
  const root = await mkdtemp(join(tmpdir(), "evoloop-route-blobs-"));
  const blobs = new LocalBlobStore(root, async payload => payload.projectId === projectId,
    async payload => !!await uow.read(payload.projectId, reader => reader.getRegisteredBlob(payload.id)));
  const app = Fastify({ bodyLimit: 128 * 1024 });
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async (request, reply) => {
    request.principal = request.headers.authorization === `Bearer ${token}` ? principal : null;
    if (!request.principal) return reply.code(401).send({ code: "UNAUTHENTICATED" });
  });
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof DomainError) return reply.code(error.code === "FORBIDDEN" ? 403 : 409).send({ code: error.code, message: error.message });
    return reply.code(400).send({ code: "INVALID_INPUT", message: error.message });
  });
  registerDocumentRoutes(app, { workflow, uow, blobsForPrincipal: () => blobs });
  t.after(async () => { await app.close(); await pool.end(); await rm(root, { recursive: true, force: true }); });
  await workflow.execute(principal, { type: "project.create", projectId, operationId: randomUUID(), title: "Route test" });
  const bytes = Buffer.from("# complete document\n", "utf8");
  const command = { projectId, operationId: randomUUID(), documentId, revisionId, mode: "create", title: "Original",
    format: "markdown", mediaType: "text/markdown", originalName: "original.md", author: "forged",
    reason: "first import", source: { storage: "blob", payloadRef: mainId, contentHash: hash(bytes),
      size: bytes.length, entrypoint: null, assets: [] } };
  const endpoint = `/api/projects/${projectId}/documents/import`;
  const unauthorized = await app.inject({ method: "POST", url: endpoint, payload: { command, uploads: [] } });
  assert.equal(unauthorized.statusCode, 401);
  const mismatch = await app.inject({ method: "POST", url: endpoint, headers: { authorization: `Bearer ${token}` },
    payload: { command: { ...command, projectId: randomUUID() }, uploads: [] } });
  assert.equal(mismatch.statusCode, 409);
  const invalidBase64 = await app.inject({ method: "POST", url: endpoint, headers: { authorization: `Bearer ${token}` },
    payload: { command, uploads: [{ blobId: mainId, base64: "YQ==\n" }] } });
  assert.equal(invalidBase64.statusCode, 409);
  const sent = await app.inject({ method: "POST", url: endpoint, headers: { authorization: `Bearer ${token}` },
    payload: { command, uploads: [{ blobId: mainId, base64: bytes.toString("base64") }] } });
  assert.equal(sent.statusCode, 200, sent.body);
  assert.equal(sent.json().status, "applied");
  const replay = await app.inject({ method: "POST", url: endpoint, headers: { authorization: `Bearer ${token}` },
    payload: { command, uploads: [] } });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.deepEqual(replay.json(), sent.json(), "committed operation replays without uploading bytes again");
  const fixed = await workflow.getDocumentPayloadRevision(principal, projectId, documentId, revisionId);
  assert.equal(fixed.author, principal.actorId, "request author cannot override authenticated actor");
  const originalUrl = `/api/projects/${projectId}/documents/${documentId}/revisions/${revisionId}/original`;
  const read = await app.inject({ method: "GET", url: originalUrl, headers: { authorization: `Bearer ${token}` } });
  assert.equal(read.statusCode, 200, read.body);
  assert.equal(read.json().body, bytes.toString("utf8"));
  // The same resources once more, as another document: refused in so many words, as often as it is asked, and nothing of it is there.
  const again = { command: { ...command, operationId: randomUUID(), documentId: randomUUID(), revisionId: randomUUID() }, uploads: [{ blobId: mainId, base64: bytes.toString("base64") }] };
  const import_ = (payload: unknown) => app.inject({ method: "POST", url: endpoint, headers: { authorization: `Bearer ${token}` }, payload: payload as object });
  const used = await import_(again);
  assert.deepEqual([used.statusCode, used.json().status, used.json().code], [409, "rejected", "ALREADY_EXISTS"], used.body);
  assert.match(used.json().message, /编号已经用过.*没有写入.*operationId、.*blobId/); assert.doesNotMatch(used.json().message, /SQLSTATE|document_/);
  assert.deepEqual((await import_(again)).json(), used.json());
  await assert.rejects(workflow.getDocument(principal, projectId, again.command.documentId), { code: "NOT_FOUND" });
  // Changed since, and under the same resource number: the store of files refuses that before the database is asked, and it is the same answer.
  const edited = Buffer.from(`${bytes.toString("utf8")}\n改过`), changed = { command: { ...again.command, operationId: randomUUID(), source: { ...command.source, contentHash: hash(edited), size: edited.length } }, uploads: [{ blobId: mainId, base64: edited.toString("base64") }] };
  const other = await import_(changed); assert.deepEqual([other.statusCode, other.json().code, other.json().message], [409, "ALREADY_EXISTS", used.json().message], other.body); assert.deepEqual((await import_(changed)).json(), other.json());
  const freshId = randomUUID(), renumbered = await import_({ command: { ...again.command, operationId: randomUUID(), source: { ...command.source, payloadRef: freshId } }, uploads: [{ blobId: freshId, base64: bytes.toString("base64") }] });
  assert.equal(renumbered.statusCode, 200, renumbered.body);
  // Numbers in capitals are the same numbers: what is imported under them is found again, whichever way it is asked for, and once.
  const page = Buffer.from("<html><body><img src='a.svg'></body></html>"), picture = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), [pageId, pictureId] = [randomUUID(), randomUUID()].map(id => id.toUpperCase()) as [string, string];
  const shouted = { command: { ...command, operationId: randomUUID(), documentId: randomUUID(), revisionId: randomUUID(), format: "html", mediaType: "text/html", originalName: "index.html",
    source: { storage: "blob", payloadRef: pageId, contentHash: hash(page), size: page.length, entrypoint: "index.html", assets: [{ path: "a.svg", blobId: pictureId, contentHash: hash(picture), size: picture.length, mediaType: "image/svg+xml" }] } },
    uploads: [{ blobId: pageId, base64: page.toString("base64") }, { blobId: pictureId, base64: picture.toString("base64") }] };
  const taken = await import_(shouted); assert.equal(taken.statusCode, 200, taken.body); assert.deepEqual((await import_({ ...shouted, uploads: [] })).json(), taken.json());
  const get = (path: string) => app.inject({ method: "GET", url: `/api/projects/${projectId}/documents/${shouted.command.documentId}/revisions/${shouted.command.revisionId}/${path}`, headers: { authorization: `Bearer ${token}` } });
  assert.equal((await get("original")).json().body, page.toString("utf8"));
  for (const id of [pictureId, pictureId.toLowerCase()]) assert.equal((await get(`assets/${id}`)).json().base64, picture.toString("base64"));
  await writeFile(join(root, "objects", hash(bytes)), "corrupted");
  const damaged = await app.inject({ method: "GET", url: originalUrl, headers: { authorization: `Bearer ${token}` } });
  assert.equal(damaged.statusCode, 200);
  assert.equal(damaged.json().status, "unavailable");
});
