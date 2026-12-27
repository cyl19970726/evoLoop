// What the user reads when an 改进任务 that was found bad is asked about once more: what came of it, and whether it was put back.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { LastTry } from "@evoloop/core";
import { agreeQuestion, lastTime } from "../src/improvement-tasks/text.js";

const now = "2026-11-20T01:00:00.000Z", tries = (more: Partial<LastTry> = {}) => lastTime(last(more), now);
const last = (more: Partial<LastTry> = {}): LastTry => ({ handedInAt: "2026-11-02T01:30:00.000Z", foundBy: "夜班", seen: "这一周重复问了 9 次", since: false, sameChange: false, reopened: { by: "统筹", reason: "改一改再试。\n换回去没有：换回去了，和原来一样" }, ...more });
const ask = (content: string, tried: LastTry | null) => agreeQuestion({ taskId: randomUUID(), requestId: randomUUID(), title: "交接先写已经问过什么", why: "改的是规矩", content, acceptance: "看得到新写法", last: tried }, { ready: true }, now);

test("whether it was put back is said in the words of whoever reopened it, and where they did not say, that is said", () => {
  assert.deepEqual(tries(), ["上次 11月2日 说装上了，夜班说不好：这一周重复问了 9 次。", "换回去没有：换回去了，和原来一样。"]);
  assert.equal(tries({ since: true })[0], "上次 11月2日 说装上了，夜班说不好（后来又开过工，没有结论）：这一周重复问了 9 次。");
  assert.equal(tries({ reopened: { by: "统筹", reason: "- 换回去没有: 还没有，明天换" } })[1], "换回去没有：还没有，明天换。");
  // It may be said in there in other words. Nothing is made of that: it is shown.
  assert.equal(tries({ reopened: { by: "你", reason: "已经拿掉了\n再想想" } })[1], "换回去没有：没单独写。你退回时写的是“已经拿掉了 再想想”。");
  assert.equal(tries({ reopened: { by: "统筹", reason: "换回去没有：" } })[1], "换回去没有：没单独写。统筹退回时写的是“换回去没有：”。");
  // Whichever colon, and whatever stands around it.
  for (const said of ["换回去没有:换回去了", "　换回去没有 ： 换回去了 ", "  * 换回去没有　:　换回去了　", "改一改\r\n换回去没有：换回去了\r\n再试"]) assert.equal(tries({ reopened: { by: "统筹", reason: said } })[1], "换回去没有：换回去了。", said);
  // Left empty is not said: the line under it is not the answer.
  assert.equal(tries({ reopened: { by: "统筹", reason: "换回去没有：\n改一改再试" } })[1], "换回去没有：没单独写。统筹退回时写的是“换回去没有： 改一改再试”。");
  assert.equal(tries({ reopened: null })[1], "换回去没有：没有写。");
  assert.equal(tries({ handedInAt: null })[0], "上次夜班说不好：这一周重复问了 9 次。");
});

test("asked for the first time it says nothing of a last one; asked again, that comes before the text, also in what is read first", () => {
  const first = ask("改成：先写已经问过什么。", null), again = ask("改成：先写已经问过什么。", last());
  assert.doesNotMatch(first.question, /上次|换回去/); assert.equal(first.readerBrief.facts[1], "改成：先写已经问过什么。");
  assert.ok(again.question.indexOf("上次 11月2日 说装上了") < again.question.indexOf("下面是这件任务的正文")); assert.match(again.question, /没试好。以前答过“可以改”的，也不算了/);
  assert.deepEqual(again.readerBrief.facts, ["上次 11月2日 说装上了，夜班说不好：这一周重复问了 9 次。", "换回去没有：换回去了，和原来一样。", "这回改成：先写已经问过什么。"]);
});

test("what the card leaves out, for there is an address in it, it says is under it", () => {
  const { question, readerBrief } = ask("改成：先写已经问过什么。", last({ seen: "见 https://example.test/a", reopened: { by: "统筹", reason: "换回去没有：换回去了，看 ./交接页.md" } }));
  assert.deepEqual(readerBrief.facts, ["上次 11月2日 说装上了，夜班说不好：看到了什么，写在详情里。", "换回去没有：写在详情里。", "这回改成：先写已经问过什么。"]);
  assert.match(question, /example\.test/); assert.match(question, /看 \.\/交接页\.md/);
});

test("nothing is cut through the middle of a character", () => {
  for (let at = 0; at < 6; at++) {
    const { subject, question, readerBrief } = agreeQuestion({ taskId: randomUUID(), requestId: randomUUID(), title: `${"题".repeat(at)}${"😀".repeat(300)}`, why: "字".repeat(at) + "😀".repeat(300), content: `${"字".repeat(at)}${"😀".repeat(3000)}`, acceptance: "看得到",
      last: last({ seen: "字".repeat(at) + "😀".repeat(300), reopened: { by: "统筹", reason: `换回去没有：${"字".repeat(at)}${"😀".repeat(300)}` } }) }, { ready: true }, now);
    for (const said of [subject, question, readerBrief.question, ...readerBrief.facts]) assert.doesNotMatch(said, /[\uD800-\uDFFF]/u, `${at}: ${said.slice(-6)}`);
  }
});

test("however long all of it is, it can be asked", () => {
  const long = "长".repeat(5000), { subject, question, readerBrief } = ask(long, last({ foundBy: "名".repeat(200), seen: long, reopened: { by: "名".repeat(200), reason: long } }));
  assert.ok(question.length <= 4000, String(question.length)); assert.ok(subject.length <= 240); assert.match(question, /没放完/);
  assert.ok(readerBrief.facts.length === 3 && readerBrief.facts.every(fact => fact.length <= 100)); assert.match(question, /换回去没有：/);
});
