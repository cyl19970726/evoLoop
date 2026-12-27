import assert from "node:assert/strict";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { TraceError, type Found, type Traces } from "../src/index.ts";
import { Session, id, leaked, place, random } from "./records.ts";

const file = (session: string): string => `-work-alpha/${session}.jsonl`;
const all = { saidBy: "owner", answers: true, all: true } as const;
/** What was said, how it was answered, and what is told besides, one line each. */
const told = (found: Found): string[] => found.hits.map(({ words, answer }) => {
  if (words?.state !== "read" || !answer) return "没有";
  const marks = [answer.withNext && "同下", answer.between && "插进过", answer.end !== "done" && answer.end, answer.later && `又${answer.later}`, answer.state === "none" && answer.nextSaid && "有下一句"].filter(Boolean);
  return `${words.said}>${answer.state === "said" ? answer.text : answer.state}${marks.length ? ` ${marks.join(" ")}` : ""}`;
});
const broken = (session: Session): Session => session.user([{ type: "text", text: "[Request interrupted by user]" }]);
const failed = (session: Session): Session => session.bare({ type: "assistant", timestamp: "2026-12-20T00:50:00.000Z", message: { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence", content: [{ type: "text", text: "API Error: 529" }] } });
const answers = async (t: Parameters<typeof place>[0], session: Session): Promise<string[]> => { const box = await place(t); await box.put(file(id(1)), session.text()); return told(await box.open().find(all)); };

// ---------------------------------------------------------------- which words are the answer

test("the answer is the last thing said in the turn, not what was said first in it nor in a turn someone else began", async t => {
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").says("我先看看").runs("ls").gives("a").ends("看完了，是甲").peer("帮个忙").ends("帮了").peer("再帮").says("一").ends("二").owner("乙").ends("是乙")), ["甲>看完了，是甲 又2", "乙>是乙"]);
});

test("a turn someone else began is counted once when the agent spoke in it, and what happens in it is not told of the answer", async t => {
  assert.deepEqual(await answers(t, broken(new Session(id(1)).owner("甲").ends("好了").peer("帮个忙").runs("ls").queued("再说一句", "peer").says("在帮")).peer("再来").runs("ls").queued("乙").ends("是乙")), ["甲>好了 又1", "乙>是乙"]);
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").sends("toolu_a").ends("我先去看").peer("上面写着 <tool-use-id>toolu_a</tool-use-id>").ends("知道了")), ["甲>我先去看 又1"], "only the host tells that a job is back");
});

test("words that come in while it works do not end the turn, and it is told that they did", async t => {
  const session = new Session(id(1)).owner("甲").says("我先看看").runs("ls").queued("插一句", "peer").gives("a").says("还在看").runs("ls").gives("a").ends("都好了").owner("乙").runs("ls").queued("有事", "task-notification").ends("是乙");
  assert.deepEqual(await answers(t, session), ["甲>都好了 插进过", "乙>是乙 插进过"]);
});

test("several things the owner said in one turn are answered by the same words", async t => {
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").says("我先看看").runs("ls").queued("乙").gives("a").runs("ls").queued("丙").ends("一起答")), ["甲>一起答 同下", "乙>一起答 同下", "丙>一起答"]);
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").owner("乙").ends("一起答")), ["甲>一起答 同下", "乙>一起答"], "sent one after the other before anything was done");
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").peer("插一句").ends("一起答")), ["甲>一起答 插进过"]);
});

test("a job it sent off for these words coming back goes on with the answer; one sent off before does not", async t => {
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").sends("toolu_a").gives("去了").ends("我先去看").back("toolu_a").sends("toolu_b").ends("看了一半").back("toolu_b").ends("看完了").back("toolu_a").ends("又回来一次").owner("乙").ends("是乙").back("toolu_b").ends("晚到的")),
    ["甲>又回来一次", "乙>是乙 又1"]);
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").sends("toolu_a").ends("我先去看").peer("插一句").ends("答别人").back("toolu_a").ends("看完了")), ["甲>我先去看 又2"], "someone else's turn came first");
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").runs("ls").sends("toolu_a").back("toolu_a").says("回来了").ends("好了").notice("到点了").ends("看过了")), ["甲>好了 又1"], "a notice that names no job is someone else's");
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").sends("toolu_a").ends("我先去看").back("toolu_a").peer("插一句").ends("好了")), ["甲>好了 插进过"], "words that came right behind it, before anything was done");
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").sends("toolu_a").ends("我先去看").back("toolu_a")), ["甲>我先去看 open"], "it is to go on");
});

test("a job of its own that comes back while it still works is not someone else's words", async t => {
  const session = new Session(id(1)).owner("甲").sends("toolu_a"); session.queued("<tool-use-id>toolu_a</tool-use-id>", "task-notification").ends("看完了");
  assert.deepEqual(await answers(t, session), ["甲>看完了"]);
});

test("a turn cut short gives the last words before it and says so", async t => {
  assert.deepEqual(await answers(t, broken(new Session(id(1)).owner("甲").says("看到一半").runs("ls")).owner("乙").ends("是乙")), ["甲>看到一半 stopped", "乙>是乙"]);
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").says("看到一半").runs("ls").gives("a").owner("乙").ends("是乙")), ["甲>看到一半 stopped", "乙>是乙"], "the power went, and nothing says so");
  assert.deepEqual(await answers(t, failed(new Session(id(1)).owner("甲").says("看到一半")).owner("乙").ends("是乙")), ["甲>看到一半 stopped", "乙>是乙"], "the host's words are not the agent's");
  for (const end of [broken, failed]) assert.deepEqual(await answers(t, end(new Session(id(1)).owner("甲").says("看到一半"))), ["甲>看到一半 stopped"], "and nothing after it");
  assert.deepEqual(await answers(t, failed(new Session(id(1)).owner("甲").ends("好了"))), ["甲>好了"], "it had come to its end before");
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").says("看到一半").runs("ls")), ["甲>看到一半 open"], "the record ends here");
});

test("nothing said back is told apart: before the owner spoke again, or not yet", async t => {
  assert.deepEqual(await answers(t, broken(new Session(id(1)).owner("甲").runs("ls")).owner("乙").runs("ls")), ["甲>none stopped 有下一句", "乙>none open"]);
  assert.deepEqual(await answers(t, broken(new Session(id(1)).owner("甲")).owner("乙").ends("是乙")), ["甲>none stopped 有下一句", "乙>是乙"], "broken off before anything was done");
});

test("an answer is covered as when its place is opened, and is not searched", async t => {
  const box = await place(t), secret = random("base62", 11), session = new Session(id(1)).owner("服务器密码是多少").runs("ls").queued("插一句", "peer").ends(`是 ${secret}，密码\n已经写好了`);
  await box.put(file(id(1)), session.text());
  const traces = box.open(), [hit] = (await traces.find(all)).hits, answer = hit!.answer!;
  assert.ok(answer.state === "said" && answer.place); assert.equal(leaked(secret, JSON.stringify(hit)), false); assert.match(answer.text!, /已经写好了/);
  const opened = await traces.read(answer.place!); assert.ok(opened.state === "read" && opened.text.includes(answer.text!));
  assert.equal((await traces.find({ ...all, has: "写好" })).total, 0); assert.equal((await traces.find({ ...all, has: "服务器" })).hits[0]!.answer?.state, "said");
});

test("a long answer is cut after it is covered; one in the same stretch gives no other place", async t => {
  const box = await place(t), secret = random("base62", 40); await box.put(file(id(1)), new Session(id(1)).owner("甲").ends(`${"长".repeat(280)} ${secret}${"尾".repeat(200)}`).text());
  const [hit] = (await box.open().find(all)).hits; assert.equal(leaked(secret, hit!.answer!.text!), false); assert.equal(hit!.answer!.text!.endsWith("…"), true); assert.equal(hit!.answer!.place, undefined);
});

test("answers are given only for what the owner said, and only when asked for", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("甲").ends("好").text()); const traces: Traces = box.open();
  await assert.rejects(traces.find({ saidBy: "session", answers: true }), (error: unknown) => error instanceof TraceError && /只有使用者说的/.test(error.message)); await assert.rejects(traces.find({ from: "2026-12-20", answers: true }), TraceError);
  assert.equal((await traces.find({ who: "使用者", answers: true })).hits[0]!.answer!.text, "好"); assert.equal((await traces.find({ saidBy: "owner", words: true })).hits[0]!.answer, undefined);
});

