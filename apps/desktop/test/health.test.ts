/** What the team runs on, as the client reads it of the service's computer: the disk and the last good backup. No event says that they changed. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { backupIsOld, gigabytes, type HostHealth } from "../src/shared/health";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const ref = { name: "health" } as const, gib = 1024 ** 3, at = "2026-12-23T21:30:00.000Z";
type Fake = Awaited<ReturnType<typeof service>>;
const says = (from: Fake, free: number, backup: object = { state: "ok", lastGoodAt: at }) => { from.health = { loops: {}, disk: { freeBytes: free * gib, minimumBytes: 10 * gib }, backup, gateway: { state: "off", at: null } }; };
const asked = (from: Fake) => from.requests.filter(path => path === "/health").length;
const tuned = (untoldMs: number) => ({ tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs, link: { firstWaitMs: 20, silenceMs: 5000 } } });
const free = (item: { data?: HostHealth | null }) => item.data?.disk?.freeBytes;

test("only the disk and the backup are kept of what the service says of itself", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(3_600_000)); says(from, 47);
  const seen = await see<HostHealth>(app, await signedIn(app, from), ref).until(item => item.freshness === "current" && !!item.data);
  assert.deepEqual(seen.data, { disk: { freeBytes: 47 * gib, minimumBytes: 10 * gib }, backup: { state: "ok", lastGoodAt: at } });
});

test("a service that does not say is not one that has none, and what makes no sense is not known", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(3_600_000)), read = see<HostHealth>(app, await signedIn(app, from), ref);
  assert.deepEqual((await read.until(item => item.freshness === "current" && !!item.data)).data, { disk: null, backup: null });
  from.health = { disk: { freeBytes: -1, minimumBytes: null }, backup: { state: "ok", lastGoodAt: null } }; app.setVisible(false); app.setVisible(true);
  assert.deepEqual((await read.until(item => !!item.data?.disk)).data, { disk: { freeBytes: null, minimumBytes: null }, backup: { state: "unknown", lastGoodAt: null } });
  says(from, 47, { state: "somewhere", lastGoodAt: at }); app.setVisible(false); app.setVisible(true);
  assert.deepEqual((await read.until(item => free(item) === 47 * gib)).data!.backup, { state: "unknown", lastGoodAt: null });
});

test("it is read each time a page begins to look, though the copy here was good when it was read", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(3_600_000)); says(from, 47);
  const spaceId = await signedIn(app, from), first = see<HostHealth>(app, spaceId, ref);
  await first.until(item => free(item) === 47 * gib && item.freshness === "current"); first.leave(); says(from, 9);
  const second = see<HostHealth>(app, spaceId, ref);
  await second.until(item => free(item) === 9 * gib && item.freshness === "current");
  // Another part of the page that looks as well does not ask once more.
  const before = asked(from), third = see<HostHealth>(app, spaceId, ref);
  await third.until(item => free(item) === 9 * gib); await new Promise(done => setTimeout(done, 60)); assert.equal(asked(from), before);
});

test("while a page looks it is read now and then, and when the window is seen again; when none looks, not at all", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(20)); says(from, 47);
  const read = see<HostHealth>(app, await signedIn(app, from), ref);
  await read.until(item => free(item) === 47 * gib); says(from, 9); await read.until(item => free(item) === 9 * gib, "read by itself");
  read.leave(); await new Promise(done => setTimeout(done, 60)); const before = asked(from); await new Promise(done => setTimeout(done, 120)); assert.equal(asked(from), before);
});

test("not answered, the last that was read stands, and it is asked again until answered", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(3_600_000)); says(from, 47);
  const read = see<HostHealth>(app, await signedIn(app, from), ref); await read.until(item => free(item) === 47 * gib && item.freshness === "current");
  from.broken.set("/health", { status: 503, code: "UNAVAILABLE" }); says(from, 9); app.setVisible(false); app.setVisible(true);
  assert.equal(free(await read.until(item => item.freshness === "failed")), 47 * gib);
  from.broken.delete("/health"); await read.until(item => free(item) === 9 * gib && item.freshness === "current");
});

test("the connection was gone: it is read again when it is back", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(3_600_000)); says(from, 47);
  const read = see<HostHealth>(app, await signedIn(app, from), ref); await read.until(item => free(item) === 47 * gib && item.freshness === "current");
  says(from, 9); from.drop(); await read.until(item => free(item) === 9 * gib && item.freshness === "current");
});

test("what is left is never said to be more than it is, and a backup is old once a day's was missed", () => {
  assert.deepEqual([47.9, 10, 9.99, 9, 0.04].map(size => gigabytes(size * gib)), ["47 GB", "10 GB", "9.9 GB", "9 GB", "0 GB"]);
  assert.deepEqual([10.2, 10.5].map(size => gigabytes(size * gib, true)), ["10.2 GB", "10.5 GB"], "beside each other they are not the same");
  const good = Date.parse(at), hour = 3_600_000;
  assert.deepEqual([0, 25, 27, -1].map(hours => backupIsOld(at, good + hours * hour)), [false, false, true, false]);
});
