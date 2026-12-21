// The words and rules of 今天 (src/features/overview/todayPresentation.ts): the day, which brief is today's, the outline of a brief, and the count of
// 等你处理的. Also where the old 待我处理 address opens (src/shared/routes.ts), since its anchors are this page's.
import test from "node:test";
import assert from "node:assert/strict";
import { iconNames } from "@evoloop/ui";
import {
  briefDayKey, briefDigest, briefRestText, briefRowLimit, briefRows, briefShelf, dayKeyOf, dayLabel, dayNumberOf, daysAgoText, decisionLook, dotDate, plainLine, railBriefLimit,
  sessionQuestionText, shortDate, shortWhen, waitingAnchor, waitingCountText, waitingKindAnchor, waitingKindLabel, waitingKindLook, waitingKinds, waitingRowLimit, waitingTotal, weekdayOf,
} from "../src/features/overview/todayPresentation.ts";
import { legacyInboxAddress } from "../src/shared/routes.ts";

test("a day is the reader's own calendar day; a key that is not a real date is not a day", () => {
  assert.equal(dayKeyOf(new Date(2026, 10, 28, 23, 59)), "2026-11-28", "local date parts, not the UTC day");
  assert.equal(dayKeyOf(new Date(2026, 0, 5, 0, 0)), "2026-01-05");
  assert.equal(dayNumberOf("2026-11-29")! - dayNumberOf("2026-11-28")!, 1);
  assert.equal(dayNumberOf("2026-03-01")! - dayNumberOf("2026-02-28")!, 1, "no leap day in 2026");
  for (const bad of ["2026-02-30", "2026-13-01", "26-11-28", "", null, undefined, "2026-11-28T00:00:00Z"]) assert.equal(dayNumberOf(bad), null, String(bad));
  assert.equal(dotDate("2026-11-28"), "11.28");
  assert.equal(shortDate("2026-11-28"), "11-28");
  assert.equal(weekdayOf("2026-11-28"), "周六");
  assert.equal(weekdayOf("2026-11-10"), "周二");
  assert.equal(dotDate("nope"), "");
  assert.equal(weekdayOf("2026-02-30"), "");
});

test("a brief's day in the rail: 今天, 昨天, the weekday within a week, then the date; a later day is its date", () => {
  const today = "2026-11-28";
  assert.equal(dayLabel("2026-11-28", today), "今天");
  assert.equal(dayLabel("2026-11-27", today), "昨天");
  assert.equal(dayLabel("2026-11-26", today), "周四");
  assert.equal(dayLabel("2026-11-22", today), "周日", "six days back is still a weekday");
  assert.equal(dayLabel("2026-11-21", today), "11-21", "a week back the weekday would repeat today's");
  assert.equal(dayLabel("2026-11-30", today), "11-30", "a day after today is never 明天 or a weekday");
  assert.equal(dayLabel("bad", today), "日期未读到");
  assert.equal(daysAgoText("2026-11-27", today), "昨天");
  assert.equal(daysAgoText("2026-11-21", today), "7 天前");
  assert.equal(daysAgoText("2026-11-28", today), "");
  assert.equal(daysAgoText("2026-11-30", today), "", "a later day is not 'ago'");
});

test("a brief's day is the date in its title; without one, the day its current revision was made; neither: no day", () => {
  assert.equal(briefDayKey({ id: "a", title: "每日简报 2026-11-23", updatedAt: "2026-11-25T03:00:00Z" }), "2026-11-23", "the title wins over the revision time");
  assert.equal(briefDayKey({ id: "a", title: "简报（2026-02-30）", updatedAt: new Date(2026, 1, 27, 9).toISOString() }), "2026-02-27", "a date that does not exist is not taken from the title");
  assert.equal(briefDayKey({ id: "a", title: "周报", updatedAt: new Date(2026, 10, 20, 9).toISOString() }), "2026-11-20");
  assert.equal(briefDayKey({ id: "a", title: "周报" }), null);
  assert.equal(briefDayKey({ id: "a", title: "周报", updatedAt: "not a time" }), null);
});

