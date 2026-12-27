// Every question about an 改进任务 as the user reads it: the title, the lines under it and the buttons, word for word.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { ImprovementChase, LastTry } from "@evoloop/core";
import { agreeQuestion, leaderText, STUCK_OPTIONS, userFirst, userQuestion, type Question } from "../src/improvement-tasks/text.js";

const now = "2026-11-20T01:00:00.000Z", title = "交接先写已经问过什么", ready = { ready: true };
const night = { id: "night-actor", name: "night", shown: "夜班" }, checker = { id: "check-actor", name: "check", shown: "质检" }, reader = { id: "read-actor", name: "read", shown: "看结果的" };
const text = (more: { fault?: string; change?: string; who?: string } = {}) => `## 出自哪件真事\n\n上周三夜班交接。\n\n## 什么毛病\n\n${more.fault ?? "交接只写做到哪，没写已经问过什么。客人因此被问了两遍。"}\n\n## 改哪一样\n\n哪一类：规矩\n改到谁：${more.who ?? "夜班"}\n要先问的：改规矩或放宽检查\n\n${more.change ?? "改成：交接先写已经问过什么，再写做到哪。"}\n\n## 哪天装\n\n2026-11-02`;
const chase = (more: Partial<ImprovementChase>): ImprovementChase => ({ taskId: randomUUID(), title, stage: "install", from: now, key: [], place: { groups: ["夜班"], why: "" }, first: night, nobody: null, installBy: "2026-11-02", handedIn: null, handedInAt: null, turnedDown: false, installedOnce: null, triedBad: false, look: null, content: text(), acceptance: "看得到新写法", ...more });
const handedIn = { handedIn: randomUUID(), handedInAt: "2026-11-01T23:30:00.000Z", first: checker };
const look = (where = "交接记录里，数一数重复问了几次") => ({ stage: "look" as const, first: reader, look: { deliveryId: randomUUID(), planVersion: 1, plan: { by: "read-actor", dueAt: "2026-11-09T02:00:00.000Z", where } } });
const told = { first: true, leader: true, same: false }, away = { ...told, first: false };
const card = ({ readerBrief, options }: Question) => [readerBrief.question, ...readerBrief.facts, options];
const stays = "你选了，统筹去办。不选，它就一直停着，这个群的下一件改进也开始不了。";

test("what stands still says in its title what happened, then who was told, then what comes of an answer and of none", () => {
  assert.deepEqual(card(userQuestion(chase({}), told, ready, now)), [`没装上：${title}`, "说好 11月2日 装上，到现在还没人说装好了。", "叫过夜班，也告诉过统筹，都没动。", stays, ["换个人装", "先不做了", "再等几天"]]);
  assert.deepEqual(card(userQuestion(chase(handedIn), told, ready, now)), [`没人核对：${title}`, "11月2日 说装上了，还没有人去核对是不是真的。", "叫过质检，也告诉过统筹，都没动。", stays, ["换个人核", "先撤掉", "再等几天"]]);
  assert.deepEqual(card(userQuestion(chase(look()), told, ready, now)), [`没人看结果：${title}`, "约好 11月9日 看有没有变好，到现在还没有结论。", "叫过看结果的，也告诉过统筹，都没动。", stays, ["换个人看", "先撤掉", "再等几天"]]);
  assert.deepEqual(card(userQuestion(chase({ stage: "undo" }), told, ready, now)), [`没撤掉：${title}`, "试下来不好，说了要撤，到现在还没办完。", "叫过夜班，也告诉过统筹，都没动。", stays, ["换个人撤", "再等几天"]]);
});

test("checked and found not to be right: somebody did say that it was in place, and it may stand there, so it is not just dropped", () => {
  assert.deepEqual(card(userQuestion(chase({ turnedDown: true }), told, ready, now)), [`没装上：${title}`, "说好 11月2日 装上，核过说没装对，到现在还没人说改好了。", "叫过夜班，也告诉过统筹，都没动。", stays, ["换个人装", "先撤掉", "再等几天"]]);
  assert.equal(userFirst(chase({ turnedDown: true }), ready, now).readerBrief.facts[0], "说好 11月2日 装上，核过说没装对，还等着你说改好了。");
});

