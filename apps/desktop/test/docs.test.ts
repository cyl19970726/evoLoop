/** 文档 (canvas board 44): which documents stand under which tab, how they are read from the service, and what a card shows of one. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Document, Page } from "@evoloop/contracts";
import type { RuleView } from "@evoloop/contracts/work-rules";
import { ServiceError, type Api } from "../src/main/api";
import { findDocuments, readShelf, shelfPages } from "../src/main/docs";
import { affectedBy, sources } from "../src/main/resources";
import { resourceFits } from "../src/main/shapes";
import { ago, coverOf, firstWords, lastWords, markOf, notRules, sameKind, tabNameOf, tabsShown, versionRead, withoutSettings, withoutTitle, type DocShelf } from "../src/shared/docs";

const projectId = randomUUID(), zone = "Asia/Shanghai";
let count = 0;
const doc = (more: Partial<Document> = {}): Document => {
  count += 1;
  return { projectId, id: `00000000-0000-4000-8000-${String(count).padStart(12, "0")}`, title: `第 ${count} 篇`, version: 1, currentRevisionId: randomUUID(), adoptedRevisionId: null,
    kind: "spec", status: "published", updatedAt: new Date(Date.UTC(2026, 11, 20, 0, count)).toISOString(), ...more };
};

/** A service that answers the list as the coordinator does: by kind, status and title, `size` at a time. */
function listing(documents: Document[], size = 100, old = false) {
  const asked: string[] = [];
  const api = { async read(path: string) {
    asked.push(path.replace(`/api/projects/${projectId}`, ""));
    const query = new URL(path, "http://x").searchParams;
    const kind = query.get("kind"), status = query.get("status"), search = query.get("search"), from = Number(query.get("cursor") ?? 0);
    // A service from before the word refuses it.
    if (old && kind === "unkinded") throw new ServiceError(400, "INVALID_INPUT", "kind");
    const found = documents.filter(item => (kind === null || (kind === "daily_report" ? !!item.reportDay : kind === "other_report" ? item.kind === "report" && !item.reportDay : kind === "unkinded" ? item.kind === null : item.kind === kind))
      && (status === null || (status === "active" ? item.status !== "archived" : item.status === status)) && (search === null || item.title.includes(search)));
    const end = from + size;
    return { items: found.slice(from, end), nextCursor: end < found.length ? String(end) : null } satisfies Page<Document>;
  } } as unknown as Api;
  return { api, asked };
}

test("the shelf: each kind under its tab, a Task's own text on none, what was put away left out", async () => {
  const daily = doc({ kind: "report", reportDay: "2026-12-22", status: "draft", title: "日报" });
  const all = [daily, doc({ kind: "spec", title: "方案", status: "draft" }), doc({ kind: "organization_review", title: "复盘" }),
    doc({ kind: "report", title: "正式的报告" }), doc({ kind: "report", title: "草稿报告", status: "draft" }),
    doc({ kind: "discussion", title: "讨论" }), doc({ kind: "issue", title: "问题" }), doc({ kind: "brief", title: "简报" }), doc({ kind: "task", title: "任务正文" }), doc({ kind: "spec", title: "收起的", status: "archived" })];
  const shelf = await readShelf(listing(all).api, projectId);
  const titles = Object.fromEntries(Object.entries(shelf.tabs).map(([tab, rows]) => [tab, rows.map(row => row.title)]));
  assert.deepEqual(titles, { daily: ["日报"], spec: ["方案"], review: ["复盘"], report: ["正式的报告"], talk: ["问题", "讨论"], manual: [], other: ["简报"] });
  assert.equal(shelf.anyReport, true);
  assert.deepEqual(shelf.more, []);
  assert.equal(shelf.tabs.daily[0]!.reportDay, "2026-12-22");
  assert.deepEqual(tabsShown(shelf), ["daily", "spec", "review", "report", "talk", "other"]);
});