test("today's brief is the one of the reader's day; an older brief is never today's; the latest is the newest earlier day", () => {
  const docs = [
    { id: "d20", title: "每日简报 2026-11-20", updatedAt: "2026-11-20T01:00:00Z" },
    { id: "d23", title: "每日简报 2026-11-23", updatedAt: "2026-11-23T01:00:00Z" },
    { id: "d22", title: "每日简报 2026-11-22", updatedAt: "2026-11-24T01:00:00Z" },
    { id: "none", title: "没有日期的简报" },
  ];
  const on23 = briefShelf(docs, "2026-11-23");
  assert.equal(on23.today?.id, "d23");
  assert.deepEqual(on23.earlier.map(entry => entry.id), ["d22", "d20", "none"], "by the day in the title, not by when a revision was made; a brief with no day is last");
  assert.equal(on23.latest?.id, "d22");
  const on30 = briefShelf(docs, "2026-11-30");
  assert.equal(on30.today, null, "seven days later there is no brief today");
  assert.equal(on30.latest?.id, "d23");
  assert.deepEqual(on30.earlier.map(entry => entry.id), ["d23", "d22", "d20", "none"]);
  // A brief dated after today (a clock difference, or written ahead) is listed by its date but is neither today's nor "the latest one".
  const ahead = briefShelf(docs, "2026-11-21");
  assert.equal(ahead.today, null);
  assert.equal(ahead.latest?.id, "d20");
  assert.deepEqual(ahead.earlier.map(entry => entry.id), ["d23", "d22", "d20", "none"]);
  // Two briefs of one day: the later revision is the day's brief.
  const twice = briefShelf([{ id: "old", title: "每日简报 2026-11-23", updatedAt: "2026-11-23T01:00:00Z" }, { id: "new", title: "每日简报 2026-11-23（修订）", updatedAt: "2026-11-23T05:00:00Z" }], "2026-11-23");
  assert.equal(twice.today?.id, "new");
  assert.deepEqual(twice.earlier.map(entry => entry.id), ["old"]);
  assert.deepEqual(briefShelf([], "2026-11-23"), { today: null, earlier: [], latest: null });
  assert.ok(railBriefLimit >= 3);
});

const realShape = ["# 每日简报 2026-11-23", "", "## 一、只有你能做的事",
  "- **现在就要做：给 codex 续费。** 从 11-18 起暂停。", "- 要不要开主机自动登录（已挂 4 天）", "- 三个问题：[订阅](https://example.test/a)还是按量", "",
  "## 二、昨天：上线、决定、模拟用户的发现", "- 发布 4 次，全部成功", "- 合并 16 个 PR，三条主线：", "  - 工作台新样子：#516", "  - 聊天面板：#507", "",
  "## 三、队伍与用量", "排着 17 个待办、11 个进行中。", "", "```", "## 不是标题", "- 不是条目", "```", "", "## 四、里程碑", "1. 首个可用版本还有 9 天"].join("\n");

test("a brief's outline is its own headings and first-level points, in its order; nested points and code are not counted", () => {
  const digest = briefDigest(realShape);
  assert.deepEqual(digest.sections.map(section => [section.heading, section.points.length]), [["一、只有你能做的事", 3], ["二、昨天：上线、决定、模拟用户的发现", 2], ["三、队伍与用量", 1], ["四、里程碑", 1]]);
  assert.equal(digest.sections[0]!.points[0], "现在就要做：给 codex 续费。 从 11-18 起暂停。", "emphasis marks are taken off, the words stay");
  assert.equal(digest.sections[0]!.points[2], "三个问题：订阅还是按量", "a link keeps its words");
  assert.equal(digest.sections[2]!.points[0], "排着 17 个待办、11 个进行中。", "a paragraph under a heading is its point");
  assert.equal(digest.sections[3]!.points[0], "首个可用版本还有 9 天", "numbered lists count too");
  assert.deepEqual(digest.lead, [], "the title line is not a point");
});

