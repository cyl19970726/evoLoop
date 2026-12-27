// What runs on a timer of the computer, read from what it leaves behind (docs/architecture/outside-schedules.md): made-up files, a made-up clock, a made-up launchctl.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { OutsideRoutine } from "@evoloop/contracts/routine-health";
import { besideConfiguration, OutsideSchedules } from "../src/outside-schedules/service.js";

const project = "11111111-1111-4111-8111-111111111111", other = "22222222-2222-4222-8222-222222222222";
const zone = "Asia/Shanghai";
/** An instant written as a Beijing wall clock. */
const at = (text: string) => Date.parse(`${text}+08:00`);
const utc = (text: string) => new Date(at(text)).toISOString();
const printed = (state: string, exit = "0", more = "") => `gui/501/com.example.job = {\n\tactive count = 0\n\tstate = ${state}\n\n\tenvironment = {\n${more}\t}\n\n\truns = 4\n\tlast exit code = ${exit}\n\n\tspawn type = daemon\n\tevent triggers = {\n\t\tstate = active\n\t}\n}\n`;

async function place(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "outside-schedules-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "outside-schedules.json"), logged: string[] = [];
  let now = at("2026-12-27T12:00:00"), launchctl: (label: string) => Promise<string> = async () => { throw new Error("nobody asked for it"); };
  const outside = new OutsideSchedules({ file, now: () => now, log: line => { logged.push(line); }, launchctl: label => launchctl(label), keepMs: 0 });
  const put = async (name: string, text: string, moved = now) => { const path = join(dir, name); await writeFile(path, text); await utimes(path, new Date(moved), new Date(moved)); return path; };
  /** Writes the list as if it had been there for a month, or since `changed`. */
  const list = (schedules: unknown[], bells?: unknown, changed = at("2026-11-27T00:00:00")) => put("outside-schedules.json", JSON.stringify({ schedules, ...(bells ? { bells } : {}) }), changed);
  const read = (who = project) => outside.read(who);
  const one = async (who?: string): Promise<OutsideRoutine> => { const { items } = await read(who); assert.equal(items.length, 1, JSON.stringify(items)); return items[0]!; };
  return { dir, file, logged, outside, put, list, read, one, clock: (text: string) => { now = at(text); }, tell: (answer: (label: string) => Promise<string>) => { launchctl = answer; } };
}
const backup = (path: string, more: Record<string, unknown> = {}) => ({ id: "backup", title: "每天备份", keeper: "值守", project, when: { daily: "05:30", timeZone: zone }, lateMinutes: 60, read: { result: path }, ...more });
const result = (when: string, ok = true, lastOk = when) => JSON.stringify({ ok, at: `${when}+08:00`, last_ok: `${lastOk}+08:00`, error: ok ? null : "/home/somebody/hidden: cannot open" });
const states = (item: OutsideRoutine) => item.slots.map(slot => [slot.expectedAtUtc, slot.state]);

test("without a list there is nothing outside; one that makes no sense is said to make none, and is no empty list", async t => {
  const at = await place(t);
  assert.deepEqual(await at.read(), { list: "none", wrong: 0, notListed: [], items: [] });
  assert.deepEqual(await new OutsideSchedules({ file: null }).read(project), { list: "none", wrong: 0, notListed: [], items: [] });
  for (const text of ["{ not json", "[]", "{}", '{"schedules":{}}', '{"schedules":[],"schedule":[]}']) {
    await at.put("outside-schedules.json", text);
    assert.deepEqual(await at.read(), { list: "unreadable", wrong: 0, notListed: [], items: [] }, text);
  }
  await at.list([]);
  assert.deepEqual(await at.read(), { list: "read", wrong: 0, notListed: [], items: [] });
  await rm(at.file); await mkdir(at.file);
  assert.equal((await at.read()).list, "unreadable");
  await rm(at.file, { recursive: true }); await symlink(at.file, at.file);
  assert.equal((await at.read()).list, "unreadable", "it is there, and leads nowhere");
  assert.equal(besideConfiguration("/etc/somewhere/integrations.json"), "/etc/somewhere/outside-schedules.json");
  assert.equal(besideConfiguration(undefined), null);
});

