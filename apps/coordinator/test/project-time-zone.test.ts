// The time zone a project lives by: what the private configuration says of it, and the three readings that go by it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { WorkflowService } from "@evoloop/core";
import { loadIntegrations } from "../src/configuration.js";
import { projectTimeZoneReader, projectTurnTime } from "../src/project-time-zone.js";
import { buildServer } from "../src/server.js";

const home = mkdtempSync(join(tmpdir(), "evoloop-time-zone-")), file = join(home, "integrations.json");
after(() => rmSync(home, { recursive: true, force: true }));
const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()] as const, owners = [{ projectId: one, actorId: "owner" }];
const write = (projectTimeZones?: unknown) => writeFileSync(file, JSON.stringify({ projectOwners: owners, ...(projectTimeZones === undefined ? {} : { projectTimeZones }) }));
const load = () => loadIntegrations(file, { allowedRoots: null });

test("the Turn tells the model the project's date when the host and project are on different days", () => {
  const instant = "2026-12-30T17:00:00.000Z";
  assert.deepEqual(projectTurnTime(instant, "Asia/Shanghai"), {
    timeZone: "Asia/Shanghai",
    instructions: "For this turn, use the project time zone Asia/Shanghai. At the start of this turn, today's date in the project is 2026-12-31. Run date for the current project date and time.",
  });
  assert.match(projectTurnTime(instant, "America/Los_Angeles").instructions, /today's date in the project is 2026-12-30/);
});

test("a mistake in projectTimeZones counts as not written, says where it is, and leaves the rest of the file alone", async () => {
  const read = async (value?: unknown) => { write(value); const { projectOwners, projectTimeZones, projectTimeZonesError } = await load(); assert.deepEqual(projectOwners, owners); return [projectTimeZones, projectTimeZonesError]; };
  const good = { projectId: two, timeZone: "Asia/Shanghai" };
  assert.deepEqual(await read(), [[], null]);
  assert.deepEqual(await read([good]), [[good], null]);
  const said = "Invalid projectTimeZones configuration, these count as not written: ";
  assert.deepEqual(await read([{ projectId: one, timeZone: "Asia/Shangai" }, good]), [[good], `${said}0.timeZone: not an IANA time zone name`]);
  assert.deepEqual(await read([{ projectId: one, timeZone: "UTC" }, good, { projectId: one, timeZone: "Asia/Tokyo" }]), [[good], `${said}0: more than one for this project; 2: more than one for this project`]);
  assert.deepEqual(await read([{ projectId: one, timeZone: "Asia/Shangai" }, good, { projectId: one.toUpperCase(), timeZone: "Asia/Tokyo" }]),
    [[good], `${said}0.timeZone: not an IANA time zone name; 2: more than one for this project`], "the old one does not stand in for the new one that is wrong");
  for (const entry of [{ projectId: one }, { projectId: one, timeZone: 8 }, { projectId: "one", timeZone: "UTC" }, { projectId: one, timeZone: "UTC", zone: 1 }, null]) {
    const [zones, error] = await read([entry, good]); assert.deepEqual(zones, [good]); assert.match(String(error), /these count as not written: 0/);
  }
  assert.deepEqual(await read({ [one]: "UTC" }), [[], "Invalid projectTimeZones configuration, no project has a time zone: not a list"]);
});

test("a change holds from the next reading on; a mistake is said once; while the file cannot be read, what it said last holds", async () => {
  write([{ projectId: one, timeZone: "Asia/Shanghai" }]);
  const logged: string[] = [], zone = projectTimeZoneReader(await load(), load, line => { logged.push(line); });
  assert.deepEqual([await zone(one), await zone(one.toUpperCase()), await zone(two)], ["Asia/Shanghai", "Asia/Shanghai", null]);
  write([{ projectId: one, timeZone: "Asia/Tokyo" }]); assert.equal(await zone(one), "Asia/Tokyo");
  const unread = "The private configuration cannot be read: the time zones of the projects are those it said last.";
  writeFileSync(file, "{ half a file"); assert.deepEqual([await zone(one), await zone(one), logged.splice(0)], ["Asia/Tokyo", "Asia/Tokyo", [unread]]);
  writeFileSync(file, JSON.stringify({ projectOwners: "nobody", projectTimeZones: [{ projectId: one, timeZone: "UTC" }] })); assert.deepEqual([await zone(one), logged], ["Asia/Tokyo", []], "a mistake elsewhere in the file, and it was said already");
  write([{ projectId: one, timeZone: "Asia/Tokyo" }]); await zone(one); writeFileSync(file, ""); await zone(one); assert.deepEqual(logged.splice(0), [unread], "read in between: said again");
  write([{ projectId: one, timeZone: "nowhere" }]); assert.deepEqual([await zone(one), await zone(one)], [null, null]); assert.equal(logged.length, 1); assert.doesNotMatch(logged[0]!, /nowhere/);
  write(); assert.equal(await zone(one), null); assert.equal(logged.length, 1);
  // It was wrong already when the service started.
  write([{ projectId: one, timeZone: "nowhere" }]); projectTimeZoneReader(await load(), load, line => { logged.push(line); }); assert.equal(logged.length, 2);
});

test("a project's reading says its time zone or null; the stages go by it unless the request names another", async t => {
  const asked: Array<string | undefined> = [], token = "z".repeat(40), headers = { authorization: `Bearer ${token}` };
  const service = { getProject: async (_: unknown, id: string) => ({ id, title: "项目", createdAt: "2026-12-26T00:00:00.000Z" }),
    getStageProjection: async (_: unknown, _id: string, timeZone?: string) => { asked.push(timeZone); return {}; },
    ...Object.fromEntries(["listRoles", "listRoleRevisions", "listRoleReviews", "listRoleHandoffs", "listRoleSessionBindings", "listSchedules", "listScheduleRevisions", "listScheduleOccurrences"].map(name => [name, async () => []])) } as unknown as WorkflowService;
  const credentials = [{ token, actorId: "reader", projectIds: [one, two, three], permissions: ["task" as const] }];
  const app = await buildServer({ service, credentials, projectTimeZone: async id => id === one ? "Asia/Shanghai" : null }), bare = await buildServer({ service, credentials });
  t.after(async () => { await app.close(); await bare.close(); });
  const get = async (path: string, from = app) => { const reply = await from.inject({ url: `/api/projects/${path}`, headers }); assert.equal(reply.statusCode, 200, reply.body); return reply.json(); };
  assert.deepEqual(await get(one), { id: one, title: "项目", createdAt: "2026-12-26T00:00:00.000Z", timeZone: "Asia/Shanghai" });
  assert.equal((await get(two)).timeZone, null); assert.equal((await get(one, bare)).timeZone, null);
  for (const path of [one, `${one}/stages/milestones`, `${one}/stages/milestones?timeZone=Asia/Tokyo`, `${two}/stages/milestones`]) await get(path);
  assert.deepEqual(asked, ["Asia/Shanghai", "Asia/Tokyo", undefined]);
});
