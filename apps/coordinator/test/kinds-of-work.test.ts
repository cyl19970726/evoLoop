// What the list of the kinds of work says, from made-up facts. The queries behind it are tried in packages/adapter-postgres/test/kinds-of-work.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import type { DeliveryAnswer, TaskOfKind } from "@evoloop/adapter-postgres/kinds-of-work";
import type { TaskPlace } from "@evoloop/core/squads";
import { WorkflowService } from "@evoloop/core";
import { ConfigurationSectionClosed } from "../src/configuration-sections.js";
import { kindsOfWork, type KindsOfWorkDeps } from "../src/kinds-of-work/service.js";
import { buildServer } from "../src/server.js";

const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 10, day, hour)).toISOString(), HOUR = 3_600_000;
type Said = "used" | "failed" | "notUsed" | "pass" | "owner" | "good" | "bad";
const answer = (deliveryId: string, when: string, said: Said, by = "checker"): DeliveryAnswer => said === "good" || said === "bad" ? { deliveryId, at: when, by, use: said }
  : { deliveryId, at: when, by, result: said === "pass" ? "used" : said === "owner" ? "notUsed" : said, reviewVerdict: said === "pass" || said === "owner" ? said : null, conditionReview: undefined };
/** Begun at midnight, handed in an hour later, and so on: one list of answers for each time it was handed in. */
function work(method: string, day: number, handedIn: Said[][], more: Partial<TaskOfKind> = {}): TaskOfKind {
  const taskId = randomUUID(), ids = handedIn.map(() => randomUUID());
  return { method, taskId, title: `${method} ${day}`, flowName: null, begunAt: at(day), pageHash: "now", closedAt: null, deliveries: ids.map((deliveryId, i) => ({ deliveryId, at: at(day, 1 + i * 2), by: "maker", sessionId: "s-maker", failed: false })),
    answers: handedIn.flatMap((all, i) => all.map((said, n) => answer(ids[i]!, at(day, 2 + i * 2 + n), said))), ...more };
}
const place = (sessionId: string): TaskPlace => ({ owner: "nobody", handoff: null, assignment: { state: "accepted", target: { kind: "owned", sessionId }, recipientActorId: sessionId } });
const team = { members: ["a", "b", "c", "loose"].map(name => ({ name, roleId: `role-${name}`, actorId: `s-${name}`, sessionId: `s-${name}` })), squads: [{ name: "dev", title: "开发组", members: ["a", "b"] }, { name: "ops", members: ["c"] }] };
function read(tasks: TaskOfKind[], more: Partial<KindsOfWorkDeps> & { done?: Record<string, number>; unsorted?: number; whose?: (task: TaskOfKind) => string } = {}) {
  const { done = {}, unsorted = 0, whose = () => "s-a", ...deps } = more, newest = tasks.toSorted((x, y) => y.deliveries[0]!.at.localeCompare(x.deliveries[0]!.at));
  const counts = new Map<string, number>(); for (const task of tasks) counts.set(task.method, (counts.get(task.method) ?? 0) + 1);
  return kindsOfWork({ read: async (_project, act) => act({ team: { current: async () => ({ spec: team }) } } as never), pages: async () => ({ items: [{ name: "fix", title: "改软件", contentHash: "now", changedAt: at(1) }] }), ownSessionsOfOthers: async () => [],
    facts: async () => ({ asOf: at(30), unsorted, tasks: newest, done: new Map([...counts, ...Object.entries(done)]) }),
    places: async (_project, ids) => new Map(newest.filter(task => ids.includes(task.taskId)).map(task => [task.taskId, place(whose(task))])), ...deps }, "p");
}
const one = async (...args: Parameters<typeof read>) => (await read(...args)).items.find(item => item.name === "fix")!;