test("said to be in place before, and not handed in again since: it may stand there, so it is neither said to be missing nor just dropped", () => {
  const once = (since: "put_back" | "changed" | "not_done") => ({ installedOnce: { at: "2026-11-01T23:30:00.000Z", since } }), stuck = ["换个人装", "先撤掉", "再等几天"];
  assert.deepEqual(card(userQuestion(chase(once("put_back")), told, ready, now)), [`没装好：${title}`, "11月2日 说装上过，后来退回重做，到现在没人说装好了没有。东西可能还装在那里。", "叫过夜班，也告诉过统筹，都没动。", stays, stuck]);
  const loose = userQuestion(chase({ ...once("put_back"), first: null, nobody: "not_given_out" }), told, ready, now);
  assert.equal(loose.readerBrief.facts[0], "11月2日 说装上过，后来退回了，到现在没人说装好了没有。东西可能还装在那里。"); assert.equal(loose.readerBrief.facts[1], "还没有交给谁去做。告诉过统筹，没动。"); assert.deepEqual(loose.options, stuck);
  assert.equal(userQuestion(chase({ ...once("put_back"), first: null, nobody: "not_started" }), told, ready, now).readerBrief.facts[0], "11月2日 说装上过，后来退回重做，到现在没人说装好了没有。东西可能还装在那里。");
  assert.equal(userQuestion(chase(once("not_done")), told, ready, now).readerBrief.facts[0], "11月2日 说装上过，后来又说没装成，到现在没人说装好了没有。东西可能还装在那里。");
  assert.equal(userQuestion(chase(once("changed")), told, ready, now).readerBrief.facts[0], "11月2日 说装上过，后来又改动过，到现在没人说装好了没有。东西可能还装在那里。");
  assert.equal(userFirst(chase(once("put_back")), ready, now).readerBrief.facts[0], "11月2日 说装上过，后来退回重做，还等着你说装好了没有。东西可能还装在那里。");
});

test("before it is cancelled the Leader is told to look at it: when told, and again with what the user answered; not on the card", () => {
  const look = "以前说装上过，取消以前先看一眼装的地方，还在就先换回去。", once = { installedOnce: { at: "2026-11-01T23:30:00.000Z", since: "put_back" as const } };
  for (const more of [once, { ...once, turnedDown: true }]) {
    assert.ok(leaderText("p", chase(more), true, false).split("\n").includes(look));
    for (const asked of [userQuestion(chase(more), told, ready, now), userFirst(chase(more), ready, now)]) { assert.equal(asked.question.split("\n下面是这件任务的正文。")[0]!.split("\n").at(-1), look); assert.ok(!asked.readerBrief.facts.some(fact => fact.includes("取消以前"))); }
  }
  for (const more of [{}, handedIn, { stage: "undo" as const }]) assert.doesNotMatch(leaderText("p", chase(more), true, false) + userQuestion(chase(more), told, ready, now).question, /取消以前先看一眼/);
});

test("who could not be reached is not said to have been told", () => {
  const second = (more: Partial<ImprovementChase>, reached: typeof told) => userQuestion(chase(more), reached, ready, now).readerBrief.facts[1];
  assert.equal(second(look(), away), "约好的人叫不到，也告诉过统筹。"); assert.equal(second({}, away), "动手的人叫不到，也告诉过统筹。"); assert.equal(second(handedIn, away), "核对的人叫不到，也告诉过统筹。");
  assert.equal(second({}, { ...told, leader: false }), "叫过夜班，没动。统筹叫不到。"); assert.equal(second({}, { ...away, leader: false }), "动手的人叫不到，统筹也叫不到。");
  assert.equal(second({ first: { id: "x", name: "night", shown: "night_shift" } }, told), "叫过动手的人，也告诉过统筹，都没动。", "a name the card cannot show does not take the line with it");
  assert.equal(second({}, { ...told, same: true }), "叫过夜班，没动。"); assert.equal(second({}, { ...away, same: true }), "动手的人叫不到。");
});

