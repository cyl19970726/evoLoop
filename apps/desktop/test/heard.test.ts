/** 团队 · 协作 · 谁收到什么 (canvas board 83): from the day's messages and questions to who said how much to whom. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SchedEvent } from "@evoloop/contracts/work-board";
import { firstLine, heardToday, seatsOf, signers, squadOf, withSaid, type DaySaid, type TeamFile } from "../src/shared/heard";
import type { TeamMember } from "../src/shared/team";

const member = (id: string, more: Partial<TeamMember> = {}): TeamMember => ({ id, name: id, roleId: `role-${id}`, chat: null, sessionId: `s-${id}`, state: null, sessionIds: [`s-${id}`], ...more }) as TeamMember;
const members = [member("lead", { lead: true }), member("a1"), member("a2"), member("b1"), member("solo")];
const signed = (id: string, more: object = {}) => ({ name: id, roleId: `role-${id}`, actorId: `as-${id}`, sessionId: null, ...more });
type Written = Pick<TeamFile["squads"][number], "name" | "title" | "lead" | "members">;
const squad = (one: Written): TeamFile["squads"][number] => ({ decides: [], up: null, ...one });
const file = (squads: Written[] = []): TeamFile => ({ members: members.map(({ id }) => signed(id)), sender: "as-service", lines: [], leadersHear: null, squads: squads.map(squad) });
let count = 0;
const said = (from: string, to: string, at = `2026-01-15T0${count % 9}:00:00.000Z`): DaySaid => ({ id: `m${++count}`, at, from: `as-${from}`, sessionId: `s-${to}` });
const heard = (all: DaySaid[], more: Partial<Parameters<typeof heardToday>[0]> = {}) => heardToday({ day: { owners: {}, said: all }, members, file: file(), decisions: null, me: "as-me", since: "2026-01-15T00:00:00.000Z", ...more });
const counts = (from: ReturnType<typeof heard>) => from.rows.map(({ id, own, others, lead, you }) => [id, own, others, lead, you]);
const event = (kind: string, id: string, more: Partial<SchedEvent> = {}): SchedEvent => ({ seq: ++count, at: "2026-01-15T01:00:00.000Z", category: "message", kind, from: null, to: null, sessionId: "s-a1", taskId: null, prior: null, next: null, ...more,
  subject: { kind: "message", id, title: null, link: null, ...more.subject } });

const input = (kind: string, id: string) => event(kind, id, { from: "as-b1", subject: { kind: "input" } as SchedEvent["subject"] });

test("a message is taken from where it is sent, once, whatever becomes of it later", () => {
  const first = withSaid([], [event("message.queued", "m", { from: "as-b1" }), event("message.processing", "m", { prior: "queued" }), event("message.queued", "m")]);
  assert.deepEqual(first, [{ id: "m", at: "2026-01-15T01:00:00.000Z", from: "as-b1", sessionId: "s-a1" }]);
  assert.equal(withSaid(first, [event("message.queued", "m", { from: "as-b1" }), event("message.cancelled", "m", { prior: "processing" })]).length, 1);
});

test("what one says straight into another's work is said as well: its words are kept elsewhere, unless it began a Turn or had to wait after all", () => {
  const all = withSaid([], [input("message.inserted", "i"), input("message.started", "s"), input("message.inserted", "w"), event("message.queued", "w", { from: "as-b1" })]);
  assert.deepEqual(all.map(({ id, inserted }) => [id, inserted ?? false]), [["i", true], ["s", false], ["w", false]]);
  // It waited and was then put in before its turn came: it goes in under a name of its own, and what waited is taken back; read together or one after the other.
  const waits = event("message.queued", "q", { from: "as-b1" }), early = [input("message.inserted", "early"), event("message.cancelled", "q", { prior: "queued" })]; assert.deepEqual(withSaid([], [waits, ...early]).map(({ id }) => id), ["early"]); assert.deepEqual(withSaid(withSaid([], [waits]), early).map(({ id }) => id), ["early"]);
});

test("taken back before it was read, or sent on under another name, it is not said twice nor at all", () => {
  const waiting = withSaid([], [event("message.queued", "old", { from: "as-b1" }), event("message.queued", "back", { from: "as-b1" })]);
  // To the Session that took over; and one that was waiting is said now.
  assert.deepEqual(withSaid(waiting, [event("message.cancelled", "old", { prior: "queued" }), event("message.queued", "new", { from: "as-b1", sessionId: "s-a2" }), event("message.cancelled", "back", { prior: "queued" })]).map(({ id }) => id), ["new"]);
  assert.deepEqual(withSaid(waiting, [input("message.inserted", "i"), event("message.cancelled", "old", { prior: "queued" })]).map(({ id }) => id), ["back", "i"]);
});

test("with squads a line is a squad: what stays in it, what goes to another, to the lead, to this person", () => {
  const squads = [{ name: "a", title: "甲组", lead: "a1", members: ["a1", "a2"] }, { name: "b", title: "乙组", lead: null, members: ["b1"] }];
  const all = [said("a1", "a2"), said("a2", "a1"), said("a2", "lead"), said("a1", "b1"), said("solo", "lead"), said("lead", "a1")];
  const decisions = { items: [{ kind: "decision_request", id: "q", title: "买不买", detail: "", proposedBy: "as-a1", at: "2026-01-15T03:00:00.000Z", taskId: null, options: [], version: 1 }] } as unknown as Parameters<typeof heardToday>[0]["decisions"];
  const today = heard(all, { file: file(squads), decisions });
  assert.deepEqual(counts(today), [["squad:a", 2, 1, 1, 1], ["squad:b", 0, 0, 0, 0], ["solo", 0, 0, 1, 0]], "the lead's own words are in the list, and in no line: they go down, not up");
  assert.deepEqual(today.rows.map(row => row.squad), ["甲组", "乙组", null]); assert.equal(today.all.length, 7); assert.deepEqual(today.rows.map(row => row.waits), [1, 0, 0]); assert.deepEqual([today.outside, today.shared], [0, 0]);
});

test("with no squads a line is one agent, in the order of the list; one that said nothing has none", () =>
  assert.deepEqual(counts(heard([said("b1", "a1"), said("a1", "lead"), said("a1", "a2"), said("lead", "b1")])), [["a1", 0, 1, 1, 0], ["b1", 0, 1, 0, 0]]));

test("what this person says and what the service sends by itself are not counted; who is not of the team is counted apart, not guessed", () => {
  const today = heard([{ ...said("a1", "a2"), from: "as-me" }, { ...said("a1", "lead"), from: "as-service" }, { ...said("a1", "a2"), from: "as-stranger" }, { ...said("a1", "a2"), sessionId: "s-gone" }, said("a1", "a1")]);
  assert.deepEqual([today.all.length, today.rows.length, today.outside, today.shared], [0, 0, 2, 0]);
  // A Session that was changed for another today is still known by whose it was.
  assert.deepEqual(counts(heard([{ ...said("a1", "a2"), sessionId: "s-gone" }], { day: { owners: { "s-gone": "lead" }, said: [{ ...said("a1", "a2"), sessionId: "s-gone" }] } })), [["a1", 0, 0, 1, 0]]);
});

test("an identity is somebody's when only one signs with it", () => {
  const two = [member("x", { roleId: "r", sessionIds: ["sx"] }), member("y", { roleId: "r", sessionIds: ["sy"] })];
  const signs = (list: object[]) => [...signers(two, { members: list as TeamFile["members"], sender: null, squads: [], lines: [], leadersHear: null })];
  assert.deepEqual(signs([{ name: "x", roleId: "r", actorId: "as-x", sessionId: "sx" }, { name: "y", roleId: "r", actorId: "as-y", sessionId: "sy" }]), [["as-x", "x"], ["as-y", "y"]]);
  assert.deepEqual(signs([{ name: "x", roleId: "r", actorId: "both", sessionId: "sx" }, { name: "y", roleId: "r", actorId: "both", sessionId: "sy" }]), []);
  assert.deepEqual(signs([{ name: "x", roleId: "r", actorId: "as-x", sessionId: null }]), [], "two seats of the role, and it is not said which");
});

test("one written down under the role of another, with a Session of its own that no seat has, is not that other", () => {
  const list = [member("lead", { lead: true, chat: { seatId: "seat" }, sessionId: "s-now", sessionIds: ["s-now", "s-before"] })], one = (name: string, sessionId: string | null): TeamFile["members"][number] => ({ name, roleId: "role-lead", actorId: `as-${name}`, sessionId });
  const written = (...of: Array<ReturnType<typeof one>>): TeamFile => ({ members: of, sender: null, squads: [], lines: [], leadersHear: null }), who = (...of: Array<ReturnType<typeof one>>) => [[...signers(list, written(...of))], [...seatsOf(list, written(...of)).keys()]];
  assert.deepEqual(who(one("lead", "s-now"), one("check", "s-check")), [[["as-lead", "lead"]], ["lead"]]);
  // Taken up under that role, it is among the Sessions of the other in the list; the one that is talked to is the other's all the same.
  assert.deepEqual(who(one("check", "s-before"), one("lead", "s-now")), [[["as-lead", "lead"]], ["lead"]]);
  // The Session of the other was changed since: the one the queue of the role goes to is it, or the one that signs with its name; else it is not told which, as it was.
  const [gone, check] = [one("top", "s-gone"), one("check", "s-before")];
  assert.deepEqual(who(check, { ...gone, primary: true as const }), [[["as-top", "lead"]], ["top"]]); assert.deepEqual(who(check, { ...gone, actorId: "lead" }), [[["lead", "lead"]], ["top"]]); assert.deepEqual(who(check, gone)[1], ["check", "top"]);
  // Two Sessions that sign alike are one to whoever reads the list.
  assert.deepEqual(who(one("lead", "s-now"), { ...one("lead-2", "s-other"), actorId: "as-lead" }), [[["as-lead", "lead"]], ["lead", "lead-2"]]);
  // Its Session was changed since the file was written: with nobody else to be it, it is still the one of that role.
  assert.deepEqual(who(one("lead", "s-gone")), [[["as-lead", "lead"]], ["lead"]]);
});

test("with no seat, the Session one is talked to in is only the last that did something, and tells nobody", () => {
  const list = [member("lead", { lead: true, chat: { sessionKey: "owned:s-check" }, sessionId: "s-check", sessionIds: ["s-check", "s-lead"] })], one = (name: string, more: object = {}): TeamFile["members"][number] => ({ name, roleId: "role-lead", actorId: `as-${name}`, sessionId: `s-${name}`, ...more });
  const who = (...of: Array<ReturnType<typeof one>>) => [...seatsOf(list, { members: of, sender: null, squads: [], lines: [], leadersHear: null }).keys()];
  assert.deepEqual(who(one("check"), one("lead", { primary: true })), ["lead"]); assert.deepEqual(who(one("check"), one("top", { actorId: "lead" })), ["top"]); assert.deepEqual(who(one("check"), one("lead")), ["check", "lead"], "nothing tells which: both, as it was");
});

test("who only works under the role of another is not that other: what is said to them, by them and asked by them is counted as of nobody here", () => {
  const list = members.map(one => one.id === "lead" ? { ...one, chat: { seatId: "seat" }, sessionIds: ["s-lead", "s-check"] } : one) as TeamMember[], filed: TeamFile = { ...file(), members: [...members.map(({ id }) => signed(id, { sessionId: `s-${id}` })), { ...signed("check"), roleId: "role-lead", sessionId: "s-check" }] };
  const asks = { items: [{ kind: "decision_request", id: "q", title: "买不买", detail: "", proposedBy: "as-check", at: "2026-01-15T03:00:00.000Z", sessionId: "s-check" }] } as unknown as Parameters<typeof heardToday>[0]["decisions"];
  const today = heard([], { members: list, file: filed, decisions: asks, day: { owners: { "s-check": "lead" }, said: [said("lead", "check"), said("check", "lead"), said("a1", "check"), said("a1", "lead")] } });
  assert.deepEqual([today.all.map(({ from, to }) => [from, to]), today.outside, today.shared], [[["a1", "lead"]], 4, 0]);
});

test("one of two seats of a role had another Session this morning, which the file still names: what was said to it there was said to it", () => {
  const seat = (id: string, sessionId: string) => member(id, { roleId: "r", chat: { seatId: id }, sessionId, sessionIds: [sessionId] }), list = [member("lead", { lead: true }), seat("x", "s-new"), seat("y", "s-y")];
  const filed: TeamFile = { ...file(), members: [signed("lead"), signed("x", { roleId: "r", sessionId: "s-old" }), signed("y", { roleId: "r", sessionId: "s-y" })] };
  const today = heard([], { members: list, file: filed, day: { owners: { "s-old": "x" }, said: [{ ...said("lead", "x"), sessionId: "s-old" }, { ...said("y", "x"), sessionId: "s-old" }] } });
  assert.deepEqual([today.all.map(({ from, to }) => [from, to]).sort(), today.outside], [[["lead", "x"], ["y", "x"]], 0]);
});

test("a question is of the day it was asked on, also when it was answered since; with no time of asking it is left out", () => {
  const closed = (id: string, askedAt?: string) => ({ id, title: id, question: "", state: "answered", proposedBy: "as-a1", sessionId: "s-b1", at: "2026-01-15T05:00:00.000Z", ...askedAt && { askedAt } });
  const today = heard([], { decisions: { items: [], recentlyAnswered: [closed("今天问的", "2026-01-15T04:00:00.000Z"), closed("昨天问的", "2026-01-14T04:00:00.000Z"), closed("旧服务")] } as unknown as Parameters<typeof heardToday>[0]["decisions"] });
  assert.deepEqual(today.all.map(one => [one.from, one.to, one.asked, one.at]), [["b1", null, { words: "今天问的", state: "answered" }, "2026-01-15T04:00:00.000Z"]], "the Session that asked tells whose it was");
});

test("what a message begins with is told without the marks it is written with, and not all of a long one", () => {
  assert.deepEqual(["## 磁盘满了\n要清", "\n\n- **测试库** 起不来", "1. 先看 `log`", "---\n> 说一句", "```\n", "3 个群都在问", "```ts\nconst a = 1\n```", "- [ ] 磁盘满了", "[看这里](https://example.com) 的第二条"].map(firstLine), ["磁盘满了", "测试库 起不来", "先看 log", "说一句", "", "3 个群都在问", "const a = 1", "磁盘满了", "看这里 的第二条"]);
  assert.equal(firstLine("长".repeat(500)).length, 201);
});

/** Four seats of one role, who sign alike, and who belongs together with them. */
const alike = (squads: Written[], more: Partial<TeamMember>[] = []) => {
  const seats = ["g1", "g2", "g3", "g4"], list = [members[0]!, members[1]!, ...seats.map((id, n) => member(id, { roleId: "r", chat: { seatId: id }, ...more[n] }))].filter(one => one.sessionIds.length > 0);
  return { members: list, file: { ...file(squads), members: [signed("lead"), signed("a1"), ...seats.map(id => signed(id, { roleId: "r", actorId: "both", sessionId: `s-${id}` }))] } as TeamFile };
};
const both = (to: string, at?: string) => ({ ...said("lead", to, at), from: "both" }), four = { name: "g", title: "代理组", lead: null, members: ["g1", "g2", "g3", "g4"] };
const asks = (more: object) => ({ items: [{ kind: "decision_request", id: "q", title: "买不买", detail: "", proposedBy: "both", at: "2026-01-15T03:00:00.000Z", ...more }] }) as unknown as Parameters<typeof heardToday>[0]["decisions"];

