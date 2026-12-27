// What /health says beside `status` (src/health.ts): what cannot be read is said as not known, never as good, and nothing keeps the answer waiting.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { lastGoodBackup, Loops, moreHealth, watchGateway } from "../src/health.ts";

const clock = () => { let n = 0; return () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++n)).toISOString(); };
const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const later = () => { let end!: () => void, fail!: (error: Error) => void; const promise = new Promise<void>((done, no) => { end = done; fail = no; }); return { promise, end, fail }; };
const settled = () => new Promise(done => setImmediate(done));

test("a loop is noted when it comes to its end, also through its own timer, and one that is not run is off", async () => {
  class Pump { runs = 0; tick(): Promise<void> { this.runs++; return Promise.resolve(); } byItself() { return this.tick(); } }
  const loops = new Loops(clock()), pump = new Pump();
  loops.watch("one", pump, "tick"); loops.watch("two", null, "tick" as never);
  assert.deepEqual(loops.read(), { one: { on: true, lastRunAt: null }, two: { on: false, lastRunAt: null } });
  await pump.byItself(); await settled();
  assert.deepEqual([pump.runs, loops.read().one], [1, { on: true, lastRunAt: at(1) }]);
  assert.throws(() => loops.watch("one", new Pump(), "tick"), /one/);
});

test("a loop that hangs keeps its old time, also when it answers busy at once to who asks again", async () => {
  let hang = later(), busy = false;
  const pump = { tick: async () => { if (busy) return "busy"; busy = true; await hang.promise; busy = false; return "ran"; } };
  const loops = new Loops(clock()); loops.watch("one", pump, "tick");
  const first = pump.tick(); hang.end(); assert.equal(await first, "ran"); await settled();
  assert.equal(loops.read().one!.lastRunAt, at(1));
  hang = later(); const second = pump.tick();
  assert.equal(await pump.tick(), "busy"); assert.equal(await pump.tick(), "busy"); await settled();
  assert.equal(loops.read().one!.lastRunAt, at(1), "a loop that hangs looks as if it had just run");
  hang.end(); await second; await settled();
  assert.equal(loops.read().one!.lastRunAt, at(2));
});

test("a run that fails has ended, and whoever asked for it still gets the failure", async () => {
  const pump = { tick: async () => { throw new Error("no database"); } }, loops = new Loops(clock());
  loops.watch("one", pump, "tick");
  await assert.rejects(pump.tick(), /no database/); await settled();
  assert.equal(loops.read().one!.lastRunAt, at(1));
});

test("a failure that nobody takes ends the process as it did before, and does not go quiet because it was noted", () => {
  const code = `import { Loops } from ${JSON.stringify(new URL("../src/health.ts", import.meta.url).href)};
    const loop = { tick: async () => { throw new Error("nobody takes this"); } }, loops = new Loops(() => "now");
    if (process.argv[1] === "noted") loops.watch("one", loop, "tick");
    void loop.tick(); setTimeout(() => console.log("still here"), 200);`;
  for (const how of ["plain", "noted"]) {
    const done = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code, how], { encoding: "utf8", cwd: new URL("../../..", import.meta.url) });
    assert.deepEqual([done.status, done.stdout], [1, ""], how); assert.match(done.stderr, /nobody takes this/);
  }
});

test("the gateway is what it answered last: a refusal is an answer, silence, a client that never got there and a backend that is away are not", async () => {
  assert.deepEqual(watchGateway(null, clock())(), { state: "off", at: null });
  const answers: Array<{ state: string; code?: string; correlationId: string | null }> = [], asked: unknown[] = [];
  const gateway = { name: "g", call(this: { name: string }, method: string, params: unknown) { asked.push([this.name, method, params]); return Promise.resolve(answers.shift()!); } };
  const health = watchGateway(gateway as never, clock()) , call = gateway.call as (method: string, params: unknown) => Promise<unknown>;
  assert.deepEqual(health(), { state: "unknown", at: null }, "nobody asked it yet, so nothing is known");
  const seen: string[] = [];
  for (const answer of [{ state: "ok", correlationId: "1" }, { state: "unknown", correlationId: null }, { state: "rejected", code: "not_found", correlationId: "2" }, { state: "rejected", code: "backend_unavailable", correlationId: "3" },
    // What the client says when it cannot read its own settings: it never asked anybody.
    { state: "rejected", code: "invalid_request", correlationId: null },
    // What it says when the other machine is off or its command does not start: it made the id itself.
    { state: "unknown", correlationId: "4" }]) {
    answers.push(answer); assert.equal(await call("binding", 1), answer); seen.push(health().state);
  }
  assert.deepEqual(seen, ["ok", "unreachable", "ok", "unreachable", "unreachable", "unreachable"]);
  assert.equal(health().at, at(6)); assert.deepEqual(asked[0], ["g", "binding", 1]);
});

test("the last good backup: only its time, none when nobody said where, and never good when it cannot be read", async t => {
  const directory = await mkdtemp(join(tmpdir(), "evoloop-health-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "status.json"), says = async (text: string) => { await writeFile(file, text); return await lastGoodBackup(file); };
  assert.deepEqual(await lastGoodBackup(undefined), { state: "none", lastGoodAt: null });
  assert.deepEqual(await lastGoodBackup(file), { state: "unknown", lastGoodAt: null });
  // The last one failed; the good one before it is what is asked for.
  assert.deepEqual(await says(JSON.stringify({ ok: false, at: "2026-01-03T04:00:00+08:00", last_ok: "2026-01-02T04:00:00+08:00", error: "/a/path", backup: "/a/path" })),
    { state: "ok", lastGoodAt: "2026-01-01T20:00:00.000Z" });
  assert.deepEqual(await says(JSON.stringify({ ok: false, last_ok: null })), { state: "never", lastGoodAt: null });
  for (const text of ["{", "null", "[]", "{}", JSON.stringify({ last_ok: "yesterday" }), JSON.stringify({ last_ok: 1 }), JSON.stringify({ last_ok: "1" })])
    assert.deepEqual(await says(text), { state: "unknown", lastGoodAt: null }, text);
  await says(JSON.stringify({ last_ok: "2026-01-02T04:00:00+08:00" }));
  assert.deepEqual(await lastGoodBackup("status.json"), { state: "unknown", lastGoodAt: null }, "a place that depends on where the service was started");
});

test("a disk that does not answer keeps nobody waiting and is asked once, and what is not known is null", async () => {
  const hang = later(); let asked = 0;
  const work = { state: "unknown" as const, why: [], since: null, lastFinishedAt: null, checkedAt: null };
  const base = { loops: new Loops(clock()), gateway: () => ({ state: "off" as const, at: null }), work: () => work, backupStatusFile: undefined, minimumFreeGib: "2" };
  const read = moreHealth({ ...base, waitMs: 20, freeBytes: async () => { asked++; await hang.promise; return 7; }, lastGoodBackup: () => { throw new Error("no"); } } as never);
  const started = Date.now(), answers = await Promise.all([read(), read(), read()]);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(answers[0], { loops: {}, disk: { freeBytes: null, minimumBytes: 2 * 1024 ** 3 }, backup: { state: "unknown", lastGoodAt: null }, gateway: { state: "off", at: null }, work });
  await read(); assert.equal(asked, 1, "each who asks holds up one more thread");
  hang.end(); await settled(); await read(); assert.equal(asked, 2, "asked again once it has answered");
  const real = await moreHealth({ ...base, minimumFreeGib: "a lot" })();
  assert.ok(real.disk.freeBytes! > 0); assert.equal(real.disk.minimumBytes, null);
});
