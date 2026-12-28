/** 团队 · 成员 · 组织 (canvas board 42): who belongs together, what they say to one another, and what lies between two of them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { heardToday, squadOf, type Heard, type TeamFile } from "../src/shared/heard";
import type { Item } from "../src/shared/steps";
import { LEAD } from "../src/shared/steps";
import { betweenSquads, halfway, loadOf, organised, squadsAt } from "../src/shared/squads";
import type { TeamMember } from "../src/shared/team";

const member = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, name: id, roleId: `role-${id}`, chat: null, sessionId: `s-${id}`, state: null, sessionIds: [`s-${id}`], ...more }) as TeamMember;
const members = [member("lead", { lead: true }), member("a1"), member("a2"), member("a3"), member("b1"), member("solo")];
const signed = (id: string, more: object = {}) => ({ name: id, roleId: `role-${id}`, actorId: `as-${id}`, sessionId: null, ...more });
const squad = (name: string, title: string, lead: string | null, members: string[]): TeamFile["squads"][number] => ({ name, title, lead, members, decides: [], up: null });
const squads = [squad("a", "甲组", "a1", ["a1", "a2", "a3"]), squad("b", "乙组", null, ["b1"])];
const file = (more: Partial<TeamFile> = {}): TeamFile => ({ members: members.map(({ id }) => signed(id)), sender: "as-service", lines: [], leadersHear: null, squads, ...more });
const item = (id: string, more: Partial<Item>): Item => ({ key: id, taskId: id, title: id, step: "做", waits: "take", since: null, by: null, from: null, back: false, yours: false, going: false, over: false, ...more });

test("each squad with who leads it first and once; the lead and who is in none stand above them", () => {
  const all = organised(members, file());
  assert.deepEqual(all.top, ["lead", "solo"]);
  assert.deepEqual(all.squads.map(({ title, lead, people }) => [title, lead?.id ?? null, people.map(one => one.id)]), [["甲组", "a1", ["a2", "a3"]], ["乙组", null, ["b1"]]]);
  // Written into a squad all the same, the one all of them report to stays above.
  const inside = organised(members, file({ squads: [squad("a", "甲组", null, ["lead", "a1"])] }));
  assert.equal(inside.top[0], "lead"); assert.deepEqual(inside.squads[0]!.people.map(one => one.id), ["a1"]);
  assert.deepEqual(organised(members, file({ squads: [] })), { top: members.map(one => one.id), squads: [] });
});

test("one written down who is not in the list is still named, and a squad led by them is not said to have no leader", () => {
  const { squads: [one], top } = organised(members, file({ members: [...file().members, signed("gone")], squads: [squad("a", "甲组", "gone", ["a2", "nobody"])] }));
  assert.deepEqual(one!.lead, { id: null, name: "gone" }); assert.deepEqual(one!.people, [{ id: "a2", name: "a2" }, { id: null, name: "nobody" }]);
  assert.deepEqual(top, ["lead", "a1", "a3", "b1", "solo"]);
});

test("who belongs together goes by role and Session, not by what they sign with: two that sign alike are still in their squad", () => {
  const alike = file({ members: file().members.map(one => one.name === "a2" || one.name === "a3" ? { ...one, actorId: "both" } : one) });
  assert.deepEqual([...squadOf(members, alike)], [["a1", "a"], ["a2", "a"], ["a3", "a"], ["b1", "b"]]);
  // What is said to one of them by the third of the squad stays in it.
  const { rows, shared } = heardToday({ day: { owners: {}, said: [{ id: "m1", at: "2026-01-15T01:00:00.000Z", from: "as-a1", sessionId: "s-a2" }, { id: "m2", at: "2026-01-15T01:00:00.000Z", from: "both", sessionId: "s-a1" }] }, members, file: alike, decisions: null, me: "me", since: "2026-01-15T00:00:00.000Z" });
  assert.deepEqual(rows.map(({ id, own, others }) => [id, own, others]), [["squad:a", 2, 0], ["squad:b", 0, 0]]); assert.equal(shared, 0, "whose words those were cannot be told, and which squad's they were can");
  const seats = [member("x", { roleId: "r", sessionIds: ["sx"] }), member("y", { roleId: "r", sessionIds: ["sy"] })], line = (name: string, sessionId: string | null) => ({ name, roleId: "r", actorId: name, sessionId });
  assert.deepEqual([...squadOf(seats, { members: [line("y", "sy")], sender: null, lines: [], leadersHear: null, squads: [squad("a", "甲组", null, ["y"])] })], [["y", "a"]]);
  assert.deepEqual([...squadOf(seats, { members: [line("y", null)], sender: null, lines: [], leadersHear: null, squads: [squad("a", "甲组", null, ["y"])] })], [], "which of two seats is not said");
});

test("what is said from one squad to another, each way by itself, and what is told the lead; the rest is between nobody", () => {
  const said = (from: string, to: string | null): Heard => ({ id: `${from}-${to}`, at: "2026-01-15T01:00:00.000Z", from, to }), some = (squad: string, to: string | null): Heard => ({ ...said(squad, to), from: null, squad });
  const { pairs, up } = betweenSquads([said("a1", "b1"), said("a2", "b1"), said("b1", "a1"), said("a1", "a2"), said("a2", "lead"), said("b1", "lead"), said("b1", "lead"), said("lead", "a1"), said("solo", "a1"), said("solo", "lead"), said("a1", "solo"), said("a1", null)], squadOf(members, file()), "lead");
  assert.deepEqual(pairs, [{ from: "a", to: "b", count: 2 }, { from: "b", to: "a", count: 1 }]); assert.deepEqual([...up], [["a", 1], ["b", 2]]);
  // Of several who sign alike only the squad is known: it is said by that squad all the same.
  const by = betweenSquads([some("b", "a1"), some("b", "b1"), some("b", "lead"), some("b", null), said("b1", "lead")], squadOf(members, file()), "lead"); assert.deepEqual(by.pairs, [{ from: "b", to: "a", count: 1 }]); assert.deepEqual([...by.up], [["b", 2]]);
});

test("what lies between two squads: handed on by one, for the other to take up", () => {
  const at = squadsAt(members, file()), long = [item("over", { from: "s-a1", by: "role-b1" }), item("within", { from: "s-a1", by: "s-a2" }), item("up", { from: "s-a1", by: LEAD }), item("yours", { from: "s-a1", by: "s-b1", yours: true }),
    item("stopped", { from: "s-a1", by: "s-b1", stop: { id: "x", memberId: "b1", since: null } }), item("signed", { from: "as-b1", by: "s-a3" }), item("unknown", { from: "somebody", by: "s-b1" }), item("waits for another", { from: "s-a1", by: null, has: "s-b1", waits: "task", over: true }),
    item("taken up, and not handed on yet", { from: "s-b1", by: "s-a1", waits: "hand", back: true })];
  assert.deepEqual(halfway(long, at).map(({ item, from, to }) => [item.key, from, to]), [["over", "a", "b"], ["signed", "b", "a"]]);
  // Two seats of one role, both in the squad: which of them is not told, and need not be.
  const two = [member("x", { roleId: "r" }), member("y", { roleId: "r" }), member("b1")], line = (name: string, roleId: string) => ({ name, roleId, actorId: name, sessionId: `s-${name}` });
  const written: TeamFile = { sender: null, lines: [], leadersHear: null, members: [line("x", "r"), line("y", "r"), line("b1", "role-b1")], squads: [squad("a", "甲组", null, ["x", "y"]), squad("b", "乙组", null, ["b1"])] };
  assert.equal(squadsAt(two, written)("r"), "a"); assert.equal(squadsAt(two, { ...written, squads: [squad("a", "甲组", null, ["x"])] })("r"), null, "one of them is in none");
});

test("the second that is written down for one line of the list: what is with them is of the squad they are written down in", () => {
  const line = (name: string, sessionId: string) => ({ name, roleId: "r", actorId: `as-${name}`, sessionId }), seated = member("x", { roleId: "r", chat: { seatId: "seat" }, sessionIds: ["s-x"] });
  const written = (...squads: TeamFile["squads"]): TeamFile => ({ sender: null, lines: [], leadersHear: null, members: [line("x", "s-x"), line("y", "s-y")], squads }), at = squadsAt([seated], written(squad("a", "甲组", null, ["x"]), squad("b", "乙组", "y", ["y"])));
  assert.deepEqual(["s-x", "as-x", "r", "s-y", "as-y", "s-z"].map(at), ["a", "a", "a", "b", "b", null]);
  assert.equal(squadsAt([seated], written(squad("a", "甲组", null, ["x"])))("s-y"), null);
});

test("how much each squad is at, how much waits for it to be taken up, and what is with it and not being done", () => {
  const at = squadsAt(members, file()), all = [item("1", { by: "s-a1", going: true, waits: "work" }), item("2", { by: "role-a2", going: true, waits: "try", step: "试" }), item("3", { by: "s-a3" }), item("4", { step: "试", by: "s-b1", waits: "try", yours: true }),
    item("5", { by: "s-b1", waits: "work", going: true, stop: { id: "x", memberId: "b1", since: null } }), item("6", { by: null, waits: "assign" }), item("7", { by: null, from: "s-b1", has: "s-b1", waits: "task" }), item("8", { by: LEAD, waits: "close" }),
    ...(["turn", "unsure", "held", "hand"] as const).map(waits => item(waits, { by: "s-a2", waits })), item("asked somebody", { from: "s-b1", waits: "answer" }), item("its day is to come", { step: "真用过", by: "s-a2", waits: "use" }),
    item("sent back, and waits for another", { by: null, from: "s-a1", has: "s-b1", back: true, waits: "task" }), item("the other will never be done", { by: LEAD, from: "s-b1", has: "s-b1", waits: "task" }), item("handed over, and waits for another", { step: "试", by: null, from: "s-b1", waits: "task" }),
    item("asked the person on the way", { by: "s-b1", waits: "turn", yours: true }), item("asked the person who is to have it", { step: "写清", by: LEAD, waits: "assign", yours: true }),
    // Put in the line of another squad, with what was given out before still written; and one the map was read as being at while it was spoken of, though it waits for another.
    item("put in another line", { by: "s-a2", has: "s-b1", waits: "turn" }), item("spoken of", { by: null, from: "s-b1", has: "s-b1", waits: "task", going: true }), item("spoken of, and held", { by: LEAD, from: "s-b1", has: "s-b1", waits: "held", going: true })];
  assert.deepEqual([...loadOf(all, at)], [["a", { going: 2, waiting: 1, held: 5 }], ["b", { going: 0, waiting: 0, held: 7 }]]);
});