test("the first screen shows three sections with their first point and their count, and says how much is left", () => {
  const digest = briefDigest(realShape);
  const rows = briefRows(digest);
  assert.equal(rows.length, briefRowLimit);
  assert.deepEqual(rows.map(row => [row.title, row.count]), [["一、只有你能做的事", 3], ["二、昨天：上线、决定、模拟用户的发现", 2], ["三、队伍与用量", 1]]);
  assert.deepEqual(rows.map(row => row.icon), ["person", "trend", "team"], "the icon follows a word of the heading");
  for (const row of rows) assert.ok(iconNames.includes(row.icon), row.icon);
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
  assert.equal(briefRestText(digest), "还有 1 节，在全文里");
  assert.equal(briefRestText(briefDigest("## 只有一节\n- a")), null);
  // A heading no rule knows still gets a row and an icon.
  assert.equal(briefRows(briefDigest("## 其他\n- 一条"))[0]!.icon, "lines");
});

test("a brief without sections shows its first paragraphs; an empty one shows nothing; nothing is invented", () => {
  const plain = briefDigest("# 每日简报 2026-11-07\n\n本周三个职责都按时交付，\n验收排队偏长。\n\n第二段。\n\n- 一条\n- 两条");
  assert.deepEqual(plain.sections, []);
  assert.deepEqual(plain.lead, ["本周三个职责都按时交付， 验收排队偏长。", "第二段。", "一条", "两条"]);
  const rows = briefRows(plain);
  assert.deepEqual(rows.map(row => [row.title, row.text, row.count]), [["本周三个职责都按时交付， 验收排队偏长。", null, null], ["第二段。", null, null], ["一条", null, null]]);
  assert.equal(briefRestText(plain), "还有 1 段，在全文里");
  for (const empty of ["", null, undefined, "# 只有标题", "\n\n  \n"]) assert.deepEqual(briefRows(briefDigest(empty)), [], String(empty));
  // A section with no point keeps its heading and has no count.
  assert.deepEqual(briefRows(briefDigest("## 空的一节\n\n## 下一节\n- a")).map(row => [row.text, row.count]), [[null, null], ["a", 1]]);
  assert.equal(plainLine("**粗** 和 `码` 和 [字](http://x) 和 \\*星"), "粗 和 码 和 字 和 *星");
});

test("every kind of 等你处理的 has its own name, icon and anchor; a question does not look like a proposal", () => {
  assert.deepEqual([...waitingKinds], ["runtime", "decision", "acceptance", "delivery", "impact", "usage", "operation"]);
  assert.equal(new Set(waitingKinds.map(kind => waitingKindLabel[kind])).size, waitingKinds.length);
  assert.equal(new Set(waitingKinds.map(kind => `${waitingKindLook[kind].icon}`)).size, waitingKinds.length, "no two kinds share an icon");
  for (const kind of waitingKinds) assert.ok(iconNames.includes(waitingKindLook[kind].icon), kind);
  assert.equal(waitingKindLook.acceptance.icon, "shield-check");
  assert.equal(waitingKindLook.decision.icon, "branch");
  assert.deepEqual(decisionLook("role_proposal"), waitingKindLook.decision);
  assert.deepEqual(decisionLook("stage_proposal"), waitingKindLook.decision);
  assert.equal(decisionLook("task_question").icon, "message-question");
  assert.equal(decisionLook("decision_request").icon, "message-question");
  assert.equal(waitingAnchor, "waiting");
  assert.equal(waitingKindAnchor("runtime"), "waiting-runtime");
  assert.ok(waitingRowLimit >= 5);
});