test("an answer the catalogue has not come to is covered by what was said ahead of it all the same", async t => {
  const asks = (): Session => new Session(id(1)).owner("甲").runs("x".repeat(3000)).queued("服务器密码是多少", "peer").queued("Hunter2xy", "peer").ends("收到，Hunter2xy 已经填进去了"), box = await place(t); await box.put(file(id(1)), asks().text());
  for (const roundBytes of [1000, 1 << 28]) { const [hit] = (await box.open({ limits: { roundBytes } }).find(all)).hits; assert.match(hit!.answer!.text!, /已经填进去了/); assert.doesNotMatch(hit!.answer!.text!, /Hunter2xy/, String(roundBytes)); }
});

test("a blank line after the last words is not the answer, nor is what a subagent said among the lines of an old record", async t => {
  assert.deepEqual(await answers(t, new Session(id(1)).owner("甲").says("都好了，在第二台").says("\n\n").runs("ls").says(" ")), ["甲>都好了，在第二台 open"]);
  const old = new Session(id(1)).owner("甲").says("我先看看").user("子任务", { isSidechain: true }).bare({ type: "assistant", isSidechain: true, timestamp: "2026-12-20T00:04:00.000Z", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "子任务做完了" }] } });
  assert.deepEqual(await answers(t, old), ["甲>我先看看 open"]); assert.deepEqual(await answers(t, old.ends("看完了")), ["甲>看完了"]);
});

