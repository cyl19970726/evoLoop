// The name an own Session gives itself: what of the model's answer can stand, and when it is asked at all (docs/architecture/own-sessions.md §4). No database.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { OwnSessionNaming, OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { ownSessionPullRequestTexts } from "@evoloop/contracts/own-sessions";
import { mayRename, nameIn, OwnSessionNames, titleOf, type OwnSessionNamesDeps } from "../src/own-sessions/naming.js";

test("a name is one short line, with nothing around it; what is none, or is too long to be one, is not taken", () => {
  for (const [answer, name] of [["番茄钟网页", "番茄钟网页"], ["名字：“番茄钟网页”。", "番茄钟网页"], ["想好了：\n**修复登录报错**\n", "修复登录报错"], ["修复 LoginPage 报错提示", "修复 LoginPage 报错提示"],
    ["Fix flaky queue retry test", "Fix flaky queue retry test"], ["`Fix  C++ build`", "Fix C++ build"], ["《红楼》读后感", "《红楼》读后感"], ["#123 修复", "#123 修复"], ["“甲”和“乙”", "“甲”和“乙”"], ["## 番茄钟", "番茄钟"], ["", null], ["无", null], ["无。", null], ["给登录页加上密码错误时的提示并补一条测试", null],
    ["I named this one after what the first Turn did", null], ["a".repeat(41), null], ["修\u0000复\u202e登录", "修复登录"]] as const) assert.equal(nameIn(answer), name, answer);
  // The owner's own may be longer, and stands as they gave it.
  for (const name of ["给登录页加上密码错误时的提示并补一条测试", "加油！", "登录，注册，找回", "Pomodoro v2"]) assert.equal(nameIn(name, `名字改成 ${name.toUpperCase()}。`), name);
  assert.equal(nameIn("好".repeat(41), `改名叫${"好".repeat(41)}`), null);
  // Told why there is none, or that it cannot: that is no name, also where the owner said none.
  for (const answer of ["无", "无（他说的是按钮）", "无，要改的是文件名", "无 他说的是按钮", "不是", "None", "N/A", "没有", "无法确定", "抱歉，我没有改名的工具", "好的，已经改成番茄钟"])
    for (const words of ["", "按钮的名字换一个"]) assert.equal(nameIn(answer, words), null, answer);
  for (const answer of ["否", "不需要改", "不是改会话", "无需改名", "要改的是按钮名字", "抱歉我改不了名字"]) assert.equal(nameIn(answer, "按钮的名字换一个"), null, answer);
  assert.equal(nameIn("无障碍改造"), "无障碍改造"); assert.equal(nameIn("无障碍改造", "改名叫无障碍改造"), "无障碍改造");
});

test("only words that speak of a name are looked at; what the button for a pull request says is none", () => {
  for (const words of ["名字改成番茄钟", "改个名", "换个名字", "起个短点的名", "这个会话叫番茄钟吧", "Rename this to Pomodoro", "call it Pomodoro", "标题太长了",
    "会话名改成小番茄", "把会话名改成小番茄", "这个会话的名换成小番茄", "改叫小番茄", "以后叫小番茄", "就叫小番茄", "叫它小番茄"]) assert.ok(mayRename(words), words);
  for (const words of ["把按钮改成红色", "叫停那个服务", "filename.ts 有错", "接着做", "名".repeat(501), ...ownSessionPullRequestTexts]) assert.ok(!mayRename(words), words.slice(0, 40));
});