test("其他 holds the briefs and what says no kind, by when each last changed", async () => {
  const shelf = await readShelf(listing([doc({ kind: null, title: "没写种类" }), doc({ kind: "brief", title: "简报" })]).api, projectId);
  assert.deepEqual(shelf.tabs.other.map(row => row.title), ["简报", "没写种类"]);
  assert.equal(shelf.unkindedUnread, undefined);
});

test("a service that does not know the word yet: the briefs are listed, and 其他 is there to say what it cannot list", async () => {
  const shelf = await readShelf(listing([doc({ kind: "brief", title: "简报" }), doc({ kind: null })], 100, true).api, projectId);
  assert.deepEqual(shelf.tabs.other.map(row => row.title), ["简报"]);
  assert.equal(shelf.unkindedUnread, true);
  const none = await readShelf(listing([doc({ kind: "spec" }), doc({ kind: null })], 100, true).api, projectId);
  assert.deepEqual(tabsShown(none), ["spec", "other"]);
  // With no tab at all the page lists every document, those without a kind among them: that is left so.
  assert.deepEqual(tabsShown(await readShelf(listing([doc({ kind: null })], 100, true).api, projectId)), []);
});

test("two kinds under one tab are drawn only as far back as both are read: nothing older comes in above what is not read yet", async () => {
  // The issues are cut off after five pages of two; the discussions are all older than the oldest issue read.
  const old = Array.from({ length: 3 }, () => doc({ kind: "discussion" })), issues = Array.from({ length: shelfPages * 2 + 1 }, () => doc({ kind: "issue" }));
  const newest = doc({ kind: "discussion", title: "新的讨论" });
  // The service gives each kind newest first.
  const shelf = await readShelf(listing([newest, ...[...issues].reverse(), ...[...old].reverse()], 2).api, projectId);
  assert.ok(shelf.more.includes("talk"));
  const ids = shelf.tabs.talk.map(row => row.id);
  assert.equal(ids[0], newest.id);
  assert.equal(ids.length, shelfPages * 2 + 1);
  assert.ok(old.every(each => !ids.includes(each.id)), "older than the last issue read: not placed yet");
});

test("a tab with nothing is not drawn; 报告 is drawn while there is any report, also one not put out", async () => {
  const shelf = await readShelf(listing([doc({ kind: "report", status: "draft" })]).api, projectId);
  assert.equal(shelf.tabs.report.length, 0);
  assert.deepEqual(tabsShown(shelf), ["report"]);
  assert.deepEqual(tabsShown(await readShelf(listing([]).api, projectId)), []);
});

test("a kind is read page by page to its end, or to a cap after which its number is no total", async () => {
  const many = Array.from({ length: 25 }, () => doc({ kind: "spec" }));
  const { api, asked } = listing(many, 10);
  const whole = await readShelf(api, projectId);
  assert.equal(whole.tabs.spec.length, 25);
  assert.deepEqual(whole.more, []);
  assert.equal(asked.filter(path => path.includes("kind=spec")).length, 3);
  const lots = Array.from({ length: shelfPages * 10 + 1 }, () => doc({ kind: "spec" }));
  const cut = await readShelf(listing(lots, 10).api, projectId);
  assert.deepEqual(cut.more, ["spec"]);
  assert.equal(cut.tabs.spec.length, shelfPages * 10);
});

test("looking for one goes by title over every document, without Task texts; 看全部 of the reports keeps the drafts and leaves the daily ones", async () => {
  const all = [doc({ kind: "report", title: "退款 报告" }), doc({ kind: "task", title: "退款 任务" }), doc({ kind: "spec", title: "退款 方案", status: "draft" }),
    doc({ kind: "report", title: "退款 草稿", status: "draft" }), doc({ kind: "report", title: "退款 日报", reportDay: "2026-12-22" })];
  const { api, asked } = listing(all);
  assert.deepEqual((await findDocuments(api, projectId, { search: "退款" })).items.map(row => row.title), ["退款 报告", "退款 方案", "退款 草稿", "退款 日报"]);
  assert.match(asked.at(-1)!, /^\/documents\?limit=100&status=active&search=%E9%80%80%E6%AC%BE$/);
  assert.deepEqual((await findDocuments(api, projectId, { kind: "report" })).items.map(row => row.title), ["退款 报告", "退款 草稿"]);
  const paged = await findDocuments(listing(all, 2).api, projectId, {});
  assert.equal(paged.nextCursor, "2");
});