test("the user reads the names of the list beside it, an agent the names of the team file; one without such a name is called by what they do", () => {
  const second = (more: Partial<ImprovementChase>) => userQuestion(chase(more), told, ready, now).readerBrief.facts[1];
  assert.equal(second({}), "叫过夜班，也告诉过统筹，都没动。"); assert.match(leaderText("p", chase({}), true, false), /已经叫过 night。/); assert.match(leaderText("p", chase({}), false, false), /该动手的是 night，但是叫不到/);
  assert.match(second({ first: { ...night, shown: "夜班".repeat(120) } })!, /^叫过(?:夜班)+夜?…，也告诉过统筹，都没动。$/, "a name that goes on leaves room for the rest");
  for (const before of ["", "夜班", "夜班的群助手会话 "]) assert.equal(second({ first: { ...night, shown: `${before}3f2b8c1e-1234-4abc-8def-0123456789ab` } }), "叫过动手的人，也告诉过统筹，都没动。", "no id, nor what is left of one where the name is cut");
  assert.match(agree(text(), last({ foundBy: "核对".repeat(60) })).readerBrief.facts[0]!, /^上次 11月2日 说装上了，(?:核对)+核?…说不好：这一周重复问了 9 次，比以前还多。$/);
  assert.equal(agree(text(), last({ foundBy: "夜班的群助手会话 3f2b8c1e-1234-4abc-8def-0123456789ab" })).readerBrief.facts[0], "上次的结果写在详情里。");
  const unknown = { ...night, shown: null };
  assert.equal(second({ first: unknown }), "叫过动手的人，也告诉过统筹，都没动。"); assert.equal(second({ ...handedIn, first: unknown }), "叫过核对的人，也告诉过统筹，都没动。"); assert.equal(second({ ...look(), first: unknown }), "叫过约好的人，也告诉过统筹，都没动。");
  assert.match(agree(text(), last({ reopened: { by: null, reason: "没试好" } })).readerBrief.facts[1]!, /^换回去没有：没单独写。退回时写的是“没试好”。$/);
});

test("tried before and found bad: the card says that it is another try, and it is looked at before it is cancelled", () => {
  const look1 = "以前说装上过，取消以前先看一眼装的地方，还在就先换回去。", again = { triedBad: true }, late = "上次没试好，这回说好 11月2日 装上，";
  assert.deepEqual(card(userQuestion(chase(again), told, ready, now)), [`没装上：${title}`, `${late}到现在还没人说装好了。`, "叫过夜班，也告诉过统筹，都没动。", stays, ["换个人装", "先不做了", "再等几天"]]);
  assert.equal(userQuestion(chase({ ...again, first: null, nobody: "not_given_out" }), { ...told, first: false }, ready, now).readerBrief.facts[0], `${late}到现在还没装。`);
  assert.equal(userQuestion(chase({ ...again, turnedDown: true }), told, ready, now).readerBrief.facts[0], `${late}核过说没装对，到现在还没人说改好了。`);
  assert.equal(userFirst(chase(again), ready, now).readerBrief.facts[0], `${late}还等着你说装好了。`);
  for (const more of [again, { ...again, first: null, nobody: "not_given_out" as const }, { ...again, ...handedIn }, { ...again, installedOnce: { at: "2026-11-01T23:30:00.000Z", since: "put_back" as const } }]) {
    assert.equal(leaderText("p", chase(more), true, false).split(look1).length, 2, "the Leader is told once");
    for (const asked of [userQuestion(chase(more), told, ready, now), userFirst(chase(more), ready, now)]) assert.equal(asked.question.split(look1).length, 2, "and hears it once more with what the user answered");
  }
});

test("opened, one that stands still has the lines of the card first, and under them the text of the Task, as when they are asked for a yes", () => {
  const long = `${text()}\n\n## 以前的数\n\n${"长".repeat(9000)}`, once = { installedOnce: { at: "2026-11-01T23:30:00.000Z", since: "put_back" as const } };
  for (const more of [{}, handedIn, look("很".repeat(400)), { stage: "undo" as const }, once, { triedBad: true }]) for (const content of [text(), long]) {
    const item = chase({ ...more, content });
    for (const { question, readerBrief } of [userQuestion(item, told, ready, now), userFirst(item, ready, now)]) {
      const [head, body] = question.split("\n下面是这件任务的正文"), [first, ...rest] = readerBrief.facts;
      assert.ok(question.length <= 4000 && head!.startsWith(first!)); assert.ok(head!.includes(rest.at(-1)!), "what comes of an answer goes to the Leader with it");
      if ("installedOnce" in more || "triedBad" in more) assert.match(head!, /取消以前先看一眼装的地方，还在就先换回去。$/);
      assert.match(body!, content === long ? /^，没放完，剩下的在这件任务的页面上。\n\n【出自哪件真事】/ : /^。\n\n【出自哪件真事】[^]*改到谁：夜班[^]*【哪天装】[^]*【怎样算完成】\n\n看得到新写法$/);
    }
  }
});