test("a mistake stops only the entry it is in, is counted, and is logged once by place and rule, never by value", async t => {
  const at = await place(t), good = backup(await at.put("good.json", result("2026-12-27T05:30:07")));
  const wrong = [
    { ...good, id: "no-project", project: undefined }, { ...good, id: "extra", secretword: "hunter-two" }, { ...good, id: "relative", read: { result: "hunter-two/status.json" } },
    { ...good, id: "zone", when: { daily: "05:30", timeZone: "Hunter/Two" } }, { ...good, id: "clock", when: { daily: "25:30", timeZone: zone } },
    { ...good, id: "nothing-says-when", read: { launchd: "com.example.job" } }, { ...good, id: "two-ways", read: { result: "/a", touched: "/b" } },
    { ...good, id: "always-by-file", when: "always", read: { touched: "/a" } }, { ...good, id: "no-bell", read: { bell: "hunter-two", key: "patrol:09" } },
    { ...good, id: "label", read: { result: "/a", launchd: "com.example/../hunter-two" } },
    { ...good, id: "a-path-for-a-name", read: { result: "/a", "/home/hunter-two": 1 } }, { ...good, id: "and-here", "/home/hunter-two": 1 },
    { ...good, id: "twice" }, { ...good, id: "twice" },
  ];
  await at.list([good, ...wrong]);
  const said = await at.read(); await at.read();
  assert.deepEqual([said.list, said.wrong, said.items.map(item => item.id)], ["read", wrong.length, ["backup"]]);
  assert.equal(at.logged.length, 1, at.logged.join("\n"));
  assert.match(at.logged[0]!, /schedules\.1/);
  assert.doesNotMatch(at.logged[0]!, /hunter-two/i);
});

test("it is read for the project it is written for; one of the whole computer by every project", async t => {
  const at = await place(t), path = await at.put("status.json", result("2026-12-27T05:30:07"));
  await at.list([backup(path), backup(path, { id: "disk", everywhere: true })]);
  assert.deepEqual((await at.read()).items.map(item => item.id), ["backup", "disk"]);
  assert.deepEqual((await at.read(other)).items.map(item => item.id), ["disk"]);
  assert.deepEqual((await at.read(project.toUpperCase())).items.length, 2);
});

test("a daily one that writes its result: on time, late, went wrong, did not run, waiting, and nothing before the last one is made up", async t => {
  const at = await place(t), write = (text: string) => at.put("status.json", text);
  await at.list([backup(await write(result("2026-12-27T05:30:07")))]);
  const fine = await at.one();
  assert.deepEqual(fine, { id: "backup", title: "每天备份", keeper: "值守", when: { kind: "daily", localTime: "05:30", timezone: zone }, lateMinutes: 60, state: "ran", why: null,
    atUtc: utc("2026-12-27T05:30:07"), lastGoodAtUtc: utc("2026-12-27T05:30:07"), missedSinceUtc: null, program: null, nextAtUtc: utc("2026-12-28T05:30:00"),
    slots: [{ expectedAtUtc: utc("2026-12-27T05:30:00"), state: "ran", atUtc: utc("2026-12-27T05:30:07") }] });

  // The next day: not due yet, due and not late, late.
  at.clock("2026-12-28T05:29:00"); assert.deepEqual(states(await at.one()), [[utc("2026-12-27T05:30:00"), "ran"]]);
  at.clock("2026-12-28T06:29:00");
  assert.deepEqual([(await at.one()).state, states(await at.one())], ["ran", [[utc("2026-12-27T05:30:00"), "ran"], [utc("2026-12-28T05:30:00"), "waiting"]]]);
  at.clock("2026-12-29T06:30:00");
  const missed = await at.one();
  assert.deepEqual([missed.state, missed.missedSinceUtc, missed.lastGoodAtUtc], ["missed", utc("2026-12-28T05:30:00"), utc("2026-12-27T05:30:07")]);
  assert.deepEqual(states(missed).map(slot => slot[1]), ["ran", "missed", "missed"]);
  // Three hours late it ran after all.
  await write(result("2026-12-29T08:31:00")); at.clock("2026-12-29T09:00:00");
  assert.deepEqual([(await at.one()).state, (await at.one()).atUtc, (await at.one()).missedSinceUtc], ["ran", utc("2026-12-29T08:31:00"), null]);
  // It went wrong: what it wrote of the error is not given.
  await write(result("2026-12-30T05:30:09", false, "2026-12-29T08:31:00")); at.clock("2026-12-30T05:31:00");
  const failed = await at.one();
  assert.deepEqual([failed.state, failed.atUtc, failed.lastGoodAtUtc], ["failed", utc("2026-12-30T05:30:09"), utc("2026-12-29T08:31:00")]);
  assert.doesNotMatch(JSON.stringify(await at.read()), /somebody|cannot open|status\.json/);
  // Silent for a month: the last seven days, not thirty.
  at.clock("2027-01-30T12:00:00"); assert.deepEqual([(await at.one()).slots.length, (await at.one()).state], [7, "missed"]);
});

