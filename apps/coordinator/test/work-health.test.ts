// Whether the instance can get work done, as /health says it (src/work-health.ts). What is read from the database: tests/integration/work-health.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { ENGINE_SAYS, type WorkingSession } from "@evoloop/adapter-postgres/work-health";
import { judgeWork, WorkWatch } from "../src/work-health.ts";

const start = Date.UTC(2026, 0, 1), MINUTE = 60_000;
const at = (minute: number) => new Date(start + minute * MINUTE).toISOString();
const session = (more: Partial<WorkingSession> = {}): WorkingSession => ({ projectId: "p", onPurpose: false, heldAt: null, gateClosedAt: null, queuedAt: null, lastFinishedAt: null, ...more });

test("one that is stopped is a part, all of them are everything, and one that is stopped on purpose is neither", () => {
  const says = (...sessions: WorkingSession[]) => { const { state, why, since } = judgeWork(sessions, new Date(at(60))); return [state, why.join(), since]; };
  const held = session({ heldAt: at(10) }), well = session();
  assert.deepEqual(says(well, held), ["partly", "provider_held", at(10)]);
  assert.deepEqual(says(held, session({ heldAt: at(12) })), ["no", "provider_held", at(10)]);
  assert.deepEqual(says(well), ["yes", "", null]);
  assert.deepEqual(says(), ["yes", "", null], "nobody has anything to do");
  assert.deepEqual(says(session({ onPurpose: true, gateClosedAt: at(1), queuedAt: at(1) }), well), ["yes", "", null]);
  assert.deepEqual(says(session({ onPurpose: true }), held), ["no", "provider_held", at(10)], "the only one that should work does not");
});

test("a closed gate counts from five minutes, a queue nobody takes from twenty, and a pause at once; several are all named, with the earliest time", () => {
  const says = (value: Partial<WorkingSession>, minute: number) => judgeWork([session(value)], new Date(start + minute * MINUTE)).why.join();
  assert.deepEqual([says({ heldAt: at(0) }, 0), says({ gateClosedAt: at(0) }, 4.9), says({ gateClosedAt: at(0) }, 5)], ["provider_held", "", "gate_closed"]);
  assert.deepEqual([says({ queuedAt: at(0) }, 19), says({ queuedAt: at(0) }, 21)], ["", "queue_stuck"]);
  assert.equal(says({ heldAt: at(0), gateClosedAt: at(0), queuedAt: at(0) }, 60), "provider_held", "the pause explains the rest");
  const all = judgeWork([session({ queuedAt: at(3) }), session({ gateClosedAt: at(1) }), session({ heldAt: at(2) }), session()], new Date(at(60)));
  assert.deepEqual([all.state, all.why, all.since], ["partly", ["provider_held", "gate_closed", "queue_stuck"], at(1)]);
});

test("the last Turn that was done is that of all of them, also of one that is stopped on purpose", () => {
  assert.equal(judgeWork([session({ lastFinishedAt: at(3) }), session({ onPurpose: true, lastFinishedAt: at(5) }), session()], new Date(at(60))).lastFinishedAt, at(5));
});

test("settings that cannot be read make a yes a part, of a project somebody works in, and nothing lighter of a worse one", () => {
  const says = (unread: [string, string][], ...sessions: WorkingSession[]) => { const { state, why, since } = judgeWork(sessions, new Date(at(60)), new Map(unread)); return [state, why.join(), since]; };
  const well = session(), held = session({ heldAt: at(10) });
  assert.deepEqual(says([["p", at(5)]], well), ["partly", "settings_unreadable", at(5)], "it works, and not as it is set up");
  assert.deepEqual(says([["p", at(5)]], held), ["no", "provider_held,settings_unreadable", at(10)], "it stopped when the model did, and not when the settings came");
  assert.deepEqual(says([["p", at(20)]], well, held), ["partly", "provider_held,settings_unreadable", at(10)]);
  assert.deepEqual(says([["q", at(5)]], well), ["yes", "", null], "nobody works in that one");
  assert.deepEqual(says([["q", at(7)], ["p", at(9)], ["r", at(3)]], well, session({ projectId: "q" })), ["partly", "settings_unreadable", at(7)]);
  assert.deepEqual(says([["p", at(5)]]), ["yes", "", null]);
  assert.deepEqual(says([["p", at(5)]], session({ onPurpose: true })), ["yes", "", null], "all of it is stopped on purpose");
});

const watch = (read: (now: Date, engineGoneSince: Date | null) => Promise<WorkingSession[]>) => {
  const time = { at: start }, able = { now: true }, engine = { there: true }, errors: unknown[] = [], settings = { unread: [] as string[] };
  return { time, able, engine, errors, settings, work: new WorkWatch({ read, unreadable: () => settings.unread, able: () => able.now, engine: () => engine.there, now: () => new Date(time.at), onError: error => { errors.push(error); } }) };
};

