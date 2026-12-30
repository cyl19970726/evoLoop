// The name an own Session gives itself: what of the model's answer can stand, and when it is asked at all (docs/architecture/own-sessions.md §4). No database.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OwnSessionNaming, OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { ownSessionPullRequestTexts } from "@evoloop/contracts/own-sessions";
import { mayRename, nameIn, OwnSessionNames, titleOf, type OwnSessionNamesDeps } from "../src/own-sessions/naming.js";

test("a name is one short line, with nothing around it; what is none, or is too long to be one, is not taken", () => {
  for (const [answer, name] of [["番茄钟网页", "番茄钟网页"], ["名字：“番茄钟网页”。", "番茄钟网页"], ["想好了：\n**修复登录报错**\n", "修复登录报错"], ["修复 LoginPage 报错提示", "修复 LoginPage 报错提示"],
    ["Fix flaky queue retry test", "Fix flaky queue retry test"], ["`Fix  C++ build`", "Fix C++ build"], ["", null], ["无", null], ["无。", null], ["给登录页加上密码错误时的提示并补一条测试", null],
    ["I named this one after what the first Turn did", null], ["a".repeat(41), null], ["修\u0000复\u202e登录", "修复登录"]] as const) assert.equal(nameIn(answer), name, answer);
  assert.equal(nameIn("给登录页加上密码错误时的提示并补一条测试", true), "给登录页加上密码错误时的提示并补一条测试", "the owner's own may be longer");
  assert.equal(nameIn("好".repeat(41), true), null); assert.equal(nameIn("无", true), null);
});

test("only words that speak of a name are looked at; what the button for a pull request says is none", () => {
  for (const words of ["名字改成番茄钟", "改个名", "换个名字", "起个短点的名", "这个会话叫番茄钟吧", "Rename this to Pomodoro", "call it Pomodoro", "标题太长了"]) assert.ok(mayRename(words), words);
  for (const words of ["把按钮改成红色", "叫停那个服务", "filename.ts 有错", "接着做", "名".repeat(501), ...ownSessionPullRequestTexts]) assert.ok(!mayRename(words), words.slice(0, 40));
});

const at = "2026-12-01T00:00:00.000Z", first = "做一个番茄钟网页，能开始暂停重来";
/** One Session as the database would have it, and a model that answers with what stands in `answers`, one after another. */
function world(over: Partial<OwnSessionNaming> = {}, answers: Array<string | null | (() => Promise<string | null>)> = [], record: Partial<OwnSessionRecord> = {}) {
  const state = { record: { projectId: "p", id: "o", sessionId: "s", state: "open", title: titleOf(first), version: 3, lastAt: at, ...record } as OwnSessionRecord,
    naming: { since: "", renamedAt: null, first, turn: "t1", said: [], ...over } as OwnSessionNaming, asked: [] as string[], operations: [] as string[], ms: 0 };
  const ownSessions = { get: async () => state.record, naming: async (_: string, since: string) => ({ ...state.naming, since }), operation: async (id: string) => state.operations.includes(id) ? {} : null,
    update: async (value: OwnSessionRecord) => { assert.equal(value.version, state.record.version + 1); state.record = value; return true; },
    addOperation: async (value: { operationId: string; action: string; createdAt: string }) => { assert.equal(value.action, "rename"); state.operations.push(value.operationId); state.naming = { ...state.naming, renamedAt: value.createdAt, said: [] }; } };
  const run = async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions });
  const names = new OwnSessionNames({ uow: { read: run, transaction: run } as unknown as OwnSessionNamesDeps["uow"], now: () => at, answer: async () => "做好了。",
    ask: async (_record, _instructions, prompt) => { state.asked.push(prompt); const next = answers.shift() ?? null; return typeof next === "function" ? next() : next; } }, () => state.ms);
  return { state, names, look: async (ms = 0) => { state.ms += ms; names.look(state.record); await names.drain(); return state.record.title; } };
}

test("named once its first Turn is done, from what was said in it, and once only; it keeps its place in the list", async () => {
  const none = world({ turn: null }, ["番茄钟网页"]);
  assert.equal(await none.look(), first); assert.deepEqual(none.state.asked, [], "nothing was done yet");
  const { state, look } = world({}, ["番茄钟网页", "别的"]);
  assert.equal(await look(), "番茄钟网页"); assert.ok(state.asked[0]!.includes(first) && state.asked[0]!.includes("做好了。"));
  assert.deepEqual([state.record.version, state.record.lastAt, state.operations.length], [4, at, 1]);
  await look(1e9); assert.equal(state.asked.length, 1);
});