test("a page that holds only Task texts is read past, so that 更多 never stands alone over nothing; the reading on is bounded", async () => {
  const tasks = (many: number) => Array.from({ length: many }, () => doc({ kind: "task", title: "退款 任务" }));
  const found = await findDocuments(listing([...tasks(4), doc({ kind: "spec", title: "退款 方案" })], 2).api, projectId, { search: "退款" });
  assert.deepEqual(found.items.map(row => row.title), ["退款 方案"]);
  assert.equal(found.nextCursor, null);
  const { api, asked } = listing(tasks(shelfPages * 2 + 1), 2);
  const none = await findDocuments(api, projectId, { search: "退款" });
  assert.deepEqual(none.items, []);
  assert.equal(none.nextCursor, String(shelfPages * 2), "more is left: asked for by 更多, from where this stopped");
  assert.equal(asked.length, shelfPages);
});

test("the shelf is a resource: read from the list, stale when a document changes, checked before it is drawn", () => {
  assert.ok(sources.docShelf);
  assert.ok(affectedBy({ kind: "object.changed", seq: 1, at: "", objectType: "document", objectId: randomUUID(), revision: 1, sessionId: null, seatId: null })
    .some(item => item.ref.name === "docShelf"));
  const shelf: DocShelf = { tabs: { daily: [], spec: [], review: [], report: [], talk: [], manual: [], other: [] }, more: [], anyReport: false };
  assert.equal(resourceFits("docShelf", shelf), true);
  assert.equal(resourceFits("docShelf", { tabs: { daily: {} } }), false);
});

test("a card shows the first picture or table of the words, else their first three lines, as words", () => {
  assert.deepEqual(coverOf("# 标题\n\n看图：\n\n![现在的样子](current/a.png)\n\n| a |\n| - |\n| 1 |"), { kind: "figure", markdown: "![现在的样子](current/a.png)" });
  assert.deepEqual(coverOf("前言\n\n| 办法 | 多久 |\n| --- | --- |\n| 甲 | 1 天 |\n| 乙 | 4 天 |\n| 丙 | 5 天 |\n| 丁 | 6 天 |\n\n后面"),
    { kind: "table", markdown: "| 办法 | 多久 |\n| --- | --- |\n| 甲 | 1 天 |\n| 乙 | 4 天 |" });
  assert.deepEqual(coverOf("# 订单卡片放哪些内容\n\n订单卡片只放三样：\n- **谁的单**、走到哪\n- 别的[点开](https://a.b)再看\n\n第四行"),
    { kind: "lines", lines: ["订单卡片只放三样：", "谁的单、走到哪", "别的点开再看"] });
  // A table in a fenced block is code, not a table of the document; the heading that only repeats the title is not one of the lines.
  assert.deepEqual(coverOf("```\n| a |\n| - |\n```\n\n正文一句"), { kind: "lines", lines: ["正文一句"] });
  assert.deepEqual(coverOf("# 只有标题"), { kind: "lines", lines: ["只有标题"] });
  assert.deepEqual(coverOf("   "), { kind: "none" });
  assert.equal(firstWords("# 12 月 23 日日报\n\n办完 26 件，退回 2 件。\n更多"), "办完 26 件，退回 2 件。");
});

