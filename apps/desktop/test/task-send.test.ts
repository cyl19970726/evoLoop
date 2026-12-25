/**
 * What a Task's page sends: written down before it goes, asked about by its operation ID, and nothing called done that the service did not say.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { requestHandler } from "../src/main/requests";
import { handInOf } from "../src/renderer/pages/task/judge";
import { isOver, toldTogether, wordingKey } from "../src/renderer/pages/task/kept";
import { fateOfWords, finished, heard, keptThenSent, lostKey, lostOf, readKept, readLost, sayKey, sayOnce, sayState, type Kept } from "../src/renderer/pages/task/kept";
import type { Place } from "../src/renderer/pages/task/model";
import type { OperationStanding } from "../src/shared/bridge";
import { uuid } from "./fixture/service";
import { client, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const commands = (body: unknown[]) => body as Array<{ path: string; body: Record<string, any> }>;
async function open(t: TestContext) {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), handle = requestHandler(app, async () => undefined);
  await seeLink(app, spaceId).until(link => link.state === "online");
  const call = async <T>(name: string, input: object) => {
    const reply = await handle(name as never, { spaceId, ...input } as never) as { ok: boolean; value: T; error?: { code: string } };
    assert.equal(reply.ok, true, `${name}: ${reply.error?.code}`);
    return reply.value;
  };
  const look = (operationId: string, kind: "chat" | "command" = "command") => call<OperationStanding>("operation.look", { operationId, kind });
  return { from, app, spaceId, call, look };
}
const opinion = (operationId: string) => ({ type: "observation.record", operationId, taskId: uuid(900), deliveryId: uuid(901), observer: "项目所有者", observerKind: "human",
  result: "used", evidence: "我的原话", reason: "我的原话", opinionBaseline: { taskRevisionId: uuid(902), expectedVersion: 3 } });
const settled = async (look: () => Promise<OperationStanding>) => {
  for (const limit = Date.now() + 8000; Date.now() < limit;) { const standing = await look(); if (standing.state !== "pending") return standing; await new Promise(done => setTimeout(done, 100)); }
  return look();
};

test("an opinion whose answer was lost is known by its operation ID, whatever words the service keeps as the reason", async t => {
  const { from, call, look } = await open(t), operationId = uuid(950);
  from.loseAnswer = true;
  const outcome = await call<{ status: string; operationId: string }>("command.run", { command: opinion(operationId) });
  assert.deepEqual([outcome.status, outcome.operationId], ["unconfirmed", operationId], "the ID the page gave");
  // The service keeps a fixed sentence as the reason of an opinion: nothing here compares words.
  assert.deepEqual(await settled(() => look(operationId)), { state: "applied" });
  assert.deepEqual(await look(uuid(951)), { state: "unknown" }, "one it never heard of");
});

test("a command goes under the ID the page wrote down first, and asked again with it is not sent twice", async t => {
  const { from, call } = await open(t);
  const order: string[] = [];
  let kept: Kept | null = null;
  from.loseAnswer = true;
  await keptThenSent(["used", "看过了"], value => { kept = value; order.push("written"); }, async operationId => {
    order.push("sent");
    await call("command.run", { command: opinion(operationId) });
    await call("command.run", { command: opinion(operationId) });
  });
  assert.deepEqual(order, ["written", "sent"]);
  const sent = commands(from.written).filter(item => item.path === "/api/commands");
  assert.deepEqual(sent.map(item => item.body.operationId), [kept!.operationId]);
  assert.deepEqual(readKept(JSON.stringify(kept)), kept, "and it is read back after a restart");
  assert.equal(readKept("没写成"), null);
});

test("words said by a button are said only once the service has them; refused, it says why and can be said again", async t => {
  const { from, spaceId, call, look } = await open(t), target = { sessionKey: `owned:${uuid(200)}` }, say = (operationId: string) =>
    call<{ operationId: string }>("chat.send", { spaceId, target, content: "任务不对：日期选不了", operationId });
  from.refuse = { status: 403, code: "FORBIDDEN" };
  assert.equal((await say(uuid(960))).operationId, uuid(960));
  const refused = await settled(() => look(uuid(960), "chat"));
  assert.equal(refused.state, "refused");
  assert.equal(fateOfWords(refused, true), "refused");
  await call("operation.dismiss", { operationId: uuid(960) });

  await say(uuid(961));
  await say(uuid(961));
  const taken = await settled(() => look(uuid(961), "chat"));
  assert.equal(fateOfWords(taken, true), "said");
  // Without the client's answer to the sending, finding nothing says nothing.
  assert.equal(fateOfWords(taken, false), "unsure");
  assert.equal(commands(from.written).filter(item => JSON.stringify(item.body).includes("日期选不了")).length, 1, "once");
});

test("on the page that stays open, what is written anew is said anew: the same button sends a second time", async t => {
  const { from, spaceId, call, look } = await open(t), target = { sessionKey: `owned:${uuid(200)}` };
  let kept: Kept | null = null;
  const keep = (value: Kept | null) => { kept = value; };
  const press = (key: string) => sayOnce(key, "任务写清楚了，请安排开工。", kept, keep, async operationId => {
    await call("chat.send", { spaceId, target, content: "任务写清楚了，请安排开工。", operationId });
    return { ok: true };
  });
  const confirmed = async (key: string) => {
    const operationId = kept!.operationId;
    heard(key, kept, await settled(() => look(operationId, "chat")), keep, () => undefined);
    return operationId;
  };
  const sent = () => commands(from.written).filter(item => JSON.stringify(item.body).includes("请安排开工")).length;

  const first = sayKey(uuid(900), uuid(902), "start");
  await press(first);
  const firstId = await confirmed(first);
  assert.deepEqual([sayState(first, kept), sent()], ["told", 1]);
  await press(first);
  assert.equal(sent(), 1, "not said twice of the same writing of the Task");

  // The Task is written anew while the page stays: the button is back, and what it says is sent under an ID of its own.
  const second = sayKey(uuid(900), uuid(903), "start");
  assert.equal(sayState(second, kept), "idle");
  await press(second);
  assert.notEqual(await confirmed(second), firstId);
  assert.deepEqual([sayState(second, kept), sent()], ["told", 2]);
});

test("a record left behind is found again and cleared once it is known what became of it, and no sooner", async t => {
  const { from, call, look } = await open(t), task = uuid(900), now = [uuid(911), uuid(912)];
  const earlier = `task-out:${task}:${uuid(910)}:opinion`, current = `task-out:${task}:${now[0]}:use`, other = `task-out:${uuid(905)}:${uuid(906)}:use`;
  await call("command.run", { command: opinion(uuid(970)) });
  for (const [key, operationId] of [[earlier, uuid(970)], [current, uuid(971)], [other, uuid(972)]]) await call("draft.write", { key, text: JSON.stringify({ operationId, said: ["原话"] }) });
  await call("draft.write", { key: "chat:one", text: "还在写" });
  const under = async () => (await call<{ drafts: Array<{ key: string; text: string }> }>("draft.under", { prefix: "task-" })).drafts;
  assert.deepEqual((await under()).map(item => item.key).sort(), [current, earlier, other].sort(), "nothing of the chats");

  const applied = await settled(() => look(uuid(970))), never = await look(uuid(971)), waiting: OperationStanding = { state: "pending" };
  const kept = readKept((await under()).find(item => item.key === earlier)!.text)!, page = { taskId: task, title: "导出", now };
  // Of an earlier delivery: it goes once anything is known. Of the current one: the page asks for itself.
  assert.deepEqual([finished(earlier, kept, applied, page), finished(earlier, kept, never, page), finished(earlier, kept, waiting, page)], [true, true, false]);
  assert.equal(finished(current, kept, applied, page), false);
  // Of a Task whose page is not up, or with none up: only what did get out; what never did is still the person's unsent words.
  for (const elsewhere of [page, null]) assert.deepEqual([finished(other, kept, applied, elsewhere), finished(other, kept, never, elsewhere)], [true, false]);
  // Words said by a button: found nothing is "said" only where the client had answered that it has them.
  const say = `task-say:${uuid(905)}:${uuid(907)}:start`;
  assert.deepEqual([finished(say, { operationId: uuid(973), said: ["开工", "handed"] }, { state: "applied" }, null), finished(say, { operationId: uuid(973), said: ["开工", "going"] }, { state: "applied" }, null)], [true, false]);
  assert.equal(sayState(say, null), "told", "and the button knows");
  await call("draft.write", { key: earlier, text: "" });
  assert.equal((await under()).length, 2);
  assert.ok(from.written.length > 0);
});

test("what did not get through is told as which Task, why and which words; what did is let go without a word", () => {
  const refused: OperationStanding = { state: "refused", error: { code: "FORBIDDEN", message: "任务已经换了交付" } };
  const kept = (...said: string[]): Kept => ({ operationId: uuid(980), said });
  for (const sent of ["check", "use", "opinion"] as const) assert.deepEqual([lostOf(sent, "导出", kept("failed", "话"), { state: "applied" }), lostOf(sent, "导出", kept("failed", "话"), { state: "pending" })], [null, null]);
  const use = lostOf("use", "导出", kept("bad", "按钮没了"), refused)!;
  assert.match(use.line, /^任务“导出”的使用反馈没有交上去：/);
  assert.equal(use.words, "不好用：按钮没了");
  assert.deepEqual(lostOf("opinion", "导出", kept("要第二版"), { state: "unknown" }), { line: "任务“导出”的意见没有交上去：服务没有收到。", words: "要第二版" });
  assert.equal(lostOf("check", "导出", kept("failed", "第 1 处：日期选不了"), { state: "unknown" })!.words, "第 1 处：日期选不了");
  // Words by a button: found nothing says "got through" only where the client had answered that it has them.
  assert.equal(lostOf("say", "导出", kept("请安排开工", "handed"), { state: "applied" }), null);
  assert.deepEqual(lostOf("say", "导出", kept("请安排开工", "going"), { state: "applied" }), { line: "任务“导出”上说的话，不知道发出去没有，到对话里看一眼", words: "请安排开工" });
  assert.match(lostOf("say", "导出", kept("请安排开工", "handed"), refused)!.line, /上说的话没有交上去：/);
  assert.deepEqual([readLost(JSON.stringify(use)), readLost("没写成"), readKept(JSON.stringify(use))], [use, null, null], "and it is never taken for a record still to ask about");
  assert.equal(lostKey(uuid(980)), `task-lost:${uuid(980)}`);
});

test("words written for a place and not yet said to be wrong stop the hand-in, instead of being left out of it", () => {
  const places: Place[] = [1, 2, 3].map(number => ({ number, how: `第 ${number} 处`, expect: null, mine: null, said: null }));
  const said = { seen: false as const, words: "说明没换", said: true as const }, draft = { seen: false as const, words: "按钮没了" };
  const writing = handInOf(places, { "1": said, "2": draft });
  assert.deepEqual([writing.unsaid, writing.said], [[2], [{ number: 1, wrong: "说明没换" }]]);
  assert.equal(writing.looked[1]!.state, null, "words not said of a place say nothing of it, whoever reads them later");
  const after = handInOf(places, { "1": said, "2": { ...draft, said: true } });
  assert.deepEqual([after.unsaid, after.said.map(item => item.number)], [[], [1, 2]]);
  // Nothing typed yet: nothing to lose.
  assert.deepEqual(handInOf(places, { "2": { seen: false, words: "  " } }).unsaid, []);
});

test("what is told of one box is one note: later takes the place of earlier, place by place, and nothing written afresh is dropped", () => {
  const first = toldTogether(null, "一", [[2, "乙处"], [1, "甲处"]]);
  assert.deepEqual([first.line, first.words], ["一", "第 1 处：甲处\n第 2 处：乙处"]);
  const grown = toldTogether(first, "二", [[1, "甲处，又写长了"]]);
  assert.deepEqual([grown.line, grown.words], ["二", "第 1 处：甲处，又写长了\n第 2 处：乙处"]);
  assert.equal(toldTogether(grown, "二", [[1, "甲处"]]).words, grown.words, "a shorter beginning of it says nothing new");
  assert.equal(toldTogether(first, "二", [[2, "另写的"]]).words, "第 1 处：甲处\n第 2 处：乙处\n第 2 处：另写的");
  assert.deepEqual(readLost(JSON.stringify(grown)), grown);
  assert.equal(toldTogether(null, "一", [[0, "没有处的框"]]).words, "没有处的框");
});

test("what was said about setting work going stands while the words stand, whatever the revision is called", () => {
  const words = { content: "## 出了什么事\n导出对不上", acceptance: "1. 重放一遍" };
  const read = (id: string, more: Partial<typeof words> = {}) =>
    ({ task: { state: "todo" }, revision: { id, ...words, ...more } }) as unknown as Parameters<typeof isOver>[2];
  const key = `task-done:t1:${wordingKey(words)}:say:start`;
  assert.equal(isOver(key, [], read("rev2"), "me", true), false);
  assert.equal(isOver(key, [], read("rev3", { acceptance: "1. 换过的一条" }), "me", true), true);
});
