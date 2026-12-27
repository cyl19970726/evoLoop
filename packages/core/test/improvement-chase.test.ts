// 改进任务 that stands still: from when somebody is told, and who is next. Pure rules, no store.
import assert from "node:assert/strict";
import test from "node:test";
import { chaseFrom, nextChase, type ChaseFacts, type ChaseStep } from "../src/improvement-chase.js";

const facts = (more: Partial<ChaseFacts> = {}): ChaseFacts => ({ installBy: "2027-02-03", timeZone: "Asia/Shanghai", heldSince: "2027-02-01T00:00:00.000Z", handedOver: false, dueAt: "2027-02-10T04:00:00.000Z", badAt: null, ...more });

test("not in place: from nine in the morning after the day it was to go in, in the project's own zone", () => {
  assert.deepEqual(chaseFrom(facts()), { stage: "install", from: "2027-02-04T01:00:00.000Z" });
  assert.deepEqual(chaseFrom(facts({ timeZone: "America/New_York" })), { stage: "install", from: "2027-02-04T14:00:00.000Z" });
  assert.equal(chaseFrom(facts({ installBy: "2026-12-31", heldSince: "2026-12-30T00:00:00.000Z" }))!.from, "2027-01-01T01:00:00.000Z");
  assert.equal(chaseFrom(facts({ installBy: null })), null);
  // The clock goes forward in the night of 14 March 2027 there: nine is an hour earlier by UTC.
  assert.equal(chaseFrom(facts({ installBy: "2027-03-12", timeZone: "America/New_York" }))!.from, "2027-03-13T14:00:00.000Z");
  assert.equal(chaseFrom(facts({ installBy: "2027-03-13", timeZone: "America/New_York" }))!.from, "2027-03-14T13:00:00.000Z");
});

test("whoever got it late has the usual time with it first", () => {
  const late = facts({ heldSince: "2027-02-05T03:00:00.000Z" });
  assert.equal(chaseFrom(late)!.from, "2027-02-06T03:00:00.000Z");
  assert.equal(chaseFrom(late, 3_600_000)!.from, "2027-02-05T04:00:00.000Z");
});

test("in place: from the time it was to be looked at; found bad: a day after that, whatever else is there", () => {
  assert.deepEqual(chaseFrom(facts({ handedOver: true })), { stage: "look", from: "2027-02-10T04:00:00.000Z" });
  assert.equal(chaseFrom(facts({ handedOver: true, dueAt: null })), null);
  for (const handedOver of [true, false]) assert.deepEqual(chaseFrom(facts({ handedOver, badAt: "2027-02-11T02:00:00.000Z" })), { stage: "undo", from: "2027-02-12T02:00:00.000Z" });
});

const from = "2027-02-04T01:00:00.000Z", day = (n: number, minutes = 0) => new Date(Date.parse(from) + n * 86_400_000 + minutes * 60_000).toISOString();
const steps = (more: Partial<Record<ChaseStep["step"], Partial<ChaseStep>>> = {}): ChaseStep[] =>
  (["first", "leader", "user"] as const).map(step => ({ step, to: `${step}-session`, sentAt: null, ...more[step] }));
const next = (now: string, more?: Parameters<typeof steps>[0]) => nextChase(from, steps(more), now)?.step ?? null;

test("first whoever has to move, a day later the Leader, a day later the user, and then nobody any more", () => {
  assert.equal(next(day(0, -1)), null);
  assert.equal(next(day(0)), "first");
  const first = { sentAt: day(0, 3) }, leader = { sentAt: day(1, 5) }, user = { sentAt: day(2, 7) };
  assert.equal(next(day(1, 2), { first }), null, "a day from when it was sent, not from when it was due");
  assert.equal(next(day(1, 3), { first }), "leader");
  assert.equal(next(day(2, 4), { first, leader }), null);
  assert.equal(next(day(2, 5), { first, leader }), "user");
  assert.equal(next(day(30), { first, leader, user }), null);
  assert.equal(nextChase(from, steps({ first }), day(0, 63), 3_600_000)?.step, "leader", "the wait is the project's to set");
});

test("the service stood still for days: it takes one step when it is back, and the next a day after that", () => {
  assert.equal(next(day(3)), "first");
  assert.equal(next(day(3, 60), { first: { sentAt: day(3) } }), null);
  assert.equal(next(day(4), { first: { sentAt: day(3) } }), "leader");
});

test("whoever cannot be reached is passed over at once, and told as soon as they can be", () => {
  const first = { to: null };
  assert.equal(next(day(0), { first }), "leader");
  assert.equal(next(day(0), { first, leader: { to: null } }), "user");
  assert.equal(next(day(0), { first, leader: { to: null }, user: { to: null } }), null);
  assert.equal(next(day(0, 5), { first, leader: { sentAt: day(0) } }), null);
  assert.equal(next(day(0, 5), { leader: { sentAt: day(0) } }), "first", "there again: told, though the Leader has it");
  assert.equal(next(day(1), { first: { sentAt: day(0, 5) }, leader: { sentAt: day(0) } }), null, "and they have the usual time with it");
  assert.equal(next(day(1, 5), { first: { sentAt: day(0, 5) }, leader: { sentAt: day(0) } }), "user");
  assert.equal(next(day(1), { first, leader: { sentAt: day(0) } }), "user");
});

test("the same person twice is told once: the one above comes after the usual wait", () => {
  const same = { leader: { to: "first-session" } };
  assert.equal(next(day(0), same), "first");
  assert.equal(next(day(0, 5), { ...same, first: { sentAt: day(0) } }), null);
  assert.equal(next(day(1), { ...same, first: { sentAt: day(0) } }), "user");
});