test("each of the last eight says whether it was right at once, sent back, or not judged yet, the oldest first", async () => {
  const cases: Array<[Said[][], Partial<TaskOfKind>, string, number | null]> = [
    [[["used"]], {}, "right", 2 * HOUR], [[["failed"], ["used"]], {}, "back", 4 * HOUR], [[["used", "bad"]], {}, "back", null], [[["good"]], {}, "right", 2 * HOUR],
    // Waiting for the owner, or passed by a reviewer and tried by nobody, is no answer yet.
    [[["owner"]], {}, "unjudged", null], [[["pass"]], {}, "unjudged", null], [[[]], {}, "unjudged", null],
    [[[]], { closedAt: at(8, 5) }, "right", 5 * HOUR], [[["used"]], { begunAt: null }, "right", null], [[["used"]], { begunAt: at(8, 1) }, "right", null],
    // Tried again once it was merged: it took until then. Real use waits for its day, and does not count into it.
    [[["used", "used"]], {}, "right", 3 * HOUR], [[["used", "good"]], {}, "right", 2 * HOUR],
    // Sent back and found right after all, the same Delivery: the last word counts, closed or not. Sent back again: not yet.
    [[["used", "failed", "used"]], {}, "back", 4 * HOUR], [[["used", "failed", "used"]], { closedAt: at(8, 8) }, "back", 4 * HOUR], [[["used", "failed"]], {}, "back", null],
    // Another one was handed in since, and nobody has looked at it.
    [[["used"], []], {}, "unjudged", null],
  ];
  for (const [i, [handedIn, more, result, tookMs]] of cases.entries()) {
    const { recent: [found] } = await one([work("fix", 8, handedIn, more)]); assert.deepEqual([found!.result, found!.tookMs, found!.at], [result, tookMs, at(8, 1)], `case ${i}`);
  }
  // Within one moment the order they were recorded in counts.
  const atOnce = work("fix", 8, [["failed", "used"]]); atOnce.answers[1]!.at = atOnce.answers[0]!.at; assert.equal((await one([atOnce])).recent[0]!.tookMs, 2 * HOUR);
  // Whoever made it said it does not work: the next one was not right at once.
  const twice = work("fix", 9, [[], ["used"]]); twice.deliveries[0]!.failed = true; assert.equal((await one([twice])).recent[0]!.result, "back");
  const many = await one(Array.from({ length: 11 }, (_, i) => work("fix", i + 2, [["used"]]))); assert.deepEqual([many.done, many.recent.map(item => item.title)], [11, Array.from({ length: 8 }, (_, i) => `fix ${i + 5}`)]);
});

test("how sure it is goes by what was judged of the work that was given the page as it is now", async () => {
  const days = (from: number, ...said: Said[]) => said.map((what, i) => work("fix", from + i, what === "failed" ? [["failed"], ["used"]] : [[what]])), right = Array<Said>(6).fill("used"), says = async (...tasks: TaskOfKind[]) => (await one(tasks)).standing;
  assert.equal(await says(...days(2, ...right.slice(2))), "exploring", "four times");
  assert.equal(await says(...days(2, ...right)), "steady"); assert.equal(await says(...days(2, "failed", ...right)), "steady", "before those six it was not");
  assert.equal(await says(...days(2, ...right.slice(1), "failed")), "trying"); assert.equal(await says(...days(2, ...right.slice(1), "owner")), "trying", "five, and one nobody has judged");
  assert.equal(await says(...days(2, ...right, "owner")), "steady", "that one says nothing against it");
  // Handed in long after the page was changed, by a Run that was given the one before; and one of which nobody wrote down what it was given.
  for (const pageHash of ["before", null]) { const all = days(2, ...right); all[5]!.pageHash = pageHash; assert.equal(await says(...all), "trying"); assert.equal(await says(...days(20, "used"), ...all), "steady", "six others were"); }
  const read = async (contentHash: string, changedAt: string | null) => { const found = await one(days(2, ...right), { pages: async () => ({ items: [{ name: "fix", title: "改软件", contentHash, changedAt }] }) }); return [found.standing, found.pageChangedAt]; };
  assert.deepEqual([await read("newer", at(1)), await read("now", null)], [["trying", at(1)], ["steady", null]]);
  const without = async (count: number) => (await one(days(2, ...right.slice(0, count)), { pages: async () => ({ items: [] }) })).standing; assert.deepEqual([await without(6), await without(4)], [null, "exploring"], "no page to go by");
});

