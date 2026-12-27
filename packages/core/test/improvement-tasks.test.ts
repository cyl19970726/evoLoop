// 改进任务: what its text says, what it still lacks, and who has to agree to it. Pure rules, no store.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { contentWithAcceptance } from "../src/live-use.js";
import { assertAfterCloseLine } from "../src/required-lines.js";
import { agreedText, agreedTo, improvementGaps, improvementInShort, meets, placeOf, plainHeadings, readImprovement, sameChange, seatKind, whoAgrees, withNames, type Seat } from "../src/improvement-tasks.js";

const body = (more: Record<string, string | null> = {}) => Object.entries({
  出自哪件真事: "上周三夜班的一次交接。", 什么毛病: "同一个问题被问了两遍。",
  改哪一样: "哪一类：做法\n改到谁：night-a、night-b\n要先问的：没有\n\n原来：交接只写做到哪。改成：交接先写已经问过什么。",
  哪天装: "2027-02-03", 以前的数: "一周里重复问了 7 次", 谁提的: "谁：retro\n原话在哪：12 月 20 日的复盘记录第 3 条", ...more,
}).filter(([, text]) => text !== null).map(([title, text]) => `## ${title}\n\n${text}\n`).join("\n");
const what = (kind: string, who = "night-a", asks = "没有", rest = "") => ({ 改哪一样: `哪一类：${kind}\n改到谁：${who}\n要先问的：${asks}\n${rest}` });
const plan = { dueAt: "2027-02-10T10:00:00Z" };
const gaps = (more: Record<string, string | null> = {}, agreed: { dueAt: string } | null = plan) => improvementGaps(readImprovement(body(more)), agreed);

test("a text with every part has no gap; an empty one names all of them at once", () => {
  assert.deepEqual(gaps(), []);
  assert.deepEqual(improvementGaps(readImprovement(""), null), ["出自哪件真事", "什么毛病", "改哪一样（哪一类）", "改哪一样（改到谁）", "改哪一样（要先问的）", "哪天装", "以前的数", "看哪个数、哪天看、谁看（liveUsePlan）"]);
});

test("a gap names only the part that is missing, empty or cannot be read", () => {
  assert.deepEqual(gaps({ 什么毛病: null }), ["什么毛病"]);
  assert.deepEqual(gaps({ 什么毛病: "  \n" }), ["什么毛病"]);
  assert.deepEqual(gaps({ 以前的数: "待定" }), ["以前的数"]);
  assert.deepEqual(gaps(what("心情")), ["改哪一样（哪一类）"]);
  assert.deepEqual(gaps(what("做法", "")), ["改哪一样（改到谁）"]);
  assert.deepEqual(gaps(what("做法", "night-a", "")), ["改哪一样（要先问的）"]);
  assert.deepEqual(gaps({ 谁提的: null }), [], "who raised it decides who agrees, it holds nothing back");
  assert.deepEqual(gaps({}, null), ["看哪个数、哪天看、谁看（liveUsePlan）"]);
});

test("the day is a real day written as a date alone, and it is looked at on a later one", () => {
  for (const day of ["下周三", "2027-02-30", "2027-2-3", "2027-02-03 上午", "大概 2027-02-03"]) assert.deepEqual(gaps({ 哪天装: day }), ["哪天装（只写日期，比如 2027-01-31）"], day);
  assert.equal(readImprovement(body({ 哪天装: "2027-02-03\n\n等前一件看完。" })).installBy, "2027-02-03", "what stands under the date is the author's own");
  const early = ["哪天看（liveUsePlan 的日子要在哪天装以后）"];
  assert.deepEqual(gaps({}, { dueAt: "2027-02-01T10:00:00Z" }), early);
  assert.deepEqual(gaps({}, { dueAt: "2027-02-03T15:59:59Z" }), early, "still the same day in Beijing");
  assert.deepEqual(gaps({}, { dueAt: "2027-02-03T16:00:00Z" }), [], "the next day in Beijing");
});