test("several who sign alike and all belong to one squad: what they say is that squad's, and which of them said it is not told", () => {
  const today = heard([both("lead"), both("lead"), both("a1"), said("lead", "g1"), said("a1", "g2")], { ...alike([four, { name: "a", title: "甲组", lead: "a1", members: ["a1"] }]), decisions: asks({}) });
  assert.deepEqual(counts(today), [["squad:g", 0, 1, 2, 1], ["squad:a", 0, 1, 0, 0]]); assert.deepEqual([today.outside, today.shared], [0, 0]); assert.equal(today.rows[0]!.waits, 1);
  assert.deepEqual(today.all.filter(one => one.from === null).map(({ squad, to }) => [squad, to]).sort(), [["g", "a1"], ["g", "lead"], ["g", "lead"], ["g", null]].sort());
  assert.deepEqual(today.all.filter(one => one.from !== null).map(({ from, squad }) => [from, squad]).sort(), [["a1", undefined], ["lead", undefined]]);
});

test("what they say to one another stays in their squad", () => {
  const today = heard([both("g1"), both("g3")], alike([four]));
  assert.deepEqual(counts(today), [["squad:g", 2, 0, 0, 0]]); assert.deepEqual([today.all.length, today.outside, today.shared], [2, 0, 0]);
  const one = alike([four]); assert.deepEqual(counts(heard([both("g1")], { ...one, members: one.members.filter(each => !each.lead) })), [["squad:g", 1, 0, 0, 0]], "with nobody in the list who leads, they are not taken for the lead");
});

