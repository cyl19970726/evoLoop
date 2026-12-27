// How often something happened before a change and after it: what is counted, who may ask, and what each asker may open. All names and times are made up.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { NumbersTooSlow, type DeliveryJudged, type NumbersReads, type NumbersWindow, type WorkRecorded, type WorkStep } from "@evoloop/adapter-postgres/numbers";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../src/configuration-sections.js";
import { numbersAccess, type NumbersSettings } from "../src/numbers/access.js";
import { numbers, SHOWN, windowsOf, type NumbersDeps, type NumbersQuery } from "../src/numbers/service.js";
import { inHand, stalledWork } from "../src/numbers/work.js";
import { buildServer } from "../src/server.js";

const projectId = randomUUID(), now = "2026-12-20T00:00:00.000Z";
const day = (n: number, hour = 0) => `2026-12-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
/** Before: 12-01 to 12-09. After: 12-12 to 12-20. */
const asked = { installed: day(9), checked: day(12) };
const reader: Principal = { actorId: "reader", projectIds: [projectId], permissions: ["task", "session"] };

// ---- the two stretches ----

test("before is as long as after, ends where it was installed, and what lies between counts for neither", () => {
  assert.deepEqual(windowsOf(asked, now), { before: { from: day(1), to: day(9) }, after: { from: day(12), to: day(20) } });
  const long = windowsOf({ installed: "2026-06-01T08:00:00+08:00", checked: "2026-06-01T08:00:00+08:00" }, now);
  assert.deepEqual(long.after, { from: "2026-06-01T00:00:00.000Z", to: "2026-08-30T00:00:00.000Z" }, "ninety days at most");
  assert.deepEqual(long.before, { from: "2026-03-03T00:00:00.000Z", to: "2026-06-01T00:00:00.000Z" });
  assert.throws(() => windowsOf({ installed: day(12), checked: day(9) }, now), /不能早于/);
  assert.throws(() => windowsOf({ installed: day(12), checked: now }, now), /还没到/);
});

// ---- in whose hands ----

const task = "task-a", session = "session-a", other = "session-b";
const step = (kind: WorkStep["kind"], at: string, sessionId: string | null = session, taskId = task) => ({ taskId, at, kind, ...(kind === "dispatched" ? { sessionId } : {}) }) as WorkStep;
const after: NumbersWindow = { from: day(12), to: day(20) }, before: NumbersWindow = { from: day(1), to: day(9) };
const stall = (from: string, to: string | null, sessionId = session, cause = "recovery_blocked") => ({ sessionId, cause, from, to });
const stalled = (steps: WorkStep[], stalls: WorkRecorded["stalls"] = [], startFailures: WorkRecorded["startFailures"] = [], window = after) => stalledWork({ steps, stalls, startFailures }, window);

test("a Task is sent out again only when nobody has it or somebody else gets it", () => {
  const at = (steps: WorkStep[]) => inHand(steps).sent.map(one => one.at);
  assert.deepEqual(at([step("dispatched", day(12)), step("dispatched", day(13)), step("dispatched", day(14))]), [day(12)], "a confirmation and a started Run are the same sending");
  assert.deepEqual(at([step("dispatched", day(12)), step("dispatched", day(13), other)]), [day(12), day(13)], "somebody else");
  assert.deepEqual(at([step("dispatched", day(12)), step("released", day(13)), step("dispatched", day(14))]), [day(12), day(14)]);
  assert.deepEqual(at([step("dispatched", day(12)), step("delivered", day(13)), step("sentBack", day(14)), step("dispatched", day(15))]), [day(12)], "sent back it is in the same hands");
  assert.deepEqual(at([step("dispatched", day(12)), step("delivered", day(13)), step("dispatched", day(15))]), [day(12), day(15)], "handed in, and sent out once more");
  assert.deepEqual(at([step("dispatched", day(15)), step("dispatched", day(12))]), [day(12)], "in the order of time, however they come");
  assert.deepEqual(at([step("dispatched", day(12)), step("delivered", day(14)), step("dispatched", day(14))]), [day(12)], "a Run and what it delivered in one moment");
});

test("work stood still when its Session did while it was in hand", () => {
  const out = step("dispatched", day(12));
  const hit = (steps: WorkStep[], one: ReturnType<typeof stall>) => stalled(steps, [one]).hits.map(found => [found.causes, found.open]);
  assert.deepEqual(hit([out], stall(day(13), day(14))), [[["recovery_blocked"], false]]);
  assert.deepEqual(hit([out], stall(day(13), null)), [[["recovery_blocked"], true]], "it still does");
  assert.deepEqual(hit([out], stall(day(11), day(13))), [[["recovery_blocked"], false]], "sent to one that stood still already");
  assert.deepEqual(hit([out], stall(day(10), day(12))), [], "over before it was sent");
  assert.deepEqual(hit([out], stall(day(13), day(14), other)), [], "another Session");
  assert.deepEqual(hit([out, step("delivered", day(13))], stall(day(13), null)), [], "handed in by then");
  assert.deepEqual(hit([out, step("delivered", day(13)), step("sentBack", day(15))], stall(day(16), null)), [[["recovery_blocked"], true]], "sent back, and in hand again");
  assert.deepEqual(hit([out, step("delivered", day(13)), step("sentBack", day(15))], stall(day(14), day(15))), [], "while others looked at it");
  assert.deepEqual(hit([out, step("closed", day(14))], stall(day(13), null)), [[["recovery_blocked"], false]], "the Session still stands, the Task no longer waits for it");
  assert.deepEqual(hit([out, step("released", day(13)), step("sentBack", day(14))], stall(day(15), null)), [], "nobody has it after a release");
  assert.deepEqual(hit([step("dispatched", day(12), null)], stall(day(13), null)), [], "handed to somebody outside");
  // What somebody else delivered before is sent back while this one has it: it stays where it is.
  const passedOn = [out, step("delivered", day(13)), step("dispatched", day(14), other), step("sentBack", day(15))];
  assert.deepEqual([hit(passedOn, stall(day(16), null)), hit(passedOn, stall(day(16), null, other))], [[], [[["recovery_blocked"], true]]]);
});

test("both numbers go by when the work was sent out, and one is part of the other", () => {
  // Sent out before, stood still long after: it belongs to before.
  const early = [step("dispatched", day(5))], late = [stall(day(15), null)];
  assert.deepEqual([stalled(early, late).of, stalled(early, late).hits.length], [0, 0]);
  assert.deepEqual([stalled(early, late, [], before).of, stalled(early, late, [], before).hits.length], [1, 1]);
  // Sent out on both sides it is counted on both, once each.
  const twice = [step("dispatched", day(5)), step("released", day(6)), step("dispatched", day(13)), step("released", day(14)), step("dispatched", day(15))];
  assert.deepEqual([stalled(twice, [], [], before).of, stalled(twice).of], [1, 1]);
  const both = stalled(twice, [stall(day(13), day(14)), stall(day(16), null, session, "queue_overdue")]);
  assert.deepEqual([both.of, both.hits.length, both.hits[0]!.causes, both.hits[0]!.at], [1, 1, ["recovery_blocked", "queue_overdue"], day(15)]);
  assert.equal(stalled([step("dispatched", day(12))], [stall(day(13), null), stall(day(13), day(14))]).hits[0]!.open, true, "one that is over does not end the other");
  // In the gap between the two it is in neither.
  const gap = [step("dispatched", day(10))];
  assert.deepEqual([stalled(gap, late).of, stalled(gap, late, [], before).of], [0, 0]);
  // The first moment of a stretch is in it, its last is not.
  assert.deepEqual([stalled([step("dispatched", day(12))]).of, stalled([step("dispatched", day(20))]).of], [1, 0]);
});

test("work that never got a Turn is sent out too, and three failed starts are standing still", () => {
  const failed = [{ sessionId: session, taskId: task, cause: "BUSINESS_IDENTITY_UNBOUND", at: day(13) }];
  assert.deepEqual(stalled([step("dispatched", day(12))], [], failed).hits, [{ taskId: task, at: day(12), sessionId: session, causes: ["BUSINESS_IDENTITY_UNBOUND"], open: false }]);
  assert.equal(stalled([step("dispatched", day(5))], [], failed).hits.length, 0, "of a sending before");
  assert.equal(stalled([step("dispatched", day(12), session, "task-b")], [], failed).hits.length, 0, "of another Task");
  assert.equal(stalled([step("dispatched", day(14))], [], failed).hits.length, 0, "it failed before it was sent out");
});

test("a Session that stood still with no work in hand is said beside it, and is in no share", () => {
  const found = stalled([step("dispatched", day(12))], [stall(day(13), day(14), other), stall(day(11), day(12), other), stall(day(13), day(14))]);
  assert.deepEqual([found.of, found.hits.length, found.idle], [1, 1, 1]);
});

// ---- the answer ----

type Fake = Partial<{ [Name in keyof NumbersReads]: NumbersReads[Name] }>;
const answer = (query: Partial<NumbersQuery> & { measure: NumbersQuery["measure"] }, reads: Fake, extra: Partial<NumbersDeps> = {}, who = reader) => numbers({
  store: () => ({ at: work => work(reads as NumbersReads) }), mayOpenTask: async () => true, mayOpenSession: async () => true, now: () => now, ...extra }, who, projectId, { ...asked, ...query });
const inAfter = (window: NumbersWindow) => window.from === day(12);
const turns = (value: Partial<Awaited<ReturnType<NumbersReads["platformTurns"]>>>) => ({ of: 0, unreadable: 0, unseen: 0, hits: [], ...value });
const hit = (n: number, at: string, times = 1) => ({ sessionId: `session-${n}`, turnId: `turn-${n}`, at, times });
const code = "ORDER_LOCKED";

test("platform rejections: Turns, not times, and out of how many", async () => {
  const seen: string[] = [];
  const found = await answer({ measure: "platform-rejections", code }, { platformSince: async () => day(1), platformTurns: async (window, wanted) => {
    seen.push(wanted);
    return inAfter(window) ? turns({ of: 30, hits: [hit(1, day(14))] }) : turns({ of: 40, unreadable: 2, unseen: 3, hits: [hit(2, day(3), 4), hit(3, day(2))] }); } });
  assert.deepEqual(seen, [code, code]);
  assert.deepEqual([found.before!.of, found.before!.hit, found.after!.of, found.after!.hit], [40, 2, 30, 1]);
  assert.equal(found.before!.words, "40 轮跟平台打过交道，2 轮退过，一共退了 5 次；另有 2 轮读不出来；另有 3 轮没看过");
  assert.deepEqual(found.before!.items[0], { sessionId: "session-2", turnId: "turn-2", at: day(3), times: 4 });
  assert.equal(found.words.length, 2, "eight days are enough, and it was written down all along");
});

test("not met, not known and too few days are three things, and none of them is 0", async () => {
  const platform = (since: string | null, value: Parameters<typeof turns>[0]) => answer({ measure: "platform-rejections", code }, { platformSince: async () => since, platformTurns: async () => turns(value) });
  const none = await platform(day(1), {});
  assert.deepEqual([none.after!.state, none.after!.hit, none.after!.words], ["notMet", null, "还没碰上"]);
  const blind = await platform(day(1), { unreadable: 2 });
  assert.deepEqual([blind.after!.state, blind.after!.hit, blind.after!.words], ["unread", null, "读不到；另有 2 轮读不出来"]);
  assert.equal((await platform(null, {})).after!.state, "unread", "nobody ever looked");
  const later = await platform(day(12), { of: 5 });
  assert.deepEqual([later.before!.state, later.before!.hit, later.after!.state, later.after!.hit], ["unread", null, "counted", 0], "before it was written down, none is no answer");
  assert.match(later.words.at(-1)!, /才开始记，以前有没有不知道/);
  const short = await numbers({ store: () => ({ at: work => work({ platformSince: async () => day(1), platformTurns: async () => turns({ of: 1 }) } as unknown as NumbersReads) }),
    mayOpenTask: async () => true, mayOpenSession: async () => true, now: () => day(15) }, reader, projectId, { ...asked, measure: "platform-rejections", code });
  assert.ok(short.words.includes("才几天：后一段不满 7 天。"));
});

const delivery = (n: number, observations: Array<Partial<DeliveryJudged["observations"][number]>>, more: Partial<DeliveryJudged> = {}): DeliveryJudged => ({ deliveryId: `delivery-${n}`, taskId: `task-${n}`, title: `第 ${n} 件`,
  at: day(14), flowName: null, observations: observations.map(one => ({ result: "used", reviewVerdict: null, conditionReview: null, reason: "", ...one })), ...more });

test("Deliveries sent back: each once, however many judged it, and who has not been judged is said", async () => {
  const unchecked = { result: "notUsed" as const, conditionReview: { results: [{ number: 1, result: "notChecked" }] } };
  const all = [delivery(1, [{ result: "failed", reason: "打不开" }, { result: "notUsed", reviewVerdict: "changes", reason: "少一格" }, { result: "failed", reason: "打不开" }]),
    delivery(2, [{ result: "failed", reason: "看错了" }, { result: "used" }]), delivery(3, [{ result: "used" }]), delivery(4, []),
    delivery(5, [{ result: "notUsed", reviewVerdict: "owner", reason: "等人定" }]), delivery(6, [unchecked]), delivery(7, [unchecked], { flowName: "检查" })];
  const found = await answer({ measure: "deliveries-sent-back" }, { deliveries: async window => inAfter(window) ? all : [] });
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.words], [7, 3, "交了 7 份，3 份被打回；另有 3 份还没判"]);
  assert.deepEqual(found.after!.items.map(item => [item.deliveryId, item.reasons]), [["delivery-1", ["打不开", "少一格"]], ["delivery-2", ["看错了"]], ["delivery-7", []]]);
  assert.equal(found.before!.words, "还没碰上");
  const nobody = await answer({ measure: "deliveries-sent-back" }, { deliveries: async () => [delivery(4, []), delivery(5, [])] });
  assert.deepEqual([nobody.after!.state, nobody.after!.hit, nobody.after!.words], ["unjudged", null, "没人看过；另有 2 份还没判"]);
});

test("the first line of a reason, and the Task's name, are for whoever may open the Task; the count is for everybody", async () => {
  const reads: Fake = { deliveries: async () => [delivery(1, [{ result: "failed", reason: "客户甲说打不开" }]), delivery(2, [{ result: "failed", reason: "看得见的" }])] };
  const found = await answer({ measure: "deliveries-sent-back" }, reads, { mayOpenTask: async (_who, _project, taskId) => taskId === "task-2" });
  assert.deepEqual([found.after!.hit, found.after!.hidden, found.after!.items.map(item => item.taskId)], [2, 1, ["task-2"]]);
  assert.match(found.after!.words, /有 1 件你看不了/);
  assert.doesNotMatch(JSON.stringify(found), /客户甲|第 1 件|task-1/);
});

test("a Turn is listed for whoever may open its Session; a Task without the Session's name for whoever may not", async () => {
  const one = await answer({ measure: "platform-rejections", code }, { platformSince: async () => day(1), platformTurns: async () => turns({ of: 3, hits: [hit(1, day(14)), hit(2, day(13))] }) },
    { mayOpenSession: async (_who, _project, sessionId) => sessionId === "session-2" });
  assert.deepEqual([one.after!.hit, one.after!.hidden, one.after!.items.map(item => item.sessionId)], [2, 1, ["session-2"]]);
  assert.doesNotMatch(JSON.stringify(one), /session-1|turn-1/);
  const work: Fake = { stallsSince: async () => day(1), work: async () => ({ steps: [step("dispatched", day(13))], stalls: [stall(day(14), null)], startFailures: [], titles: new Map([[task, "改页面"]]) }) };
  const open = await answer({ measure: "work-stalled" }, work), shut = await answer({ measure: "work-stalled" }, work, { mayOpenSession: async () => false });
  assert.deepEqual(open.after!.items, [{ at: day(13), taskId: task, title: "改页面", sessionId: session, causes: ["recovery_blocked"], stillStalled: true }]);
  assert.deepEqual(shut.after!.items, [{ at: day(13), taskId: task, title: "改页面", causes: ["recovery_blocked"], stillStalled: true }]);
  assert.equal(open.after!.words, "派出去 1 件，1 件停住过，1 件还没解开");
});

test("real use that went badly, out of the times it was written down", async () => {
  const use = (result: "good" | "bad", n: number) => ({ taskId: `task-${n}`, title: `第 ${n} 件`, deliveryId: `delivery-${n}`, at: day(14), result });
  const found = await answer({ measure: "bad-use" }, { usesSince: async () => day(1), uses: async window => inAfter(window) ? { uses: [use("bad", 1), use("good", 2), use("good", 2)], waiting: 1 } : { uses: [], waiting: 2 } });
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.words], [3, 1, "真用记了 3 次，1 次不好；另有 1 件交了还没人用"]);
  assert.deepEqual([found.before!.state, found.before!.words], ["unjudged", "没人看过；另有 2 件交了还没人用"]);
});

test("only the newest are listed, and each Task is asked about once", async () => {
  let times = 0;
  const many = Array.from({ length: SHOWN + 3 }, (_, n) => delivery(n % 2, [{ result: "failed", reason: "不行" }]));
  const found = await answer({ measure: "deliveries-sent-back" }, { deliveries: async window => inAfter(window) ? many : [] }, { mayOpenTask: async () => { times++; return true; } });
  assert.deepEqual([found.after!.hit, found.after!.items.length, found.after!.more, times], [SHOWN + 3, SHOWN, 3, 2]);
  assert.match(found.after!.words, /只列最近 50 件/);
});

test("too slow is no number at all; what is not in the database is not 0; a code belongs to the platform's rejections", async () => {
  const slow = await answer({ measure: "bad-use" }, { usesSince: async () => day(1), uses: async window => { if (inAfter(window)) throw new NumbersTooSlow(); return { uses: [], waiting: 0 }; } });
  assert.deepEqual([slow.state, slow.before, slow.after, slow.words], ["tooSlow", null, null, ["太慢，没数完。"]]);
  const speed = await answer({ measure: "pull-requests" }, {});
  assert.deepEqual([speed.state, speed.before, speed.after, speed.words], ["notInDatabase", null, null, ["库里没有，看账。"]]);
  await assert.rejects(answer({ measure: "platform-rejections" }, {}), /哪个码/);
  await assert.rejects(answer({ measure: "bad-use", code }, {}), /只有数平台退回/);
  await assert.rejects(answer({ measure: "bad-use" }, { usesSince: async () => { throw new Error("connection lost"); } }), /connection lost/, "a failure is not slowness");
});

// ---- who may ask ----

const settings = (more: Partial<NumbersSettings> = {}): NumbersSettings => ({ numbers: [{ projectId, readerActorIds: ["reader"] }], projectOwners: [{ projectId, actorId: "owner" }],
  leaderResultNotices: { enabled: true, pollIntervalMs: 2000, packets: false, targets: [{ projectId, sessionId: randomUUID(), receiverRoleId: randomUUID(), receiverActorId: "leader", senderActorId: "herald" }] }, ...more });
const closed = (section: "numbers" | "leaderResultNotices") => Object.defineProperty(settings(), section, { get() { throw new ConfigurationSectionClosed(section); } });
const mayAsk = (from: NumbersSettings | Error, groups = 0) => {
  const access = numbersAccess({ configuration: async () => { if (from instanceof Error) throw from; return from; }, identities: async () => [] as AuthConfig, groupsServedBy: async () => groups });
  return (actorId: string, more: Partial<Principal> = {}, project = projectId) => access({ ...reader, actorId, ...more }, project);
};

test("the owner, the Leader and whoever is named may ask, and only where the project is listed", async () => {
  const may = mayAsk(settings());
  assert.deepEqual([await may("owner"), await may("leader"), await may("reader")], [true, true, true]);
  assert.deepEqual([await may("herald"), await may("somebody"), await may("Reader")], [false, false, false]);
  assert.deepEqual([await may("owner", {}, randomUUID()), await may("reader", {}, randomUUID())], [false, false], "another project");
  for (const actorId of ["owner", "leader", "reader"]) {
    assert.equal(await may(actorId, { origin: "hub" }), false, `a Hub account called ${actorId}`);
    assert.equal(await mayAsk(settings({ numbers: [] }))(actorId), false, "not written is off");
  }
  assert.equal(await mayAsk(settings({ numbers: [{ projectId, readerActorIds: [] }] }))("reader"), false);
});

test("an identity several groups share is not let in by its name; the assistant of one group is", async () => {
  assert.deepEqual([await mayAsk(settings(), 1)("reader"), await mayAsk(settings(), 2)("reader")], [true, false]);
  assert.equal(await mayAsk(settings(), 2)("owner"), true);
});

test("a section written wrongly is told to the owner and the Leader, and is off for everybody else", async () => {
  const may = mayAsk(closed("numbers"));
  await assert.rejects(may("owner"), ConfigurationSectionClosed);
  await assert.rejects(may("leader"), ConfigurationSectionClosed);
  assert.deepEqual([await may("reader"), await may("somebody")], [false, false]);
  const noNotices = mayAsk(closed("leaderResultNotices"));
  assert.deepEqual([await noNotices("owner"), await noNotices("leader"), await noNotices("reader")], [true, false, true], "who the Leader is stands there");
  assert.equal(await mayAsk(new ConfigurationRefused())("owner"), false);
});

// ---- the address ----

test("who may not ask gets what an address gets that nothing is at, whatever the question", async t => {
  const token = (name: string) => name.repeat(40).slice(0, 40), taskId = "11111111-1111-4111-8111-111111111111";
  const identity = (actorId: string, projectIds = [projectId]) => ({ token: token(actorId), actorId, projectIds, permissions: ["task", "session"] as Array<"task" | "session"> });
  let opened = 0;
  const service = { getProject: async () => ({ id: projectId }), getTaskOrigin: async (_who: Principal, _project: string, id: string) => { opened++; if (id !== taskId) throw new DomainError("FORBIDDEN", "no"); return null; } };
  const webRoot = await mkdtemp(join(tmpdir(), "evoloop-numbers-"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html>");
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  for (const web of [{}, { webRoot }]) await t.test("webRoot" in web ? "with the workbench" : "without it", async t => {
    opened = 0;
    const app = await buildServer({ ...web, service: new Proxy(service, { get: (known, name) => known[name as keyof typeof known] ?? (async () => null) }) as unknown as WorkflowService, credentials: [identity("reader"), identity("somebody"), identity("stranger", [randomUUID()])], ready: async () => true,
      numbers: { now: () => now, mayAsk: async who => who.actorId === "reader" || who.actorId === "stranger",
        store: () => ({ at: work => work({ deliveries: async () => [delivery(1, [{ result: "failed", reason: "看得见" }], { taskId }), delivery(2, [{ result: "failed", reason: "看不见" }])] } as unknown as NumbersReads) }) } } as never);
    t.after(() => app.close());
    const get = async (actorId: string, path: string) => { const { statusCode, body, headers } = await app.inject({ url: `/api/projects/${projectId}/${path}`, headers: { authorization: `Bearer ${token(actorId)}` } });
      return { statusCode, body: body.replaceAll("numberz", "numbers"), headers: { ...headers, date: "", "content-length": "" } }; };
    const times = `installed=${encodeURIComponent(day(9))}&checked=${encodeURIComponent(day(12))}`;
    for (const actorId of ["somebody", "stranger"]) for (const question of [`deliveries-sent-back?${times}`, "deliveries-sent-back", "nonsense?x=1"]) {
      const answered = await get(actorId, `numbers/${question}`);
      assert.equal(answered.statusCode, 404);
      assert.deepEqual(answered, await get(actorId, `numberz/${question}`), `${actorId}: ${question}`);
    }
    assert.equal(opened, 0);
    const right = await get("reader", `numbers/deliveries-sent-back?${times}`), said = JSON.parse(right.body);
    assert.equal(right.statusCode, 200, right.body);
    assert.deepEqual([said.after.hit, said.after.hidden, said.after.items.map((item: { reasons: string[] }) => item.reasons)], [2, 1, [["看得见"]]]);
    assert.match((await get("reader", "numbers/nonsense?x=1")).body, /能数的是/);
    assert.match((await get("reader", "numbers/bad-use?installed=昨天&checked=今天")).body, /带时区的时间/);
    assert.equal((await get("reader", `numbers/bad-use?${times}&since=1`)).statusCode, 400);
  });
});