test("the first words of a document are never a table's markup", () => {
  assert.equal(firstWords("| 群 | 来了 |\n| --- | --- |\n| A 群 | 15 条 |\n\n办完 18 件，退回 1 件。"), "办完 18 件，退回 1 件。");
  assert.equal(firstWords("群 | 来了\n--- | ---\nA 群 | 15 条\n\n办完 3 件"), "办完 3 件", "a table written without the outer bars");
  assert.equal(firstWords("## 本周\n\n| 目标 | 要到 |\n| --- | --- |\n| 回得快 | 10 分钟 |"), "本周", "a heading says more than the names of columns");
  assert.equal(firstWords("| 目标 | **要到** |\n| :-- | --: |\n| 回得快 | 10 分钟 |"), "目标，要到", "nothing but a table: what its columns are called");
  assert.equal(firstWords("甲 | 乙，中间没有横线"), "甲 | 乙，中间没有横线", "a bar in a sentence is not a table");
  // The end of what was said: one sentence, not the line it stands in, and no row of a table.
  assert.equal(lastWords("先看了三处写法。接着改 **导出** 那一处，改完再跑一遍"), "接着改 导出 那一处，改完再跑一遍");
  assert.equal(lastWords("看过了。\n\n他说“好。”那就改成深绿。"), "那就改成深绿。");
  assert.equal(lastWords("他说“就这样吧。”"), "他说“就这样吧。”");
  assert.equal(lastWords("Read v1.2 of a.ts. Now the tests"), "Now the tests");
  assert.equal(lastWords("按花种算：\n\n| 花 | 几单 |\n| --- | --- |\n| 玫瑰 | 12"), "按花种算：");
  assert.equal(lastWords("| 花 | 几单 |"), "");
  // What stands in code or in an address ends no sentence, and what is no word is none.
  for (const whole of ["给按钮的颜色加上 !important", "正在把 if (a !== b) 换成 if (a === b)", "正在看 https://shop.example/orders?id=3 这一页", "用 order?.total ?? 0 代替原来的写法", "按钮上的字改成\"接着做。\""])
    assert.equal(lastWords(whole), whole);
  assert.equal(lastWords("三处都改好了。🎉"), "三处都改好了。");
  assert.equal(lastWords("Does it work? Trying it now"), "Trying it now");
  assert.equal(lastWords("改好了!接着看下一处"), "接着看下一处");
});

test("a first heading that says the title again is not said twice", () => {
  assert.equal(withoutTitle("# 12 月 23 日日报\n\n正文", "12 月 23 日日报"), "\n正文");
  assert.equal(withoutTitle("## 别的标题\n正文", "12 月 23 日日报"), "## 别的标题\n正文");
  assert.equal(withoutTitle("正文", "正文"), "正文", "only a heading is taken for the title");
});

test("when it last changed: minutes, hours of the day, yesterday with the clock, then the day", () => {
  const now = Date.parse("2026-12-27T12:00:00+08:00");
  const at = (text: string) => ago(text, zone, now);
  assert.equal(at("2026-12-27T11:59:40+08:00"), "刚刚");
  assert.equal(at("2026-12-27T11:20:00+08:00"), "40 分钟前");
  assert.equal(at("2026-12-27T09:00:00+08:00"), "3 小时前");
  assert.equal(at("2026-12-26T21:36:00+08:00"), "昨天 21:36");
  assert.equal(at("2026-12-21T08:00:00+08:00"), "12月21日");
  assert.equal(at("2025-12-21T08:00:00+08:00"), "2025年12月21日");
  assert.equal(ago("2026-12-21T08:00:00+08:00", null, now), "", "no zone heard of yet: no time is written");
});

test("words that were not put out are said to be so: a draft, and a put-out document that was changed since", async () => {
  const out = randomUUID(), rows = (await readShelf(listing([
    doc({ kind: "report", title: "发出后改过", adoptedRevisionId: out }),
    doc({ kind: "report", title: "发出的就是这版", adoptedRevisionId: out, currentRevisionId: out }),
  ]).api, projectId)).tabs.report;
  assert.deepEqual(rows.map(row => [row.title, markOf(row)]).sort(), [["发出后改过", "改稿未发"], ["发出的就是这版", null]].sort());
  assert.equal(markOf({ status: "draft", revisionId: "b", adoptedRevisionId: null }), "草稿");
  assert.equal(markOf({ status: "published", revisionId: "b", adoptedRevisionId: null }), null);
});