test("a name of the owner's, one carried over, or a Session that is not open is left alone", async () => {
  for (const [naming, record] of [[{ renamedAt: at }, {}], [{ renamedAt: at }, { title: "我起的" }], [{}, { title: "从那边带来的" }], [{ first: null }, {}], [{}, { state: "kept" }], [{}, { state: "preparing" }]] as const) {
    const { state, look } = world(naming, ["番茄钟网页"], record), before = state.record;
    await look(); await look(1e9); assert.deepEqual([state.record, state.asked], [before, []], JSON.stringify([naming, record]));
  }
  // It was given one while the model was thinking.
  const late = world({}, [async () => { late.state.record = { ...late.state.record, title: "我起的", version: 4 }; late.state.naming.renamedAt = at; return "番茄钟网页"; }]);
  late.state.naming = { ...late.state.naming }; assert.equal(await late.look(), "我起的"); assert.deepEqual(late.state.operations, []);
});

test("no answer, or none that can stand: its first words stay, and it is tried again a few times, each later than the last", async () => {
  const { state, look } = world({}, [null, "我想给它起一个能让人一眼就认出来的名字", async () => { throw new Error("gone"); }, "番茄钟网页"]), counts: number[] = [];
  for (const ms of [0, 59_000, 1_000, 599_000, 1_000]) { assert.equal(await look(ms), first); counts.push(state.asked.length); }
  assert.deepEqual(counts, [1, 1, 2, 2, 3]);
  assert.equal(await look(6_000_000), "番茄钟网页");
  const never = world(); for (let n = 0; n < 9; n += 1) await never.look(1e9);
  assert.equal(never.state.asked.length, 4);
});

test("asked for in a word it gets that name, also over the owner's earlier one; a word about something else changes nothing", async () => {
  const said = (text: string, messageId = "m") => [{ messageId, text }];
  const named = world({ renamedAt: at, said: said("改名叫小番茄") }, ["小番茄"], { title: "我起的" });
  assert.equal(await named.look(), "小番茄"); assert.ok(named.state.asked[0]!.includes("改名叫小番茄") && named.state.asked[0]!.includes("我起的"));
  const other = world({ renamedAt: at, said: said("把按钮的名字改成出发") }, ["无", "出发"], { title: "我起的" });
  assert.equal(await other.look(), "我起的"); await other.look(1e9); assert.equal(other.state.asked.length, 1, "looked at once");
  // The newest of them counts, and words that speak of no name are not looked at.
  const two = world({ renamedAt: at, said: [...said("名字改成甲", "1"), ...said("还是改名叫乙", "2"), ...said("接着做", "3")] }, ["乙"], { title: "我起的" });
  assert.equal(await two.look(), "乙"); assert.ok(!two.state.asked[0]!.includes("改成甲"));
  // Its first words may give it one: then that is its name, and it is not named again. If they do not, it is named as any other.
  const own = world({ said: said("做个网页，这个会话叫小番茄") }, ["小番茄", "番茄钟网页"]); assert.equal(await own.look(), "小番茄"); await own.look(1e9); assert.equal(own.state.asked.length, 1);
  const button = world({ said: said("按钮名字叫出发") }, ["无", "番茄钟网页"]); await button.look(); assert.equal(await button.look(), "番茄钟网页");
  // Not answered: again shortly after, and then no more.
  const quiet = world({ renamedAt: at, said: said("改名叫小番茄") }, [null, null, null, "小番茄"], { title: "我起的" });
  for (let n = 0; n < 6; n += 1) await quiet.look(20_000);
  assert.deepEqual([quiet.state.asked.length, quiet.state.record.title], [3, "我起的"]);
});

test("at most two are asked about at once, one Session never twice, and a stop is waited for", async () => {
  let go!: () => void; const gate = new Promise<void>(done => { go = done; }), { state, names } = world({}, Array.from({ length: 5 }, () => async () => { await gate; return null; }));
  for (const id of ["a", "a", "b", "c"]) names.look({ ...state.record, id });
  await new Promise(done => setTimeout(done, 10)); assert.equal(state.asked.length, 2);
  go(); await names.stop(); names.look({ ...state.record, id: "d" }); await names.drain(); assert.equal(state.asked.length, 2, "nothing begins after it");
});