test("what cannot be read, or cannot be so, is not known, and never went well", async t => {
  const at = await place(t), path = join(at.dir, "status.json");
  await at.list([backup(path)]);
  const unknown = async (what: string) => { const item = await at.one(); assert.deepEqual([item.state, item.why, item.slots, item.atUtc], ["unknown", "unreadable", [], null], what); };
  await unknown("no file");
  for (const text of ["", '{"ok":true,"at":"2026-12-27T05:3', "[]", "null", '{"ok":"yes","at":"2026-12-27T05:30:07+08:00"}', '{"ok":true}', '{"ok":true,"at":"2026-12-26T05:30:07"}',
    '{"ok":true,"at":"yesterday+08:00"}', result("2026-12-27T13:00:00"), `${" ".repeat(70_000)}${result("2026-12-27T05:30:07")}`]) { await at.put("status.json", text); await unknown(text.slice(0, 80)); }
  await rm(path); await mkdir(path); await unknown("a directory");
});

test("one that only moves a file says that it moved, not that it went well; three and a half hours of silence are a miss, also after the computer slept", async t => {
  const at = await place(t), log = await at.put("reclaim.log", "deleted /home/somebody/things\n", Date.parse("2026-12-27T01:10:00Z"));
  await at.list([{ id: "disk", title: "清磁盘", keeper: "统筹", project, when: { everyMinutes: 180 }, lateMinutes: 30, read: { touched: log, launchd: "com.example.job" } }]);
  at.tell(async () => printed("not running"));
  at.clock("2026-12-27T09:20:00");
  const seen = await at.one();
  assert.deepEqual([seen.state, seen.atUtc, seen.nextAtUtc, seen.program, seen.slots, seen.when], ["seen", utc("2026-12-27T09:10:00"), utc("2026-12-27T12:10:00"), { running: false, lastExit: "good" }, [], { kind: "interval", everyMinutes: 180 }]);
  at.clock("2026-12-27T12:40:00"); assert.deepEqual([(await at.one()).state, (await at.one()).nextAtUtc], ["seen", null]);
  at.clock("2026-12-27T12:40:01"); assert.deepEqual([(await at.one()).state, (await at.one()).missedSinceUtc], ["missed", utc("2026-12-27T12:10:00")]);
  at.tell(async () => printed("running")); assert.equal((await at.one()).state, "running");
  // Three hours asleep, awake again and run: nothing is held against it.
  at.tell(async () => printed("not running")); await utimes(log, new Date(), new Date(Date.parse("2026-12-27T07:41:00Z"))); at.clock("2026-12-27T15:42:00");
  assert.deepEqual([(await at.one()).state, (await at.one()).missedSinceUtc], ["seen", null]);
  at.tell(async () => printed("not running", "78: EX_CONFIG")); assert.deepEqual([(await at.one()).state, (await at.one()).program], ["failed", { running: false, lastExit: "bad" }]);
  // The timers do not answer: what moved is still seen.
  at.tell(async () => { throw new Error("no"); }); assert.deepEqual([(await at.one()).state, (await at.one()).program], ["seen", null]);
  await rm(log); assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "unreadable"]);
});

test("a program that stopped badly and left no new result went wrong; it was not forgotten", async t => {
  const at = await place(t), path = await at.put("status.json", result("2026-12-26T05:30:07"));
  await at.list([backup(path, { read: { result: path, launchd: "com.example.job" } })]);
  at.tell(async () => printed("not running", "1")); assert.deepEqual([(await at.one()).state, states(await at.one()).at(-1)], ["failed", [utc("2026-12-27T05:30:00"), "failed"]]);
  at.tell(async () => printed("not running")); assert.equal((await at.one()).state, "missed");
  at.tell(async () => printed("running")); assert.deepEqual([(await at.one()).state, states(await at.one()).at(-1)], ["running", [utc("2026-12-27T05:30:00"), "running"]]);
});

