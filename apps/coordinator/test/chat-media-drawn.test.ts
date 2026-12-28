import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { RuntimeEvent } from "@evoloop/contracts/runtime";
import { MediaFiles } from "../src/chat-media/files.js";
import { SessionMediaService, type MediaServiceDeps } from "../src/chat-media/media.js";

const projectId = randomUUID(), sessionId = randomUUID();
const png = (() => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(640, 16); b.writeUInt32BE(480, 20);
  return b;
})();

test("a picture the agent drew is kept as one it looked at, from where the engine saved it; one that did not come off is not", async t => {
  const engine = await mkdtemp(join(tmpdir(), "drawn-")), rows: Record<string, unknown>[] = [], files = new MediaFiles(join(engine, "kept"));
  t.after(() => rm(engine, { recursive: true, force: true }));
  const saved = join(engine, "drawn.png");
  await writeFile(saved, png);
  const media = new SessionMediaService({
    canWrite: () => true,
    // The engine saves outside the directory the Session works in.
    uow: { read: async (_project: string, work: (r: object) => unknown) => work({ getRuntimeSession: async (id: string) => ({ id, projectId, cwd: "/somewhere/else" }) }) },
    files, freeBytes: async () => 1e12,
    store: { insert: async (row: Record<string, unknown>) => { rows.push(row); return { row, created: true }; }, sessionBytes: async () => 0, totalBytes: async () => 0, findStoredByHash: async () => null },
  } as unknown as MediaServiceDeps);
  const event = (method: string, item: Record<string, unknown>): RuntimeEvent => ({ method, projectId, sessionId, turnId: "turn",
    params: { turnId: "turn", item: { type: "imageGeneration", id: "drawn", ...item } } }) as unknown as RuntimeEvent;
  media.onRuntimeEvent(event("item/started", { status: "in_progress", result: "" }));
  media.onRuntimeEvent(event("item/completed", { id: "refused", status: "failed", result: "", failure: { type: "usageLimitExceeded", limitId: "image_gen", resetsAt: null } }));
  await media.idle();
  assert.deepEqual(rows, []);
  media.onRuntimeEvent(event("item/completed", { status: "completed", result: png.toString("base64"), savedPath: saved, failure: null }));
  await media.idle();
  assert.deepEqual(rows.map(row => [row.origin, row.state, row.kind, row.name, row.turnId, row.itemId, row.width, row.height, row.reason]),
    [["viewed", "stored", "image", "drawn.png", "turn", "drawn", 640, 480, null]]);
  assert.deepEqual(await files.read(String(rows[0]!.storageKey), 1e6), png);
});

test("a picture named again in the words after it: refused only where what is kept is not what lies there now, and one of the work's own is taken in as ever", async t => {
  const root = await mkdtemp(join(tmpdir(), "again-")), cwd = join(root, "work"), rows: Array<Record<string, unknown>> = [];
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(cwd);
  const media = new SessionMediaService({
    canWrite: () => true, files: new MediaFiles(join(root, "kept")), freeBytes: async () => 1e12,
    uow: { read: async (_project: string, work: (r: object) => unknown) => work({ getRuntimeSession: async (id: string) => ({ id, projectId, cwd }) }) },
    store: {
      insert: async (row: Record<string, unknown>) => { rows.push({ ...row, at: Date.now() }); return { row, created: true }; }, sessionBytes: async () => 0, totalBytes: async () => 0, findStoredByHash: async () => null,
      keptInTurn: async (project: string, session: string, turnId: string, sourceKey: string) => {
        const kept = rows.findLast(row => row.projectId === project && row.sessionId === session && row.turnId === turnId && row.sourceKey === sourceKey && row.origin === "viewed" && row.state === "stored");
        return kept ? new Date(kept.at as number).toISOString() : null;
      },
    },
  } as unknown as MediaServiceDeps);
  const send = async (item: Record<string, unknown>, turnId = "turn") => {
    media.onRuntimeEvent({ method: "item/completed", projectId, sessionId, turnId, params: { turnId, item } } as unknown as RuntimeEvent);
    await media.idle();
    return rows.splice(0).map(row => { if (row.origin === "viewed") rows.push(row); return [row.origin, row.state, row.reason]; }).at(-1);
  };
  const inside = join(cwd, "shot.png"), outside = join(root, "drawn.png"), later = new Date(Date.now() + 60_000);
  for (const path of [inside, outside]) await writeFile(path, png);
  // Looked at, and then shown in the answer: the answer has it too, the same or drawn anew since.
  await send({ type: "imageView", id: "seen", path: inside });
  assert.deepEqual(await send({ type: "agentMessage", id: "a1", text: "![首页](shot.png)" }), ["reply", "stored", null]);
  await utimes(inside, later, later);
  assert.deepEqual(await send({ type: "agentMessage", id: "a2", text: "改好了 ![首页](shot.png)" }), ["reply", "stored", null]);
  // From elsewhere: kept as it lies there, nothing is said of it; never kept in this Turn, or changed since, it is said not to be.
  await send({ type: "imageGeneration", id: "drawn", status: "completed", savedPath: outside });
  const refused = ["reply", "skipped", "图片在 Session 工作目录之外，没有保存"], said = { type: "agentMessage", id: "a3", text: `画好了，在 ${outside}` };
  assert.deepEqual((await send(said))?.[0], "viewed", "no row for the answer");
  assert.deepEqual(await send(said, "another turn"), refused);
  await utimes(outside, later, later);
  assert.deepEqual(await send(said), refused);
});
