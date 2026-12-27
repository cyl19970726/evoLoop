// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../scripts/test-database-guard.mjs";
// The service looks at what runs outside it, writes it down and says when something is wrong (docs/architecture/outside-schedules.md, 记得住): the real pump
// of the alerts, a real database and real files; the clock, launchctl and the outlet are made up.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import pg from "pg";
import { migrate } from "@evoloop/adapter-postgres";
import { outsideRuns, recordOutsideRuns, unwatchOutside, watchOutside, type OutsideRun } from "@evoloop/adapter-postgres/outside-schedules";
import type { AlertMessage } from "../../apps/coordinator/src/ops-alerts/outlet.js";
import { OpsAlertPump, type AlertSettings } from "../../apps/coordinator/src/ops-alerts/pump.js";
import { OutsideSchedules } from "../../apps/coordinator/src/outside-schedules/service.js";
import { OutsideWatch } from "../../apps/coordinator/src/outside-schedules/watch.js";

const database = process.env.TEST_DATABASE_URL;
if (!database || !/^\/evoloop(?:_[a-z0-9]+)*_test$/.test(new URL(database).pathname)) throw new Error("A dedicated evoloop_*_test database is required");
const at = (text: string) => Date.parse(`2026-12-${text}Z`), iso = (text: string) => new Date(at(text)).toISOString();
const secret = "made-up-secret-51c0";

