// The writer's lock is lost and got back in place. The database here is made up: one lock, one number, and connections that end or hang.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test, { type TestContext } from "node:test";
import type { Pool } from "pg";
import { acquireCoordinatorLease } from "../src/lease.ts";

class Database {
  holder: unknown = null; number: string | null = null; down = false; silent = false; opened: Connection[] = [];
  /** Run once, just as the lock is asked for: whoever had it finishes, or the asking connection dies. */
  asked: ((connection: Connection) => void) | null = null;
  pool = { connect: async () => { if (this.down) throw new Error("connect ECONNREFUSED"); const one = new Connection(this); this.opened.push(one); return one; } } as unknown as Pool;
  get last() { return this.opened.at(-1)!; }
  get left() { return this.opened.filter(one => !one.ended); }
}
class Connection extends EventEmitter {
  ended = false; hangs = false;
  constructor(private readonly db: Database) { super(); }
  async query(sql: string, values: string[] = []): Promise<{ rows: unknown[] }> {
    if (this.hangs) throw new Error("Query read timeout");
    if (this.db.silent && this !== this.db.opened[0]) return new Promise<never>((_, fail) => this.once("end", () => fail(new Error("Connection terminated"))));
    if (this.ended || this.db.down) throw new Error("Connection terminated unexpectedly");
    if (sql.includes("pg_try_advisory_lock")) {
      const asked = this.db.asked; this.db.asked = null; asked?.(this);
      if (this.ended) throw new Error("Connection terminated unexpectedly");
      if (this.db.holder && this.db.holder !== this) return { rows: [{ acquired: false }] };
      this.db.holder = this; return { rows: [{ acquired: true }] };
    }
    if (sql.startsWith("INSERT INTO coordinator_lease_epoch")) { this.db.number = values[0]!; return { rows: [] }; }
    if (sql.includes("FROM coordinator_lease_epoch")) return { rows: this.db.number === null ? [] : [{ nonce: this.db.number }] };
    return { rows: [] };
  }
  /** The server's side of it is over: the lock goes with it. */
  end() { if (this.ended) return; this.ended = true; if (this.db.holder === this) this.db.holder = null; this.emit("end"); }
  release(destroy: boolean) { assert.equal(destroy, true, "it is never returned alive"); this.end(); }
}
async function held(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-01-02T03:04:05Z") });
  const db = new Database(), said: string[] = [], told: boolean[] = [], taken: string[] = [];
  const lease = await acquireCoordinatorLease(db.pool, { log: line => said.push(line), taken: why => taken.push(why) }); lease.onChange(can => told.push(can));
  const pass = async (ms: number) => { for (let left = ms; left > 0; left -= 100) { t.mock.timers.tick(Math.min(100, left)); for (let n = 0; n < 6; n++) await new Promise(done => setImmediate(done)); } };
  return { db, lease, said, told, taken, pass };
}

test("the connection ends: read only at once, writer again within a second, the same number, two lines", async t => {
  const { db, lease, said, told, taken, pass } = await held(t), first = db.last; assert.equal(db.number, lease.nonce);
  first.emit("error", new Error("terminating connection due to administrator command")); first.end(); first.emit("error", new Error("again"));
  assert.equal(lease.canWrite(), false); assert.deepEqual(told, [false]);
  await pass(400); assert.equal(lease.canWrite(), false); await pass(200);
  assert.equal(lease.canWrite(), true); assert.deepEqual([db.number, told, taken, db.left.length], [lease.nonce, [false, true], [], 1]);
  assert.equal(said.length, 2); assert.match(said[0]!, /写资格丢了（2026-01-02T03:04:05.*administrator command.*只能看，不能写/); assert.match(said[1]!, /写资格拿回来了，断了 0\.5 秒/);
  // What the old connection still has to say is not about the new one.
  first.emit("error", new Error("late")); assert.equal(lease.canWrite(), true); await pass(10_000); assert.deepEqual([db.opened.length, said.length], [2, 2]);
  // And it is watched like the first.
  db.last.end(); assert.equal(lease.canWrite(), false); await pass(600); assert.equal(lease.canWrite(), true); assert.equal(said.length, 4);
});

test("a connection that does not answer any more still has the lock: it is ended, or this service would keep itself out", async t => {
  const { db, lease, pass } = await held(t), first = db.last;
  first.hangs = true; await pass(2100); assert.deepEqual([lease.canWrite(), first.ended], [false, true]);
  await pass(600); assert.equal(lease.canWrite(), true);
});

test("the database is away for a while: tried after 0.5, 1 and 2 seconds and then every 5, said after a minute and then every ten", async t => {
  const { db, lease, said, pass } = await held(t); let tries: number[] = [];
  const connect = db.pool.connect.bind(db.pool), began = Date.now(); db.pool.connect = (async () => { tries.push(Date.now() - began); return connect(); }) as never;
  db.down = true; db.last.end(); await pass(19_000); assert.deepEqual(tries, [500, 1500, 3500, 8500, 13_500, 18_500]);
  assert.equal(said.length, 1); await pass(45_000); assert.equal(said.length, 2); assert.match(said[1]!, /还没拿回来，已经 1 分钟.*ECONNREFUSED/);
  await pass(9 * 60_000); assert.equal(said.length, 2); await pass(70_000); assert.equal(said.length, 3); assert.match(said[2]!, /已经 11 分钟/);
  db.down = false; await pass(5000); assert.equal(lease.canWrite(), true); assert.match(said[3]!, /拿回来了/);
});

