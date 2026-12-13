// The frame's navigation model and right-column rules (docs/frontend/layout.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseRoute } from "../src/shared/routes.ts";
import { goalDaysLeft } from "../src/features/overview/goalDaysLeft.ts";
import { projectPaths } from "../src/app/routePaths.ts";
import {
  accountMenuNavigation, entryHref, entryOf, listedEntries, listsAgents, pageLabel, projectInitial, rememberEntry, rememberSpace, sectionLabels, spaceHome, spaceHref, spaceLabels, navigationGroups, sidebarWidths, spaceNavigation, spaceOf, spaces,
  teamNavigation, todayNavigation, waitingMeta, workNavigation,
} from "../src/app/shell/spaces.ts";
import { addObjectTab, afterCenterMoved, afterTaskChanged, clampWidth, maxObjectTabs, panelPageOf, panelPlace, panelWidth, readPanelState, readPanelWidth, type PanelObject } from "../src/shared/ui/ContextPanel.tsx";

const p = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const memory = () => { const map = new Map<string, string>(); return { map, getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } }; };

test("three spaces: 今天, 工作, 团队; every page is in one of them or in the account menu", () => {
  assert.deepEqual(spaces.map(space => spaceLabels[space]), ["今天", "工作", "团队"]);
  const labels = (items: readonly { label: string; optional?: true }[], optional = false) => items.filter(item => !!item.optional === optional).map(item => item.label);
  assert.deepEqual(labels(todayNavigation), ["今天", "目标与里程碑"], "今天 and 目标与里程碑 (canvas board 外壳: where the project is going has its own entry); 结果未知的操作 is opened from its row on 今天");
  assert.deepEqual(navigationGroups.map(group => [group.space, group.heading, group.items.length]), [["today", null, 2], ["work", "工作", 4], ["team", "团队", 3]], "one sidebar lists every space's entries; 今天's group has no heading");
  assert.deepEqual(labels(workNavigation), ["任务", "文档", "日程"]);
  assert.deepEqual(labels(teamNavigation), ["统筹安排", "职责", "复盘"]);
  assert.deepEqual([...todayNavigation, ...workNavigation, ...teamNavigation].filter(item => item.optional).map(item => item.section), ["knowledge"], "only this one waits for a configured backend; 分工讨论 is part of 复盘 and takes no entry");
  assert.deepEqual(accountMenuNavigation.map(item => item.label), ["项目设置", "运行与接入", "微信连接", "协作回执"], "运行与接入 and 协作回执 moved to the account menu");
  assert.deepEqual(accountMenuNavigation.filter(item => item.optional).map(item => item.section), ["collaboration"], "协作回执 is listed only where the deployment has the external sync switched on");
  // 今天
  for (const path of ["overview", "journey", "inbox", "operations"]) assert.equal(spaceOf(parseRoute(`/p/${p}/${path}`)), "today", path);
  assert.equal(spaceOf(parseRoute(`/p/${p}`)), "today", "the project opens on 今天");
  // 工作
  for (const path of ["work", `tasks/${id}`, "tasks/new", "documents", `documents/${id}`, "knowledge", "schedules", "evaluations", `evaluations/${id}`])
    assert.equal(spaceOf(parseRoute(`/p/${p}/${path}`)), "work", path);
  // 团队
  for (const path of ["arrangement", "sessions", `sessions?session=owned:${id}`, "roles", "reviews", "discussions"]) assert.equal(spaceOf(parseRoute(`/p/${p}/${path}`)), "team", path);
  assert.equal(spaceOf(parseRoute(`/p/${p}/runtime?session=owned:${id}`)), "team", "an old runtime Session link is an agent's conversation");
  // The account menu's pages, and an address that names no page, belong to no space: the frame stays where the reader was.
  for (const path of ["settings", "runtime", `runtime?session=${id}`, "connectors", "collaboration", "repository", `task/${id}`, "go/abc12345"])
    assert.equal(spaceOf(parseRoute(`/p/${p}/${path}`)), null, path);

  const menu = new Set(accountMenuNavigation.map(item => item.section));
  for (const path of projectPaths) {
    const route = parseRoute(`/p/${p}/${path.replace(/\$\w+/, id)}`);
    assert.ok(sectionLabels[route.section], `${path} has a label`);
    const space = spaceOf(route);
    // 仓库规范 is a part of 项目设置 (its address redirects there).
    if (!space) { assert.ok(menu.has(route.section) || route.section === "repository", `${path} opens from the account menu`); continue; }
    const entry = entryOf(route);
    assert.ok(entry && spaceNavigation[space].some(item => item.section === entry), `${path} highlights an entry of ${spaceLabels[space]}`);
  }
});