test("on a service that cannot list them, with nothing under any tab, the whole list still has what has no kind", async () => {
  const none = listing([doc({ kind: null, title: "没写种类" }), doc({ kind: "task", title: "任务正文" })], 100, true).api;
  assert.deepEqual(tabsShown(await readShelf(none, projectId)), []);
  assert.deepEqual((await findDocuments(none, projectId, {})).items.map(row => row.title), ["没写种类"]);
});

/** The same service, with the rules it names (`task-methods`) and each document read by its id. */
function keeping(documents: Document[], rules: RuleView[] | undefined, fails: { methods?: Error; documents?: Error } = {}) {
  const { api } = listing(documents);
  return { async read(path: string) {
    const rest = path.replace(`/api/projects/${projectId}`, "");
    if (rest === "/task-methods") { if (fails.methods) throw fails.methods; return { items: [], ...rules && { rules } }; }
    const one = /^\/documents\/([^/?]+)$/.exec(rest)?.[1];
    if (one === undefined) return api.read(path);
    if (fails.documents) throw fails.documents;
    const document = documents.find(item => item.id === one);
    if (!document) throw new ServiceError(404, "NOT_FOUND", "Document");
    return { document };
  } } as unknown as Api;
}
const ruleOn = (document: Pick<Document, "id">, more: Partial<RuleView> = {}): RuleView => ({ name: "method-sample", documentId: document.id, members: "all", asks: "user",
  ...{ state: "in_force", revisionId: randomUUID(), contentHash: "h", agreedBy: "user", agreedAt: "2026-12-20T00:00:00.000Z" }, ...more }) as RuleView;
const rowsOf = (shelf: DocShelf) => shelf.tabs.manual.map(row => [row.title, markOf(row), row.unread ?? null]);

test("手册: without rules, and on a service that names none, there is no such tab and every document stays where it was", async () => {
  const all = [doc({ title: "方案" })];
  for (const api of [keeping(all, undefined), keeping(all, undefined, { methods: new ServiceError(404, "HTTP_404", "old") })]) {
    const shelf = await readShelf(api, projectId);
    assert.deepEqual(shelf.tabs.manual, []);
    assert.deepEqual(tabsShown(shelf), ["spec"]);
    assert.equal(shelf.manualUnread, undefined);
  }
});

test("手册: a rule that counts is listed there and nowhere else, after 讨论 and before 其他", async () => {
  const counted = randomUUID(), rule = doc({ title: "改软件怎么做", adoptedRevisionId: counted, currentRevisionId: counted });
  const shelf = await readShelf(keeping([rule, doc({ title: "方案" }), doc({ kind: "discussion" }), doc({ kind: "brief" })], [ruleOn(rule, { revisionId: counted })]), projectId);
  assert.deepEqual(rowsOf(shelf), [["改软件怎么做", null, null]]);
  assert.deepEqual(shelf.tabs.spec.map(row => row.title), ["方案"]);
  assert.deepEqual(tabsShown(shelf), ["spec", "talk", "manual", "other"]);
  assert.equal(sameKind(shelf, rule.id)!.name, "手册");
  assert.equal(tabNameOf(shelf.tabs.manual[0]!, shelf.tabs.manual), "手册");
  assert.equal(tabNameOf({ id: rule.id, kind: "spec", reportDay: null }, shelf.tabs.manual), "手册", "also as a search finds it");
  assert.deepEqual(notRules([{ id: rule.id }, { id: "other" }], shelf.tabs.manual), [{ id: "other" }], "看全部 of the reports leaves it out too");
});