test("one that is always there: running is all that can be said, and it is missed only when it was gone for five minutes", async t => {
  const at = await place(t);
  await at.list([{ id: "door", title: "一个群的门铃", keeper: "值守", project, when: "always", lateMinutes: 5, read: { launchd: "com.example.door" } }]);
  const asked: string[] = [];
  at.tell(async label => { asked.push(label); return printed("running", "(never exited)"); });
  const item = await at.one();
  assert.deepEqual([item.state, item.atUtc, item.nextAtUtc, item.program, item.when], ["running", null, null, { running: true, lastExit: null }, { kind: "always" }]);
  assert.deepEqual(asked, ["com.example.door"]);
  at.tell(async () => printed("not running", "1"));
  at.clock("2026-12-27T13:00:00"); assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "gone"]);
  at.clock("2026-12-27T13:04:00"); assert.equal((await at.one()).state, "unknown");
  at.clock("2026-12-27T13:05:00"); assert.deepEqual([(await at.one()).state, (await at.one()).missedSinceUtc], ["missed", utc("2026-12-27T13:00:00")]);
  at.tell(async () => printed("running")); assert.equal((await at.one()).state, "running");
  // Gone again, and nobody looked for two hours: it is not said to have been gone all that time.
  at.tell(async () => printed("not running")); assert.equal((await at.one()).state, "unknown");
  at.clock("2026-12-27T15:05:00"); assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "gone"]);
  at.clock("2026-12-27T15:10:30"); assert.deepEqual([(await at.one()).state, (await at.one()).missedSinceUtc], ["missed", utc("2026-12-27T15:05:00")], "looked at every five minutes or so is all the time");
  at.tell(async () => "something Apple has written another way"); assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "unreadable"]);
});

test("what launchctl prints beside its two fields stays in the function that reads it", async t => {
  const at = await place(t), secret = "made-up-secret-7f3a", log = await at.put("x.log", "");
  await at.list([{ id: "disk", title: "清磁盘", keeper: "统筹", project, when: { everyMinutes: 180 }, lateMinutes: 30, read: { touched: log, launchd: "com.example.job" } },
    { id: "door", title: "门铃", keeper: "值守", project, when: "always", lateMinutes: 5, read: { launchd: "com.example.door" } }]);
  const written: string[] = [];
  for (const name of ["log", "info", "warn", "error"] as const) t.mock.method(console, name, (...words: unknown[]) => { written.push(words.map(String).join(" ")); });
  const answers: string[] = [];
  at.tell(async () => printed("running", "0", `\t\tAPI_TOKEN => ${secret}\n`)); answers.push(JSON.stringify(await at.read()));
  at.tell(async () => { throw Object.assign(new Error(`Command failed: launchctl print ${secret}`), { stdout: secret, stderr: secret }); }); answers.push(JSON.stringify(await at.read()));
  // The same words further in are about something else.
  at.tell(async () => printed("not running").replace("\tstate", "\tsockets = {\n\t\tstate = running\n\t\tlast exit code = 9\n\t}\n\tstate"));
  assert.deepEqual((await at.read()).items[0]!.program, { running: false, lastExit: "good" });
  assert.match(answers[0]!, /"running":true/); assert.match(answers[1]!, /"program":null/);
  assert.doesNotMatch([...answers, ...at.logged, ...written].join("\n"), new RegExp(`${secret}|API_TOKEN`));
});

const wake = (day: string, key: string, time: string) => JSON.stringify({ at: new Date(Date.parse(`${day}T${time}+08:00`)).toISOString(), event: "sent", key: `wake:${day}:${key}`, input: "x", detail: null });
const patrol = (hour: string, more: Record<string, unknown> = {}) => ({ id: `patrol-${hour}`, title: `${hour} 点巡检`, keeper: "值守", project, when: { daily: `${hour}:00`, timeZone: zone }, lateMinutes: 60, read: { bell: "notice", key: `patrol:${hour}` }, ...more });
const bell = async (at: Awaited<ReturnType<typeof place>>, called: string[], log: string[], fails: Record<string, number> = {}, today = "2026-12-27") => ({ notice: { timeZone: zone,
  state: await at.put("state.json", JSON.stringify({ decisions: ["d"], digests: { [today]: called }, wakeFails: { [today]: fails } })), log: await at.put("bell.log", `${log.join("\n")}\n`) } });

