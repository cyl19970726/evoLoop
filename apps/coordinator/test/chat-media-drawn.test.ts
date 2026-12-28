import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