test("not looked yet, looked too long ago, and a service that may not write or has no engine: not known, and never said to be well", async () => {
  let reads = 0;
  const { time, able, work } = watch(async () => { reads++; return [session({ lastFinishedAt: at(-1) })]; });
  assert.deepEqual(work.health(), { state: "unknown", why: [], since: null, lastFinishedAt: null, checkedAt: null });
  await work.look();
  assert.deepEqual(work.health(), { state: "yes", why: [], since: null, lastFinishedAt: at(-1), checkedAt: at(0) });
  time.at += 30_000; await work.look(); assert.equal(reads, 1, "once a minute is enough");
  able.now = false; assert.equal(work.health().state, "unknown"); time.at += MINUTE; await work.look(); assert.equal(reads, 1);
  able.now = true; assert.equal(work.health().state, "yes");
  time.at = start + 5 * MINUTE; assert.equal(work.health().state, "yes");
  time.at = start + 6 * MINUTE; assert.deepEqual([work.health().state, work.health().checkedAt], ["unknown", at(0)]);
  await work.look(); assert.deepEqual([work.health().state, work.health().checkedAt, reads], ["yes", at(6), 2]);
});

test("a database that is away or does not answer: at once, not known, and the next look says it again", async () => {
  let fail = true, reads = 0, answer: (() => void) | null = null;
  const { time, errors, work } = watch(() => ++reads && fail ? Promise.reject(new Error("no database")) : new Promise(done => { answer = () => done([session({ heldAt: at(0) })]); }));
  await work.look();
  assert.deepEqual([work.health().state, errors.length], ["unknown", 1]);
  fail = false; time.at += MINUTE; const looking = work.look();
  // It hangs: whoever asks is answered from what is known, and nobody asks the database a second time.
  assert.equal(work.health().state, "unknown"); time.at += MINUTE; void work.look(); assert.equal(reads, 2);
  answer!(); await looking; assert.equal(work.health().state, "no");
  fail = true; time.at += MINUTE; await work.look(); assert.deepEqual([work.health().state, work.health().why], ["unknown", []], "what was so a minute ago is not said to be so now");
});

test("an engine that is not there is gone since the look that first missed it, not since the last one, and one that came back starts anew", async () => {
  const gone: (string | null)[] = [];
  const { time, engine, work } = watch(async (_now, since) => { gone.push(since?.toISOString() ?? null); return []; });
  const next = async (there: boolean, minutes = 1) => { time.at += minutes * MINUTE; engine.there = there; await work.look(); };
  await work.look(); await next(false); await next(false); await next(false, 30); await next(true); await next(false);
  assert.deepEqual(gone, [null, at(1), at(1), at(1), null, at(34)]);
  // It is asked more often than the tables are read: one that was away for a moment between two reads was there again.
  await next(true, 0.25); await next(false, 0.25); await next(false, 0.5); assert.equal(gone.at(-1), at(34.5));
});

test("every sentence with which an engine does not take a message is known as one", () => {
  for (const [engine, least] of [["codex-app-server", 13], ["claude-agent-sdk", 6]] as const) {
    const source = readFileSync(new URL(`../../../packages/adapter-${engine}/src/index.ts`, import.meta.url), "utf8");
    // One that is busy is written as SESSION_BUSY: it takes the message later.
    const said = source.split("\n").filter(line => !/busy: ?true/.test(line)).flatMap(line => [...line.matchAll(/unavailable\((["'])(.+?)\1\)|return ["'`](Claude .+?)["'`]|(["'`])(Claude Code .+?)\4/g)].map(found => found[2] ?? found[3] ?? found[5]!));
    assert.ok(said.length >= least, `${engine}: ${said.length} found`);
    for (const words of said) assert.ok(ENGINE_SAYS.some(start => words.startsWith(start)), `${engine}: ${words}`);
  }
});

test("settings that cannot be read: since this service first saw it, however often it looks; gone once they can be, and new when it comes again", async () => {
  const { time, work, settings } = watch(async () => [session()]);
  const brief = () => { const { state, why, since } = work.health(); return [state, why.join(), since]; };
  await work.look(); assert.deepEqual(brief(), ["yes", "", null]);
  settings.unread = ["p", "p", "q"]; time.at = start + 15_000; await work.look(); assert.deepEqual(brief(), ["yes", "", null], "once a minute is enough");
  time.at = start + 2 * MINUTE; await work.look(); assert.deepEqual(brief(), ["partly", "settings_unreadable", at(0.25)], "it was seen in between");
  time.at = start + 4 * MINUTE; await work.look(); assert.deepEqual(brief(), ["partly", "settings_unreadable", at(0.25)]);
  assert.doesNotMatch(JSON.stringify(work.health()), /"[pq]"/, "nor which project");
  settings.unread = ["q"]; time.at = start + 5 * MINUTE; await work.look(); assert.deepEqual(brief(), ["yes", "", null]);
  settings.unread = ["p"]; time.at = start + 7 * MINUTE; await work.look(); assert.deepEqual(brief(), ["partly", "settings_unreadable", at(7)]);
});