test("the times a bell calls: called, given up, forgotten by it, still to come; older days from its log and no further back than it goes", async t => {
  const at = await place(t);
  const bells = await bell(at, ["patrol:00", "patrol:09"], [wake("2026-12-25", "patrol:09", "09:00:20"), "{ half a li", wake("2026-12-26", "patrol:00", "00:00:20"),
    JSON.stringify({ at: "2026-12-26T01:02:00Z", event: "wake_given_up", key: "patrol:09", day: "2026-12-26" }), wake("2026-12-27", "patrol:00", "00:00:24"), wake("2026-12-27", "patrol:09", "09:00:24")]);
  await at.list([patrol("00"), patrol("09"), patrol("15")], bells);
  at.clock("2026-12-27T15:59:00");
  const by = async () => Object.fromEntries((await at.read()).items.map(item => [item.id, item]));
  let items = await by();
  assert.deepEqual([items["patrol-00"]!.state, items["patrol-00"]!.atUtc, states(items["patrol-00"]!)], ["ran", utc("2026-12-27T00:00:24"), [[utc("2026-12-26T00:00:00"), "ran"], [utc("2026-12-27T00:00:00"), "ran"]]]);
  assert.deepEqual(states(items["patrol-09"]!).map(slot => slot[1]), ["ran", "failed", "ran"]);
  assert.deepEqual([states(items["patrol-15"]!).map(slot => slot[1]), items["patrol-15"]!.state], [["missed", "missed", "waiting"], "missed"]);
  at.clock("2026-12-27T16:00:01"); items = await by();
  assert.deepEqual([items["patrol-15"]!.state, items["patrol-15"]!.missedSinceUtc, items["patrol-15"]!.nextAtUtc], ["missed", utc("2026-12-25T15:00:00"), utc("2026-12-28T15:00:00")]);
  // Two tries that did not arrive are no reason to call it off, and none to call it done.
  await bell(at, ["patrol:00", "patrol:09"], [wake("2026-12-26", "patrol:15", "15:00:20")], { "patrol:15": 2 }); assert.equal((await by())["patrol-15"]!.state, "missed");
  // Three tries that did not arrive.
  await bell(at, ["patrol:00", "patrol:09"], [wake("2026-12-26", "patrol:15", "15:00:20")], { "patrol:15": 3 }); items = await by();
  assert.deepEqual([items["patrol-15"]!.state, states(items["patrol-15"]!).map(slot => slot[1])], ["failed", ["ran", "failed"]]);
  // Today is in both; without the state the log still says who was called, and who was not cannot be told.
  await rm(join(at.dir, "state.json")); await at.put("bell.log", `${wake("2026-12-27", "patrol:09", "09:00:24")}\n`); items = await by();
  assert.deepEqual([items["patrol-09"]!.state, items["patrol-15"]!.state, items["patrol-15"]!.why], ["ran", "unknown", "unreadable"]);
  await rm(join(at.dir, "bell.log")); items = await by();
  assert.deepEqual([items["patrol-09"]!.state, items["patrol-09"]!.why], ["unknown", "unreadable"]);
});

test("a time that was moved and not on the list: the list is said to be behind once, and nobody is said to have missed", async t => {
  const at = await place(t), days = ["2026-12-25", "2026-12-26"], log = days.flatMap(day => [wake(day, "todo:1000", "10:00:20"), wake(day, "patrol:09", "09:00:20")]);
  const todo = { ...patrol("10"), id: "todo-1000", read: { bell: "notice", key: "todo:1000" } };
  await at.list([todo, patrol("09")], await bell(at, ["patrol:09", "todo:1030"], [...log, wake("2026-12-27", "patrol:09", "09:00:20"), wake("2026-12-27", "todo:1030", "10:30:20")]));
  const said = await at.read();
  assert.deepEqual(said.notListed, ["todo:1030"]);
  assert.deepEqual(said.items.map(item => [item.id, item.state, item.why]), [["todo-1000", "unknown", "list_behind"], ["patrol-09", "ran", null]]);
  assert.equal(said.items.flatMap(item => item.slots).filter(slot => slot.state === "missed").length, 0);
  assert.deepEqual((await at.read(other)).notListed, [], "who sees none of its times is not told");
  // The list caught up after that call: nothing to say, and the new time is not held against the days before it.
  await at.list([{ ...todo, when: { daily: "10:30", timeZone: zone }, read: { bell: "notice", key: "todo:1030" } }, patrol("09")], { notice: { timeZone: zone, state: join(at.dir, "state.json"), log: join(at.dir, "bell.log") } }, Date.parse("2026-12-27T03:00:00Z"));
  const later = await at.read();
  assert.deepEqual([later.notListed, later.items[0]!.state, states(later.items[0]!)], [[], "ran", [[utc("2026-12-27T10:30:00"), "ran"]]]);
});

test("a list that has just changed holds nothing against the round before it", async t => {
  const at = await place(t), path = await at.put("status.json", result("2026-12-26T05:30:07")), changed = Date.parse("2026-12-27T03:00:00Z");
  await at.list([backup(path, { when: { daily: "08:00", timeZone: zone } })], undefined, changed);
  assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "list_changed"]);
  at.clock("2026-12-28T09:00:00"); assert.equal((await at.one()).state, "missed");
  const log = await at.put("bell.touch", "", Date.parse("2026-12-27T00:00:00Z"));
  await at.list([{ id: "bell", title: "通知铃", keeper: "值守", project, when: { everyMinutes: 1 }, lateMinutes: 4, read: { touched: log } }], undefined, changed);
  at.clock("2026-12-27T11:04:00"); assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "list_changed"]);
  at.clock("2026-12-27T11:06:00"); assert.equal((await at.one()).state, "missed");
});

