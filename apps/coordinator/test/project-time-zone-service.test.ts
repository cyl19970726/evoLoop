// The time zone a project lives by, on the whole service: written into the private configuration while it runs, and read without a restart.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { at, ok, projectId, restart, serviceLog } from "./own-session-harness.js";

test("written while the service runs, the project's time zone is there at the next reading, and the goal map and the stages go by it", async () => {
  const file = at("integrations.json"), before = JSON.parse(readFileSync(file, "utf8"));
  const write = (timeZone: string) => writeFileSync(file, JSON.stringify({ ...before, projectTimeZones: [{ projectId, timeZone }] }));
  const zones = async () => [(await ok("")).timeZone, (await ok("/goal-map")).timeZone, (await ok("/stages/milestones")).timeZone, (await ok("/goal-map?timeZone=Asia/Tokyo")).timeZone];
  assert.deepEqual(await zones(), [null, "UTC", "UTC", "Asia/Tokyo"]);
  write("Asia/Shanghai"); assert.deepEqual(await zones(), ["Asia/Shanghai", "Asia/Shanghai", "Asia/Shanghai", "Asia/Tokyo"]);
  // A name that is none: the project is without one, and the service starts and answers all the same.
  write("Asia/Shangai"); assert.deepEqual(await zones(), [null, "UTC", "UTC", "Asia/Tokyo"]);
  await restart(); assert.equal((await ok("")).timeZone, null);
  assert.match(serviceLog(), /Invalid projectTimeZones configuration, these count as not written: 0\.timeZone: not an IANA time zone name/);
  assert.ok(Array.isArray(await ok("/own-sessions")), "the rest of the configuration stands");
});