test("not all of those who sign alike are of one squad, or one is not in the list, or the lead signs so too: whose words those were is not told, as before", () => {
  const apartFrom = (one: ReturnType<typeof alike>) => { const today = heard([both("lead"), both("g1"), both("g4")], { ...one, decisions: asks({}) }); return [today.all.length, today.rows.reduce((sum, row) => sum + row.own + row.others + row.lead + row.you, 0), today.outside, today.shared]; };
  const three = { ...four, members: ["g1", "g2", "g3"] }, none = [0, 0, 0, 4];
  assert.deepEqual(apartFrom(alike([three])), none, "the fourth is in no squad"); assert.deepEqual(apartFrom(alike([three, { name: "b", title: "乙组", lead: null, members: ["g4"] }])), none, "the fourth is in another"); assert.deepEqual(apartFrom(alike([])), none);
  const gone = alike([four], [{}, {}, {}, { sessionIds: [] }]), today = heard([both("lead"), both("g1")], gone);
  assert.equal(gone.members.length, 5); assert.deepEqual([today.all.length, today.outside, today.shared], [0, 0, 2], "written down, and not in the list");
  const led = alike([{ ...four, members: ["lead", ...four.members] }]); led.file.members = led.file.members.map(one => one.name === "lead" ? { ...one, actorId: "both" } : one); assert.deepEqual(apartFrom(led), none);
});