test("the count beside 等你处理的 is the rows when every kind was read whole; otherwise it is a floor or 待核对, never a smaller number passed off as all", () => {
  const whole = waitingTotal([{ kind: "runtime", count: 1, failed: false }, { kind: "decision", count: 2, failed: false }, { kind: "acceptance", count: 0, failed: false },
    { kind: "delivery", count: 1, failed: false, incomplete: false }, { kind: "impact", count: 0, failed: false }, { kind: "usage", count: 0, failed: false }, { kind: "operation", count: 1, failed: false }]);
  assert.deepEqual([whole.listed, whole.settled, whole.reading], [5, true, false]);
  assert.equal(waitingCountText(whole), "5");
  assert.deepEqual(whole.empty, ["待我验收", "依据变化", "用量与上下文告警"]);
  const failed = waitingTotal([{ kind: "decision", count: undefined, failed: true }, { kind: "acceptance", count: 2, failed: false }, { kind: "operation", count: 0, failed: false }]);
  assert.deepEqual([failed.listed, failed.settled, failed.failed], [2, false, ["待我决定"]]);
  assert.equal(waitingCountText(failed), "至少 2");
  assert.deepEqual(failed.empty, ["结果未知的操作"], "a failed kind is never listed as empty");
  const stale = waitingTotal([{ kind: "decision", count: 3, failed: true }]);
  assert.equal(stale.settled, false, "a failed reread over an old answer is not current");
  const partial = waitingTotal([{ kind: "delivery", count: 0, failed: false, incomplete: true }, { kind: "operation", count: 0, failed: false }]);
  assert.deepEqual([partial.settled, partial.empty], [false, ["结果未知的操作"]], "a list not read whole is neither settled nor empty");
  assert.equal(waitingCountText(partial), "待核对");
  const reading = waitingTotal([{ kind: "decision", count: undefined, failed: false }, { kind: "operation", count: 1, failed: false }]);
  assert.deepEqual([reading.reading, reading.settled], [true, false]);
  assert.equal(waitingCountText(reading), "至少 1");
  const none = waitingTotal(waitingKinds.map(kind => ({ kind, count: 0, failed: false })));
  assert.deepEqual([none.listed, none.settled, none.empty.length], [0, true, waitingKinds.length]);
  assert.equal(waitingCountText(none), "0");
});

test("the old 待我处理 address opens the list on 今天, and an address that named a category opens that kind", () => {
  const p = "11111111-1111-4111-8111-111111111111";
  assert.equal(legacyInboxAddress(`/p/${p}/inbox`), `/p/${p}/overview#${waitingAnchor}`);
  assert.equal(legacyInboxAddress(`/p/${p}/inbox/`), `/p/${p}/overview#${waitingAnchor}`);
  assert.equal(legacyInboxAddress(`/p/${p}/inbox?x=1`), `/p/${p}/overview#${waitingAnchor}`);
  assert.equal(legacyInboxAddress(`/p/${p}/inbox`, "#inbox-runtime"), `/p/${p}/overview#${waitingKindAnchor("runtime")}`);
  assert.equal(legacyInboxAddress(`/p/${p}/inbox`, "#inbox-usage"), `/p/${p}/overview#${waitingKindAnchor("usage")}`);
  assert.equal(legacyInboxAddress(`/p/${p}/inbox`, "#something-else"), `/p/${p}/overview#${waitingAnchor}`);
  for (const other of [`/p/${p}/overview`, `/p/${p}/inboxes`, `/p/${p}/tasks/inbox`, `/p/${p}/inbox/more`, "/", `/x/${p}/inbox`]) assert.equal(legacyInboxAddress(other), null, other);
});