test("its own time zone decides when it is due: on the day the clocks go forward the moment after the gap, on the day they go back the first of the two", async t => {
  const at = await place(t), path = await at.put("status.json", result("2027-03-13T18:31:00"));
  // 13:30 in Los Angeles is 05:30 in Beijing in winter and 04:30 in summer.
  await at.list([backup(path, { when: { daily: "13:30", timeZone: "America/Los_Angeles" } }), backup(path, { id: "gap", when: { daily: "02:30", timeZone: "America/Los_Angeles" } })], undefined, Date.parse("2026-12-01T00:00:00Z"));
  at.clock("2027-03-14T06:00:00"); assert.equal((await at.read()).items[0]!.nextAtUtc, "2027-03-14T20:30:00.000Z");
  at.clock("2027-03-14T12:00:00"); assert.equal((await at.read()).items[1]!.nextAtUtc, "2027-03-14T10:00:00.000Z");
  await at.list([backup(path, { when: { daily: "01:30", timeZone: "America/Los_Angeles" } })]);
  at.clock("2027-11-07T12:00:00"); assert.equal((await at.one()).nextAtUtc, "2027-11-07T08:30:00.000Z");
});

test("midnight belongs to the day that begins", async t => {
  const at = await place(t);
  await at.list([patrol("00")], await bell(at, ["patrol:00"], [wake("2026-12-26", "patrol:00", "00:00:20"), wake("2026-12-27", "patrol:00", "00:00:20")]));
  at.clock("2026-12-28T00:00:10"); assert.deepEqual(states(await at.one()).map(slot => slot[1]), ["ran", "ran", "waiting"]);
  at.clock("2026-12-27T23:59:50"); assert.deepEqual([states(await at.one()).length, (await at.one()).nextAtUtc], [2, utc("2026-12-28T00:00:00")]);
});

test("a long log is read from its end, and the days it no longer shows are left out", async t => {
  const at = await place(t), filler = `${JSON.stringify({ at: "2026-12-26T12:00:00Z", event: "noise", text: "x".repeat(1000) })}\n`.repeat(4300);
  const bells = await bell(at, ["patrol:09"], []);
  await at.put("bell.log", `${wake("2026-12-25", "patrol:09", "09:00:20")}\n${filler}${wake("2026-12-27", "patrol:09", "09:00:20")}\n`);
  await at.list([patrol("09")], bells);
  assert.deepEqual(states(await at.one()), [[utc("2026-12-27T09:00:00"), "ran"]]);
});

test("many who look at once make one reading, and the next one waits for the time it is kept", async t => {
  const dir = await place(t); let asked = 0, now = 1_000_000_000_000;
  await dir.list([{ id: "door", title: "门铃", keeper: "值守", project, when: "always", lateMinutes: 5, read: { launchd: "com.example.door" } }]);
  const outside = new OutsideSchedules({ file: dir.file, now: () => now, launchctl: async () => { asked++; return printed("running"); } });
  await Promise.all(Array.from({ length: 5 }, () => outside.read(project))); await outside.read(other);
  assert.equal(asked, 1); now += 14_000; await outside.read(project); assert.equal(asked, 1); now += 2_000; await outside.read(project); assert.equal(asked, 2);
});

test("a pipe, or a timer that never answers, holds nobody up: what is not read in time is not known, and the rest is given", async t => {
  const at = await place(t), pipe = join(at.dir, "pipe"), log = await at.put("x.log", "", Date.parse("2026-12-27T03:59:00Z"));
  execFileSync("mkfifo", [pipe]);
  const disk = (id: string, touched: string, launchd?: string) => ({ id, title: id, keeper: "统筹", project, when: { everyMinutes: 180 }, lateMinutes: 30, read: { touched, launchd } });
  await at.list([disk("pipe", pipe), { ...disk("result", pipe), read: { result: pipe } }, ...["a", "b", "c", "d", "e"].map(id => disk(id, log, `com.example.${id}`)), disk("fine", log)]);
  let asked = 0;
  const outside = new OutsideSchedules({ file: at.file, now: () => Date.parse("2026-12-27T04:00:00Z"), launchctl: () => { asked++; return new Promise(() => undefined); }, keepMs: 0, mostMs: 200 });
  for (let look = 0; look < 6; look++) {
    const began = Date.now(), { list, items } = await outside.read(project);
    assert.ok(Date.now() - began < 2000);
    assert.deepEqual([list, items.map(item => [item.id, item.state, item.why])], ["read", [["pipe", "unknown", "unreadable"], ["result", "unknown", "unreadable"],
      ...["a", "b", "c", "d", "e", "fine"].map(id => [id, "seen", null])]]);
  }
  assert.equal(asked, 5, "one that does not come back is not asked again");
  assert.equal(await readFile(log, "utf8"), "", "files are still read");
  await rm(at.file); execFileSync("mkfifo", [at.file]);
  assert.equal((await outside.read(project)).list, "unreadable");
});