test("what was given to nobody holds no place: only what holds one keeps the next from starting", () => {
  const facts = (nobody: ImprovementChase["nobody"], leader = true) => userQuestion(chase({ first: null, nobody }), { first: false, leader, same: false }, ready, now).readerBrief.facts;
  assert.deepEqual(facts("not_given_out"), ["说好 11月2日 装上，到现在还没装。", "还没有交给谁去做。告诉过统筹，没动。", "你选了，统筹去办。不选，它就一直停着。"]);
  assert.deepEqual(facts("not_started").slice(1), ["交给人了，还没有开工。告诉过统筹，没动。", "你选了，统筹去办。不选，它就一直停着。"]);
  assert.equal(facts("not_started")[0], "说好 11月2日 装上，到现在还没装。"); assert.equal(facts("no_holder")[0], "说好 11月2日 装上，到现在还没人说装好了。", "begun, it may be in place and nobody said so");
  assert.deepEqual(facts("no_holder", false).slice(1), ["看不出现在在谁手上。统筹叫不到。", stays]);
});

test("what cannot start meanwhile goes by what it takes up: that group, those groups, or every one", () => {
  const last = (place: ImprovementChase["place"]) => [userQuestion(chase({ place }), told, ready, now), userFirst(chase({ place }), ready, now)].map(asked => asked.readerBrief.facts[2]!.replace(/^.*它就/, "它就"));
  for (const [place, words] of [[{ groups: ["夜班"], why: "" }, "这个群的下一件改进也开始不了"], [{ groups: ["夜班", "日班"], why: "" }, "这几个群的下一件改进也开始不了"], [{ groups: null, why: "改到所有人" }, "哪个群的下一件改进都开始不了"]] as const)
    assert.deepEqual(last(place as ImprovementChase["place"]), Array(2).fill(`它就一直停着，${words}。`));
});

test("where the Leader does not hear the answer now, that is said in place of 统筹去办", () => {
  assert.match(userQuestion(chase({}), told, { ready: false }, now).readerBrief.facts[2]!, /^统筹现在没开，你选了，等它开了再告诉它。不选，/);
  assert.match(userQuestion(chase({}), told, null, now).readerBrief.facts[2]!, /^系统叫不到统筹，你选了，要自己去告诉它。不选，/);
});

test("where it is the user who has to move, the title says what, and they may hand it on with a button", () => {
  const still = "都不动，它就一直停着，这个群的下一件改进也开始不了。", last = `不想自己来，就在这里选一个，统筹去办。${still}`;
  assert.equal(userFirst(chase({}), { ready: false }, now).readerBrief.facts[2], `不想自己来，就在这里选一个，统筹现在没开，等它开了再告诉它。${still}`);
  assert.equal(userFirst(chase({}), null, now).readerBrief.facts[2], `不想自己来，就在这里选一个，系统叫不到统筹，要自己去告诉它。${still}`);
  assert.deepEqual(card(userFirst(chase(look()), ready, now)), [`该你看了：${title}`, "约好 11月9日 看有没有变好，约的是你看。",
    "去看这里：交接记录里，数一数重复问了几次。看完到桌面客户端里这件任务的页面上，记“好用”或者“不好用”。", last, ["换个人看", "先撤掉", "再等几天"]]);
  assert.deepEqual(card(userFirst(chase(handedIn), ready, now)), [`该你核对了：${title}`, "11月2日 说装上了，约的是你核对。",
    "到装的地方看一眼：是不是真装上了，和正文写的一不一样。再到桌面客户端里这件任务的页面上，逐处点“看到了”或者“不对”，再按下面的按钮交上去。", last, ["换个人核", "先撤掉", "再等几天"]]);
  assert.deepEqual(card(userFirst(chase({}), ready, now)), [`该你装了：${title}`, "说好 11月2日 装上，还等着你说装好了。", "装好了，就告诉统筹装在哪、什么时候装的，由统筹登记。", last, ["换个人装", "先不做了", "再等几天"]]);
  assert.deepEqual(card(userFirst(chase({ stage: "undo" }), ready, now)), [`该你撤了：${title}`, "试下来不好，说了要撤，到现在还没办完，它在你手上。", "把装的地方换回原样，再告诉统筹。", last, ["换个人撤", "再等几天"]]);
  // Where to look may be long, or an address: what to do after is there all the same.
  for (const where of ["很".repeat(200), "https://example.test/log"]) { const { readerBrief, question } = userFirst(chase(look(where)), ready, now);
    assert.equal(readerBrief.facts.length, 3); assert.match(readerBrief.facts[1]!, /看完到桌面客户端里这件任务的页面上，记“好用”或者“不好用”。$/); assert.ok(question.includes(where)); }
});