test("while the rest is not taken in yet the answer is still found, without a place", async t => {
  const box = await place(t), session = new Session(id(1)).owner("甲").runs("x".repeat(3000)).queued("插一句", "peer").ends("都好了"); await box.put(file(id(1)), session.text());
  const found = await box.open({ limits: { roundBytes: 1000 } }).find(all); assert.ok(found.coverage.waiting > 0); assert.deepEqual(told(found), ["甲>都好了 插进过"]); assert.equal(found.hits[0]!.answer!.place, undefined);
});

// ---------------------------------------------------------------- the same words sent twice

test("the same words sent again before anything was said back are one, at the place the work went on from", async t => {
  const box = await place(t), session = new Session(id(1)).owner("继续").owner("继续").owner("继续").runs("ls").ends("好").owner("继续").ends("又好").owner("甲").owner("乙").runs("ls").queued("乙").ends("好");
  await box.put(file(id(1)), session.text()); const found = await box.open().find({ saidBy: "owner", words: true });
  assert.deepEqual(found.hits.map(hit => [hit.words?.state === "read" && hit.words.said, hit.times]), [["继续", 3], ["继续", undefined], ["甲", undefined], ["乙", 2]]); assert.equal(found.total, 4);
  const first = await box.open().read(found.hits[0]!.place); assert.ok(first.state === "read" && /用工具 Bash/.test(first.text));
});

test("words are not one when something was said between, when someone else spoke between, or when what came with them differs", async t => {
  const box = await place(t), picture = (data: string): unknown => [{ type: "text", text: "看图" }, { type: "image", source: { type: "base64", data } }], human = { origin: { kind: "human" } };
  await box.put(file(id(1)), new Session(id(1)).owner("继续").says("在做").queued("继续").ends("好").user(picture("AAAA"), human).user(picture("BBBB"), human).ends("好").owner("嗯").peer("插一句").owner("嗯").ends("好").user([{ type: "text", text: "看一下" }, { type: "document", source: { data: "AAAA" } }], human).user([{ type: "text", text: "看一下" }, { type: "document", source: { data: "BBBB" } }], human).ends("好")
    .owner("看\n<pasted_content id=\"1\">\n一\n</pasted_content id=\"1\">").owner("看\n<pasted_content id=\"2\">\n二\n</pasted_content id=\"2\">").text());
  const found = await box.open().find({ saidBy: "owner" }); assert.equal(found.total, 10); assert.ok(found.hits.every(hit => hit.times === undefined));
});

test("what the host adds does not make the same words different, and stretches of work are not joined", async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("看 #7\n<system-reminder>\n一\n</system-reminder>").owner("看 #7").ends("好").text());
  const traces = box.open(); assert.equal((await traces.find({ saidBy: "owner" })).total, 1); assert.equal((await traces.find({ pr: "7" })).total, 2);
});