test("手册: what is read is the version that counts, and what was written after it is said to be not put out", async () => {
  const counted = randomUUID(), rule = doc({ title: "改过还没点头", adoptedRevisionId: counted });
  const shelf = await readShelf(keeping([rule], [ruleOn(rule, { revisionId: counted })]), projectId);
  assert.deepEqual(rowsOf(shelf), [["改过还没点头", "改稿未发", null]]);
  assert.equal(versionRead({ current: "最后写的", adopted: "算数的" }, true), "算数的");
  assert.equal(versionRead({ current: "最后写的", adopted: "发出的" }, false), "最后写的", "any other document is read as it was last written");
});

test("手册: one nobody agreed to yet is a draft, read as written", async () => {
  const rule = doc({ title: "没点过头", status: "draft" });
  const shelf = await readShelf(keeping([rule], [ruleOn(rule, { state: "not_agreed" })]), projectId);
  assert.deepEqual(rowsOf(shelf), [["没点过头", "草稿", null]]);
  assert.equal(versionRead({ current: "写的", adopted: null }, true), "写的");
});

test("手册: one that was taken down is not listed, and with nothing else there is no tab", async () => {
  const rule = doc({ title: "撤下的", status: "archived" });
  const shelf = await readShelf(keeping([rule, doc({ title: "方案" })], [ruleOn(rule, { state: "taken_down" })]), projectId);
  assert.deepEqual(shelf.tabs.manual, []);
  assert.deepEqual(tabsShown(shelf), ["spec"]);
});

test("手册: one that cannot be read is listed and says so; nothing stands in its place", async () => {
  const here = doc({ title: "原文对不上", adoptedRevisionId: randomUUID() }), gone = { id: randomUUID() };
  const shelf = await readShelf(keeping([here], [ruleOn(here, { state: "unreadable", why: "原文和指纹对不上" }), ruleOn(gone, { name: "method-gone", state: "unreadable", why: "没有这份文档" })]), projectId);
  assert.deepEqual(rowsOf(shelf), [["原文对不上", null, "原文和指纹对不上"], ["method-gone", null, "没有这份文档"]]);
  assert.deepEqual(shelf.tabs.spec, []);
  assert.equal(shelf.manualUnread, undefined, "read again only when something changes: the service has said what it is");
});

test("手册: where the rules or a rule's document cannot be read just now, the rest stands and it is read again", async () => {
  const counted = randomUUID(), rule = doc({ title: "规矩", adoptedRevisionId: counted, currentRevisionId: counted });
  const closed = new ServiceError(503, "CONFIGURATION_SECTION_CLOSED", "关着");
  const without = await readShelf(keeping([rule, doc({ title: "方案" })], [], { methods: closed }), projectId);
  assert.deepEqual(without.tabs.manual, []);
  assert.deepEqual(without.tabs.spec.map(row => row.title).sort(), ["方案", "规矩"].sort());
  assert.equal(without.manualUnread, true);
  assert.equal(without.manualUnknown, true, "which documents are rules was never heard: the page says so");
  const half = await readShelf(keeping([rule], [ruleOn(rule, { revisionId: counted })], { documents: closed }), projectId);
  assert.deepEqual(rowsOf(half), [["method-sample", null, "关着"]]);
  assert.equal(half.manualUnread, true);
  assert.equal(sources.docShelf.partial?.(half as never), true);
  assert.equal(sources.docShelf.partial?.(without as never), true);
});

test("手册: once it was heard which documents are rules, a failed reading of that keeps them where they were", async () => {
  const counted = randomUUID(), rule = doc({ title: "规矩", adoptedRevisionId: counted }), gone = doc({ title: "后来撤下的", adoptedRevisionId: counted });
  const all = [rule, gone, doc({ title: "方案" })], closed = new ServiceError(503, "CONFIGURATION_SECTION_CLOSED", "关着");
  const before = await readShelf(keeping(all, [ruleOn(rule, { revisionId: counted }), ruleOn(gone, { revisionId: counted })]), projectId);
  const after = await readShelf(keeping([rule, { ...gone, status: "archived" }, all[2]!], [], { methods: closed }), projectId, before);
  assert.deepEqual(rowsOf(after), [["规矩", "改稿未发", null]], "one taken down meanwhile is not listed");
  assert.deepEqual(after.tabs.spec.map(row => row.title), ["方案"], "and never goes back to stand as any other document");
  assert.equal(after.manualUnread, true);
  assert.equal(after.manualUnknown, undefined);
  const still = await readShelf(keeping([rule], [], { methods: closed }), projectId, after);
  assert.deepEqual(rowsOf(still).map(row => row[0]), ["规矩"]);
  const blind = await readShelf(keeping(all, [], { methods: closed }), projectId, await readShelf(keeping(all, [], { methods: closed }), projectId));
  assert.equal(blind.manualUnknown, true, "what was never heard is not known from a copy of not having heard it");
});