test("somebody else was the writer meanwhile: this one is over, whether that one is still there or gone again", async t => {
  for (const there of [true, false]) await t.test(there ? "still there" : "gone again", async t => {
    const { db, lease, said, told, taken, pass } = await held(t);
    db.last.end(); if (there) db.holder = "another service"; db.number = "another number"; await pass(600);
    assert.deepEqual([lease.canWrite(), taken.length, told, db.left.length], [false, 1, [false], 0]); assert.match(said[1]!, /别的服务/); assert.equal(await lease.whenWritable(), false);
    if (!there) assert.equal(db.holder, null, "the lock is not kept"); const { length } = db.opened;
    db.holder = null; await pass(20_000); assert.deepEqual([db.opened.length, taken.length, db.number], [length, 1, "another number"]);
  });
});

test("the number is read under the lock: read before it, somebody who ends just then would go unseen", async t => {
  const { db, lease, taken, pass } = await held(t); db.last.end();
  db.asked = () => { db.number = "another number"; }; await pass(600); assert.deepEqual([lease.canWrite(), taken.length], [false, 1]);
});

test("the number is gone: nothing shows that nobody wrote", async t => {
  const { db, lease, taken, pass } = await held(t); db.last.end(); db.number = null; await pass(600); assert.deepEqual([lease.canWrite(), taken.length], [false, 1]);
});

test("the lock is taken for a few seconds and the number is still this one's: waited for", async t => {
  const { db, lease, taken, pass } = await held(t); db.last.end(); db.holder = "a backup"; await pass(3000); assert.deepEqual([lease.canWrite(), taken, db.left.length], [false, [], 0]);
  db.holder = null; await pass(5000); assert.equal(lease.canWrite(), true);
});

test("the new connection ends as it gets the lock: not taken for the writer's, and tried again", async t => {
  const { db, lease, pass } = await held(t); db.last.end(); db.asked = one => { setImmediate(() => one.end()); }; const { query } = Connection.prototype;
  // It ends after its last answer was given and before that is looked at.
  t.mock.method(Connection.prototype, "query", async function (this: Connection, sql: string, values: string[]) { const reply = await query.call(this, sql, values); if (sql.includes("FROM coordinator_lease_epoch") && db.opened.length === 2) this.end(); return reply; });
  await pass(600); assert.equal(lease.canWrite(), false); await pass(1000); assert.equal(lease.canWrite(), true); assert.equal(db.opened.length, 3);
});

test("given up while it is being got back: nothing is left of it, and it is not tried again", async t => {
  const { db, lease, told, pass } = await held(t); db.last.end();
  let connects = () => {}; const slow = new Promise<void>(done => { connects = done; }), connect = db.pool.connect.bind(db.pool); db.pool.connect = (async () => { await slow; return connect(); }) as never;
  await pass(600); const over = lease.release(); connects(); await over; await pass(20_000);
  assert.deepEqual([db.left.length, db.holder, lease.canWrite(), db.opened.length, told], [0, null, false, 2, [false]]);
});

test("given up between two attempts: no connection is opened any more", async t => {
  const { db, lease, pass } = await held(t); db.last.end(); await lease.release(); await pass(20_000); assert.deepEqual([db.opened.length, db.left.length], [1, 0]);
});

test("given up while the database does not answer the new connection: that one is ended too, and the stop does not wait for an answer", async t => {
  const { db, lease, pass } = await held(t); db.silent = true; db.last.end(); await pass(600); assert.equal(db.left.length, 1);
  let over = false; void lease.release().then(() => { over = true; }); await pass(100); assert.deepEqual([over, db.left.length], [true, 0]); await pass(20_000); assert.equal(db.opened.length, 2);
});

test("waiting to be able to write: until it can, for as long as was said, and not at all once the service is on its way out", async t => {
  const { db, lease, pass } = await held(t), heard: Array<[string, boolean]> = []; assert.equal(await lease.whenWritable(), true);
  const ask = (name: string, ms?: number) => void lease.whenWritable(ms).then(can => heard.push([name, can]));
  db.down = true; db.last.end(); ask("long"); ask("short", 1000); await pass(1100); assert.deepEqual(heard, [["short", false]]);
  db.down = false; await pass(3000); assert.deepEqual(heard, [["short", false], ["long", true]]);
  db.down = true; db.last.end(); ask("on its way out"); lease.leaving(); await pass(100); assert.deepEqual(heard.at(-1), ["on its way out", false]); assert.equal(await lease.whenWritable(), false);
  // What is put in order on the way out may still be written, when it can be.
  db.down = false; await pass(5000); assert.deepEqual([lease.canWrite(), await lease.whenWritable()], [true, true]);
});