test("a part written twice is not guessed at", () => {
  const twice = `${body()}\n## 哪天装\n\n2027-03-01\n`;
  assert.deepEqual(improvementGaps(readImprovement(twice), plan), ["哪天装（写了两遍，留一个）"]);
  assert.deepEqual(gaps(what("做法", "night-a", "没有", "改到谁：leader")), ["改哪一样（改到谁，写了两遍，留一个）"]);
});

test("only the author's own headings are read: not an example in a code block, not the acceptance table the service adds", () => {
  const example = "```\n## 哪天装\n\n2020-01-01\n```\n";
  assert.equal(readImprovement(`${example}\n${body()}`).installBy, "2027-02-03");
  const withTable = contentWithAcceptance(body(), [{ how: "打开", expect: "看到" }], "没人看");
  assert.deepEqual(improvementGaps(readImprovement(withTable), plan), []);
  assert.notEqual(agreedText(withTable), agreedText(body()), "but what is accepted is part of what was agreed to");
});

test("marks, colons and separators people really type are read the same", () => {
  const typed = readImprovement(body({ 改哪一样: "- **哪一类**: 检查\n- 改到谁：night-a，night-b, door\n- 要先问的：无。" }).replace("## 哪天装", "### 哪天装 ").replaceAll("\n", "\r\n"));
  assert.deepEqual(improvementGaps(typed, plan), []);
  assert.deepEqual([typed.kind, typed.members, typed.asks], ["检查", ["night-a", "night-b", "door"], []]);
});

test("the numbers before may say how they are counted: that line is neither a gap nor asked for", () => {
  assert.deepEqual(gaps({ 以前的数: "一周里重复问了 7 次\n数法：重复提问，只算夜班" }), []);
  assert.deepEqual(gaps({ 以前的数: "数法：重复提问，只算夜班\n\n一周里重复问了 7 次" }), []);
});

test("in short: the first sentence of what is wrong, and the one line that says what it becomes", () => {
  const short = (fault: string, rest: string) => improvementInShort(body({ 什么毛病: fault, ...what("规矩", "night-a", "没有", rest) }));
  assert.deepEqual(short("交接只写做到哪。客人被问了两遍。", "\n原来：只写做到哪。\n- **改成**：先写问过什么。\n"), { fault: "交接只写做到哪。", change: "先写问过什么" });
  assert.deepEqual(short("- **交接只写做到哪**\n- 还有别的", ""), { fault: "交接只写做到哪", change: null });
  assert.deepEqual(short("```\n报错\n```\n\n一开就报错！要重开。", "改成：甲\n改成：乙"), { fault: "一开就报错！", change: null }, "two of them are not one, and what the machine said is not a sentence");
  assert.deepEqual(improvementInShort(""), { fault: null, change: null });
});

test("the same change is the same words about what changes and for whom: for more people it is another one", () => {
  const change = (who: string, to = "先写问过什么。") => body(what("规矩", who, "没有", `\n改成：${to}`));
  assert.ok(sameChange(change("night-a"), change("night-a").replace("2027-02-03", "2027-03-03"))); assert.ok(sameChange(change("night-a"), change("night-a").replaceAll("\n", "\r\n")));
  assert.ok(!sameChange(change("night-a"), change("所有人"))); assert.ok(!sameChange(change("night-a"), change("night-a", "只写问过什么。")));
  const under = (how: string) => `${change("night-a", "照下面的新写法。")}\n## 新写法\n\n${how}\n`;
  assert.ok(sameChange(under("先写问过什么"), under("先写问过什么"))); assert.ok(!sameChange(under("先写问过什么"), under("只写做到哪")), "what it becomes may stand further down: every word counts");
  assert.ok(!sameChange(body(what("规矩")), body(what("规矩"))), "where no line says what it becomes, nothing is said about it");
});

test("headings are shown without their marks, and an example in a code block stays as it is", () =>
  assert.equal(plainHeadings("## 什么毛病：\r\n字\n### **一** ##\n```\n# 留着\n```\n#不是"), "【什么毛病】\n字\n【一】\n```\n# 留着\n```\n#不是"));