const last = (more: Partial<LastTry> = {}): LastTry => ({ handedInAt: "2026-11-02T01:30:00.000Z", foundBy: "夜班", seen: "这一周重复问了 9 次，比以前还多", since: false, sameChange: false, reopened: { by: "统筹", reason: "换回去没有：换回去了，交接页还是原来的样子" }, ...more });
const agree = (content: string, tried: LastTry | null = null) => agreeQuestion({ taskId: randomUUID(), requestId: randomUUID(), title, why: "改的是规矩", content, acceptance: "看得到新写法", last: tried }, ready, now);

test("asked for a yes: what is wrong first, then what it becomes, then what comes of a yes and of no answer", () => {
  assert.deepEqual(card(agree(text())), [`要不要改：${title}`, "毛病：交接只写做到哪，没写已经问过什么。", "改成：交接先写已经问过什么，再写做到哪。", "点“可以改”就开始试，不好会撤。不点，就不会开始。", ["可以改", "先不改"]]);
  assert.deepEqual(card(agree(text(), last())), [`上次没试好，要不要再改：${title}`, "上次 11月2日 说装上了，夜班说不好：这一周重复问了 9 次，比以前还多。", "换回去没有：换回去了，交接页还是原来的样子。",
    "这回改成：交接先写已经问过什么，再写做到哪。", ["可以改", "先不改"]]);
  assert.equal(agree(text(), last({ sameChange: true })).readerBrief.facts[2], "这回改成：交接先写已经问过什么，再写做到哪。跟上次一样。");
  assert.equal(agree(text({ change: `改成：${"长".repeat(300)}` }), last({ sameChange: true })).readerBrief.facts[2]!.slice(-7), "…跟上次一样。");
});

test("what the card cannot show it says is written further down, and never leaves out", () => {
  assert.deepEqual(agree(text({ fault: "见 https://example.test/a 。", change: "改成：看 ./交接页.md" })).readerBrief.facts.slice(0, 2), ["毛病：写在详情里。", "改成：写在详情里。"]);
  assert.equal(agree(text(), last({ foundBy: "night_shift" })).readerBrief.facts[0], "上次的结果写在详情里。", "nor is it lost where the name itself cannot be shown there");
  assert.equal(agree(text({ change: "改成：甲\n改成：乙" })).readerBrief.facts[1], "改成：看详情里的正文。"); assert.equal(agree(text({ change: "把它换掉。" })).readerBrief.facts[1], "改成：看详情里的正文。");
});

test("opened, it begins with why they are asked, then what comes of an answer, then the text, whose headings stand without their marks", () => {
  const { question } = agree(`${text()}\n\n## 例子\n\n\`\`\`\n## 不是标题\n\`\`\``);
  assert.match(question, /^为什么要问你：改的是规矩。\n点“可以改”，就开始试。同一个群一次只试一处，前面还有在试的，就等它试完。到日子有人回来看，不好就撤。点“先不改”，就先不动。不点，就不会开始。\n下面是这件任务的正文。\n\n【出自哪件真事】\n\n上周三/);
  assert.match(question, /\n【怎样算完成】\n\n看得到新写法$/); assert.deepEqual(question.split("\n").filter(line => line.startsWith("#")), ["## 不是标题"]);
});

test("nothing the user reads has a word of the machine in it, and a day of another year has its year", () => {
  const all = [...[chase({}), chase(handedIn), chase(look()), chase({ stage: "undo" })].flatMap(item => [userQuestion(item, told, ready, now), userQuestion(item, away, null, now), userFirst(item, { ready: false }, now)]), agree(text()), agree(text(), last())];
  for (const { subject, question, readerBrief, options } of all) for (const words of [subject, question.split("下面是这件任务的正文")[0]!, readerBrief.question, ...readerBrief.facts, ...options]) assert.doesNotMatch(words, /凭据|收掉|派出去|会话|单子|北京时间|\d{4}-\d\d|evoloop|deliver/i, words);
  assert.match(userQuestion(chase({}), told, ready, "2027-01-05T01:00:00.000Z").question, /说好 2026年11月2日 装上/);
  assert.deepEqual(all.map(item => item.options).filter(options => options[0] !== "可以改" && !STUCK_OPTIONS.some(offered => offered.join() === options.join())), [], "the rounds find what they asked by these");
});