// ---------------------------------------------------------------- what was quoted and what was typed as a command

test("what the owner quoted and the command they typed are told apart from what they said", async t => {
  const box = await place(t), session = new Session(id(1)).owner("<!-- reply 3 -->\n> 已经装好了\n> 第二行\n\n哪台装的？").ends("这台").owner("<bash-input>make 清理</bash-input><bash-stdout>删了 3 个</bash-stdout><bash-stderr></bash-stderr>").ends("好").owner("> 自己打的\n\n不算引").owner("说起 <bash-input> 这个记号").owner("<!-- reply 4 -->\n> \n\n空的").owner("说起 <!-- reply 1 -->\n> 这个记号").user("<bash-input>ls</bash-input>");
  await box.put(file(id(1)), session.text()); const traces = box.open(), { hits } = await traces.find({ saidBy: "owner", words: true });
  assert.deepEqual(hits.map(({ words }) => words?.state === "read" && [words.said, words.quotes, words.commands]), [["哪台装的？", ["已经装好了\n第二行"], []], ["", [], ["make 清理"]], ["> 自己打的\n\n不算引", [], []], ["说起 <bash-input> 这个记号", [], []], ["空的", [], []], ["说起 <!-- reply 1 -->\n> 这个记号", [], []]]);
  assert.equal((await traces.find({ saidBy: "unclear" })).total, 1, "a command without the mark of who typed it");
  const quoted = await traces.read(hits[0]!.place), typed = await traces.read(hits[1]!.place); assert.ok(quoted.state === "read" && typed.state === "read");
  assert.match(quoted.text, /使用者：\n<!-- reply 3 -->\n> 已经装好了\n> 第二行\n\n哪台装的？/, "opened, it stands as it was written"); assert.match(typed.text, /使用者敲的命令：\nmake 清理/); assert.match(typed.text, /系统加进这句话里的：\n<bash-stdout>删了 3 个/); assert.doesNotMatch(typed.text, /bash-input/);
  assert.equal((await traces.find({ saidBy: "owner", has: "装好" })).total, 1); assert.equal((await traces.find({ saidBy: "owner", has: "清理" })).total, 1);
});

test("a typed command that speaks of a password is not shown on that line, and the first lines it gave back are covered", async t => {
  const box = await place(t), secret = random("base62", 9), back = random("base36", 9);
  await box.put(file(id(1)), new Session(id(1)).owner(`<bash-input>echo 密码在这 && login ${secret}\n${"ls\n".repeat(9)}ls</bash-input><bash-stdout>${back}\n二\n三\n四\n五</bash-stdout>`).ends("好").text());
  const traces = box.open(), { hits: [hit] } = await traces.find({ saidBy: "owner", words: true }), opened = await traces.read(hit!.place); assert.ok(opened.state === "read" && hit!.words?.state === "read");
  for (const secretOne of [secret, back]) for (const shown of [opened.text, JSON.stringify(hit)]) assert.equal(shown.includes(secretOne), false);
  assert.match(hit!.words.commands[0]!, /没给看\nls\n[^]*ls$/); assert.equal((await traces.find({ saidBy: "owner", has: "没给看" })).total, 0, "our own words are not theirs"); assert.equal((await traces.find({ saidBy: "owner", has: secret })).total, 0);
});