test("who did the last one that was judged and who judged it; the time in the middle; the squad that has them all", async () => {
  const tasks = [work("fix", 2, [["used"]]), work("fix", 3, [["failed"], [], ["used"]]), work("fix", 4, [["owner"]])]; tasks[1]!.deliveries[2]!.by = "second"; tasks[1]!.answers.at(-1)!.by = "you";
  const found = await one(tasks); assert.deepEqual(found.people, { did: { actorId: "second", sessionId: "s-maker" }, checked: { actorId: "you" } }); assert.equal(found.usualMs, 4 * HOUR, "between two hours and six");
  assert.deepEqual((await one(tasks, { ownSessionsOfOthers: async (_project, ids) => ids })).people!.did, { actorId: "second", sessionId: null }, "a Session somebody else opened for themself is not told");
  assert.deepEqual((await one([work("fix", 2, [[]], { closedAt: at(2, 5) })])).people, { did: { actorId: "maker", sessionId: "s-maker" }, checked: null }, "closed, and nobody wrote down that it was tried");
  assert.deepEqual((await one([work("fix", 2, [["pass"]], { closedAt: at(2, 5) })])).people!.checked, { actorId: "checker" }, "closed on a review alone");
  const twice = work("fix", 2, [["used", "failed", "used"]]); twice.answers[2]!.by = "third"; assert.deepEqual((await one([twice])).people!.checked, { actorId: "third" });
  assert.deepEqual([(await one([tasks[2]!])).people, (await one([tasks[2]!])).usualMs], [null, null]);
  // Of the one that is sent back and not handed in again: whoever sent it back.
  assert.deepEqual((await one([work("fix", 2, [["failed"]])])).people!.checked, { actorId: "checker" });
  const squadOf = async (...whose: string[]) => (await one(tasks, { whose: task => whose[tasks.indexOf(task)]! })).squads.map(squad => squad.title ?? squad.name);
  assert.deepEqual([await squadOf("s-a", "s-b", "s-a"), await squadOf("s-c", "s-c", "s-c")], [["开发组"], ["ops"]]);
  assert.deepEqual([await squadOf("s-a", "s-c", "s-a"), await squadOf("s-a", "s-loose", "s-a")], [["开发组", "ops"], ["开发组"]], "two squads, and one Task of none"); assert.deepEqual(await squadOf("s-loose", "s-loose", "s-loose"), []);
});

test("a kind without a Task is listed after the others, one whose page is gone keeps its short name, and an improvement of the team is no such kind", async () => {
  const page = (name: string) => ({ name, title: `「${name}」`, contentHash: "now", changedAt: null });
  const all = await read([work("fix", 2, [["used"]]), work("gone", 3, [["used"]]), work("method-improve-one-thing", 4, [["used"]])], { unsorted: 7, pages: async () => ({ items: ["new-one", "fix", "method-improve-one-thing"].map(page) }) });
  assert.deepEqual([all.items.map(item => [item.name, item.title, item.done]), all.unsorted, all.asOf, "pagesUnread" in all], [[["gone", "gone", 1], ["fix", "「fix」", 1], ["new-one", "「new-one」", 0]], 7, at(30), false]);
  assert.deepEqual(all.items[2], { name: "new-one", title: "「new-one」", pageChangedAt: null, squads: [], people: null, done: 0, recent: [], usualMs: null, standing: "exploring" });
});

test("pages that cannot be read are said, not passed off as none; when it is not known which pages count, nothing is told", async () => {
  const none = await read([work("fix", 2, [["used"]])], { pages: async () => ({ items: [], unread: true }) }); assert.deepEqual([none.pagesUnread, none.items.map(item => item.title)], [true, ["fix"]]);
  await assert.rejects(read([], { pages: async () => { throw new ConfigurationSectionClosed("workRules"); } }), ConfigurationSectionClosed);
});

test("only a member of the project is told, and nothing may be asked beside it", async t => {
  const token = "k".repeat(40), other = "o".repeat(40), project = randomUUID(), service = new WorkflowService({ uow: { read: async (_project: string, act: (reader: unknown) => unknown) => act({ getProject: async () => ({ id: project, title: "p", createdAt: at(1) }) }) } } as never);
  const app = await buildServer({ service, credentials: [{ token, actorId: "me", projectIds: [project], permissions: ["task"] }, { token: other, actorId: "them", projectIds: [randomUUID()], permissions: ["task"] }],
    kindsOfWork: { read: async () => null, pages: async () => ({ items: [] }), places: async () => new Map(), facts: async () => ({ asOf: at(30), done: new Map(), unsorted: 2, tasks: [] }) } } as never); t.after(() => app.close());
  const ask = async (who: string, query = "") => app.inject({ url: `/api/projects/${project}/kinds-of-work${query}`, headers: { authorization: `Bearer ${who}` } });
  const mine = await ask(token); assert.equal(mine.statusCode, 200, mine.body); assert.deepEqual(mine.json(), { asOf: at(30), items: [], unsorted: 2 });
  assert.equal((await ask(other)).statusCode, 403); assert.equal((await ask(token, "?day=1")).statusCode, 400);
});
