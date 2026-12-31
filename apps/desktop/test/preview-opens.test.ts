/** When a session's preview opens by itself (renderer/pages/session/opening.ts). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { dropped, firstLook, look, take, type Look, type Watched } from "../src/renderer/pages/session/opening";

const started = "2030-01-01T10:00:00.000Z", later = "2030-01-01T10:00:20.000Z", before = "2030-01-01T09:00:00.000Z";
const turn = { id: "t2", startedAt: started, over: false }, done = { ...turn, over: true };
const service = (port: number, more: Partial<Look["services"][number]> = {}) => ({ pid: port, port, since: later, by: "session" as const, ...more });
const reply = (id: string, turnId: string, ...ports: number[]) => ({ id, turnId, addresses: ports.map(port => ({ port, path: "/a" })) });
const empty: Look = { turn: { id: "t1", startedAt: before, over: true }, services: [], replies: [] };

/** A session looked at before this Turn began, then in it. */
function watching(at: Look = empty): Watched {
  const watched = firstLook(at);
  look(watched, { turn, services: [], replies: [] });
  return watched;
}

test("what is there at the first look is not news", () => {
  const there: Look = { turn, services: [service(3000)], replies: [reply("r1", "t2", 3000)] };
  const watched = firstLook(there);
  assert.deepEqual(look(watched, there), []);
});

test("a server that appears in this Turn is found when the Turn is over, one of the terminal's and one older than the Turn are not", () => {
  const watched = watching();
  const services = [service(3000), service(3001, { by: "terminal" }), service(3002, { since: before })];
  assert.deepEqual(look(watched, { turn, services, replies: [] }), []);
  assert.deepEqual(look(watched, { turn: done, services, replies: [] }), [{ from: "service", addresses: [{ port: 3000, path: "/" }] }]);
  assert.deepEqual(look(watched, { turn: done, services, replies: [] }), []);
});

test("one that has stopped by the time the Turn is over is not found: a test put it up", () => {
  const watched = watching();
  look(watched, { turn, services: [service(3000), service(3001)], replies: [] });
  assert.deepEqual(look(watched, { turn: done, services: [service(3001)], replies: [] }), [{ from: "service", addresses: [{ port: 3001, path: "/" }] }]);
});

test("the next Turn begun before the last was seen to be over: what still runs of it is only marked, and the new Turn's own is still turned to", () => {
  const next = { id: "t3", startedAt: later, over: false };
  const watched = watching();
  look(watched, { turn, services: [service(3000)], replies: [] });
  assert.deepEqual(look(watched, { turn: next, services: [service(3000)], replies: [] }), [{ from: "service", addresses: [{ port: 3000, path: "/" }], quiet: true }]);
  const [mine] = look(watched, { turn: { ...next, over: true }, services: [service(3000), service(4000, { since: later })], replies: [] });
  assert.equal(take(watched, mine!.from, mine!.addresses[0]!, false), "open");
});

test("a mark put away leaves the Turn's one server used where another was gone to", () => {
  const watched = watching();
  assert.equal(take(watched, "service", { port: 3000, path: "/" }, false), "open");
  assert.equal(take(watched, "reply", { port: 4000, path: "/" }, true), "mark");
  dropped(watched, { port: 4000, path: "/" });
  assert.equal(take(watched, "service", { port: 5000, path: "/" }, false), null);
});

test("a server started again on its port is new again", () => {
  const watched = watching();
  look(watched, { turn: done, services: [service(3000)], replies: [] });
  assert.equal(look(watched, { turn: done, services: [service(3000, { pid: 7 })], replies: [] }).length, 1);
});

test("an address of a reply counts only when the session has a server on that port, the last one said first", () => {
  const watched = watching();
  assert.deepEqual(look(watched, { turn, services: [], replies: [reply("r1", "t2", 3000, 9)] }), []);
  // The list of servers comes late: what was said waits for it.
  const found = look(watched, { turn, services: [service(3000, { since: before }), service(3001, { since: before })], replies: [reply("r1", "t2", 3000, 9)] });
  assert.deepEqual(found, [{ from: "reply", addresses: [{ port: 3000, path: "/a" }] }]);
  const two = look(watched, { turn, services: [service(3000), service(3001)], replies: [reply("r2", "t2", 3000, 3001)] }).find(item => item.from === "reply")!;
  assert.deepEqual(two.addresses.map(address => address.port), [3001, 3000]);
});

test("a reply of an earlier Turn read in above is not gone to", () => {
  const watched = watching();
  assert.deepEqual(look(watched, { turn, services: [service(3000, { since: before })], replies: [reply("old", "t1", 3000)] }), []);
});

test("in one Turn a server appearing turns once, a reply may turn once more, and one address only once", () => {
  const watched = watching();
  assert.equal(take(watched, "service", { port: 3000, path: "/" }, false), "open");
  assert.equal(take(watched, "service", { port: 3001, path: "/" }, false), null);
  assert.equal(take(watched, "reply", { port: 3000, path: "/" }, false), null);
  assert.equal(take(watched, "reply", { port: 3000, path: "/shop" }, false), "open");
  // The next Turn begins anew.
  look(watched, { turn: { id: "t3", startedAt: later, over: false }, services: [], replies: [] });
  assert.equal(take(watched, "service", { port: 3000, path: "/" }, false), "open");
});

test("after a reply has had its say, a server appearing does not turn away from it", () => {
  const watched = watching();
  assert.equal(take(watched, "reply", { port: 3000, path: "/shop" }, false), "open");
  assert.equal(take(watched, "service", { port: 3001, path: "/" }, false), null);
});

test("someone busy, who turned away, or who left the page gets a mark, not a turn", () => {
  for (const spoil of [(watched: Watched) => { watched.touched = true; }, (watched: Watched) => { watched.left = true; }]) {
    const watched = watching();
    spoil(watched);
    assert.equal(take(watched, "service", { port: 3000, path: "/" }, false), "mark");
  }
  assert.equal(take(watching(), "reply", { port: 3000, path: "/" }, true), "mark");
  // Only for that Turn.
  const watched = watching();
  watched.touched = true;
  look(watched, { turn: { id: "t3", startedAt: later, over: false }, services: [], replies: [] });
  assert.equal(take(watched, "service", { port: 3000, path: "/" }, false), "open");
});