async function place(t: TestContext) {
  const schema = `outside_${randomUUID().replaceAll("-", "")}`;
  await migrate(database!, schema);
  const pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` }), dir = await mkdtemp(join(tmpdir(), "outside-watch-"));
  t.after(async () => { await pool.end(); await rm(dir, { recursive: true, force: true }); const admin = new pg.Client({ connectionString: database }); await admin.connect();
    try { await admin.query(`DROP SCHEMA "${schema}" CASCADE`); } finally { await admin.end(); } });
  const project = randomUUID(), other = randomUUID();
  for (const id of [project, other]) await pool.query("INSERT INTO project(project_id,title,created_at) VALUES($1,'Outside',now())", [id]);
  const state = { now: at("20T00:00:00"), door: "running" as string | null, enabled: true, canWrite: true, errors: [] as unknown[], sent: [] as AlertMessage[], projects: [project, other], launchctl: null as ((label: string) => Promise<string>) | null, touching: false };
  const file = join(dir, "outside-schedules.json");
  const put = async (name: string, text: string, moved: number) => { await writeFile(join(dir, name), text); await utimes(join(dir, name), new Date(moved), new Date(moved)); return join(dir, name); };
  const start = () => {
    const schedules = new OutsideSchedules({ file, now: () => state.now, keepMs: 0, runs: entries => outsideRuns(pool, entries),
      launchctl: async label => { if (state.launchctl) return state.launchctl(label); if (!state.door) throw new Error(secret); return `x = {\n\tstate = ${state.door}\n\tenvironment = {\n\t\tTOKEN => ${secret}\n\t}\n}`; } });
    const watch = new OutsideWatch({ pool, schedules, now: () => new Date(state.now) }), pump = new OpsAlertPump({ pool, outside: watch, projects: async () => state.projects, canWrite: () => state.canWrite, now: () => new Date(state.now),
      settings: async (): Promise<AlertSettings> => ({ enabled: state.enabled, pollIntervalMs: 15000, stallMinutes: 100_000, outlet: { kind: "command", argv: ["/none"], timeoutMs: 1000 } }),
      send: async (_outlet, message) => { state.sent.push(message); return { ok: true }; }, onError: error => { state.errors.push(error); } });
    return { schedules, watch, look: async (when: string) => { state.now = at(when); state.sent.length = 0; await pump.tick(); assert.deepEqual(state.errors, []); return state.sent.map(({ kind, event, facts, text }) => ({ kind, event, facts, text })); } };
  };
  const rows = async (id?: string) => (await pool.query("SELECT schedule_id,due_at,state,found_at FROM outside_schedule_run WHERE ($1::text IS NULL OR schedule_id=$1) ORDER BY schedule_id,due_at", [id ?? null])).rows
    // Watched from a moment before the look in which it was put there: that look is what is given here.
    .map(row => [...(id ? [] : [row.schedule_id]), new Date(row.due_at.getTime() + (row.state === "watched" ? 1 : 0)).toISOString().slice(8, 19), row.state] as string[]);
  const alerts = async () => (await pool.query("SELECT kind,subject,state,details->>'run' AS run,details->>'ended' AS ended FROM ops_alert ORDER BY opened_at,alert_key")).rows.map(row => [row.kind, row.subject, row.state, row.run, row.ended]);
  const list = (schedules: unknown[], bells?: unknown, moved = at("01T00:00:00")) => put("outside-schedules.json", JSON.stringify({ schedules, ...(bells ? { bells } : {}) }), moved);
  const result = (when: string, ok = true) => put("status.json", JSON.stringify({ ok, at: iso(when), last_ok: iso(when) }), at(when));
  const backup = { id: "backup", title: "每天备份", keeper: "值守", project, when: { daily: "05:30", timeZone: "UTC" }, lateMinutes: 60, read: { result: join(dir, "status.json") } };
  const ring = { id: "ring", title: "通知铃", keeper: "值守", project, when: { everyMinutes: 1 }, lateMinutes: 4, read: { touched: join(dir, "ring.json") } };
  const door = { id: "door", title: "一个群的门铃", keeper: "值守", project, when: "always", lateMinutes: 5, read: { launchd: "com.example.door" } };
  return { pool, dir, project, other, state, file, put, start, rows, alerts, list, result, backup, ring, door };
}
/** Everything of these tables, as text. */
const all = async (pool: pg.Pool) => JSON.stringify([(await pool.query("SELECT * FROM outside_schedule_run")).rows, (await pool.query("SELECT * FROM ops_alert")).rows]);

test("a backup that did not run is written down once, told once, and told again when it ran; a restart repeats nothing", async t => {
  const p = await place(t); let service = p.start();
  assert.deepEqual([await service.look("20T01:00:00"), await p.rows(), await p.alerts()], [[], [], []], "without a list there is nothing");
  await p.list([p.backup, p.door]); await p.result("20T05:31:00");
  assert.deepEqual(await service.look("20T06:00:00"), []);
  assert.deepEqual(await p.rows(), [["backup", "20T06:00:00", "watched"], ["door", "20T06:00:00", "watched"], ["door", "20T06:00:00", "running"]]);
  await service.look("20T06:01:00"); assert.equal((await p.rows("door")).length, 2, "it runs as before: nothing new");

  await p.result("21T05:31:00"); assert.deepEqual(await service.look("21T05:32:00"), []);
  assert.deepEqual(await service.look("22T06:29:00"), []);
  // Late by now, looked at twice, and by a service that started anew.
  const [told, ...more] = await service.look("22T06:31:00");
  assert.deepEqual([more, told!.kind, told!.event, told!.facts.dueAt, told!.facts.foundAt, told!.facts.afterwards], [[], "outside_schedule", "opened", iso("22T05:30:00"), iso("22T06:31:00"), undefined]);
  assert.match(told!.text, /“每天备份”该跑没跑/);
  assert.deepEqual(await service.look("22T06:32:30"), []);
  service = p.start(); assert.deepEqual(await service.look("22T07:00:00"), []); assert.deepEqual(await service.look("23T07:00:00"), []);
  assert.deepEqual(await p.rows("backup"), [["20T06:00:00", "watched"], ["21T05:30:00", "ran"], ["22T05:30:00", "missed"], ["23T05:30:00", "missed"]]);
  assert.deepEqual(await p.alerts(), [["outside_schedule", "backup", "open", "missed", null]]);

  await p.result("23T09:00:00"); const [well] = await service.look("23T09:01:00");
  assert.deepEqual([well!.event, well!.facts.ended], ["resolved", "ran"]);
  assert.deepEqual((await p.rows("backup")).at(-1), ["23T05:30:00", "ran"], "the same time, and it is one row");
  await p.result("24T05:31:00", false); assert.equal((await service.look("24T05:32:00"))[0]!.facts.run, "failed");
  assert.deepEqual((await p.alerts()).map(alert => alert.slice(2)), [["resolved", "missed", "ran"], ["open", "failed", null]]);

  // The page has what the result file forgot; only whoever may see it.
  const mine = (await service.schedules.read(p.project)).items[0]!;
  assert.deepEqual(mine.slots.map(({ expectedAtUtc, state }) => [expectedAtUtc.slice(8, 10), state]), [["21", "ran"], ["22", "missed"], ["23", "ran"], ["24", "failed"]]);
  assert.deepEqual((await service.schedules.read(p.other)).items, []);
  await p.list([{ ...p.backup, everywhere: true }]);
  assert.equal((await service.schedules.read(p.other)).items[0]!.slots.length, 4);
  assert.equal((await p.pool.query("SELECT count(*)::int AS n FROM outside_schedule_run WHERE project_id=$1", [p.other])).rows[0].n, 0, "it is written down for its own project only");
});

test("asleep for three hours: what was due then is found on waking, marked as worked out afterwards, and written once", async t => {
  const p = await place(t), service = p.start(), noon = { ...p.backup, id: "noon", title: "中午那次", when: { daily: "12:00", timeZone: "UTC" } };
  await p.list([noon, { ...noon, id: "eve", title: "傍晚那次", when: { daily: "15:30", timeZone: "UTC" } }, p.ring]); await p.result("20T11:00:00"); await p.put("ring.json", "", at("20T11:29:30"));
  await service.look("20T11:00:00"); await service.look("20T11:30:00");
  const woken = await service.look("20T14:30:00");
  assert.deepEqual(woken.map(({ event, facts }) => [event, facts.title, facts.dueAt, facts.afterwards]).sort(), [["opened", "中午那次", iso("20T12:00:00"), true], ["opened", "通知铃", iso("20T11:30:30"), true]].sort());
  await p.put("ring.json", "", at("20T14:30:40"));
  const later = await service.look("20T14:31:00");
  assert.deepEqual(later.map(({ event, facts }) => [event, facts.title, facts.ended]), [["resolved", "通知铃", "seen"]]);
  for (const when of ["20T14:32:00", "20T14:33:00"]) { await p.put("ring.json", "", at(when)); assert.deepEqual(await service.look(when), []); }
  assert.deepEqual(await p.rows("noon"), [["20T11:00:00", "watched"], ["20T12:00:00", "missed"]]);
  assert.deepEqual(await p.rows("eve"), [["20T11:00:00", "watched"]]);
  assert.deepEqual(await p.rows("ring"), [["20T11:00:00", "watched"], ["20T11:29:30", "seen"], ["20T11:30:30", "missed"], ["20T14:30:40", "seen"]]);
});

test("where no alert is configured it is written down all the same; an instance that may not write writes nothing", async t => {
  const p = await place(t), service = p.start(); await p.list([p.backup]); await p.result("20T05:31:00");
  p.state.canWrite = false; await service.look("20T06:00:00"); assert.deepEqual(await p.rows(), []);
  p.state.canWrite = true; p.state.enabled = false;
  await service.look("20T06:05:00"); await service.look("21T07:00:00");
  assert.deepEqual([await p.rows("backup"), await p.alerts()], [[["20T06:05:00", "watched"], ["21T05:30:00", "missed"]], []]);
  // Switched on a day later, it is told, with when it was found.
  p.state.enabled = true; const [told] = await service.look("21T20:00:00");
  assert.deepEqual([told!.facts.foundAt, told!.facts.afterwards], [iso("21T07:00:00"), true]);
});

test("a doorbell: gone for five minutes, back again; not to be seen at all is told as that, and not as gone", async t => {
  const p = await place(t), service = p.start(); await p.list([p.door]);
  const minutes = async (from: number, to: number) => { const said = []; for (let minute = from; minute <= to; minute++) said.push(...(await service.look(`20T10:${String(minute).padStart(2, "0")}:00`)).map(({ event, facts }) => [minute, event, facts.run, facts.ended])); return said; };
  assert.deepEqual(await minutes(0, 1), []);
  p.state.door = "not running"; assert.deepEqual(await minutes(2, 9), [[7, "opened", "missed", undefined]]);
  p.state.door = "running"; assert.deepEqual(await minutes(10, 11), [[10, "resolved", "missed", "running"]]);
  p.state.door = null; assert.deepEqual(await minutes(12, 20), [[17, "opened", "unseen", undefined]]);
  // It can be seen again, and it is gone: that is another thing to tell.
  p.state.door = "not running"; assert.deepEqual(await minutes(21, 27), [[21, "resolved", "unseen", "visible"], [26, "opened", "missed", undefined]]);
  p.state.door = null; assert.deepEqual(await minutes(28, 40), [], "a miss that is told stays open while nobody can see it");
  assert.deepEqual(await p.rows("door"), [["20T10:00:00", "watched"], ["20T10:00:00", "running"], ["20T10:02:00", "missed"], ["20T10:10:00", "running"], ["20T10:21:00", "missed"]]);
  assert.doesNotMatch(await all(p.pool), new RegExp(secret));
});

test("looked at every five minutes only, as the alerts may be told to: that is all the time, too", async t => {
  const p = await place(t), service = p.start(), told = async (when: string) => (await service.look(when)).map(({ kind, event, facts }) => [kind, event, facts.run ?? facts.unreadable]);
  await p.list([p.door]); for (const when of ["20T10:00:00", "20T10:05:00"]) assert.deepEqual(await told(when), []);
  p.state.door = null; assert.deepEqual(await told("20T10:10:00"), []); assert.deepEqual(await told("20T10:15:01"), [["outside_schedule", "opened", "unseen"]]);
  p.state.door = "running"; assert.equal((await told("20T10:20:00")).length, 1);
  await p.put("outside-schedules.json", "{ half", at("20T10:21:00")); assert.deepEqual(await told("20T10:25:00"), []); assert.deepEqual(await told("20T10:30:01"), [["outside_list", "opened", true]]);
});

test("out of sight: one alert for what is read from one place, whatever number of entries that is; it ends when each of them was seen again", async t => {
  const p = await place(t); let service = p.start(); const doors: Record<string, string | null> = { a: "running", b: "running", c: "running" };
  p.state.launchctl = async label => { const state = doors[label.at(-1)!]; if (!state) throw new Error(secret); return `x = {\n\tstate = ${state}\n}`; };
  const door = (id: string) => ({ ...p.door, id, title: `门铃 ${id}`, read: { launchd: `com.example.${id}` } }), file = join(p.dir, "two.log"), two = (id: string, everyMinutes: number) => ({ ...p.ring, id, title: id, when: { everyMinutes }, read: { touched: file } });
  await p.list([door("a"), door("b"), door("c"), two("quick", 1), two("slow", 2)]);
  const minutes = async (from: number, to: number) => { const said = []; for (let minute = from; minute <= to; minute++) { if (p.state.touching) await p.put("two.log", "", at(`20T10:${String(minute).padStart(2, "0")}:00`)); said.push(...(await service.look(`20T10:${String(minute).padStart(2, "0")}:00`)).map(({ event, facts }) => [minute, event, facts.ids, facts.ended])); } return said; };
  p.state.touching = true; assert.deepEqual(await minutes(0, 2), []);
  // One that is not there is that one alone.
  doors.a = null; assert.deepEqual(await minutes(3, 9), [[8, "opened", ["a"], undefined]]);
  // None of them answers: the others go together, and the first is not told twice.
  doors.b = doors.c = null; assert.deepEqual(await minutes(10, 16), [[15, "opened", ["b", "c"], undefined]]);
  service = p.start(); assert.deepEqual(await minutes(17, 24), [], "a service that started anew has not seen them, so nothing is over, and nothing is new");
  doors.b = "running"; assert.deepEqual(await minutes(25, 26), [], "one of the two is still out of sight");
  doors.c = "not running"; assert.deepEqual(await minutes(27, 27), [[27, "resolved", ["b", "c"], "visible"]]); doors.c = "running"; assert.deepEqual(await minutes(28, 29), []);
  // The file of two of them: at the first one's time, and both are named.
  p.state.touching = false; await rm(file); assert.deepEqual(await minutes(30, 40), [[35, "opened", ["quick", "slow"], undefined]]);
  p.state.touching = true; assert.deepEqual(await minutes(41, 41), [[41, "resolved", ["quick", "slow"], "visible"]]);
  // Off the list: not while nobody can read what is on it.
  await p.put("outside-schedules.json", "{ half", at("20T10:41:30")); assert.deepEqual(await minutes(42, 43), []);
  await p.list([door("b"), door("c"), two("quick", 1)]); assert.deepEqual(await minutes(44, 45), [[44, "resolved", ["a"], "unlisted"]]);
  // One of the two is written wrong and the other is there again: whether both are is not known. Then the wrong one goes, and only the other is named.
  p.state.touching = false; await rm(file); await p.list([two("quick", 1), two("slow", 1)]); assert.deepEqual((await minutes(46, 56)).filter(([, event]) => event === "opened"), [[51, "opened", ["quick", "slow"], undefined]]);
  p.state.touching = true; await p.list([two("quick", 1), { ...two("slow", 1), lateMinutes: "four" }]); assert.deepEqual(await minutes(57, 58), []);
  await p.list([two("quick", 1)]); assert.deepEqual(await minutes(59, 59), [[59, "resolved", ["quick", "slow"], "visible"]]); assert.deepEqual(p.state.sent[0]!.facts.titles, ["quick"]);
  assert.doesNotMatch(await all(p.pool), new RegExp(`${secret}|two\\.log|com\\.example`), "neither what launchctl said, nor a file, nor a label");
});

test("never seen, or not since the service started: it is told where a miss would have been, and not in the round in which it was put on the list", async t => {
  const p = await place(t); let service = p.start(); const told = async (when: string) => (await service.look(when)).map(({ event, facts }) => [event, facts.run, facts.ids]);
  p.state.door = null; await p.list([p.backup, p.door]);
  // The backup's file was never there. Today's time was over when it was put on the list; the doorbell has no round to wait for.
  for (const when of ["20T07:00:00", "20T07:02:00", "20T07:04:00"]) assert.deepEqual(await told(when), []);
  assert.deepEqual(await told("20T07:06:00"), [["opened", "unseen", ["door"]]]); assert.deepEqual(await told("20T07:08:00"), []);
  // The service starts anew shortly before the time counts as missed: only the clock decides, and five minutes in which nobody could read it.
  service = p.start(); for (const when of ["21T06:28:00", "21T06:30:00", "21T06:32:00"]) assert.deepEqual(await told(when), []);
  assert.deepEqual(await told("21T06:33:00"), [["opened", "unseen", ["backup"]]]);
  await p.result("21T06:34:00"); assert.deepEqual(await told("21T06:35:00"), [["resolved", "unseen", ["backup"]]]);
  assert.equal((await p.rows()).filter(row => row[2] === "missed").length, 0, "never as a miss");
});

test("over only when it is: neither a wider lateness, nor timers that once say nothing, nor a list that is gone for a moment settles anything", async t => {
  const p = await place(t), service = p.start(), told = async (when: string) => (await service.look(when)).map(({ event, facts }) => [event, facts.title, facts.run, facts.ended]);
  await p.list([p.backup]); await p.result("20T05:31:00"); assert.deepEqual(await told("20T06:00:00"), []); assert.deepEqual(await told("21T06:29:00"), []);
  assert.deepEqual(await told("21T06:31:00"), [["opened", "每天备份", "missed", undefined]]);
  // Whoever has enough of it makes the lateness longer. It did not run for that.
  await p.list([{ ...p.backup, lateMinutes: 180 }], undefined, at("21T07:00:00"));
  for (const when of ["21T07:01:00", "21T07:02:00", "21T09:00:00"]) assert.deepEqual(await told(when), [], when);
  const text = JSON.stringify({ schedules: [p.backup] }); await rm(p.file);
  for (const when of ["21T09:01:00", "21T09:03:00"]) assert.deepEqual(await told(when), [], "somebody is putting it there");
  await p.put("outside-schedules.json", text, at("21T09:04:00")); assert.deepEqual(await told("21T09:05:00"), []);
  assert.deepEqual((await p.alerts()).map(alert => alert[2]), ["open"]);
  await p.result("21T10:00:00"); assert.deepEqual(await told("21T10:01:00"), [["resolved", "每天备份", "missed", "ran"]]);

  let exit: number | null = 1; const disk = { ...p.ring, id: "disk", title: "清磁盘", when: { everyMinutes: 180 }, lateMinutes: 30, read: { touched: join(p.dir, "disk.log"), launchd: "com.example.disk" } };
  p.state.launchctl = async () => { if (exit === null) throw new Error(secret); return `x = {\n\tstate = not running\n\tlast exit code = ${exit}\n}`; };
  await p.put("disk.log", "", at("21T10:30:00")); await p.list([p.backup, disk], undefined, at("21T10:31:00")); assert.deepEqual(await told("21T10:32:00"), []);
  await p.put("disk.log", "", at("21T13:30:00")); assert.deepEqual(await told("21T13:31:00"), [["opened", "清磁盘", "failed", undefined]]);
  exit = null; assert.deepEqual(await told("21T13:32:00"), []); assert.deepEqual((await p.rows("disk")).at(-1), ["21T13:30:00", "failed"]);
  exit = 1; assert.deepEqual(await told("21T13:33:00"), []); assert.deepEqual((await p.rows("disk")).at(-1), ["21T13:30:00", "failed"]);
  exit = 0; await p.put("disk.log", "", at("21T16:30:00")); assert.deepEqual(await told("21T16:31:00"), [["resolved", "清磁盘", "failed", "seen"]]);
  assert.deepEqual((await p.rows("disk")).slice(1), [["21T13:30:00", "failed"], ["21T16:30:00", "seen"]]);
  // Missed, then it runs and goes wrong: silence of the timers does not make that good either.
  assert.deepEqual(await told("21T20:00:01"), [["opened", "清磁盘", "missed", undefined]]); exit = 1; await p.put("disk.log", "", at("21T20:30:00")); assert.deepEqual(await told("21T20:31:01"), []);
  exit = null; await p.put("disk.log", "", at("21T20:32:00")); assert.deepEqual(await told("21T20:32:01"), []); exit = 0; await p.put("disk.log", "", at("21T23:30:00")); assert.deepEqual(await told("21T23:31:01"), [["resolved", "清磁盘", "missed", "seen"]]);

  // It goes wrong every minute, and is told when the alerts are switched on. The timers are taken out of its entry: the same run is not one that went better.
  const often = { ...p.ring, read: { ...p.ring.read, launchd: "com.example.ring" } }, ring = async (when: string) => { await p.put("ring.json", "", at(when)); return (await told(when)).filter(([, title]) => title === "通知铃"); };
  exit = 1; p.state.enabled = false; await p.put("ring.json", "", at("21T23:40:00")); await p.list([p.backup, disk, often], undefined, at("21T23:40:00")); await ring("21T23:40:30"); await ring("21T23:42:00"); await ring("21T23:43:00");
  p.state.enabled = true; assert.deepEqual(await ring("21T23:44:00"), [["opened", "通知铃", "failed", undefined]]);
  await p.list([p.backup, disk, p.ring], undefined, at("21T23:44:30")); assert.deepEqual(await told("21T23:45:00"), []); assert.deepEqual(await ring("21T23:46:00"), [["resolved", "通知铃", "failed", "seen"]]);
  exit = 0; await p.list([p.backup, disk], undefined, at("21T23:47:00"));

  // Gone for good: then it is off the list, and that is not that it went well.
  await p.result("22T05:31:00", false); assert.deepEqual((await told("22T05:32:00")).filter(([, title]) => title === "每天备份"), [["opened", "每天备份", "failed", undefined]]);
  await rm(p.file); for (const minute of [33, 35, 37]) assert.deepEqual(await told(`22T05:${minute}:00`), []);
  assert.ok((await told("22T05:38:00")).some(([event, title, , ended]) => event === "resolved" && title === "每天备份" && ended === "unlisted"));
});

test("put at another time, and run by hand to try it: nothing is missed; the next day it hangs, and that is told", async t => {
  const p = await place(t), service = p.start(), at530 = { ...p.backup, read: { ...p.backup.read, launchd: "com.example.backup" } }, told = async (when: string) => (await service.look(when)).map(({ event, facts }) => [event, facts.run, facts.dueAt, facts.stillRunning]);
  p.state.door = "not running"; await p.list([at530]); await p.result("20T05:33:00"); assert.deepEqual(await told("20T08:00:00"), []);
  await p.result("21T05:33:00"); assert.deepEqual(await told("21T05:40:00"), []);
  await p.list([{ ...at530, when: { daily: "06:30", timeZone: "UTC" } }], undefined, at("21T09:00:00")); p.state.door = "running"; assert.deepEqual(await told("21T09:02:00"), []);
  await p.result("21T09:05:00"); p.state.door = "not running"; assert.deepEqual(await told("21T09:06:00"), []);
  p.state.door = "running"; assert.deepEqual(await told("22T07:29:00"), []); assert.deepEqual(await told("22T07:30:00"), [["opened", "missed", iso("22T06:30:00"), true]]);
  assert.deepEqual((await p.rows("backup")).filter(row => row[1] === "missed"), [["22T06:30:00", "missed"]]);
});

test("a time that a bell called and the list does not have is settled when it is on the list, or was not called for a day; not when another entry is written, or nobody can read the bell", async t => {
  const p = await place(t), service = p.start(), wake = (day: number, key: string, time: string) => JSON.stringify({ at: iso(`${day}T${time}`), event: "sent", key: `wake:2026-12-${day}:${key}` });
  const state = JSON.stringify({ digests: {} }), log = join(p.dir, "bell.log"), bells = { notice: { timeZone: "UTC", state: await p.put("state.json", state, at("20T00:00:00")), log } };
  const todo = { ...p.backup, id: "todo", title: "十点待办", when: { daily: "10:00", timeZone: "UTC" }, read: { bell: "notice", key: "todo:1000" } };
  const told = async (when: string) => (await service.look(when)).filter(({ kind }) => kind === "outside_list").map(({ event, facts }) => [event, facts.notListed, facts.ended]);
  const lines = [wake(20, "todo:1000", "10:00:20"), wake(21, "todo:1000", "10:00:20"), wake(21, "todo:1030", "10:30:20")], write = (when: string) => p.put("bell.log", `${lines.join("\n")}\n`, at(when));
  await write("21T10:30:20"); await p.list([todo, p.backup], bells);
  assert.deepEqual(await told("21T10:31:00"), [["opened", ["todo:1030"], undefined]]);
  await rm(log); assert.deepEqual(await told("21T10:32:00"), [], "nobody can read what it called"); await write("21T10:30:20"); assert.deepEqual(await told("21T10:33:00"), []);
  // Another one: only that is told now, and the first stays.
  lines.push(wake(21, "patrol:1045", "10:45:20")); await write("21T10:45:20"); assert.deepEqual(await told("21T10:46:00"), [["opened", ["patrol:1045"], undefined]]); assert.deepEqual(await told("21T10:47:00"), []);
  await p.list([todo, { ...p.backup, lateMinutes: 90 }], bells, at("21T12:00:00"));
  for (const when of ["21T12:01:00", "21T12:02:00", "22T09:00:00"]) assert.deepEqual(await told(when), [], when);
  // The next day one more, which stays when the first is written down.
  lines.push(wake(22, "patrol:0930", "09:30:20")); await write("22T09:30:20"); assert.deepEqual(await told("22T09:31:00"), [["opened", ["patrol:0930"], undefined]]);
  const both = [todo, { ...todo, id: "half", title: "十点半待办", when: { daily: "10:30", timeZone: "UTC" }, read: { bell: "notice", key: "todo:1030" } }, p.backup];
  await p.list(both, bells, at("22T09:40:00")); assert.deepEqual(await told("22T09:41:00"), [["resolved", ["todo:1030"], "fits"]]); assert.deepEqual(await told("22T09:42:00"), []);
  // Off the list again: it was called less than a day ago, but before the list said so.
  await p.list([todo, p.backup], bells, at("22T09:43:00")); assert.deepEqual(await told("22T09:44:00"), []);
  // Not called for a day.
  lines.push(wake(22, "todo:1000", "10:00:20")); await write("22T10:00:20"); assert.deepEqual(await told("22T11:00:00"), []); assert.deepEqual(await told("22T11:46:00"), [["resolved", ["patrol:1045"], "fits"]]); lines.push(wake(23, "todo:1000", "10:00:20")); await write("23T10:00:20");
  assert.deepEqual(await told("23T10:29:00"), []); assert.deepEqual(await told("23T10:32:00"), [["resolved", ["patrol:0930"], "fits"]]);
  assert.deepEqual((await p.alerts()).filter(([kind]) => kind === "outside_list").map(([, subject, state]) => [subject, state]), [["times:todo:1030", "resolved"], ["times:patrol:1045", "resolved"], ["times:patrol:0930", "resolved"]]);
});

test("two bells that call by the same name: what the list has for one is not there for the other, and that is told once", async t => {
  const p = await place(t), service = p.start(), told = async (when: string) => (await service.look(when)).filter(({ kind }) => kind === "outside_list").map(({ event, facts }) => [event, facts.notListed]);
  const bell = async (name: string, key: string) => ({ timeZone: "UTC", state: await p.put(`${name}.json`, JSON.stringify({ digests: {} }), at("20T00:00:00")),
    log: await p.put(`${name}.log`, `${JSON.stringify({ at: iso("21T09:00:20"), event: "sent", key: `wake:2026-12-21:${key}` })}\n`, at("21T09:00:20")) });
  const bells = { one: await bell("one", "patrol:09"), two: await bell("two", "patrol:09") }, by = (name: string, id: string) => ({ ...p.backup, id, title: id, when: { daily: "09:00", timeZone: "UTC" }, read: { bell: name, key: "patrol:09" } });
  const other = { ...by("two", "other"), read: { bell: "two", key: "todo:1000" } };
  await p.list([by("one", "first"), other], bells); assert.deepEqual(await told("21T09:31:00"), [["opened", ["patrol:09"]]]);
  for (const minute of [32, 33, 34]) assert.deepEqual(await told(`21T09:${minute}:00`), []);
  await p.list([by("one", "first"), { ...other, lateMinutes: 90 }], bells, at("21T09:34:30")); for (const minute of [35, 36]) assert.deepEqual(await told(`21T09:${minute}:00`), []);
  await p.list([by("one", "first"), by("two", "second")], bells, at("21T09:36:30")); assert.deepEqual(await told("21T09:37:00"), [["resolved", ["patrol:09"]]]); assert.deepEqual(await told("21T09:38:00"), []);
});

test("the list itself: behind, unreadable, with a mistake, without the entry, gone", async t => {
  const p = await place(t); let service = p.start(); const wake = (day: string, key: string, time: string) => JSON.stringify({ at: iso(`${day}T${time}`), event: "sent", key: `wake:2026-12-${day}:${key}` });
  const bells = { notice: { timeZone: "UTC", state: await p.put("state.json", JSON.stringify({ digests: {} }), at("20T00:00:00")), log: await p.put("bell.log", `${wake("20", "todo:1000", "10:00:20")}\n`, at("20T10:00:20")) } };
  const todo = { ...p.backup, id: "todo", title: "十点待办", when: { daily: "10:00", timeZone: "UTC" }, read: { bell: "notice", key: "todo:1000" } }, told = async (when: string) => (await service.look(when)).map(({ kind, event, facts }) => [kind, event, facts.notListed ?? facts.unreadable ?? facts.wrong ?? facts.run, facts.ended]);
  await p.list([todo, p.backup], bells); await p.result("20T05:31:00");
  assert.deepEqual(await told("20T12:00:00"), []);
  // Moved by half an hour, and the list was not told: one alert of the list, none of a miss, today or tomorrow.
  await p.put("bell.log", `${[wake("20", "todo:1000", "10:00:20"), wake("21", "todo:1030", "10:30:20")].join("\n")}\n`, at("21T10:30:20")); await p.result("21T05:31:00");
  assert.deepEqual(await told("21T12:00:00"), [["outside_list", "opened", ["todo:1030"], undefined]]);
  await p.put("bell.log", `${[wake("21", "todo:1030", "10:30:20"), wake("22", "todo:1030", "10:30:25")].join("\n")}\n`, at("22T10:30:25")); await p.result("22T05:31:00");
  assert.deepEqual(await told("22T10:30:22"), [], "it does not go away for the seconds between two calls"); assert.deepEqual(await told("22T12:00:00"), []);
  assert.equal((await p.rows("todo")).filter(row => row[1] === "missed").length, 0);
  await p.list([{ ...todo, when: { daily: "10:30", timeZone: "UTC" }, read: { bell: "notice", key: "todo:1030" } }, p.backup], bells, at("22T12:30:00"));
  assert.deepEqual(await told("22T13:00:00"), [["outside_list", "resolved", ["todo:1030"], "fits"]]);

  // Nobody looks after anything while the list makes no sense. What was open stays open.
  assert.deepEqual(await told("23T07:00:00"), [["outside_schedule", "opened", "missed", undefined]]);
  await p.put("outside-schedules.json", "{ half", at("23T07:10:00")); for (const minute of [11, 13, 15]) assert.deepEqual(await told(`23T07:${minute}:00`), [], "somebody may be writing it");
  assert.deepEqual(await told("23T07:16:00"), [["outside_list", "opened", true, undefined]]); assert.deepEqual(await told("23T07:17:00"), []);
  service = p.start(); assert.deepEqual(await told("23T07:18:00"), [], "a restart neither repeats it nor ends it");
  await p.list([{ ...p.backup, lateMinutes: "sixty" }], undefined, at("23T07:19:00")); assert.deepEqual(await told("23T07:20:00"), [["outside_list", "resolved", true, "fits"]]);
  assert.deepEqual(await told("23T07:22:00"), []); assert.deepEqual(await told("23T07:25:00"), [["outside_list", "opened", 1, undefined]]);
  assert.deepEqual((await p.alerts()).find(alert => alert[1] === "backup"), ["outside_schedule", "backup", "open", "missed", null], "a mistake in its entry does not settle it");
  await p.list([], undefined, at("23T07:26:00")); assert.deepEqual((await told("23T07:27:00")).sort(), [["outside_list", "resolved", 1, "fits"], ["outside_schedule", "resolved", "missed", "unlisted"]]);
  // Nothing of this project is on it any more: what becomes of the list is no longer its business.
  await p.put("outside-schedules.json", "{ half", at("23T07:30:00")); for (const minute of [30, 32, 34, 36, 38]) assert.deepEqual(await told(`23T07:${minute}:00`), []);
  await rm(p.file); assert.deepEqual(await told("23T07:40:00"), []);
  assert.equal((await p.pool.query("SELECT count(*)::int AS n FROM ops_alert WHERE project_id=$1", [p.other])).rows[0].n, 0, "the other project never had anything there");
});

test("the table: one row for each time, what ran is never missed afterwards, one open alert for each, and nothing for a project that is not there", async t => {
  const p = await place(t), run = (state: OutsideRun["state"], found: string): OutsideRun => ({ scheduleId: "backup", dueAt: iso("21T05:30:00"), state, seenAt: null, foundAt: iso(found) });
  await watchOutside(p.pool, p.project, ["backup"], iso("20T00:00:00")); await watchOutside(p.pool, p.project, ["backup"], iso("22T00:00:00"));
  const now = async () => { const { since, runs } = (await outsideRuns(p.pool, [{ projectId: p.project, scheduleId: "backup" }])).get(`${p.project} backup`)!; return [new Date(since).toISOString(), runs.map(({ state, foundAt }) => [state, foundAt])]; };
  for (const [state, found, then] of [["missed", "21T07:00:00", ["missed", iso("21T07:00:00")]], ["missed", "21T08:00:00", ["missed", iso("21T07:00:00")]], ["ran", "21T09:00:00", ["ran", iso("21T09:00:00")]], ["missed", "21T10:00:00", ["ran", iso("21T09:00:00")]]] as const) {
    await recordOutsideRuns(p.pool, p.project, [run(state, found)]); assert.deepEqual(await now(), [iso("20T00:00:00"), [then]]);
  }
  for (let day = 1; day <= 9; day++) await recordOutsideRuns(p.pool, p.project, [{ ...run("ran", "21T09:00:00"), dueAt: iso(`0${day}T05:30:00`) }]);
  assert.equal(((await now())[1] as unknown[]).length, 7);
  await unwatchOutside(p.pool, p.project, ["backup"]); assert.equal((await now())[0], iso("20T00:00:00"));
  await unwatchOutside(p.pool, p.other, []); await unwatchOutside(p.pool, p.project, ["another"]); assert.equal((await outsideRuns(p.pool, [{ projectId: p.project, scheduleId: "backup" }])).size, 0);
  await watchOutside(p.pool, p.project, ["backup"], iso("25T00:00:00")); assert.deepEqual([(await now())[0], ((await now())[1] as unknown[]).length], [iso("25T00:00:00"), 7], "on the list again it begins anew, and what was written down is still there");
  await watchOutside(p.pool, randomUUID(), ["backup"], iso("20T00:00:00"));
  assert.equal((await p.pool.query("SELECT count(*)::int AS n FROM outside_schedule_run WHERE state='watched'")).rows[0].n, 1);
});

test("what matters most and is not in order an hour after it was found goes to the person the project belongs to, until it is", async t => {
  const p = await place(t); let service = p.start(); const critical = { ...p.backup, critical: true }, door = { ...p.door, critical: true };
  const waits = async (when: string, project = p.project) => { await service.look(when); return (await service.watch.troubles(project))?.map(({ id, what, dueAtUtc, foundAtUtc, toldAtUtc }) => [id, what, dueAtUtc, foundAtUtc, toldAtUtc !== null]); };
  assert.equal(await service.watch.troubles(p.project), undefined, "nobody has looked yet");
  await p.list([critical, { ...p.backup, id: "other" }, door]); await p.result("20T05:31:00");
  assert.deepEqual(await waits("20T06:00:00"), []);
  assert.deepEqual(await waits("21T06:31:00"), []); assert.deepEqual(await waits("21T07:30:00"), []);
  assert.deepEqual(await waits("21T07:31:00"), [["backup", "missed", iso("21T05:30:00"), iso("21T06:31:00"), true]], "and the other, which does not matter so much, is left to the on-call");
  assert.deepEqual(await waits("21T07:32:00", p.other), []);
  // That it may be later now is not that it ran.
  const others = [{ ...p.backup, id: "other" }, door]; await p.list([{ ...critical, lateMinutes: 300 }, ...others], undefined, at("21T07:33:00"));
  assert.deepEqual(await waits("21T07:34:00"), [["backup", "missed", iso("21T05:30:00"), iso("21T06:31:00"), true]]); await p.list([critical, ...others], undefined, at("21T07:35:00"));
  // The next day it ran and went wrong: that is no reason to give it another hour.
  await p.result("22T05:32:00", false); assert.deepEqual(await waits("22T05:33:00"), [["backup", "failed", iso("22T05:30:00"), iso("21T06:31:00"), true]]);
  p.state.now = at("22T05:39:01"); assert.equal(await service.watch.troubles(p.project), undefined, "what was seen a while ago says nothing of now");
  await p.result("22T09:00:00"); assert.deepEqual(await waits("22T09:01:00"), []);

  // Out of sight is told as that, and a service that started anew does not give it another hour.
  p.state.door = null; for (const minute of ["10", "12", "14", "15"]) assert.deepEqual(await waits(`22T10:${minute}:00`), []);
  assert.deepEqual(await waits("22T11:14:00"), []); service = p.start(); assert.deepEqual(await waits("22T11:15:00"), [["door", "unseen", null, iso("22T10:15:00"), true]]);
  // It can be seen, and is gone: that is not out of sight, nor is it well, and the on-call was told of it an hour ago.
  p.state.door = "not running"; for (const minute of ["16", "18", "20"]) assert.deepEqual(await waits(`22T11:${minute}:00`), [["door", "missed", null, iso("22T10:15:00"), true]]);
  assert.deepEqual(await waits("22T11:22:00"), [["door", "missed", iso("22T11:16:00"), iso("22T10:15:00"), true]]);
  p.state.door = "running"; assert.deepEqual(await waits("22T11:24:00"), []);

  // Where no alert is configured nobody was told, and that is said.
  p.state.enabled = false; assert.deepEqual(await waits("23T06:31:00"), []);
  assert.deepEqual(await waits("23T07:31:00"), [["backup", "missed", iso("23T05:30:00"), iso("23T06:31:00"), false]]);
  p.state.door = null; const doors: unknown[] = [];
  for (let minute = 32; minute <= 98; minute += 3) doors.push(...(await waits(`23T0${7 + Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}:00`))!.filter(([id]) => id === "door").map(one => [minute, ...one]));
  assert.deepEqual(doors, [[98, "door", "unseen", null, iso("23T07:38:00"), false]]);
  // An hour without a look: nobody has seen it go well.
  assert.deepEqual((await waits("23T09:40:00"))!.map(([id, , , found]) => [id, found]), [["backup", iso("23T06:31:00")], ["door", iso("23T07:38:00")]]);
  await p.list([p.backup, p.door]); assert.deepEqual(await waits("23T09:42:00"), [], "it is the list of now that says what matters");
});

test("out of sight with others for an hour: only those that still are go to the person, not one that was just seen", async t => {
  const p = await place(t), service = p.start(), doors: Record<string, string | null> = { a: null, b: null };
  p.state.launchctl = async label => { const state = doors[label.at(-1)!]; if (!state) throw new Error(secret); return `x = {\n\tstate = ${state}\n}`; };
  await p.list(["a", "b"].map(id => ({ ...p.door, id, title: `门铃 ${id}`, critical: true, read: { launchd: `com.example.${id}` } })));
  const waits = async (when: string) => { await service.look(when); return (await service.watch.troubles(p.project))!.map(({ id, what }) => [id, what]); };
  for (const minute of ["00", "03", "06"]) assert.deepEqual(await waits(`20T10:${minute}:00`), []);
  assert.deepEqual(await waits("20T11:06:00"), [["a", "unseen"], ["b", "unseen"]]);
  // It is there no more, and nobody can say yet for how long: that is not out of sight.
  doors.a = "not running"; assert.deepEqual(await waits("20T11:07:00"), [["a", "missed"], ["b", "unseen"]]);
  doors.a = "running"; assert.deepEqual(await waits("20T11:08:00"), [["b", "unseen"]]);
});

test("where no alert is configured the hour is the same: from the first time it was wrong, until it was seen to go well", async t => {
  const p = await place(t); let service = p.start(); p.state.enabled = false; let exit: number | null = 1;
  p.state.launchctl = async () => { if (exit === null) throw new Error(secret); return `x = {\n\tstate = not running\n\tlast exit code = ${exit}\n}`; };
  const waits = async (when: string) => { await service.look(when); return (await service.watch.troubles(p.project))?.map(({ what, dueAtUtc, foundAtUtc, toldAtUtc }) => [what, dueAtUtc, foundAtUtc, toldAtUtc]); }, first = iso("20T00:31:00");
  // Twice an hour, and wrong each time: only the first is written down.
  const often = { ...p.ring, title: "半小时一次", critical: true, when: { everyMinutes: 30 }, read: { touched: join(p.dir, "often"), launchd: "com.example.often" } }, runs = (when: string) => p.put("often", "", at(when));
  await p.list([often]); await runs("20T00:00:00"); assert.deepEqual(await waits("20T00:00:30"), []);
  await runs("20T00:30:00"); assert.deepEqual(await waits("20T00:31:00"), []); await runs("20T01:00:00"); assert.deepEqual(await waits("20T01:01:00"), []);
  await runs("20T01:30:00"); assert.deepEqual(await waits("20T01:31:00"), [["failed", iso("20T01:30:00"), first, null]]);
  service = p.start(); await runs("20T02:00:00"); assert.deepEqual(await waits("20T02:01:00"), [["failed", iso("20T02:00:00"), first, null]], "a service that starts anew reads it from the rows");
  exit = null; await runs("20T02:02:00"); assert.deepEqual(await waits("20T02:02:30"), [["failed", iso("20T02:00:00"), first, null]], "silence is no news");
  exit = 0; await runs("20T02:30:00"); assert.deepEqual(await waits("20T02:31:00"), []);

  const critical = { ...p.backup, critical: true }, missed = ["missed", iso("21T05:30:00"), iso("21T06:31:00"), null], file = join(p.dir, "status.json");
  await p.list([critical], undefined, at("20T03:00:00")); await p.result("20T05:31:00"); assert.deepEqual(await waits("20T06:00:00"), []);
  assert.deepEqual(await waits("21T06:31:00"), []); assert.deepEqual(await waits("21T07:31:00"), [missed]);
  await p.list([{ ...critical, lateMinutes: 300 }], undefined, at("21T07:32:00")); assert.deepEqual(await waits("21T07:33:00"), [missed]); await p.list([critical], undefined, at("21T07:34:00")); assert.deepEqual(await waits("21T07:35:00"), [missed]);
  await rm(file); assert.deepEqual(await waits("21T07:36:00"), [missed]);
  await p.result("22T05:32:00", false); assert.deepEqual(await waits("22T05:33:00"), [["failed", iso("22T05:30:00"), iso("21T06:31:00"), null]]);
  await rm(file); assert.deepEqual(await waits("22T05:34:00"), [["failed", iso("22T05:30:00"), iso("21T06:31:00"), null]], "what was known last, not what was before");
  await p.result("22T09:00:00"); assert.deepEqual(await waits("22T09:01:00"), []);
  assert.deepEqual(await p.alerts(), []);

  // An alert that was open when they were switched off is nobody's to end. What is wrong later is another matter, and nobody was told of that.
  p.state.enabled = true; await waits("23T06:31:00"); assert.deepEqual((await waits("23T07:31:00"))!.map(([, , found, told]) => [found, told !== null]), [[iso("23T06:31:00"), true]]);
  p.state.enabled = false; await p.result("23T08:00:00"); assert.deepEqual(await waits("23T08:01:00"), []);
  assert.deepEqual(await waits("24T06:31:00"), []); assert.deepEqual(await waits("24T07:31:00"), [["missed", iso("24T05:30:00"), iso("24T06:31:00"), null]]);
  // The same for one that was out of sight, and for a service that starts anew.
  await p.result("24T08:00:00"); p.state.enabled = true; await waits("24T08:01:00"); await rm(file); for (const minute of ["28", "31", "34"]) await waits(`25T06:${minute}:00`);
  assert.deepEqual((await p.alerts()).filter(([, , state]) => state === "open").map(([, , , run]) => run), ["unseen"]);
  p.state.enabled = false; await p.result("25T07:00:00"); assert.deepEqual(await waits("25T07:01:00"), []); service = p.start(); await rm(file);
  for (const when of ["25T07:02:00", "25T07:40:00"]) assert.deepEqual(await waits(when), [], when);
});

test("a service that starts anew, or was away, knows since when: from the rows, and from the alerts that are open", async t => {
  const p = await place(t); let service = p.start(); const critical = { ...p.backup, critical: true };
  const waits = async (when: string) => { await service.look(when); return (await service.watch.troubles(p.project))?.map(({ what, dueAtUtc, foundAtUtc, toldAtUtc }) => [what, dueAtUtc, foundAtUtc, toldAtUtc !== null]); };
  await p.list([critical]); await p.result("20T05:31:00"); assert.deepEqual(await waits("20T06:00:00"), []);
  // Missed, run again by hand, and wrong again.
  await waits("21T06:31:00"); assert.deepEqual(await waits("21T07:31:00"), [["missed", iso("21T05:30:00"), iso("21T06:31:00"), true]]);
  const again = [["failed", iso("21T05:30:00"), iso("21T06:31:00"), true]]; await p.result("21T08:00:00", false); assert.deepEqual(await waits("21T08:01:00"), again);
  service = p.start(); assert.deepEqual(await waits("21T08:31:00"), again);
  // The same where no alert is configured any more; the one that was left open is of another day.
  p.state.enabled = false; await p.result("21T09:00:00"); assert.deepEqual(await waits("21T09:01:00"), []);
  assert.deepEqual(await waits("22T06:31:00"), []); await p.result("22T07:00:00", false); assert.deepEqual(await waits("22T07:01:00"), []);
  service = p.start(); assert.deepEqual(await waits("22T07:32:00"), [["failed", iso("22T05:30:00"), iso("22T06:31:00"), false]]);
  await p.result("22T08:00:00"); p.state.enabled = true; assert.deepEqual(await waits("22T08:01:00"), []);
  // Away for a day on which it went well, and then it did not: that is another matter, for one that slept and for one that starts anew.
  await waits("23T06:31:00"); assert.deepEqual((await waits("23T07:31:00"))!.length, 1); await p.result("24T05:31:00");
  assert.deepEqual(await waits("25T06:31:00"), []); service = p.start(); assert.deepEqual(await waits("25T07:30:00"), []);
  assert.deepEqual(await waits("25T07:31:00"), [["missed", iso("25T05:30:00"), iso("25T06:31:00"), false]], "the alert that is open is of the day before");
  await p.result("25T08:00:00"); assert.deepEqual(await waits("25T08:01:00"), []);
  // Out of sight, and the first that the new service sees is a list that makes no sense.
  await rm(join(p.dir, "status.json")); for (const minute of ["28", "31", "34"]) await waits(`26T06:${minute}:00`);
  const hid = [["unseen", null, iso("26T06:34:00"), true]]; assert.deepEqual(await waits("26T07:34:00"), hid);
  service = p.start(); await p.put("outside-schedules.json", "{ half", at("26T07:35:00")); assert.equal(await waits("26T07:35:30"), undefined);
  await p.list([critical], undefined, at("26T07:36:00")); assert.deepEqual(await waits("26T07:36:30"), hid);
});

test("wrong more often than the rows that are read, it still began with the first", async t => {
  const p = await place(t); let service = p.start(); p.state.enabled = false; const three = { ...p.backup, critical: true, when: { everyMinutes: 180 } };
  const run = async (hour: number, ok = false) => { const when = new Date(at("20T00:00:00") + hour * 3_600_000).toISOString().slice(8, 19); await p.result(when, ok); await service.look(when.replace(":00:00", ":01:00")); return (await service.watch.troubles(p.project))?.map(({ what, foundAtUtc }) => [what, foundAtUtc]); };
  await p.list([three]); assert.deepEqual(await run(0, true), []); for (let hour = 3; hour <= 27; hour += 3) await run(hour);
  service = p.start(); assert.deepEqual(await run(30), [["failed", iso("20T03:01:00")]]); assert.deepEqual(await run(33, true), []);
});

test("well in the morning and wrong when it was run again the same day: that is since then, not since the day before", async t => {
  const p = await place(t), service = p.start();
  const waits = async (when: string) => { await service.look(when); return (await service.watch.troubles(p.project))?.map(({ what, foundAtUtc, toldAtUtc }) => [what, foundAtUtc, toldAtUtc !== null]); };
  await p.list([{ ...p.backup, critical: true }]); await p.result("20T05:31:00"); assert.deepEqual(await waits("20T06:00:00"), []);
  await p.result("21T05:32:00", false); assert.deepEqual(await waits("21T05:33:00"), []); assert.deepEqual(await waits("21T06:33:00"), [["failed", iso("21T05:33:00"), true]]);
  await p.result("22T05:31:00"); assert.deepEqual(await waits("22T05:32:00"), []);
  await p.result("22T15:00:00", false); assert.deepEqual(await waits("22T15:01:00"), []); assert.deepEqual(await waits("22T16:01:00"), [["failed", iso("22T15:01:00"), true]]);
});

test("out of sight until its path is put right: that it can be read again is not that it ran", async t => {
  const p = await place(t), service = p.start(), critical = { ...p.backup, critical: true }, moved = { ...critical, read: { result: join(p.dir, "moved.json") } };
  const waits = async (when: string) => { await service.look(when); return (await service.watch.troubles(p.project))?.map(({ what, dueAtUtc, foundAtUtc, toldAtUtc }) => [what, dueAtUtc, foundAtUtc, toldAtUtc !== null]); };
  await p.list([critical]); await p.result("20T05:31:00"); assert.deepEqual(await waits("20T06:00:00"), []);
  await rm(join(p.dir, "status.json")); await p.put("moved.json", JSON.stringify({ ok: true, at: iso("20T05:31:00"), last_ok: iso("20T05:31:00") }), at("20T05:31:00"));
  for (const minute of ["28", "31"]) assert.deepEqual(await waits(`21T06:${minute}:00`), []); assert.deepEqual(await waits("21T06:34:00"), []);
  const hid = [["unseen", null, iso("21T06:34:00"), true]]; assert.deepEqual(await waits("21T07:34:00"), hid);
  await p.list([moved], undefined, at("21T08:01:00")); assert.deepEqual(await waits("21T08:02:00"), hid); assert.deepEqual(await waits("21T23:00:00"), hid);
  await p.put("moved.json", JSON.stringify({ ok: true, at: iso("22T05:31:00"), last_ok: iso("22T05:31:00") }), at("22T05:31:00")); assert.deepEqual(await waits("22T05:32:00"), []);
});

test("a list that nobody can read in full does not say that there is nothing", async t => {
  const p = await place(t); let service = p.start(); const critical = { ...p.backup, critical: true }, well = { ...p.backup, id: "other", critical: true, read: { result: join(p.dir, "other.json") } };
  const waits = async (when: string) => { await service.look(when); return (await service.watch.troubles(p.project))?.map(({ id, foundAtUtc }) => [id, foundAtUtc]); }, missed = [["backup", iso("21T06:31:00")]];
  const good = (when: string) => p.put("other.json", JSON.stringify({ ok: true, at: iso(when), last_ok: iso(when) }), at(when));
  await p.list([critical, well]); await p.result("20T05:31:00"); await good("20T05:31:00"); assert.deepEqual(await waits("20T06:00:00"), []); await good("21T05:31:00"); assert.deepEqual(await waits("21T06:31:00"), []); assert.deepEqual(await waits("21T07:31:00"), missed);
  await p.put("outside-schedules.json", "{ half", at("21T07:32:00")); assert.deepEqual(await waits("21T07:33:00"), missed);
  await p.list([{ ...critical, lateMinutes: "60" }, well], undefined, at("21T07:34:00")); assert.deepEqual(await waits("21T07:35:00"), missed);
  await rm(p.file); assert.deepEqual(await waits("21T07:36:00"), missed);
  await p.list([critical, well], undefined, at("21T07:37:00")); await p.result("21T07:37:30"); assert.deepEqual(await waits("21T07:38:00"), []);
  // Nothing was wrong when it was last known. Now nobody looks after it.
  await p.list([{ ...critical, lateMinutes: "60" }, well], undefined, at("21T07:39:00")); assert.equal(await waits("21T07:40:00"), undefined);
  service = p.start(); assert.equal(await waits("21T07:41:00"), undefined); await rm(p.file); assert.equal(await waits("21T07:42:00"), undefined);
  for (const minute of ["44", "46"]) assert.equal(await waits(`21T07:${minute}:00`), undefined); assert.deepEqual(await waits("21T07:48:00"), [], "it is gone for good");
  await p.list([critical, well], undefined, at("21T07:49:00")); await waits("21T07:50:00"); await good("22T05:31:00"); await waits("22T06:31:00"); assert.deepEqual(await waits("22T07:31:00"), [["backup", iso("22T06:31:00")]]);
  await p.list([well], undefined, at("22T07:32:00")); assert.deepEqual(await waits("22T07:33:00"), [], "off the list");
  // Put there again it begins anew: what was wrong before is not of this.
  await p.list([critical, well], undefined, at("22T07:34:00")); assert.deepEqual(await waits("22T07:35:00"), []); await good("23T05:31:00");
  assert.deepEqual(await waits("23T06:31:00"), []); assert.deepEqual(await waits("23T07:31:00"), [["backup", iso("23T06:31:00")]]);
});
