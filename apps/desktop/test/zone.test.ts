/** The project's zone as the client keeps it: the service's set-up, changed while it is up and with nothing said of it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ResourceTypes } from "../src/shared/resources";
import { goalMap } from "./fixture/goal-map";
import { projectId } from "./fixture/service";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const ref = { name: "zone" } as const, shanghai = "Asia/Shanghai", tokyo = "Asia/Tokyo";
type Zone = ResourceTypes["zone"];
type Fake = Awaited<ReturnType<typeof service>>;
/** What the service says is written for the project from now on. */
const written = (from: Fake, timeZone: string | null) => { from.routes = (method, path) => method === "GET" && path === "" ? { status: 200, body: { id: projectId, title: from.title, createdAt: "2026-01-01T00:00:00Z", timeZone } } : null; };
const tuned = (untoldMs: number) => ({ tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs, link: { firstWaitMs: 20, silenceMs: 2000 } } });
const asked = (from: Fake, zone: string) => from.requests.filter(path => path.includes("/goal-map?") && path.includes(`timeZone=${encodeURIComponent(zone)}`)).length;
const until = async (fits: () => boolean, what: string, within = 4000) => { for (const limit = Date.now() + within; !fits();) { assert.ok(Date.now() < limit, what); await new Promise(done => setTimeout(done, 3)); } };

test("answered with an error, the zone kept stands, and it is asked again until answered", async t => {
  const from = await service(t), app = client(t, tempDir(t)); written(from, shanghai);
  const zone = see<Zone>(app, await signedIn(app, from), ref);
  await zone.until(item => item.data?.timeZone === shanghai && item.freshness === "current");
  from.routes = null; from.broken.set("", { status: 503, code: "RESULT_UNCONFIRMED" }); from.drop();
  const failed = await zone.until(item => item.error !== null);
  assert.equal(failed.data?.timeZone, shanghai);
  from.broken.delete(""); written(from, tokyo);
  await zone.until(item => item.data?.timeZone === tokyo, "asked again by itself");
});

test("answered with an error the first time, there is no zone to go by, and it comes by itself once answered", async t => {
  const from = await service(t), app = client(t, tempDir(t));
  const spaceId = await signedIn(app, from);
  from.broken.set("", { status: 503, code: "RESULT_UNCONFIRMED" });
  const zone = see<Zone>(app, spaceId, ref);
  const failed = await zone.until(item => item.error !== null);
  // Nothing: a page that has no zone writes no day and no time by this computer's clock.
  assert.equal(failed.data ?? null, null);
  from.broken.delete(""); written(from, tokyo);
  await zone.until(item => item.data?.timeZone === tokyo, "asked again by itself");
});

test("a zone written while the service is up is seen when the window is, and the map is asked for in it", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(3_600_000)); written(from, null); from.goalMap = goalMap(3);
  const spaceId = await signedIn(app, from), zone = see<Zone>(app, spaceId, ref), map = see(app, spaceId, { name: "goalMap" }), closings = see(app, spaceId, { name: "closings" });
  await zone.until(item => item.data !== undefined && item.data !== null && item.freshness === "current");
  await map.until(item => item.freshness === "current");
  await closings.until(item => item.freshness !== "checking");
  // A zone no computer running this is in, so its midnight is told from the computer's: ten in the morning, UTC.
  const far = "Pacific/Kiritimati";
  written(from, far);
  app.setVisible(false); app.setVisible(true);
  await zone.until(item => item.data?.timeZone === far);
  await until(() => asked(from, far) > 0, "the map is asked for in the new zone");
});

test("it is asked for now and then, with no event and nobody coming back, and what is counted by the day is read again", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, tuned(20)); written(from, null); from.goalMap = goalMap(3);
  const spaceId = await signedIn(app, from), zone = see<Zone>(app, spaceId, ref), map = see(app, spaceId, { name: "goalMap" }), closings = see(app, spaceId, { name: "closings" });
  await zone.until(item => item.data !== undefined && item.data !== null && item.freshness === "current");
  await map.until(item => item.freshness === "current");
  await closings.until(item => item.freshness !== "checking");
  const before = from.requests.length;
  // A zone no computer running this is in, so its midnight is told from the computer's: ten in the morning, UTC.
  const far = "Pacific/Kiritimati";
  written(from, far);
  await zone.until(item => item.data?.timeZone === far);
  await until(() => asked(from, far) > 0, "the map is asked for in the new zone");
  await until(() => from.requests.slice(before).some(path => path.includes("/work-board/events?") && path.includes("T10%3A00%3A00.000Z")), "what closed today is asked for from its midnight", 1000); // at once: a link that falls silent reads everything again later
});
