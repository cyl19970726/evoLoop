import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { HASHED_ASSET_CACHE, keptByBrowser, registerWorkbench } from "../src/workbench.js";

test("Hub caches an intact hashed asset and keeps static refusals and replacement responses out of the cache", async t => {
  const webRoot = await mkdtemp(join(tmpdir(), "evoloop-hub-web-"));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(webRoot, { recursive: true, force: true });
  });
  const name = "workbench-AbCdEf12.js";
  const asset = `/assets/${name}`;
  const file = join(webRoot, "assets", name);
  await mkdir(join(webRoot, "assets"));
  await writeFile(file, "export const workbench = true;");
  app.addHook("onSend", async (request, reply, payload) => {
    // Replace a response after the real route has marked the file as cacheable.
    if (request.url === `${asset}?replacement=1`) {
      reply.code(503).type("text/plain");
      payload = "replacement";
    }
    reply.header("cache-control", keptByBrowser(reply) ? HASHED_ASSET_CACHE : "no-store");
    return payload;
  });
  registerWorkbench(app, webRoot);

  const result = async (url: string) => {
    const answer = await app.inject({ url });
    return [answer.statusCode, answer.headers["cache-control"]];
  };
  assert.deepEqual(await result(asset), [200, HASHED_ASSET_CACHE]);
  const replacement = await app.inject({ url: `${asset}?replacement=1` });
  assert.deepEqual([replacement.statusCode, replacement.headers["cache-control"], replacement.body], [503, "no-store", "replacement"]);
  const { hostname, port } = new URL(await app.listen({ host: "127.0.0.1", port: 0 }));
  // Send raw paths so the client does not normalize the dot segment before the request.
  for (const path of [`/assets//${name}`, `/assets/./${name}`, `/Assets/${name}`, "/assets/.hidden.js", "/assets/missing.css"]) {
    const response = await new Promise((resolve, reject) => {
      get({ hostname, port, path, agent: false }, answer => {
        answer.once("error", reject).once("end", () => resolve([answer.statusCode, answer.headers["cache-control"]])).resume();
      }).once("error", reject);
    });
    assert.deepEqual(response, [404, "no-store"], path);
  }
  assert.deepEqual(await result("/assets/OldPage-AbCdEf12.js"), [200, "no-store"]);

  await t.test("an existing unreadable script yields 503 instead of a reload notice", { skip: process.getuid?.() === 0 }, async () => {
    await chmod(file, 0o000);
    try {
      assert.deepEqual(await result(asset), [503, "no-store"]);
    } finally {
      await chmod(file, 0o644);
    }
    assert.deepEqual(await result(asset), [200, HASHED_ASSET_CACHE]);
  });
});