test("a tab that saved the old 待我处理 address under 今天 reopens 今天 itself", () => {
  const store = memory();
  store.setItem(`evoloop:space:reader:${p}:today`, `/p/${p}/inbox`);
  assert.equal(spaceHref(store, "reader", p, "today"), `/p/${p}/overview`);
});

test("the highlighted entry: a task under 任务, a document under 文档, a milestone and 结果未知的操作 under 今天, 统筹安排 at both of its addresses, an agent none", () => {
  const entry = (path: string) => entryOf(parseRoute(`/p/${p}/${path}`));
  assert.equal(entry(`tasks/${id}`), "work");
  assert.equal(entry("tasks/new"), "work");
  assert.equal(entry(`evaluations/${id}`), "work", "an evaluation opened from a task belongs to 任务");
  assert.equal(entry(`documents/${id}`), "documents");
  assert.equal(entry("reviews"), "reviews", "复盘 is its own entry in 团队 again");
  assert.equal(entry("schedules"), "schedules");
  assert.equal(entry("journey"), "journey", "目标与里程碑 has its own entry in the sidebar and highlights it");
  assert.equal(entry("operations"), "overview", "结果未知的操作 is opened from its row of 等你处理的 on 今天");
  assert.equal(sectionLabels.journey, "目标与里程碑", "the page keeps its address and is named 目标与里程碑");
  assert.equal(entry("arrangement"), "arrangement");
  assert.equal(entry("sessions"), "arrangement", "/sessions with no agent shows 统筹安排");
  assert.equal(entry(`sessions?session=owned:${id}`), null, "an agent's conversation highlights its row in the directory");
  assert.equal(entry(`runtime?session=owned:${id}`), null);
  // The agent directory is the object list of 统筹安排 and of a conversation; 职责 and 复盘 list their own objects.
  const directory = (path: string) => listsAgents(parseRoute(`/p/${p}/${path}`));
  assert.equal(directory("arrangement"), true);
  assert.equal(directory("sessions"), true);
  assert.equal(directory(`sessions?session=owned:${id}`), true);
  assert.equal(directory("roles"), false);
  assert.equal(directory("reviews"), false);
  // The narrow top bar and the browser title.
  const label = (path: string) => pageLabel(parseRoute(`/p/${p}/${path}`));
  assert.equal(label("sessions"), "统筹安排");
  assert.equal(label("arrangement"), "统筹安排");
  assert.equal(label(`sessions?session=owned:${id}`), "智能体");
  assert.equal(label("overview"), "今天");
  assert.equal(label("runtime"), "运行与接入");
});

