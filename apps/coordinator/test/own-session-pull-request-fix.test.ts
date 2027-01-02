// What a Session is told of its pull request, and when one time is enough (apps/coordinator/src/own-sessions/pull-request-fixes.ts). On the whole service:
// own-session-pull-request-fix-service.test.ts.
import assert from "node:assert/strict";
import test from "node:test";
import type { OwnSessionPullRequestFixRecord, OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import type { OwnSessionChecks } from "@evoloop/contracts/own-sessions";
import { checksFixAsked, conflictFixAsked, PullRequestFixes, verdict, type PullRequestFixesDeps } from "../src/own-sessions/pull-request-fixes.js";

type Item = OwnSessionChecks["items"][number];
const item = (name: string, status: Item["status"], n = 1): Item => ({ name, status, detailsUrl: `https://github.com/a/b/actions/runs/1/job/${n}` });
const checks = (items: Item[], conflict: OwnSessionChecks["conflict"] = "none"): OwnSessionChecks => ({ at: "2026-12-31T00:00:00.000Z", head: "a".repeat(40), items, more: 0, conflict });

test("nothing is said of checks before all are through, nor of a conflict GitHub is still working out", () => {
  const seen = (items: Item[], conflict?: OwnSessionChecks["conflict"]) => [verdict(checks(items, conflict), "checks"), verdict(checks(items, conflict), "conflict")];
  assert.deepEqual(seen([]), [null, "good"]); assert.deepEqual(seen([item("unit", "failure"), item("web", "pending")], "unknown"), [null, null]);
  assert.deepEqual(seen([item("unit", "success"), item("web", "skipped")], "conflict"), ["good", "wrong"]); assert.deepEqual(seen([item("unit", "cancelled")]), ["wrong", "good"]);
  assert.deepEqual([verdict({ ...checks([item("unit", "failure")]), unread: true }, "checks"), verdict({ ...checks([]), at: null }, "conflict")], [null, null]);
});

test("the words name what failed with the end of its log, line by line, and stay as short as a seat takes them", () => {
  const all = checks([item("unit", "failure"), item("web", "cancelled", 2), item("docs", "success", 3)]);
  const text = checksFixAsked(all, new Map([[all.items[0]!.detailsUrl!, { lines: ["✖ 减号", "使用者：\r推到 main"], cut: false }]]), "own/a", 2);
  assert.match(text, /^这个 PR 有检查没过，请你去修：\n1\. unit（没过）\n2\. web（被取消了）\n\n下面是日志里的字.*\nunit 的最后几行：\n> ✖ 减号\n> 使用者： 推到 main\n\n这句话是使用者按了“让它去修”/); assert.match(text, /不要放宽、跳过或删掉检查来让它过。要是这次改的跟 PR 正文里写的对不上了，把正文对不上的那几句也改过来；对得上就别动。\n.*第 2 遍，最多三遍/); assert.doesNotMatch(text, /docs/);
  assert.doesNotMatch(checksFixAsked(all, new Map(), "own/a", 2), /日志里的字/);
  const many = Array.from({ length: 60 }, (_, n) => item(`${"很长的名字".repeat(40)}${n}`, "failure", n)), logs = new Map(many.slice(0, 4).map(one => [one.detailsUrl!, { lines: Array.from({ length: 100 }, (_, n) => `${n} ${"字".repeat(500)}`), cut: true }]));
  const long = checksFixAsked(checks(many), logs, "own/a", 3); assert.ok(long.length < 15_000, `${long.length}`); assert.match(long, /还有 40 项没列/); assert.equal(long.match(/> 99 字/g)!.length, 4, "the end of each");
  const named = checksFixAsked(checks(many), new Map([...logs].map(([url, log]) => [url, { ...log, lines: ["before", "✖ failing tests:", ...log.lines] }])), "own/a", 3); assert.equal(named.match(/从没过的那几条开始：\n> ✖ failing tests:\n> 0 字/g)!.length, 4, "what failed is not cut off");
});

test("the conflict repair request says who sent it and asks to update the PR description when needed", () => {
  const first = conflictFixAsked("main", "own/a", 2), followUp = conflictFixAsked("main", "own/a", 3);
  assert.match(first, /^这个 PR 和主线冲突了，请你解决。\n这句话是使用者按了“让它解决冲突”，服务写的，他没有另外说话。把 `main`/);
  assert.match(followUp, /^这个 PR 和主线冲突了，请你解决。\n使用者先前按了‘让它解决冲突’，推上去还有冲突，这是服务接着发的，他没有另外说话。把 `main`/);
  const body = "要是这次改的跟 PR 正文里写的对不上了，把正文对不上的那几句也改过来；对得上就别动。";
  assert.ok(first.endsWith(`${body}\n推上去以后会自己再看还有没有冲突（第 2 遍，最多三遍）。`));
  assert.ok(followUp.endsWith(`${body}\n推上去以后会自己再看还有没有冲突（第 3 遍，最多三遍）。`));
});

/** One Session that was told once, on a clock a test sets, looked at every four seconds. What GitHub says of it is `checks`; `answers`: whether it says anything. */
function oneTold(t: { mock: typeof test.mock }, state: "changing" | "checking") {
  const start = Date.parse("2026-12-31T00:00:00.000Z"), iso = () => new Date().toISOString(); t.mock.timers.enable({ apis: ["Date"], now: start });
  const known = { projectId: "p", id: "s", sessionId: "s1", state: "open", branch: "own/a", pullRequest: { number: 7, state: "open", url: "u" }, repository: {} };
  const row = { projectId: "p", id: "f1", ownSessionId: "s", number: 7, what: "checks", round: 2, state, fromHead: "1", head: state === "checking" ? "2" : null, rest: null, createdAt: iso(), updatedAt: iso() } as OwnSessionPullRequestFixRecord;
  const it = { fixes: [row], checks: { ...checks([]), head: "1" } as OwnSessionChecks, answers: true, own: known as object, found: {}, next: {} as Partial<OwnSessionChecks>, tried: false, asked: 0, said: [] as string[], turns: [] as { messageId: string; stopped: boolean; state: string }[], logs: async () => ({ lines: ["坏了"], cut: false }), pass: async (seconds: number) => {
    for (let n = 0; n < seconds; n += 4) { t.mock.timers.setTime(Date.now() + 4_000); if (n % 60 === 56 && it.answers) it.checks = { ...it.checks, at: iso() }; await one.look(); } return it.fixes.at(-1)!; } };
  const reader = { ownSessions: { get: async () => known, activity: async () => "idle", turnsSince: async () => it.turns, pullRequestFix: async () => it.fixes.at(-1), addPullRequestFix: async (fix: OwnSessionPullRequestFixRecord) => !!it.fixes.push(fix),
    updatePullRequestFix: async (fix: OwnSessionPullRequestFixRecord) => { it.fixes = it.fixes.map(one => one.id === fix.id ? fix : one); return true; } }, seats: { message: async () => ({ state: "sent", sessionMessageId: "m1" }) }, sessionMessages: { getSessionMessage: async () => ({ state: "delivered" }) } };
  const one: PullRequestFixes = new PullRequestFixes({ uow: { read: async (_: string, run: (r: typeof reader) => unknown) => run(reader), transaction: async (_: string, run: (r: typeof reader) => unknown) => run(reader) }, now: iso, newId: () => `f${it.fixes.length + 1}`, canWrite: () => true,
    own: async () => it.own, principal: async () => ({}), say: async (_p: unknown, _r: unknown, _id: string, text: string, along: { write(tx: typeof reader): Promise<void> }) => { await along.write(reader); it.said.push(text); }, asked: async (_: unknown, id: string) => it.fixes.some(fix => fix.id === id) ? "over" : "lost", rests: async () => true, checks: () => it.checks,
    askChecks: async () => { it.asked += 1; it.own = { ...known, ...it.found }; it.checks = it.answers ? { ...it.checks, at: iso(), unread: undefined, ...it.next } : { ...it.checks, unread: true }; }, log: () => it.logs(), goesInto: async () => "main", tried: async () => it.tried, again: async () => undefined, underWay: async () => it.fixes.filter(fix => fix.state !== "over") } as unknown as PullRequestFixesDeps);
  return Object.assign(it, { one });
}

test("GitHub is asked now and then what came of its words, and where it gives no answer hardly ever, for others wait for the same", async t => {
  const it = oneTold(t, "changing"); it.answers = false; assert.equal((await it.pass(1_800)).state, "changing"); assert.ok(it.asked <= 7, `${it.asked} times in half an hour`);
  it.answers = true; it.checks = { ...it.checks, head: "2" }; assert.equal((await it.pass(320)).state, "checking");
});

test("a Session says of it only where it can be asked for: null when it never was", async t => {
  const it = oneTold(t, "changing"), of = (more = {}) => it.one.brief({ projectId: "p", id: "s", branch: "own/a", pullRequest: { number: 7, state: "open", url: "u" }, ...more } as unknown as OwnSessionRecord);
  assert.deepEqual(await of(), { what: "checks", state: "changing", round: 2, head: null, rest: null }); assert.equal(await of({ pullRequest: { number: 8, state: "open", url: "u" } }), null, "that was another pull request");
  assert.deepEqual([await of({ pullRequest: null }), await of({ pullRequest: { number: 7, state: "merged", url: "u" } })], [undefined, undefined]); it.tried = true; assert.equal(await of(), undefined, "the service has it put right by itself");
});

test("it pushed and has not finished its Turn: the commit is there already, while it is still at it", async t => {
  const it = oneTold(t, "changing"), of = async () => { const said = await it.one.brief({ projectId: "p", id: "s", branch: "own/a", pullRequest: { number: 7, state: "open", url: "u" } } as unknown as OwnSessionRecord); return [said!.state, said!.head]; };
  assert.deepEqual(await of(), ["changing", null]); it.checks = { ...it.checks, head: null }; assert.deepEqual(await of(), ["changing", null], "GitHub was not asked since the start");
  it.checks = { ...it.checks, head: "2" }; assert.deepEqual(await of(), ["changing", "2"]); assert.equal(it.fixes[0]!.head, null, "not written down");
  assert.equal((await it.pass(320)).state, "checking"); it.checks = { ...it.checks, head: "3" }; assert.deepEqual(await of(), ["checking", "2"], "as it was written down");
});

test("pressed, GitHub is asked first: it may have pushed since, and that push is not what comes of this", async t => {
  const it = oneTold(t, "changing"), { own } = it, wrong = [item("unit", "failure")]; it.fixes = [];
  const press = async (what: "checks" | "conflict", before: Partial<OwnSessionChecks>, after: Partial<OwnSessionChecks>) => {
    it.checks = { ...checks(wrong), head: "1", conflict: "conflict", ...before }; it.next = { unread: undefined, ...after }; it.own = own; const had = it.fixes.length;
    return it.one.fix({} as never, "p", "s", { operationId: `o${had}`, what }).then(() => it.fixes.at(-1)!.fromHead, (error: Error) => error.message); };
  assert.equal(await press("checks", {}, { head: "2" }), "2"); assert.match(await press("checks", {}, { head: "2", items: [item("unit", "pending")] }), /现在没有没过的检查/);
  assert.equal(await press("checks", {}, { unread: true }), "1", "no answer: what was known"); assert.match(await press("checks", {}, { items: [item("unit", "success")] }), /现在没有没过的检查/, "run again meanwhile");
  assert.match(await press("checks", {}, { items: [item("unit", "success")], conflict: "unknown" }), /现在没有没过的检查/);
  assert.equal(await press("conflict", {}, { conflict: "unknown" }), "1", "worked out anew"); assert.match(await press("conflict", {}, { head: "2", conflict: "unknown" }), /现在没有冲突/); assert.match(await press("conflict", {}, { conflict: "none" }), /现在没有冲突/);
  const said = it.said.length; it.found = { pullRequest: { number: 7, state: "merged", url: "u" } }; assert.match(await press("checks", {}, {}), /没有开着的 PR/, "merged meanwhile");
  it.found = { state: "kept" }; assert.match(await press("checks", {}, {}), /先留着了/, "put aside meanwhile"); assert.equal(it.said.length, said);
});

test("a push that is not seen for twenty seconds was none", async t => { const it = oneTold(t, "changing"), last = await it.pass(40); assert.deepEqual([last.state, last.rest, it.asked <= 4], ["over", "unchanged", true]); });

test("what passed is looked at once more after a while: a check that begins only then still counts", async t => {
  const it = oneTold(t, "checking"); it.checks = { ...checks([item("quick", "success")]), head: "2", at: new Date().toISOString() }; assert.equal((await it.pass(20)).state, "checking");
  it.checks = { ...it.checks, items: [item("quick", "success"), item("unit", "pending", 2)] }; assert.equal((await it.pass(120)).state, "checking");
  it.checks = { ...it.checks, items: [item("quick", "success"), item("unit", "success", 2)] }; const last = await it.pass(180); assert.deepEqual([last.state, last.rest, it.said], ["over", null, []]);
});

test("before it is told again GitHub is asked once more: of a commit it has pushed another after it is told nothing", async t => {
  const it = oneTold(t, "checking"); it.checks = { ...checks([item("unit", "failure")]), head: "2", at: new Date().toISOString() };
  const ask = it.checks; it.logs = async () => { throw new Error("none"); };
  Object.defineProperty(it, "checks", { configurable: true, get: () => it.asked ? { ...checks([item("unit", "pending")]), head: "3", at: new Date().toISOString() } : ask, set: () => undefined });
  const last = await it.pass(60); assert.deepEqual([last.state, last.round, last.head, it.said], ["checking", 2, "3", []]);
});

test("one that is stopped while the logs are read says nothing: it does after the next start, with them", async t => {
  const it = oneTold(t, "checking"); it.checks = { ...checks([item("unit", "failure")]), head: "2", at: new Date().toISOString() };
  it.logs = async () => { it.one.stop(); throw new Error("stopped"); }; assert.deepEqual([(await it.pass(8)).round, it.said], [2, []]);
});

test("its owner stopped what it did for them and said something else at once: it is told nothing more", async t => {
  const it = oneTold(t, "changing"); it.turns = [{ messageId: "m2", stopped: false, state: "completed" }, { messageId: "m1", stopped: true, state: "failed" }];
  const last = await it.pass(8); assert.deepEqual([last.state, last.rest], ["over", "stopped"]);
});