test("one the bell kept quiet about was not called, today or tomorrow; one it is only done with is not said to have been", async t => {
  const at = await place(t), muted = JSON.stringify({ at: "2026-12-27T01:00:20Z", event: "muted", key: "wake:2026-12-27:patrol:09" }), before = wake("2026-12-26", "patrol:09", "09:00:20");
  await at.list([patrol("09")], await bell(at, ["patrol:09"], [before, muted]));
  const told = async () => { const item = await at.one(); return [item.state, item.why, states(item).map(slot => slot[1]), item.lastGoodAtUtc]; };
  const quiet = ["unknown", "muted", ["ran", "unknown"], utc("2026-12-26T09:00:20")];
  assert.deepEqual(await told(), quiet);
  await bell(at, [], [before, muted], {}, "2026-12-28"); at.clock("2026-12-28T08:00:00"); assert.deepEqual(await told(), quiet);
  at.clock("2026-12-27T12:00:00"); await bell(at, ["patrol:09"], [before]);
  assert.deepEqual(await told(), ["unknown", "not_said", ["ran", "unknown"], utc("2026-12-26T09:00:20")]);
  await bell(at, ["patrol:09"], [before, wake("2026-12-27", "patrol:09", "09:00:20"), muted]); assert.equal((await told())[0], "ran");
  // Its log begins this morning and the next time is still to come.
  await bell(at, [], [wake("2026-12-27", "patrol:00", "00:00:20")]); at.clock("2026-12-27T08:00:00"); assert.deepEqual(await told(), ["unknown", "nothing_yet", [], null]);
});

test("a time moved by hours: until it is called at its new time that looks like a miss; from then on the list is behind, also the next morning", async t => {
  const at = await place(t), log = [wake("2026-12-25", "patrol:09", "09:00:20"), wake("2026-12-26", "patrol:16", "16:00:20")];
  await at.list([patrol("09")], await bell(at, [], log));
  at.clock("2026-12-27T11:00:00");
  const next = await at.read();
  assert.deepEqual([next.notListed, next.items[0]!.state, next.items[0]!.why, states(next.items[0]!).map(slot => slot[1])], [["patrol:16"], "unknown", "list_behind", ["ran", "unknown", "unknown"]]);
  // It is called no more: two days later a miss is a miss again.
  await bell(at, [], [...log, wake("2026-12-27", "other:16", "16:00:20")], {}, "2026-12-28"); at.clock("2026-12-28T11:00:00");
  assert.deepEqual([(await at.one()).state, (await at.one()).missedSinceUtc], ["missed", utc("2026-12-28T09:00:00")]);
  assert.deepEqual((await at.read(other)).notListed, []);
  await at.list([{ ...patrol("09"), everywhere: true }], await bell(at, [], log)); at.clock("2026-12-27T11:00:00");
  assert.deepEqual([(await at.read()).notListed, (await at.read(other)).items.length, (await at.read(other)).notListed], [["patrol:16"], 1, []]);
});

test("killed is a bad end; one that never ended has none", async t => {
  const at = await place(t), path = await at.put("status.json", result("2026-12-27T05:30:07"));
  await at.list([backup(path, { read: { result: path, launchd: "com.example.job" } })]);
  const exit = async (line: string) => { at.tell(async () => printed("not running").replace("\tlast exit code = 0", line)); return (await at.one()).program?.lastExit; };
  assert.deepEqual([await exit("\tlast terminating signal = Killed: 9"), await exit("\tlast exit code = (abandoned)"), await exit("\tlast exit code = 1"), await exit("\tlast exit code = 78: EX_CONFIG"),
    await exit("\tlast exit code = 0"), await exit("\tlast exit code = (never exited)"), await exit("\tother = 1")], ["bad", "bad", "bad", "bad", "good", null, null]);
});