test("who it is for and who raised it are shown by the name a person knows, where that name is all the line says", () => {
  const names = new Map([["night", "夜班助理"], ["day-2", "日班助理"]]);
  const text = (who: string, by: string) => `## 什么毛病\n\nnight 没写\n\n谁：night\n\n## 改哪一样\n\n- **改到谁**：${who}\n改成：night 先写\n\n\`\`\`\n改到谁：night\n\`\`\`\n\n## 谁提的\n\n谁：${by}\n原话在哪：night`;
  const team = ["night", "day-2", "retro"], shows = (who: string, by: string) => withNames(text(who, by), names, team);
  assert.equal(shows("night", "day-2 "), text("夜班助理", "日班助理"), "those two lines and no other");
  assert.equal(shows("night。", "night"), text("夜班助理", "夜班助理"));
  for (const [who, by] of [["night、day-2", "night（值夜的）"], ["所有人", "nights"], ["所有人、nights", "retro"], ["retro", "统筹"], ["", "所有人"], ["待定", "retro"]] as const) assert.equal(shows(who, by), text(who, by), "nothing is guessed at");
  // Who agrees to it has to see which name is wrong, by the same reading that keeps it from being given out.
  for (const [who, reads] of [["nights", "nights（团队里没有）"], ["night、nights， day-3。", "night、nights（团队里没有）， day-3（团队里没有）"], ["夜班的 night", "夜班的 night（团队里没有）"]] as const) assert.equal(shows(who, "nights"), text(reads, "nights"));
});

test("money needs the line that says how it was worked out; 说不准 about money counts as money", () => {
  const missing = ["改哪一样（花钱，要写怎么推出来的）"];
  for (const asks of ["花钱", "花钱（说不准）", "花钱说不准"]) {
    assert.deepEqual(gaps(what("做法", "night-a", asks)), missing, asks);
    assert.deepEqual(gaps(what("做法", "night-a", asks, "怎么推出来的：照上个月的用量，每天约两次。")), [], asks);
  }
  assert.deepEqual(gaps(what("做法", "night-a", "花钱", "怎么推出来的：待定")), missing);
});

const seats: Seat[] = [{ name: "leader", kind: "lead" }, { name: "retro", kind: "cognition" }, { name: "night-a", kind: "other" }, { name: "night-b", kind: "other" }, { name: "odd", kind: null }];
const facts = { seats, leaderNames: ["leader", "leader-actor"] };
const agrees = (more: Record<string, string | null> = {}, who = facts) => whoAgrees(readImprovement(body(more)), who);
const by = (...args: Parameters<typeof agrees>) => agrees(...args).by;

test("a way of working, a check or a tool is the Leader's to agree to; a rule, people or a new ability is the user's", () => {
  for (const kind of ["做法", "检查", "工具"]) assert.equal(by(what(kind)), "leader", kind);
  for (const kind of ["规矩", "人手", "本事", "心情", ""]) assert.equal(by(what(kind)), "user", kind);
});

test("of what is asked first only money stays with the Leader, and something new to pay for does not; two together go by the one that has to be asked", () => {
  for (const asks of ["花钱", "花钱（说不准）"]) assert.equal(by(what("做法", "night-a", asks, "怎么推出来的：照上个月的用量。")), "leader", asks);
  for (const asks of ["新开销或改付款", "新开销或改付款（说不准）", "花钱、新开销或改付款", "退不回去", "第一次对外发", "新页面", "新的组和岗位", "改规矩或放宽检查", "新页面（说不准）", "花钱、新页面", "说不准", "别的", "没有、新页面", ""])
    assert.equal(by(what("做法", "night-a", asks, "怎么推出来的：照上个月的用量。")), "user", asks);
});

test("one on the Leader, on the retrospective, on everyone or on a name the team file does not have goes to the user", () => {
  for (const who of ["leader", "night-a、leader", "retro", "所有人", "所有人、night-a", "nobody", "odd", "Night-A", ""]) assert.equal(by(what("做法", who)), "user", who);
});