test("手册: the settings at the head of a rule's page are not words of it", () => {
  const page = "---\nname: method-sample\nmetadata:\n  kind: task-method\n  title: 改软件\n---\n\n# 改软件\n\n先查。";
  assert.equal(withoutTitle(withoutSettings(page), "改软件").trim(), "先查。");
  assert.equal(withoutSettings("---\r\nname: a\r\n---\r\n正文"), "正文");
  assert.equal(withoutSettings("开头\n---\n后面"), "开头\n---\n后面", "a line in the middle is a line");
  assert.equal(withoutSettings("---\n只有一道线"), "---\n只有一道线");
});

test("手册: a report that is a rule does not put 报告 there with nothing on it", async () => {
  const counted = randomUUID(), rule = doc({ kind: "report", title: "规矩", adoptedRevisionId: counted, currentRevisionId: counted });
  const shelf = await readShelf(keeping([rule], [ruleOn(rule, { revisionId: counted })]), projectId);
  assert.equal(shelf.anyReport, false);
  assert.deepEqual(tabsShown(shelf), ["manual"]);
  const two = await readShelf(keeping([rule, doc({ kind: "report", status: "draft" })], [ruleOn(rule, { revisionId: counted })]), projectId);
  assert.equal(two.anyReport, true);
});

test("手册: a read that failed once is not taken for what the service said of the rule", async () => {
  const counted = randomUUID(), rule = doc({ title: "规矩", adoptedRevisionId: counted, currentRevisionId: counted }), told = doc({ title: "读不了的" });
  const closed = new ServiceError(503, "CONFIGURATION_SECTION_CLOSED", "关着"), broke = new ServiceError(500, "INTERNAL", "一时没读到");
  const before = await readShelf(keeping([rule, told], [ruleOn(rule, { revisionId: counted }), ruleOn(told, { state: "unreadable", why: "指纹对不上" })]), projectId);
  const both = await readShelf(keeping([rule, told], [], { methods: closed, documents: broke }), projectId, before);
  assert.deepEqual(rowsOf(both), [["规矩", null, "一时没读到"], ["读不了的", null, "指纹对不上"]]);
  const again = await readShelf(keeping([rule, told], [], { methods: closed }), projectId, both);
  assert.deepEqual(rowsOf(again), [["规矩", null, null], ["读不了的", null, "指纹对不上"]]);
  const down = await readShelf(keeping([{ ...rule, status: "archived" }, told], [], { methods: closed }), projectId, both);
  assert.deepEqual(down.tabs.manual.map(row => row.title), ["读不了的"]);
});

test("手册: asking whether there is a report never asks for more than the service gives at once", async () => {
  const many = Array.from({ length: 120 }, () => doc({ kind: "spec" }));
  const { api, asked } = listing(many);
  await readShelf({ async read(path: string) {
    if (path.endsWith("/task-methods")) return { rules: many.map(item => ruleOn(item)) };
    const one = /\/documents\/([^/?]+)$/.exec(path)?.[1];
    return one === undefined ? api.read(path) : { document: many.find(item => item.id === one) };
  } } as unknown as Api, projectId);
  assert.ok(asked.length > 0 && asked.every(path => Number(new URL(path, "http://x").searchParams.get("limit")) <= 100));
});
