/** What changes while the service is up and no event says so: read again when a page begins to look, when the window is seen again, and when the connection was gone. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

/** With the usual tuning the silence of the stand-in is taken for a broken connection after a while, and everything is read again by that. */
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs: 3_600_000, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
const kinds = [["routines", "/routine-health", (n: number) => ({ items: [{ n }] })], ["schedules", "/schedules", (n: number) => [{ n }]]] as const;

for (const [name, at, body] of kinds) test(`${name}: again when looked at, when the window is seen again, and when the connection was gone`, async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let now = 1;
  from.routes = (method, path) => method === "GET" && path === at ? { status: 200, body: body(now) } : null;
  const spaceId = await signedIn(app, from), is = (n: number) => (item: { data?: unknown; freshness: string }) => JSON.stringify(item.data) === JSON.stringify(body(n)) && item.freshness === "current";
  const first = see<unknown>(app, spaceId, { name }); assert.ok(await first.until(is(1))); first.leave();
  now = 2; const read = see<unknown>(app, spaceId, { name }); await read.until(is(2));
  now = 3; app.setVisible(false); app.setVisible(true); await read.until(is(3));
  now = 4; from.drop(); await read.until(is(4));
});