const at = "2026-12-01T00:00:00.000Z", first = "做一个番茄钟网页，能开始暂停重来";
/** One Session as the database would have it, and a model that answers with what stands in `answers`, one after another. */
function world(over: Partial<OwnSessionNaming> = {}, answers: Array<string | null | (() => Promise<string | null>)> = [], record: Partial<OwnSessionRecord> = {}) {
  const state = { record: { projectId: "p", id: "o", sessionId: "s", state: "open", title: titleOf(first), version: 3, lastAt: at, ...record } as OwnSessionRecord,
    naming: { since: "", renamedAt: null, first, firstAt: at, turn: "t1", said: [], ...over } as OwnSessionNaming, asked: [] as string[], operations: [] as string[], ms: 0 };
  const ownSessions = { get: async () => state.record, broken: false, naming: async (_: string, since: string) => ({ ...state.naming, since, said: state.naming.said.filter(one => !state.naming.renamedAt || one.at > state.naming.renamedAt) }), operation: async (id: string) => state.operations.includes(id) ? {} : null,
    update: async (value: OwnSessionRecord) => { if (ownSessions.broken) throw new Error("disk full"); assert.equal(value.version, state.record.version + 1); state.record = value; return true; },
    addOperation: async (value: { operationId: string; action: string; createdAt: string }) => { assert.equal(value.action, "rename"); state.operations.push(value.operationId); state.naming = { ...state.naming, renamedAt: value.createdAt }; } };
  const run = async (_: string, action: (reader: unknown) => unknown) => action({ ownSessions });
  const names = new OwnSessionNames({ uow: { read: run, transaction: run } as unknown as OwnSessionNamesDeps["uow"], now: () => at, answer: async () => "做好了。",
    ask: async (_record, _instructions, prompt) => { state.asked.push(prompt); const next = answers.shift() ?? null; return typeof next === "function" ? next() : next; } }, () => state.ms);
  return { state, names, ownSessions, look: async (ms = 0) => { state.ms += ms; names.look(state.record); await names.drain(); return state.record.title; } };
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
  const said = (text: string, messageId = "1") => [{ messageId, text, at: `2026-12-01T00:0${messageId}:00.000Z` }];
  const named = world({ renamedAt: at, said: said("改名叫小番茄") }, ["小番茄"], { title: "我起的" });
  assert.equal(await named.look(), "小番茄"); assert.ok(named.state.asked[0]!.includes("改名叫小番茄") && named.state.asked[0]!.includes("我起的"));
  const other = world({ renamedAt: at, said: said("把按钮的名字改成出发") }, ["无", "出发"], { title: "我起的" });
  assert.equal(await other.look(), "我起的"); await other.look(1e9); assert.equal(other.state.asked.length, 1, "looked at once");
  // One after another: the last to give it a name is the one that stays, and words about something else take none away. Those that speak of no name are not looked at.
  const two = world({ renamedAt: at, said: [...said("名字改成甲", "1"), ...said("还是改名叫乙", "2"), ...said("接着做", "3"), ...said("这个按钮标题太长", "4")] }, ["甲", "乙", "无"], { title: "我起的" });
  assert.equal(await two.look(), "甲"); assert.equal(await two.look(), "乙"); assert.equal(await two.look(), "乙"); await two.look(1e9); assert.equal(two.state.asked.length, 3);
  // Its first words may give it one: then that is its name, and it is not named again. If they do not, it is named as any other.
  const own = world({ said: said("做个网页，这个会话叫小番茄") }, ["小番茄", "番茄钟网页"]); assert.equal(await own.look(), "小番茄"); await own.look(1e9); assert.equal(own.state.asked.length, 1);
  const button = world({ said: said("按钮名字叫出发") }, ["无", "番茄钟网页"]); await button.look(); assert.equal(await button.look(), "番茄钟网页");
  // Not answered: again shortly after, and then no more.
  const quiet = world({ renamedAt: at, said: said("改名叫小番茄") }, [null, null, null, "小番茄"], { title: "我起的" });
  for (let n = 0; n < 6; n += 1) await quiet.look(20_000);
  assert.deepEqual([quiet.state.asked.length, quiet.state.record.title], [3, "我起的"]);
});

test("words said while the model is still thinking of another name are not lost", async () => {
  for (const [naming, answers] of [[{}, ["自动起的", "乙"]], [{ renamedAt: at, said: [{ messageId: "1", text: "改名叫甲", at: "2026-12-01T00:01:00.000Z" }] }, ["甲", "乙"]]] as const) {
    const one = world(naming as Partial<OwnSessionNaming>, [async () => { one.state.naming.said = [...one.state.naming.said, { messageId: "2", text: "改名叫乙", at: "2026-12-01T00:02:00.000Z" }]; return answers[0]; }, answers[1]]);
    await one.look(); assert.equal(await one.look(), "乙"); await one.look(1e9); assert.equal(one.state.asked.length, 2);
  }
});

test("a name that cannot be written counts as a try: the model is not asked over and over", async () => {
  const own = world({}, Array(99).fill("番茄钟网页")); own.ownSessions.broken = true;
  for (let n = 0; n < 50; n += 1) await own.look(2_000); assert.equal(own.state.asked.length, 2);
  own.ownSessions.broken = false; assert.equal(await own.look(1e9), "番茄钟网页");
  const said = world({ renamedAt: at, said: [{ messageId: "1", text: "改名叫甲", at: "2026-12-01T00:01:00.000Z" }] }, Array(99).fill("甲")); said.ownSessions.broken = true;
  for (let n = 0; n < 50; n += 1) await said.look(1e6); assert.equal(said.state.asked.length, 3);
});

test("at most two are asked about at once, one Session never twice, and a stop is waited for", async () => {
  let go!: () => void; const gate = new Promise<void>(done => { go = done; }), { state, names } = world({}, Array.from({ length: 5 }, () => async () => { await gate; return null; }));
  for (const id of ["a", "a", "b", "c"]) names.look({ ...state.record, id });
  await new Promise(done => setTimeout(done, 10)); assert.equal(state.asked.length, 2);
  go(); await names.stop(); names.look({ ...state.record, id: "d" }); await names.drain(); assert.equal(state.asked.length, 2, "nothing begins after it");
});

test("the others wait for their turn, and every one of them gets it; one with nothing to ask holds up nobody", async () => {
  const { state, names } = world({}, Array.from({ length: 8 }, () => async () => { await new Promise(done => setTimeout(done, 2)); return null; }));
  for (let n = 0; n < 8; n += 1) names.look({ ...state.record, id: `s${n}` });
  await names.drain(); assert.equal(state.asked.length, 8, "in one go, not at the next look");
});
