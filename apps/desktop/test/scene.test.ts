/** The scene of a session through the main process: read where it lives, told when to read again, and never kept on this computer. */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { requestHandler } from "../src/main/requests";
import type { ScenePush } from "../src/shared/scene";
import { sceneParts } from "../src/shared/scene";
import { uuid } from "./fixture/service";
import { client, service, signedIn, tempDir } from "./fixture/setup";

const session = uuid(800), other = uuid(801);
const until = async (done: () => boolean) => { for (let turn = 0; !done(); turn++) { assert.ok(turn < 200, "waited in vain"); await new Promise(next => setTimeout(next, 25)); } };

test("each reading is asked where it lives, and nothing of it is written here", async t => {
  const dir = tempDir(t), from = await service(t);
  from.routes = (method, path) => method === "GET" && path.startsWith(`/sessions/${session}/`) ? { status: 200, body: { mark: "只在内存里的内容", files: [], items: [], commands: [], services: [], kind: "text" } } : null;
  const app = client(t, dir), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  const reads = [{ name: "changes", range: "turn" }, { name: "tree", path: "" }, { name: "file", path: "src/登录 页.ts" }, { name: "processes" }];
  await until(() => app.opened(spaceId)!.engine.link.view.state === "online");
  for (const read of reads) assert.equal((await ask("scene.read", { spaceId, sessionId: session, read }) as { ok: boolean }).ok, true);
  const asked = from.requests.filter(path => path.includes(`/sessions/${session}/`)).map(path => decodeURIComponent(path.slice(path.indexOf("/sessions/")).replaceAll("+", " ")));
  assert.deepEqual(asked, [`/sessions/${session}/scene/changes?range=turn`, `/sessions/${session}/scene/tree?path=`,
    `/sessions/${session}/files?path=src/登录 页.ts`, `/sessions/${session}/scene/processes`]);
  // No path of the page's choosing goes anywhere else.
  assert.equal((await ask("scene.read", { spaceId, sessionId: "../x", read: reads[0] }) as { ok: boolean }).ok, false);
  app.stop();
  for (const item of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (item.isFile()) assert.ok(!readFileSync(join(item.parentPath, item.name)).includes("只在内存里的内容"), item.name);
  }
});

test("told what to read again when the service says it changed, and everything after a break", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), pushes: ScenePush[] = [];
  await until(() => app.opened(spaceId)!.engine.link.view.state === "online");
  const leave = app.watch({ kind: "scene", spaceId, sessionId: session }, message => pushes.push(message as ScenePush));
  from.send({ kind: "scene.changed", sessionId: other, what: ["changes"] } as never);
  from.send({ kind: "scene.changed", sessionId: session, what: ["files"] } as never);
  await until(() => pushes.length > 0);
  assert.deepEqual(pushes, [{ what: ["files"] }]);
  from.drop();
  await until(() => pushes.length > 1);
  assert.deepEqual(pushes[1], { what: sceneParts });
  leave();
});

test("an undo is sent once as pressed, and the service's refusal comes back in its words", async t => {
  const from = await service(t), sent: unknown[] = [];
  from.routes = (method, path, body) => method === "POST" && path === `/sessions/${session}/scene/undo` ? (sent.push(body), { status: 409, body: { code: "SCENE_CHANGED", message: "文件又变过了。" } }) : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  await until(() => app.opened(spaceId)!.engine.link.view.state === "online");
  const press = { operationId: uuid(1), turnId: "t1", expectedTree: "a".repeat(40) };
  assert.deepEqual(await ask("scene.undo", { spaceId, sessionId: session, ...press }), { ok: false, error: { code: "SCENE_CHANGED", message: "文件又变过了。" } });
  assert.deepEqual(sent, [press]);
});

test("files to be left out go to the service with the undo", async t => {
  const from = await service(t), sent: unknown[] = [];
  from.routes = (method, path, body) => method === "POST" && path === `/sessions/${session}/scene/undo` ? (sent.push(body), { status: 200, body: { undoId: uuid(2), undone: [], kept: [], tree: "b".repeat(40) } }) : null;
  const app = client(t, tempDir(t)), spaceId = await signedIn(app, from), ask = requestHandler(app, async () => {});
  await until(() => app.opened(spaceId)!.engine.link.view.state === "online");
  const press = { operationId: uuid(1), turnId: "t1", expectedTree: "a".repeat(40), include: ["m.ts"], exclude: ["a.ts"] };
  assert.equal((await ask("scene.undo", { spaceId, sessionId: session, ...press }) as { ok: boolean }).ok, true);
  assert.deepEqual(sent, [press]);
});