test("asked in a Session that is known and is none of theirs, it is not told to be their squad's: another may sign so who is not of the team", () => {
  const one = alike([four]), today = heard([], { ...one, decisions: asks({ sessionId: "s-gone" }) }); assert.deepEqual([today.all.length, today.outside, today.shared], [0, 0, 1]);
  const theirs = heard([], { ...one, decisions: asks({ sessionId: "s-g2" }) }); assert.deepEqual(theirs.all.map(({ from }) => from), ["g2"], "the Session tells which of them it was");
});

test("two that sign alike are still in their squad: what is said to them stays in it, and what they say is their squad's", () => {
  const list = [...members, member("a3")], written: TeamFile = { sender: null, members: list.map(({ id }) => signed(id, id === "a2" || id === "a3" ? { actorId: "both" } : {})), lines: [], leadersHear: null, squads: [squad({ name: "a", title: "甲组", lead: null, members: ["a1", "a2", "a3"] })] };
  assert.deepEqual([...squadOf(list, written)], [["a1", "a"], ["a2", "a"], ["a3", "a"]]);
  const decisions = { items: [{ kind: "decision_request", id: "q", title: "买不买", detail: "", proposedBy: "both", at: "2026-01-15T03:00:00.000Z", sessionId: "s-a2" }] } as unknown as Parameters<typeof heardToday>[0]["decisions"];
  const today = heard([said("a1", "a2"), said("a1", "a3"), { ...said("a2", "a1"), from: "both" }], { members: list, file: written, decisions });
  assert.deepEqual(counts(today), [["squad:a", 3, 0, 0, 1]], "the Session that asked tells whose the question was"); assert.deepEqual([today.outside, today.shared], [0, 0]);
  // Two written down for one line of the list: what one says to the other cannot be told from words to oneself.
  const twice = heard([{ ...said("b1", "b1"), from: "as-b1" }], { file: { ...file(), members: [...file().members, signed("b1", { name: "b2", actorId: "as-b2" })] } });
  assert.deepEqual([twice.all.length, twice.shared], [0, 1]);
});