test("one for many is judged by the list: every name written out, and the Leader and the retrospective not among them, it stays the Leader's", () => {
  const crowd: Seat[] = Array.from({ length: 30 }, (_, i) => ({ name: `desk-${i}`, kind: "other" })), names = crowd.map(seat => seat.name);
  const many = { seats: [...seats, ...crowd], leaderNames: facts.leaderNames };
  assert.equal(by(what("做法", names.join("、")), many), "leader");
  for (const extra of ["leader", "retro", "所有人"]) assert.equal(by(what("做法", [...names, extra].join("、")), many), "user", extra);
});

const roster: Seat[] = [...seats.map(seat => ({ ...seat, group: seat.name.startsWith("night-") || seat.name === "leader" })), { name: "dev", kind: "other" }, { name: "group-odd", kind: null, group: true }];
const place = (who: string, team = roster) => placeOf(readImprovement(body(what("做法", who))).members, team);

test("one for groups takes up those groups; whatever else it says, or if that cannot be told, it takes up everything, and says why", () => {
  assert.deepEqual(place("night-a"), { groups: ["night-a"], why: "" });
  assert.deepEqual(place("night-b、night-a、night-b").groups, ["night-b", "night-a"]);
  assert.deepEqual(place("group-odd").groups, ["group-odd"], "on the roster it is a group, whatever its Role says");
  for (const [who, why] of [["所有人", "改到所有人"], ["所有人、night-a", "改到所有人"], ["night-a、leader", "改到统筹"], ["retro", "改到复盘"], ["night-a、dev", "群名册里没有「dev」"], ["odd", "群名册里没有「odd」"],
    ["night-c", "团队里没有「night-c」"], ["Night-A", "团队里没有「Night-A」"], ["", "没写清改到谁"], ["待定", "没写清改到谁"], ["、", "没写清改到谁"], ["night-a\n改到谁：night-b", "没写清改到谁"]] as const)
    assert.deepEqual(place(who), { groups: null, why }, who);
  assert.deepEqual(place("night-a", seats), { groups: null, why: "群名册里没有「night-a」" }, "nobody is on a roster");
});

test("two meet when they share a group, or when one of them takes up everything", () => {
  const all = place("所有人"), a = place("night-a"), b = place("night-b"), both = place("night-a、night-b");
  for (const [one, other, met] of [[a, b, false], [a, a, true], [a, both, true], [b, both, true], [a, all, true], [all, all, true]] as const) { assert.equal(meets(one, other), met); assert.equal(meets(other, one), met); }
});

test("nobody agrees to their own: it goes by who raised it, never by who wrote it down", () => {
  assert.equal(by(), "leader");
  for (const raised of [null, "", "谁：retro", "原话在哪：记录第 3 条", "retro 提的", "谁：待定\n原话在哪：记录第 3 条"]) assert.equal(by({ 谁提的: raised }), "user", String(raised));
  for (const who of ["leader", "leader-actor", "Leader", "统筹", "统筹（leader）"]) assert.equal(by({ 谁提的: `谁：${who}\n原话在哪：记录第 3 条` }), "user", who);
  assert.equal(by({}, { seats, leaderNames: [] }), "user", "who the Leader is, is not known");
});

test("the Leader is known by every name it goes by, one of two words too, and nobody is taken for it by a part of a name", () => {
  const named = { seats, leaderNames: ["leader", "Big Boss", " "] };
  for (const who of ["leader", "Leader（统筹）", "统筹", "Big Boss", "夜班 big  boss", "retro、Big Boss"]) assert.equal(by({ 谁提的: `谁：${who}\n原话在哪：记录` }, named), "user", who);
  for (const who of ["retro", "leaders", "Boss", "Big Bosses"]) assert.equal(by({ 谁提的: `谁：${who}\n原话在哪：记录` }, named), "leader", who);
});