test("a bad end belongs to the run that left it, not to one that never was", async t => {
  const at = await place(t), status = await at.put("status.json", result("2026-12-26T05:30:07", false, "2026-12-25T05:30:07")), day = (n: number) => utc(`2026-12-${n}T05:30:00`);
  await at.list([backup(status, { read: { result: status, launchd: "com.example.job" } })]);
  at.tell(async () => printed("not running", "1"));
  assert.deepEqual([states(await at.one()), (await at.one()).missedSinceUtc], [[[day(26), "failed"], [day(27), "missed"]], day(27)]);
  // Put right by hand, and silent for three days: it broke down before it wrote anything or did not run, and since when is said.
  await at.put("status.json", result("2026-12-26T09:00:00")); at.clock("2026-12-29T12:00:00");
  assert.deepEqual([(await at.one()).state, states(await at.one()).map(slot => slot[1]), (await at.one()).missedSinceUtc], ["failed", ["ran", "missed", "missed", "failed"], day(27)]);
  // One whose file moves with every run: the bad end is of the run that was seen.
  const log = await at.put("x.log", "", Date.parse("2026-12-26T21:30:20Z")); at.clock("2026-12-27T12:00:00");
  await at.list([backup(log, { read: { touched: log, launchd: "com.example.job" } })]);
  assert.deepEqual(states(await at.one()), [[day(27), "failed"]]);
  at.clock("2026-12-28T12:00:00"); assert.deepEqual([(await at.one()).state, (await at.one()).missedSinceUtc], ["missed", day(28)]);
  await at.list([{ id: "disk", title: "清磁盘", keeper: "统筹", project, when: { everyMinutes: 180 }, lateMinutes: 30, read: { touched: log, launchd: "com.example.job" } }]);
  assert.equal((await at.one()).state, "missed");
  // Yesterday it ended badly; today's run is still going, and what will come of it nobody knows.
  await utimes(log, new Date(), new Date(Date.parse("2026-12-27T21:35:00Z"))); await at.list([backup(log, { read: { touched: log, launchd: "com.example.job" } })]);
  at.tell(async () => printed("running", "1")); at.clock("2026-12-28T05:40:00");
  assert.deepEqual([(await at.one()).state, states(await at.one())], ["running", [[day(28), "running"]]]);
});

test("timers that do not answer say nothing: what may still run is not missed; that they do not know it is an answer", async t => {
  const at = await place(t), status = await at.put("status.json", result("2026-12-26T05:33:00")), log = await at.put("x.log", "", Date.parse("2026-12-27T01:00:00Z"));
  await at.list([backup(status, { read: { result: status, launchd: "com.example.job" } }), { id: "disk", title: "清磁盘", keeper: "统筹", project, when: { everyMinutes: 60 }, lateMinutes: 30, read: { touched: log, launchd: "com.example.disk" } }]);
  const now = () => Date.parse("2026-12-27T04:00:00Z"), told = async (launchctl: () => Promise<string>) => (await new OutsideSchedules({ file: at.file, now, launchctl, keepMs: 0, mostMs: 100 }).read(project)).items.map(item => [item.state, item.why, item.slots.at(-1)?.state]);
  assert.deepEqual(await told(() => new Promise(() => undefined)), [["unknown", "unreadable", "unknown"], ["unknown", "unreadable", undefined]]);
  assert.deepEqual(await told(async () => { throw new Error("no such program"); }), [["missed", null, "missed"], ["missed", null, undefined]]);
  assert.deepEqual(await told(async () => printed("running")), [["running", null, "running"], ["running", null, undefined]]);
});

test("a time put on the list this morning is not said to have gone wrong with the bad end of the run before", async t => {
  const at = await place(t), status = await at.put("status.json", result("2026-12-27T05:33:00"));
  await at.list([backup(status, { when: { daily: "08:00", timeZone: zone }, read: { result: status, launchd: "com.example.job" } })], undefined, Date.parse("2026-12-27T03:00:00Z"));
  at.tell(async () => printed("not running", "1"));
  assert.deepEqual([(await at.one()).state, (await at.one()).why], ["unknown", "list_changed"]);
});

test("a bell whose log cannot be read: that is said, and who its state does not have today was not called", async t => {
  const at = await place(t); await at.list([patrol("09"), patrol("10"), patrol("15")], await bell(at, ["patrol:09"], [])); await rm(join(at.dir, "bell.log"));
  assert.deepEqual((await at.read()).items.map(item => [item.state, item.why]), [["unknown", "unreadable"], ["missed", null], ["unknown", "unreadable"]]);
});

test("two that are read from the same program: each has its own time until it is missed", async t => {
  const at = await place(t), door = (id: string, lateMinutes: number) => ({ id, title: id, keeper: "值守", project, when: "always", lateMinutes, read: { launchd: "com.example.door" } });
  await at.list([door("strict", 5), door("easy", 60)]);
  at.tell(async () => printed("not running"));
  for (let minute = 0; minute <= 6; minute += 2) { at.clock(`2026-12-27T13:0${minute}:00`); await at.read(); }
  assert.deepEqual((await at.read()).items.map(item => [item.id, item.state]), [["strict", "missed"], ["easy", "unknown"]]);
});