test("only the lead spoke: it is among the latest, in no line, and nobody is said to be unknown", () => {
  const today = heard([said("lead", "a1"), said("lead", "b1")]);
  assert.deepEqual([today.rows.length, today.all.length, today.outside, today.shared], [0, 2, 0, 0]);
});

test("whatever waits for this person came to them, however it was asked; by whom it cannot be told, it is counted apart", () => {
  const at = "2026-01-15T03:00:00.000Z", decisions = { items: [{ kind: "task_question", id: "t", title: "哪一版", detail: "", proposedBy: "as-a1", at, taskId: "x", discussionId: "d", eventId: "t" }, { kind: "decision_request", id: "o", title: "外面问的", proposedBy: "as-stranger", at }],
    sessionQuestions: [{ id: "m", title: "选哪种", detail: "", proposedBy: "as-service", at, sessionId: "s-b1", turnId: null, version: 1, questions: [{}] }, { id: "n", title: "没有要答的", proposedBy: "as-b1", at, sessionId: "s-b1", questions: [] }] } as unknown as Parameters<typeof heardToday>[0]["decisions"];
  const today = heard([], { decisions });
  assert.deepEqual(today.rows.map(({ id, you, waits }) => [id, you, waits]), [["a1", 1, 1], ["b1", 1, 1]]); assert.equal(today.outside, 1);
});