test("the answer says why in words the user reads, and never calls it a 单子", () => {
  assert.equal(agrees(what("做法", "leader")).why, "改到统筹自己头上");
  assert.equal(agrees(what("做法", "night-a", "新页面")).why, "碰到新页面");
  assert.equal(agrees(what("工具", "night-a", "新开销或改付款")).why, "碰到新开销或改付款");
  assert.equal(agrees({ 谁提的: null }).why, "没写全是谁提的、原话在哪");
  for (const more of [{}, what("规矩"), what("做法", "nobody"), what("做法", "所有人"), what("做法", "odd"), { 谁提的: "谁：统筹\n原话在哪：记录" }] as Record<string, string | null>[]) assert.doesNotMatch(agrees(more).why, /单子/);
});

test("what was agreed to is the whole text but the date it goes in, and nothing can be slipped in under that heading", () => {
  const agreed = agreedText(body());
  assert.equal(agreedText(body({ 哪天装: "2027-02-05" })), agreed, "another day is no other change");
  assert.notEqual(agreedText(body({ 哪天装: "2027-02-05\n\n顺便把日班也改了。" })), agreed);
  for (const more of [what("检查"), { 谁提的: null }, { 以前的数: "8 次" }] as Record<string, string | null>[]) assert.notEqual(agreedText(body(more)), agreed);
  assert.notEqual(agreedText(`${body()}\n\n还有一句。`), agreed);
  assert.equal(agreedText(`${body()}\n\n`), agreed, "blank lines at the end say nothing");
  assert.notEqual(agreedText(body({ 哪天装: "2027-02-03\n### 改哪一样\n哪一类：规矩" })), agreed);
  const table = (row: string) => `${body()}\n\n[//]: # (evoloop:acceptance)\n## 怎样算完成\n\n${row}\n\n[//]: # (/evoloop:acceptance)\n`;
  assert.notEqual(agreedText(table("1. 第一行就是")), agreed, "the acceptance table is part of it"); assert.notEqual(agreedText(table("1. 改成：别的一套")), agreedText(table("1. 第一行就是")));
  const task = { content: body(), acceptance: "第一行就是已经问过什么" };
  assert.notEqual(agreedTo({ ...task, acceptance: "随便写一行就行" }), agreedTo(task), "written beside it, it is part of it too");
  assert.equal(agreedTo({ ...task, content: body({ 哪天装: "2027-02-05" }) }), agreedTo(task));
});

test("a Role is the Leader's by its template or because the project's notices go to it; one with neither template nor class is not known", () => {
  assert.equal(seatKind({ templateKey: "lead" }), "lead");
  assert.equal(seatKind({ templateKey: null, roleClass: "business", takesNotices: true }), "lead");
  assert.equal(seatKind({ templateKey: "cognition" }), "cognition");
  assert.equal(seatKind({ templateKey: "product" }), "other");
  assert.equal(seatKind({ templateKey: null, roleClass: "business" }), "other");
  assert.equal(seatKind({ templateKey: null, roleClass: "system" }), null);
  assert.equal(seatKind({}), null);
});

test("the method's own example can be copied as it is, and its page names every kind and everything that is asked first", () => {
  const page = readFileSync(new URL("../../../.agents/skills/method-improve-one-thing/SKILL.md", import.meta.url), "utf8");
  const example = /```markdown\n([\s\S]*?)\n```/.exec(page)![1]!;
  assert.deepEqual(improvementGaps(readImprovement(example), plan), []);
  assert.equal(whoAgrees(readImprovement(example), facts).by, "leader");
  assertAfterCloseLine(example, "Task 正文"); // Without that line nobody can register it.
  for (const kind of ["做法", "检查", "工具", "规矩", "本事", "人手"]) assert.ok(page.includes(kind) && readImprovement(body(what(kind))).kind === kind, kind);
  for (const ask of ["花钱", "新开销或改付款", "退不回去", "第一次对外发", "新页面", "新的组和岗位", "改规矩或放宽检查"])
    assert.ok(page.includes(ask) && readImprovement(body(what("做法", "night-a", ask))).asks?.[0] === ask, ask);
});