test("each space reopens where the reader left it, only inside the same project", () => {
  const store = memory();
  assert.equal(spaceHome(p, "today"), `/p/${p}/overview`);
  assert.equal(spaceHref(store, "reader", p, "today"), `/p/${p}/overview`);
  assert.equal(spaceHref(store, "reader", p, "work"), `/p/${p}/work`);
  assert.equal(spaceHref(store, "reader", p, "team"), `/p/${p}/arrangement`);
  rememberSpace(store, "reader", p, parseRoute(`/p/${p}/tasks/${id}?tab=runtime`), `/p/${p}/tasks/${id}?tab=runtime`);
  rememberSpace(store, "reader", p, parseRoute(`/p/${p}/sessions?session=owned:${id}`), `/p/${p}/sessions?session=owned:${id}`);
  rememberSpace(store, "reader", p, parseRoute(`/p/${p}/operations`), `/p/${p}/operations`);
  assert.equal(spaceHref(store, "reader", p, "work"), `/p/${p}/tasks/${id}?tab=runtime`);
  assert.equal(spaceHref(store, "reader", p, "team"), `/p/${p}/sessions?session=owned:${id}`);
  assert.equal(spaceHref(store, "reader", p, "today"), `/p/${p}/operations`);
  assert.equal(spaceHref(store, "other", p, "work"), `/p/${p}/work`, "another identity starts fresh");
  rememberSpace(store, "reader", p, parseRoute(`/p/${id}/work`), `/p/${id}/work`);
  assert.equal(spaceHref(store, "reader", p, "work"), `/p/${p}/tasks/${id}?tab=runtime`, "another project's address is not kept here");
  // The table's filter, search and selected row (written quietly into the address) come back with the space (M5).
  const table = `/p/${p}/work?q=${encodeURIComponent("右栏")}&state=all&selected=${id}`;
  rememberSpace(store, "reader", p, parseRoute(table), table);
  assert.equal(spaceHref(store, "reader", p, "work"), table);
  rememberSpace(store, "reader", p, parseRoute(`/p/${p}/task/${id}`), `/p/${p}/task/${id}`);
  assert.equal(spaceHref(store, "reader", p, "work"), table, "an address that names no page is not where the space reopens");
  // A page of the account menu is in no space: every space still reopens on its own last page.
  for (const path of ["settings", "runtime", "collaboration", "connectors"]) rememberSpace(store, "reader", p, parseRoute(`/p/${p}/${path}`), `/p/${p}/${path}`);
  assert.equal(spaceHref(store, "reader", p, "work"), table);
  assert.equal(spaceHref(store, "reader", p, "today"), `/p/${p}/operations`);
  assert.equal(spaceHref(store, "reader", p, "team"), `/p/${p}/sessions?session=owned:${id}`);
});

test("an address the two-space shell kept under 工作 is not where a space reopens now", () => {
  // The earlier shell wrote 总览, 目标与阶段, 职责, 运行与接入 and 项目设置 under the same `…:work` key (and 统筹安排 under `…:agents`).
  for (const old of ["overview", "journey", `roles?role=${id}`, "runtime", "settings", "collaboration", "schedules"]) {
    const store = memory();
    store.setItem(`evoloop:space:reader:${p}:work`, `/p/${p}/${old}`);
    const expected = spaceOf(parseRoute(`/p/${p}/${old}`)) === "work" ? `/p/${p}/${old}` : `/p/${p}/work`;
    assert.equal(spaceHref(store, "reader", p, "work"), expected, `${old} under the old 工作 key`);
  }
  const store = memory();
  store.setItem(`evoloop:space:reader:${p}:today`, `/p/${p}/tasks/${id}`);
  store.setItem(`evoloop:space:reader:${p}:team`, `/p/${p}/runtime`);
  assert.equal(spaceHref(store, "reader", p, "today"), `/p/${p}/overview`, "a saved address of another space falls back to the space's home");
  assert.equal(spaceHref(store, "reader", p, "team"), `/p/${p}/arrangement`);
});