test("what is indented under a list item is that item's, not a point of its own; rules, HTML lines and both ways of writing a heading are read", () => {
  const nested = briefDigest("## 一节\n- 第一条\n  - 子条目\n    子条目的续行\n- 第二条\n  第二条的续行\n\n  隔了一行仍是第二条的\n\n段落也算一条\n");
  assert.deepEqual(nested.sections.map(section => section.points), [["第一条", "第二条", "段落也算一条"]], "two items and one paragraph: three points, not six");
  // Text indented after a fenced block inside an item is still the item's; a block indented by four spaces is code, not a paragraph.
  const fencedItem = briefDigest("## 一节\n- 第一条\n  ```\n  code\n  ```\n  围栏之后的续行\n- 第二条\n\n```\ncode\n```\n  顶格围栏之后是段落\n");
  assert.deepEqual(fencedItem.sections[0]!.points, ["第一条", "第二条", "顶格围栏之后是段落"], "an indented fence stays inside its item");
  const indentedCode = briefDigest("## 一节\n- a\n\n    代码行一\n    代码行二\n\n\t制表符代码\n\n正文\n    段内续行\n");
  assert.deepEqual(indentedCode.sections[0]!.points, ["a", "正文 段内续行"], "four spaces after a blank line is code; inside a paragraph it is a continuation");
  const rules = briefDigest("## 一节\n- a\n\n***\n\n<div>不是条目</div>\n\n___\n\n- b\n\n- - -\n");
  assert.deepEqual(rules.sections[0]!.points, ["a", "b"], "a rule or an HTML line is not a point");
  const setext = briefDigest("每日简报\n====\n\n只有你能做的事\n----\n- 一条\n\n队伍\n---\n两个进行中\n");
  assert.deepEqual(setext.sections.map(section => [section.heading, section.points]), [["只有你能做的事", ["一条"]], ["队伍", ["两个进行中"]]], "a line underlined with --- is a second-level heading");
  assert.deepEqual(setext.lead, [], "the title underlined with === is not a point");
  assert.deepEqual(briefDigest("一段\n\n---\n\n另一段").lead, ["一段", "另一段"], "--- after a blank line is a rule, not a heading");
  assert.deepEqual(briefDigest("> 引用\n| 表 | 格 |\n正文").lead, ["正文"]);
});

test("a time at the end of a row is a short figure in the reader's own time: 今天, 昨天, the date, the year once it is another one", () => {
  const today = "2026-11-28";
  assert.equal(shortWhen(new Date(2026, 10, 28, 9, 5).toISOString(), today), "今天 09:05");
  assert.equal(shortWhen(new Date(2026, 10, 27, 17, 30).toISOString(), today), "昨天 17:30");
  assert.equal(shortWhen(new Date(2026, 10, 9, 0, 0).toISOString(), today), "11-09 00:00");
  assert.equal(shortWhen(new Date(2025, 11, 31, 23, 59).toISOString(), today), "2025-12-31 23:59");
  assert.equal(shortWhen(new Date(2026, 10, 29, 8, 0).toISOString(), today), "11-29 08:00", "a later day is its date");
  for (const bad of [null, undefined, "", "not a time"]) assert.equal(shortWhen(bad, today), "时间未读到", String(bad));
});

test("rows drawn from the answer before a failed reread are named as such", () => {
  const total = waitingTotal([{ kind: "decision", count: 3, failed: true }, { kind: "acceptance", count: undefined, failed: true }, { kind: "impact", count: 1, failed: false }]);
  assert.deepEqual(total.failed, ["待我决定", "待我验收"]);
  assert.deepEqual(total.stale, ["待我决定"], "only the kind that still has rows on the page");
  assert.equal(waitingCountText(total), "至少 4");
  assert.deepEqual(waitingTotal([{ kind: "decision", count: 2, failed: false }]).stale, []);
});

test("an agent's live question is a 待我决定 row: the sentence it asks, then its choices", () => {
  const color = { id: "color", header: "颜色", question: "这次检查用哪种颜色做标记？", isOther: true,
    options: [{ label: "红", description: "" }, { label: "绿", description: "" }, { label: "蓝", description: "" }] };
  assert.deepEqual(sessionQuestionText({ title: "颜色", detail: color.question, questions: [color] }),
    { title: "这次检查用哪种颜色做标记？", choices: "可选：红、绿、蓝、其他" });
  const free = { id: "why", header: "原因", question: "为什么这样改？", isOther: false, options: null };
  assert.deepEqual(sessionQuestionText({ title: "原因", detail: free.question, questions: [free, color] }),
    { title: "为什么这样改？", choices: "直接写答案；共 2 个问题" });
  assert.equal(sessionQuestionText({ title: "", detail: "", questions: [] }).title, "智能体在等你回答");
});