test("taking the quote out does not uncover anything: what stands around it still tells", async t => {
  const value = random("base36", 8), quote = (words: string): string => `<!-- reply 1 -->\n> ${words}`, folded = random("base62", 40);
  const cases: [string, Session, string[]][] = [
    ["the next message says what it was", new Session(id(1)).owner(`${quote(value)}\n\n这个对吗`).says("对，这就是数据库密码").ends("好"), [value]], ["or the owner does", new Session(id(1)).owner(`${quote("correct-horse-battery")}\n\n这是什么`).owner("这个密码要改").ends("好"), ["correct-horse-battery"]],
    ["a covered line above", new Session(id(1)).owner(`${quote(`提交号 ${random("hex", 40)}`)}\n\npassword 换过了，用 ${value} 登录`).ends("好"), [value]], ["a key broken over two lines", new Session(id(1)).owner(`deploy-key:\nci-deploy-2\n${quote(`${folded.slice(0, 20)}\n> ${folded.slice(20)}`)}`).ends("好"), [folded.slice(0, 20), folded.slice(20)]],
    ["two quotes", new Session(id(1)).owner(`${quote("mysql -u root -p")}\n\n看\n${quote("密码 correcthorse")}`).ends("好"), ["correcthorse"]]];
  for (const [name, session, values] of cases) {
    const box = await place(t); await box.put(file(id(1)), session.text()); const traces = box.open(), { hits } = await traces.find({ ...all }), opened = await traces.read(hits[0]!.place); assert.ok(opened.state === "read" && hits[0]!.words?.state === "read" && hits[0]!.words.quotes.length, name);
    for (const secret of values) { assert.equal(JSON.stringify(hits).includes(secret), false, name); assert.equal(opened.text.includes(secret), false, name); assert.equal((await traces.find({ ...all, has: secret })).total, 0, name); }
  }
});

test("a password asked for in what was quoted covers the answer said below it", async t => {
  const box = await place(t), secret = random("base36", 8); await box.put(file(id(1)), new Session(id(1)).owner(`<!-- reply 1 -->\n> 服务器密码是多少？\n\n${secret}`).ends("好").text());
  const { hits: [hit] } = await box.open().find({ saidBy: "owner", words: true }); assert.ok(hit!.words?.state === "read"); assert.equal(hit!.words.said.includes(secret), false);
});

test("a password spoken of in what was quoted or typed covers what the next tool gave back", async t => {
  for (const words of ["<!-- reply 1 -->\n> 密码发我", "<bash-input>echo 密码</bash-input><bash-stdout>好</bash-stdout>"]) {
    const box = await place(t), secret = random("base36", 8); await box.put(file(id(1)), new Session(id(1)).owner(words).runs("cat one").gives(`${secret}\n完`).ends("好").text());
    const traces = box.open(), opened = await traces.read((await traces.find({ saidBy: "owner" })).hits[0]!.place); assert.ok(opened.state === "read" && /完/.test(opened.text)); assert.equal(opened.text.includes(secret), false, words);
  }
});

test("an answer that was still being written when the records were looked at is given with its place", async t => {
  const box = await place(t), session = new Session(id(1)).owner("甲").runs("ls").gives("a").queued("插一句", "peer").says("还在看"), before = session.text(); await box.put(file(id(1)), before);
  const traces = box.open(), cover = await traces.refresh(); await box.more(file(id(1)), session.ends("看完了").text().slice(before.length));
  traces.refresh = async () => cover; const [hit] = (await traces.find(all)).hits; assert.equal(hit!.answer?.text, "看完了"); assert.ok(hit!.answer.place);
  const settled = box.open(), opened = await settled.read(hit!.answer.place); assert.ok(opened.state === "read" && opened.text.includes("看完了"));
  assert.equal((await settled.find(all)).hits[0]!.answer!.place, (await settled.find({ saidBy: "session" })).hits[0]!.place, "once it is taken in, the place is the one the catalogue gives");
  const same = new Session(id(2)).owner("乙").runs("ls").gives("a"), had = same.text(), other = await place(t); await other.put(file(id(2)), had);
  const early = other.open(), then = await early.refresh(); await other.more(file(id(2)), same.ends("也看完了").text().slice(had.length)); early.refresh = async () => then;
  const [own] = (await early.find(all)).hits; assert.equal(own!.answer?.text, "也看完了"); const whole = await other.open().read(own!.answer.place ?? own!.place); assert.ok(whole.state === "read" && whole.text.includes("也看完了"), "in the stretch of the owner's words, which has grown");
});

test("words that cannot be opened are given no answer", { skip: process.getuid?.() === 0 }, async t => {
  const box = await place(t); await box.put(file(id(1)), new Session(id(1)).owner("甲").ends("好").text()); const traces = box.open(); await traces.refresh();
  const path = join(box.records, file(id(1))); await chmod(path, 0);
  const [hit] = (await traces.find(all).finally(() => chmod(path, 0o600))).hits; assert.equal(hit!.words?.state, "closed"); assert.equal(hit!.answer, undefined);
});