test("在中间打开 closes the tab of the object the center now reads, and the column shows 信息", () => {
  const tab = (key: string, href?: string): PanelObject => ({ id: key, title: key, ...(href ? { href } : {}), render: () => null });
  const doc = tab("document:d@r", `/p/${p}/documents/d?revision=r`);
  const task = tab("task:t", `/p/${p}/tasks/t`);
  const sample = tab("sample");
  assert.equal(panelPlace(`/p/${p}/documents/d?return=${encodeURIComponent(`/p/${p}/tasks/t`)}&revision=r`), `/p/${p}/documents/d?revision=r`);
  assert.equal(panelPlace(`#/p/${p}/tasks/t?tab=history`), `/p/${p}/tasks/t`);
  const opened = afterCenterMoved([doc, task, sample], doc.id, `/p/${p}/documents/d?revision=r&return=x`);
  assert.deepEqual(opened.tabs.map(item => item.id), ["task:t", "sample"]);
  assert.equal(opened.active, "facts");
  const other = afterCenterMoved([doc, task], task.id, `/p/${p}/documents/d?revision=other`);
  assert.deepEqual(other, { tabs: [doc, task], active: task.id }, "another revision of the document is another object");
  const behind = afterCenterMoved([doc, task], task.id, `/p/${p}/documents/d?revision=r`);
  assert.equal(behind.active, task.id, "a tab behind the one in front closes without moving the front");
});

test("a task only keeps the objects it opened in the right column", () => {
  const tab = (key: string, ownerTaskId?: string): PanelObject => ({ id: key, title: key, ...(ownerTaskId ? { ownerTaskId } : {}), render: () => null });
  const fromA = tab("document:a", "a");
  const fromB = tab("document:b", "b");
  const sample = tab("sample");
  const changed = afterTaskChanged([fromA, fromB, sample], fromA.id, `/p/${p}/tasks/b?tab=runtime`);
  assert.deepEqual(changed.tabs.map(item => item.id), ["document:b", "sample"]);
  assert.equal(changed.active, "facts", "closing the front tab returns to the current task's information");
  const same = afterTaskChanged([fromA, sample], sample.id, `/p/${p}/tasks/a`);
  assert.deepEqual(same, { tabs: [fromA, sample], active: sample.id }, "the same task keeps its tab");
  const outside = afterTaskChanged([fromA], fromA.id, `/p/${p}/sessions?session=owned:${id}`);
  assert.deepEqual(outside, { tabs: [fromA], active: fromA.id }, "leaving the task page does not discard it");
  const selected = afterTaskChanged([fromA, sample], fromA.id, `/p/${p}/work?state=all&selected=b`);
  assert.deepEqual(selected.tabs.map(item => item.id), ["sample"], "the table's selected task is a task change too");
  assert.equal(selected.active, "facts");
});