test("what one of them asks in the middle of a Turn is its question, whoever began the Turn: this person, another of them, or nobody known", () => {
  const ask = (id: string, proposedBy: string, sessionId: string) => ({ id, title: id, detail: "", proposedBy, at: "2026-01-15T03:00:00.000Z", sessionId, turnId: null, version: 1, questions: [{}] });
  const today = heard([], { decisions: { items: [], sessionQuestions: [ask("我开的", "as-me", "s-a1"), ask("别人开的", "as-b1", "s-a2"), ask("我自己的会话", "as-me", "s-mine"), ask("不认得的会话", "as-b1", "s-nobody")] } as unknown as Parameters<typeof heardToday>[0]["decisions"] });
  // With the person's own Sessions read, it goes by them: one the service began a Turn in is theirs, one that is no longer of the team is left out and said so.
  const asked = { items: [], sessionQuestions: [ask("服务开的", "as-service", "s-mine"), ask("退下来的", "as-me", "s-gone")] } as unknown as Parameters<typeof heardToday>[0]["decisions"];
  assert.equal(heard([], { decisions: asked, mine: new Set(["s-mine"]) }).outside, 1); assert.equal(heard([], { decisions: asked }).outside, 1);
  assert.deepEqual(heard([], { decisions: { items: [], sessionQuestions: [ask("退下来的", "as-me", "s-gone")] } as never, mine: new Set() }).outside, 1);
  assert.deepEqual(today.all.map(one => [one.from, one.asked?.words]).sort(), [["a1", "我开的"], ["a2", "别人开的"]]); assert.deepEqual([today.outside, today.shared], [1, 0], "one's own session is no word of the team, and who began a Turn did not ask");
});

test("a Session read before its seat was there is found by the list as it is now", () => {
  const list = members.map(one => one.id === "a1" ? { ...one, sessionIds: [...one.sessionIds, "s-new"] } : one);
  const today = heardToday({ day: { said: [{ ...said("b1", "a1"), sessionId: "s-new" }], owners: { "s-new": "a role, not one of the list" } }, members: list, file: file(), decisions: null, me: "as-me", since: "2026-01-14T16:00:00.000Z" });
  assert.deepEqual([today.all.map(one => one.to), today.outside], [["a1"], 0]);
});