test("the right column keeps at most five objects, reuses an open one, and stays between 280 and 560 px", () => {
  const object = (n: number): PanelObject => ({ id: `doc:${n}`, title: `文档 ${n}`, render: () => null });
  let tabs: PanelObject[] = [];
  for (let n = 1; n <= 7; n++) tabs = addObjectTab(tabs, object(n));
  assert.equal(tabs.length, maxObjectTabs);
  assert.deepEqual(tabs.map(tab => tab.id), ["doc:7", "doc:6", "doc:5", "doc:4", "doc:3"], "newest first, oldest dropped");
  assert.deepEqual(addObjectTab(tabs, { ...object(5), title: "文档 5 第 2 版" }).map(tab => tab.title)[2], "文档 5 第 2 版", "reopening replaces in place");
  assert.equal(clampWidth(100), panelWidth.min);
  assert.equal(clampWidth(900), panelWidth.max);
  // Open or closed is kept per space; the first version's entry (which also kept a width per space) is carried over once and removed.
  assert.deepEqual(readPanelState(null, "work", true), { open: true }, "wide screens start open");
  assert.deepEqual(readPanelState(null, "work", false), { open: false });
  assert.deepEqual(readPanelState(null, "overview", true), { open: false }, "今天 starts closed");
  const store = memory(); store.setItem("evoloop:panel-v2:team", JSON.stringify({ open: false }));
  assert.deepEqual(readPanelState(store, "team", true), { open: false }, "remembered per space");
  store.setItem("evoloop:panel:work", JSON.stringify({ open: false, width: 420 }));
  assert.deepEqual(readPanelState(store, "work", true), { open: false }, "a column closed under the first version stays closed");
  assert.equal(store.getItem("evoloop:panel:work"), null, "the first version's entry is removed");
  assert.equal(store.getItem("evoloop:panel-v2:work"), JSON.stringify({ open: false }), "its open/closed is kept under the new entry, without its width");
  assert.equal(readPanelWidth(store, "work"), null, "the old per-space width is not carried to a page");
  store.setItem("evoloop:panel:team", JSON.stringify({ open: true, width: 320 }));
  assert.deepEqual(readPanelState(store, "team", true), { open: false }, "a choice already kept under the new entry wins over the old one");
  assert.equal(store.getItem("evoloop:panel:team"), null, "and the old entry is removed all the same");
  store.setItem("evoloop:panel:overview", "not json");
  assert.deepEqual(readPanelState(store, "overview", true), { open: false }, "an unreadable old entry changes nothing");
  assert.equal(store.getItem("evoloop:panel:overview"), null, "and is removed");
  assert.deepEqual([...store.map.keys()].filter(key => key.startsWith("evoloop:panel:")), [], "no first-version entry is left");
  // A dragged width is kept per page (audit 〇-2): 统筹安排 and an agent's page share 团队 but not a width.
  assert.equal(panelPageOf(`/p/${p}/arrangement`), "arrangement");
  assert.equal(panelPageOf(`/p/${p}/sessions`), "arrangement", "/sessions with no agent is 统筹安排");
  assert.equal(panelPageOf(`/p/${p}/sessions?session=owned:${id}`), "agent");
  assert.equal(panelPageOf(`/p/${p}/runtime?session=owned:${id}`), "agent");
  assert.equal(panelPageOf(`/p/${p}/tasks/${id}?tab=runtime`), "work", "a task and the task list are one page");
  assert.equal(panelPageOf(`/p/${p}/work?selected=${id}`), "work");
  assert.equal(readPanelWidth(store, "agent"), null, "not dragged: the page's own default applies");
  store.setItem("evoloop:panel-width:agent", "999");
  assert.equal(readPanelWidth(store, "agent"), panelWidth.max, "a dragged width is clamped");
  assert.equal(readPanelWidth(store, "arrangement"), null, "and does not move another page of the same space");
  store.setItem("evoloop:panel-width:work", "nonsense");
  assert.equal(readPanelWidth(store, "work"), null);
});

test("the project mark skips brackets and punctuation", () => {
  assert.equal(projectInitial("【合成示例】工作台"), "合");
  assert.equal(projectInitial("evoLoop"), "E");
  assert.equal(projectInitial("  "), "E");
});

test("optional entries are listed only with records or a configured backend, or while the reader is on that page", () => {
  const labels = (items: readonly { label: string }[]) => items.map(item => item.label);
  // An empty project: 知识空间 is not listed (its address still opens). 分工讨论 never takes an entry: it is a view of 复盘.
  assert.deepEqual(labels(listedEntries(workNavigation, new Set(), "work")), ["任务", "文档", "日程"]);
  assert.deepEqual(labels(listedEntries(teamNavigation, new Set(), "arrangement")), ["统筹安排", "职责", "复盘"]);
  assert.deepEqual(labels(listedEntries(teamNavigation, undefined, null)), ["统筹安排", "职责", "复盘"], "a read that has not finished lists nothing extra");
  // A configured knowledge backend joins 工作 after 文档; 分工讨论 records add nothing to 团队's entries.
  assert.deepEqual(labels(listedEntries(workNavigation, new Set(["knowledge"]), "work")), ["任务", "文档", "知识空间", "日程"]);
  assert.deepEqual(labels(listedEntries(teamNavigation, new Set(["discussions"]), "arrangement")), ["统筹安排", "职责", "复盘"]);
  assert.deepEqual(labels(listedEntries(teamNavigation, new Set(), "discussions")), ["统筹安排", "职责", "复盘"]);
  assert.equal(entryOf(parseRoute("/p/x/discussions")), "reviews", "分工讨论 highlights 复盘, which it is part of");
  // Every listed entry of 工作 and 团队 has its icon from the drawing's set.
  assert.deepEqual([...workNavigation, ...teamNavigation].map(item => item.icon), ["work", "document", "library", "calendar", "grid", "id-card", "history"]);
  assert.deepEqual(labels(listedEntries(workNavigation, new Set(), "knowledge")), ["任务", "文档", "知识空间", "日程"]);
});

test("the sidebar's two widths are the tokens' values (sidebarWidths and tokens.css say the same)", () => {
  const css = readFileSync(new URL("../../../packages/ui/src/tokens.css", import.meta.url), "utf8");
  const px = (name: string) => Number(new RegExp(`--${name}:\\s*(\\d+)px`).exec(css)?.[1]);
  assert.equal(sidebarWidths.shown, px("sidebar-width"), "with the names: --sidebar-width");
  assert.equal(sidebarWidths.hidden, px("sidebar-width-collapsed"), "icons alone: --sidebar-width-collapsed");
  assert.deepEqual(sidebarWidths, { shown: 248, hidden: 64 }, "as drawn on the canvas boards 外壳");
});

test("今天's entry says how many things wait: nothing for none, a question mark while the count cannot be read, 99+ past two digits", () => {
  assert.equal(waitingMeta(0), null);
  assert.deepEqual(waitingMeta(3), { kind: "wait", text: "3", label: "3 件等你处理" });
  assert.deepEqual(waitingMeta(140), { kind: "wait", text: "99+", label: "140 件等你处理" });
  assert.deepEqual(waitingMeta(null), { kind: "wait", text: "?", label: "等你处理的数目待核对" });
});

test("目标与里程碑's entry says how far the goal's due date is, from the goal's own words, and nothing when it states none", () => {
  assert.deepEqual(goalDaysLeft("到 2026-12-10，你只看工作台就能答出六个问题。", "2026-12-08"), { text: "还有 2 天", label: "目标 2026-12-10 到期（还有 2 天）", late: false });
  assert.equal(goalDaysLeft("到 2026-12-10，你只看工作台就能答出六个问题。", "2026-12-13")?.late, true);
  assert.match(goalDaysLeft("到 2026-12-10，你只看工作台就能答出六个问题。", "2026-12-13")!.text, /^已过 3 天$/);
  assert.equal(goalDaysLeft("让试用团队用上新版本。", "2026-12-08"), null);
  assert.equal(goalDaysLeft(undefined, "2026-12-08"), null);
});

test("a list entry of the sidebar leads back to its list as the reader left it; an object opened from it, another project and other entries do not move it", () => {
  const values = new Map<string, string>();
  const store = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
  const p = "11111111-1111-4111-8111-111111111111", id = "22222222-2222-4222-8222-222222222222";
  const keep = (path: string) => rememberEntry(store, "reader", p, parseRoute(path), path);
  assert.equal(entryHref(store, "reader", p, "work"), `/p/${p}/work`);
  const table = `/p/${p}/work?q=${encodeURIComponent("右栏")}&state=all`;
  keep(table); keep(`/p/${p}/tasks/${id}`); keep(`/p/${p}/documents?q=x`); keep(`/p/${p}/overview?brief=${id}`); keep(`/p/${p}/journey?stage=${id}`);
  assert.equal(entryHref(store, "reader", p, "work"), table, "the task list with its search and filter; the task opened from it is not kept");
  assert.equal(entryHref(store, "reader", p, "documents"), `/p/${p}/documents?q=x`);
  assert.equal(entryHref(store, "reader", p, "overview"), `/p/${p}/overview`, "今天 always opens as itself, not on an earlier report");
  assert.equal(entryHref(store, "reader", p, "journey"), `/p/${p}/journey`);
  assert.equal(entryHref(store, "other", p, "work"), `/p/${p}/work`, "another identity starts fresh");
  rememberEntry(store, "reader", p, parseRoute(`/p/${id}/work?state=all`), `/p/${id}/work?state=all`);
  assert.equal(entryHref(store, "reader", p, "work"), table, "another project's address is not kept here");
});
