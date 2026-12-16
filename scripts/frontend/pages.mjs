// The pages the screenshot script renders. Each scene opens one address of the fixture project and waits for content
// that only appears once its reads are answered. `widths` (default 1440 and 390) are shot as the page opens; `drawer`
// (true = 1024) opens the right column as a drawer first, with the button `drawerButton` (default 展开右栏). `before` runs before the page loads (e.g. a failing read),
// `prepare` after it is ready. Names are the file names under docs/assets/frontend-pages/ and stay fixed.
import { actorId, agentKey, agents, ago, id, projectId, roles } from "./fixture/common.mjs";
import { docs, formalAcceptanceTask, nowTasks, opinionTask, personalTask, stages, tasks, workIndex } from "./fixture/work.mjs";
import { evaluations, knowledge, schedules, timedFocus } from "./fixture/spaces.mjs";
import { teamTaskBlockageIndex } from "./fixture/team.mjs";

const p = path => `/p/${projectId}/${path}`;
const heading = (name, level) => page => page.getByRole("heading", { name, exact: true, ...(level ? { level } : {}) }).filter({ visible: true }).first().waitFor();
const text = value => page => page.getByText(value, { exact: false }).filter({ visible: true }).first().waitFor();
/** A text that is in the page but may be folded at this width (a row's description on a phone): the wait is for it to be there, not on screen. */
const present = value => page => page.getByText(value, { exact: false }).first().waitFor({ state: "attached" });
const both = (...waits) => async (page, shot) => { for (const wait of waits) await wait(page, shot); };
/** Every scrolled area back to its start. */
const toTop = page => page.evaluate(() => {
  for (const element of document.querySelectorAll("*")) if (element.scrollTop) element.scrollTop = 0;
  window.scrollTo(0, 0);
});
const agentReady = both(text("已核对：1024 下右栏默认收起"), async page => {
  // The agent page's composer (对话与确认 drawing): one send key, and the 排队 / 插话 switch before it while a round runs.
  await page.getByRole("button", { name: "发送（排队）", exact: true }).filter({ visible: true }).first().waitFor();
  // 插话 is shown at once and enabled once the round is checked to take it (as 插入当前这一轮 appeared before).
  await page.waitForFunction(() => [...document.querySelectorAll("[role=radio]")].some(radio => radio.textContent?.includes("插话") && !radio.disabled && radio.getClientRects().length > 0));
});
const taskReady = both(heading(tasks.t1.title, 1), heading("怎样算做成"));
/** The report renders inside an isolated frame; wait for its last section. */
const reportReady = page => page.frameLocator("iframe").first().getByText("下一步").waitFor();
const taskTabs = [["basis", "依据与影响"], ["delivery", "交付与使用"], ["runtime", "运行与关联"], ["history", "历史"], ["actions", "任务操作"]];

/** Pages without a right column: at 1024 the inner rail is folded and the page fills the panel, nothing is opened. */
const plainThree = [1440, 1024, 390];
/** A receipt kept in this browser session for a write whose answer never came back (app/recovery.ts). */
const unconfirmedReceipt = { actorId, projectId, taskId: tasks.t1.id, operationId: id(900), commandType: "task.assignment.set", createdAt: ago(12) };
/** The pointer stays where the login button was; move it off the page so no row is drawn hovered. */
const restPointer = page => page.mouse.move(0, 0);
/** The report has read the current work (the 今天要推进 tile no longer says 正在核对) and drawn its milestone rows. */
const milestonesReady = page => page.locator("[data-daily-milestone]").first().waitFor();
const dailyReportReady = both(milestonesReady, page => page.waitForFunction(() => { const tile = document.querySelector('[data-today-figure="advance"]'); return !!tile && !tile.textContent?.includes("正在核对"); }));

export const scenes = [
  ...["light", "dark"].map(theme => ({
    name: `task-opinion-${theme}`, theme, path: p(`tasks/${opinionTask.id}`), prepare: restPointer,
    ready: both(heading("你希望哪一项改为专人负责，为什么？", 2), text("轮到你给意见")),
  })),
  { name: "task-personal", path: p(`tasks/${personalTask.id}`), prepare: restPointer,
    ready: both(heading(personalTask.title, 1), text("等我提交证据"), text("提交回应")) },
  { name: "task-human-acceptance", path: p(`tasks/${formalAcceptanceTask.id}`), prepare: restPointer,
    ready: both(heading(formalAcceptanceTask.title, 1), heading("轮到你验收", 2)) },
  // Entry: login and the project list; the pages behind the account menu: 项目设置, 结果未知的操作, 仓库规范.
  { name: "login", path: "/", login: false, widths: plainThree, ready: heading("进入项目工作台") },
  { name: "projects", path: "/", widths: plainThree, ready: both(heading("你的项目"), text("对外说明整理")) },
  { name: "project-not-built", path: p("work"), widths: [1440, 390], prepare: restPointer,
    before: page => page.route(`**/api/projects/${projectId}`, route => route.fulfill({ status: 404, json: { message: "Project not found" } })),
    ready: text("项目尚未建立") },
  { name: "settings", path: p("settings"), widths: plainThree, prepare: restPointer,
    ready: both(heading("项目设置"), text("zhang-reviewer"), page => page.getByText("正在读取；下面先显示").waitFor({ state: "detached" })) },
  // The receipt names the task its operation was about; the page reads the task's name and links there.
  { name: "operations", path: p("operations"), widths: plainThree, prepare: restPointer,
    ready: both(heading("结果未知的操作", 1), text("提交结果待核对"), text(`原操作所在：任务 · ${tasks.t1.title}`)),
    before: page => page.addInitScript(receipt => sessionStorage.setItem("evoloop.unconfirmed-operations.v1", JSON.stringify([receipt])), unconfirmedReceipt) },
  // The capabilities judged for the project (one changes after a restart) and its two repositories (fixture/configuration.mjs).
  // 仓库规范 is a part of 项目设置 now; the old address redirects there.
  { name: "repository", path: p("settings"), widths: plainThree, prepare: restPointer,
    ready: both(heading("项目设置", 1), text("登记 Git 固定来源"), text("重启后会变为未配置"), text("design-notes")) },
  // The report at the normal Today entrance.
  { name: "overview", path: p("overview"), widths: [1440, 390, 1024], prepare: restPointer, ready: both(heading("今天"), dailyReportReady) },
  { name: "overview-decisions", path: p("overview"), widths: [1440, 390], ready: dailyReportReady,
    before: page => page.route(`**/api/projects/${projectId}/decisions-for-me`, route => route.fulfill({ json: {
      observedAt: ago(0), items: [
        { kind: "decision_request", id: id(950), title: "首轮检查", proposedBy: "leader", at: ago(90), taskId: tasks.t1.id,
          detail: `第一轮样本已经齐备，说明文档已固定。

[里程碑](${p(`journey?stage=${stages.s1.id}`)}) · [检查说明](${p(`documents/${docs.rule.id}?revision=${docs.rule.rev}`)})`,
          options: ["开始核对", "先补样本", "改到下一轮"], version: 1,
          readerBrief: { question: "首轮样本齐了，现在开始核对吗？", facts: ["对象：首轮 12 份样本", "影响：验收要用大约 2 小时", "能否撤回：开始后随时可以停", "检查说明已固定。", "建议：开始核对。"] } },
        { kind: "decision_request", id: id(951), title: "回看时间", proposedBy: "leader", at: ago(60), taskId: null,
          detail: "请选择下一次回看的时间。", options: ["明天上午", "明天下午"], version: 1,
          readerBrief: { question: "下一次回看安排在什么时候？", facts: ["建议：明天上午。"] } },
      ],
    } })),
    // 对话与确认 (2026-12-15): one card per request; J puts the focus ring on the first card.
    prepare: async page => {
      await page.locator("[data-decision-card]").first().waitFor();
      await page.locator("[data-today-block=decisions] h2").evaluate(node => node.scrollIntoView({ block: "start" }));
      if (page.viewportSize()?.width !== 390) await page.keyboard.press("j");
      await restPointer(page);
    },
  },
  // One brief read in the center of 今天 (the day before the clock), opened from the inner rail.
  { name: "overview-brief", path: p(`overview?brief=${docs.briefYesterday.id}`), widths: [1440, 390], prepare: restPointer,
    ready: both(heading(docs.briefYesterday.title, 1), text("右栏信息核对开始实现")) },
  // Scroll the section into view at both widths.
  { name: "overview-milestones", path: p("overview"), widths: [1440, 390], ready: dailyReportReady, prepare: async page => {
    await restPointer(page);
    await page.locator("[data-today-block=milestones] h2").evaluate(node => node.scrollIntoView({ block: "start" }));
  } },
  // 待你回看 (the owner's 12-15 decision): a milestone past its due day waits for the look-back and counts in 要你决定 as its own group.
  { name: "overview-reviews", path: p("overview"), widths: [1440, 390], ready: both(dailyReportReady, text("待你回看")),
    before: page => page.route(`**/api/projects/${projectId}/stages/milestones*`, async route => {
      const response = await route.fetch();
      const projection = await response.json();
      await route.fulfill({ response, json: { ...projection, stages: projection.stages.map(stage => stage.id === stages.s4.id
        ? { ...stage, dueOn: "2026-11-20", status: "overdue_awaiting_review", statusLabel: "已到期待回看" } : stage) } });
    }),
    prepare: async page => { await restPointer(page); await page.locator("[data-today-reviews]").evaluate(node => node.scrollIntoView({ block: "center" })); } },
  // A milestone's count opens the task list filtered to it.
  { name: "tasks-milestone", path: p(`work?milestone=${stages.s1.id}`), widths: [1440, 390], prepare: restPointer,
    ready: both(heading("任务", 1), text(tasks.t2.title)) },

  // Tasks: the list page, one task and its five other tabs, a new task.
  { name: "tasks", path: p("work"), widths: [1440, 390, 1024], ready: both(heading("任务", 1), text(tasks.t2.title)) },
  // 1024's own default is 右栏收起 (no page opens it there on its own); task is the one representative page that
  // also keeps a drawer-open 1024 shot (task-drawer below), so a reader can still see what that looks like without
  // every one of the other drawer pages needing a second shot of the same mechanism.
  { name: "task", path: p(`tasks/${tasks.t1.id}`), widths: [1440, 390, 1024], ready: taskReady },
  { name: "task-drawer", path: p(`tasks/${tasks.t1.id}`), widths: [], drawer: [1024], ready: taskReady },
  // 现在 line and relation bar (Task 0b60a377), task-now-bar-ci-browser.test.ts sample "a": rework, an agent for two
  // days, the last acceptance used-failed. Both themes: the app defaults to 深色, so 浅色 also asks for 跟随系统.
  ...["dark", "light"].map(theme => ({ name: `task-now-${theme}`, path: p(`tasks/${nowTasks.a.id}`), widths: [1440, 390],
    ...(theme === "light" ? { theme } : {}), ready: both(heading(nowTasks.a.title, 1), text("已等 2 天"), text("上次验收没通过")) })),
  // At 390 the task's facts open as a sheet from the bottom.
  { name: "task-facts", path: p(`tasks/${tasks.t1.id}`), widths: [], drawer: [390], ready: taskReady },
  // A basis document opened beside the task, as a tab of the right column. Opening it keeps whatever scroll the
  // panel's document picker was at (depends on when that list arrived, same D3 as the task tabs below): without
  // resetting it, the new tab's own heading can start part-way up, under the tab bar. The picture starts at the top.
  { name: "task-document", path: p(`tasks/${tasks.t1.id}`), widths: [1440], ready: taskReady, prepare: async page => {
    const panel = page.getByRole("complementary", { name: "右栏" });
    await panel.getByRole("button", { name: new RegExp(docs.map.title) }).first().click();
    await panel.getByRole("tab", { name: docs.map.title }).waitFor();
    await panel.getByText("本轮切片").first().waitFor();
    await toTop(page);
  } },
  // Opening a tab scrolls to it, by an amount that depends on when the content arrived; the picture starts at the top.
  ...taskTabs.map(([tab, label]) => ({
    name: `task-${tab}`, path: p(`tasks/${tasks.t1.id}?tab=${tab}`), widths: [1440], prepare: toTop,
    ready: both(heading(tasks.t1.title, 1), page => page.getByRole("tab", { name: new RegExp(`^${label}`), selected: true }).waitFor()),
  })),
  { name: "task-new", path: p("tasks/new"), ready: both(heading("新建任务"), text("要做什么")) },
  // 今天 › 等你处理的, the complete list: the fixture's context alerts and basis change, a delivery that waits for the reader's use, and an operation
  // whose result is unknown. Only this scene answers the work index with the reader as the delivery's consumer and keeps a receipt; it opens the
  // old 待我处理 address, which lands on the list.
  { name: "overview-waiting", path: p("inbox"), widths: [1440, 390], ready: async page => {
      // Both sentences are the delivery's and the operation's own 详情, folded behind their row's toggle by default
      // (WaitingList.tsx's own design: 详情 holds what is asked, open only once the reader asks) — nothing opens
      // them on its own, so this opens both once the rows themselves are on screen, before waiting for either
      // sentence to show (a plain `prepare` step runs too late: `ready` is awaited first).
      await both(heading("今天"), dailyReportReady)(page);
      for (const kind of ["delivery", "operation"]) await page.locator(`[data-waiting-row="${kind}"] [data-waiting-detail-toggle]`).first().click();
      await both(present("必须使用才能关闭"), present("结果确认前，这类提交已暂缓"))(page);
    },
    prepare: async page => { await page.locator("[data-today-block=waiting]").evaluate(node => node.scrollIntoView({ block: "start" })); await restPointer(page); },
    before: async page => { await page.addInitScript(receipt => sessionStorage.setItem("evoloop.unconfirmed-operations.v1", JSON.stringify([receipt])), unconfirmedReceipt);
      await page.route(/\/work-management\/index\?/, route => {
      const query = new URL(route.request().url()).searchParams;
      if (query.get("view") !== "tasks") return route.fallback();
      const index = workIndex(query.get("includeClosed") === "true");
      const mine = item => !item.delivery ? item : { ...item, delivery: { ...item.delivery, consumer: actorId },
        timing: { ...item.timing, rounds: item.timing.rounds.map(round => ({ ...round,
          intervals: round.intervals.map(interval => ({ ...interval, source: { kind: "delivery", id: item.delivery.deliveryId } })) })) } };
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...index, items: index.items.map(mine) }) });
    }); } },
  { name: "journey", path: p("journey"), widths: [1440, 390, 1024],
    ready: both(heading("目标与里程碑"), text("首个可用版本")),
    prepare: page => page.getByRole("link", { name: "记录里程碑回看", exact: true }).waitFor(),
    before: page => page.route(`**/api/projects/${projectId}/stages/milestones*`, async route => {
      const response = await route.fetch();
      const projection = await response.json();
      const milestones = projection.stages.map(stage => stage.id === stages.s4.id
        ? { ...stage, dueOn: "2026-11-20", status: "overdue_awaiting_review", statusLabel: "已到期待回看" }
        : stage);
      await route.fulfill({ response, json: { ...projection, stages: milestones } });
    }) },
  { name: "evaluations", path: p("evaluations"), ready: both(heading("评价与后果"), text("只给需求总图")) },
  { name: "evaluation", path: p(`evaluations/${evaluations.id}`), widths: [1440, 390, 1024], ready: heading("加入固定知识页后，右栏核对是否一次通过？", 1) },

  // Documents and knowledge.
  { name: "documents", path: p("documents"), ready: both(heading("每天读的"), text("团队今天开始验收")) },
  // Newest change first (docs/frontend/pages/documents.md), both themes: the app defaults to 深色, so 浅色 also asks
  // for 跟随系统 (document-list-ci-browser.test.ts).
  ...["dark", "light"].map(theme => ({ name: `documents-order-${theme}`, path: p("documents"), widths: [1440, 390],
    ...(theme === "light" ? { theme } : {}), ready: both(heading("每天读的"), text("团队今天开始验收")),
    prepare: async page => { await page.getByRole("button", { name: "按时间查看" }).click(); await text(docs.map.title)(page); } })),
  { name: "document", path: p(`documents/${docs.map.id}`), widths: [1440, 390, 1024], ready: both(heading(docs.map.title, 1), text("完成条件")) },
  // An HTML report fills the space below the header; the right column starts closed.
  { name: "document-html", path: p(`documents/${docs.html.id}`), ready: both(heading(docs.html.title, 1), reportReady) },
  // The original of the HTML report cannot be read: the page says so and keeps 修订与发布. The read retries twice
  // before HtmlReport.tsx gives up and shows that (~3s), so the old `ready` (heading + 修订与发布, both up well
  // before the read settles) caught the loading skeleton instead — wait for the words the failed state actually ends on.
  { name: "document-html-failed", path: p(`documents/${docs.html.id}`), widths: [1440], ready: both(heading(docs.html.title, 1), text("原件没有读回")),
    before: page => page.route(/\/original$/, route => route.fulfill({ status: 503, contentType: "application/json",
      body: JSON.stringify({ message: "原件存储暂时不可达" }) })) },
  { name: "knowledge", path: p(`knowledge?knowledgeId=${knowledge.firstPage}`), widths: [1440, 390, 1024], ready: heading("右栏只在要时打开", 1) },

  // 例行健康 is the first screen; a row opens the schedule's detail (`?schedule=`) with 返回例行健康.
  { name: "schedules", path: p("schedules"), widths: [1440, 390, 1024], ready: both(heading("日程"), text("例行健康"), text("每日验收巡检")) },
  { name: "schedules-detail", path: p(`schedules?schedule=${schedules.list()[0].id}`), widths: [1440, 390, 1024], ready: both(heading("日程"), text("返回例行健康")) },
  // 定时任务 beside the definitions; the link back from a timed Task lands on its item (`?timing=`).
  { name: "schedules-timed", path: p(`schedules?timing=${timedFocus}`), ready: both(heading("日程"), text("定时任务"), text("已停止，不再复制后续时点")) },

  // 团队 (the team page of 2026-12-11): what is wrong first, then duties and their people, this week's changes and the spend.
  // 统筹安排, the agent directory and 项目用量 are no longer pages of their own (/arrangement and /sessions open 团队).
  { name: "team", path: p("team"), widths: [1440, 390, 1024], ready: both(heading("团队"), text("职责和人"), text("花了多少")) },
  // 花了多少 (spend drawing of 2026-12-15): the seven days stacked by duty, today's parts, the daily cap and the duty × day table.
  { name: "team-spend", path: p("team"), widths: [1440, 390], ready: both(heading("团队"), text("每项职责每天用了多少")),
    prepare: async page => { await page.locator("#team-spend-block").evaluate(node => node.scrollIntoView({ block: "start" })); await restPointer(page); } },
  { name: "team-task-blockage", path: p("team"), ready: both(heading("团队"), text("等待前置任务")),
    before: page => page.route(`**/api/projects/${projectId}/work-management/index?view=tasks&*`,
      route => route.fulfill({ json: teamTaskBlockageIndex() })),
    prepare: page => page.locator("[data-team-person]").filter({ hasText: "等待前置任务" }).evaluate(row => row.scrollIntoView({ block: "center" })) },
  { name: "team-personal", path: p("team"), env: { FIXTURE_TEAM_HANDOFF: "1" },
    ready: both(heading("团队"), heading("交给我的"), text("待交证据"), text("花了多少")),
    prepare: async page => {
      if (page.viewportSize()?.width === 390) await page.locator("[data-team-my-handoffs]").evaluate(node => node.scrollIntoView({ block: "center" }));
    } },
  // 群助手 (canvas boards TeamGroups, GroupRoster, GroupAgent): the groups fixture is off by default (fixture/groups.mjs), so these three are shot
  // with FIXTURE_GROUPS=1, one at a time after the others (screenshots.mjs `env`). 客户群 04 waits on its owner; its page shows the three choices.
  { name: "team-groups", path: p("team"), widths: [1440, 390], env: { FIXTURE_GROUPS: "1" }, ready: both(heading("团队"), text("按服务对象")) },
  { name: "team-groups-duty", path: p("team"), widths: [1440, 390], env: { FIXTURE_GROUPS: "1" }, ready: both(heading("团队"), text("按服务对象")),
    prepare: page => page.locator("[data-team-groups]").evaluate(node => node.closest("section, li, [data-duty]")?.scrollIntoView({ block: "start" }) ?? node.scrollIntoView({ block: "start" })) },
  { name: "groups", path: p("groups"), widths: [1440, 390, 1024], env: { FIXTURE_GROUPS: "1" }, ready: both(heading("群名册"), text("全部的群"), text("接群")) },
  { name: "agent-group", path: p(`sessions?session=${encodeURIComponent(`owned:${id(1202)}`)}`), widths: [1440, 390], env: { FIXTURE_GROUPS: "1" }, ready: text("我来回：接管这个群") },
  // The other representative drawer-open 1024 shot (see task-drawer above); 已核对：1024 下右栏默认收起 is the fixture's
  // own confirmation that the default (no drawer) is what a fresh open shows, true for both shots below.
  { name: "agent", path: p(`sessions?session=${encodeURIComponent(agentKey("dev"))}`), widths: [1440, 390, 1024], ready: agentReady },
  // 对话与确认 (ChatAsk, ChatDone): this agent's open request pinned above the composer, 等你 at the top of the right column, and a reply
  // with a small page (预览 / 源码) and a file card. The member 功能开发会话 is shown as this agent (its display binding).
  { name: "agent-ask", path: p(`sessions?session=${encodeURIComponent(agentKey("dev"))}`), widths: [1440, 390], env: { FIXTURE_CHAT_ASK: "1" },
    ready: both(agentReady, page => page.locator("[data-pinned-decision] [data-decision-card]").filter({ visible: true }).first().waitFor()),
    before: async page => {
      await page.route(`**/api/projects/${projectId}/members`, async route => {
        const body = await (await route.fetch()).json();
        route.fulfill({ json: { ...body, items: body.items.map(item => item.actorId === "dev-impl" ? { ...item, displayBinding: { kind: "session", id: agents.dev.sessionId } } : item) } });
      });
      await page.route(`**/api/projects/${projectId}/decisions-for-me`, route => route.fulfill({ json: { observedAt: ago(0), items: [
        { kind: "decision_request", id: id(960), title: "列设置默认", proposedBy: "dev-impl", at: ago(6), taskId: tasks.t2.id,
          detail: "表格视图的列设置已经做好，要定默认显示哪几列。", options: ["按我的方案", "全部显示", "先不定"], version: 1,
          readerBrief: { question: "表格默认只显示标题、状态、负责三列，可以吗？", facts: ["影响：所有人打开任务表格时看到的列", "能否撤回：之后在设置里随时能改", "建议：按我的方案。"] } },
      ] } }));
    },
    prepare: async page => {
      await page.locator("[data-html-page]").first().waitFor();
      // A phone: the request panel right above the composer, as the phone drawing shows it.
      if (page.viewportSize()?.width === 390) await page.locator(".session-composer-host").filter({ visible: true }).first().evaluate(node => node.scrollIntoView({ block: "end" }));
      await restPointer(page);
    } },
  // The reading column (canvas row 6, ChatReader): the reply's page opened beside the conversation; the info rail and the sidebar fold to their
  // strips while it reads. At 390 the column covers the screen with ‹ 对话.
  { name: "agent-reader", path: p(`sessions?session=${encodeURIComponent(agentKey("dev"))}`), widths: [1440, 390], env: { FIXTURE_CHAT_ASK: "1" },
    ready: agentReady,
    prepare: async page => {
      if (page.viewportSize()?.width === 390) await page.getByRole("tab", { name: "对话" }).click();
      const opener = page.locator("[data-html-page] [data-page-open]").filter({ visible: true }).first();
      await opener.waitFor();
      await opener.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await opener.click();
      await page.locator("[data-reader-page]").waitFor();
      await page.waitForTimeout(400);
      await restPointer(page);
    } },
  { name: "agent-drawer", path: p(`sessions?session=${encodeURIComponent(agentKey("dev"))}`), widths: [], drawer: [1024], ready: agentReady },
  // An idle agent with two Tasks in its Session line: 接下来 in order, the second paused. At 390 the column rises from the bottom.
  { name: "agent-queued", path: p(`sessions?session=${encodeURIComponent(agentKey("docs"))}`), widths: [1440], drawer: [390], ready: text("从这里开始沟通") },

  // A duty's page (reached from 团队), 分工讨论, and 复盘 as a filter of 文档; 运行与接入 and 协作回执 open from the account menu.
  // 独立验收 is the duty whose trial is past its review date: the right column shows the trial as a span of time with the overdue part striped.
  { name: "team-roles", path: p(`roles?role=${roles.verify.id}`), widths: [1440, 390, 1024], ready: both(heading("独立验收", 1), text("这份职责书怎么定下来的")) },
  { name: "team-runtime", path: p("runtime"), widths: [1440, 390, 1024], ready: both(heading("运行与接入"), text("受管智能体")) },
  { name: "team-discussions", path: p("discussions"), widths: [1440, 390, 1024], ready: heading("分工讨论") },
  { name: "team-reviews", path: p("documents?kind=organization_review"), ready: text(docs.review.title) },
  { name: "team-collaboration", path: p("collaboration"), ready: heading("协作回执") },

  // The first route's recent deliveries are read on request; open them so the picture shows how they were handled.
  { name: "connectors", path: p("connectors"), ready: both(heading("微信连接"), text("工作台改版群")), prepare: async page => {
    await page.getByRole("button", { name: "读取最近的投递" }).first().click();
    await page.getByText(/投递 21/).first().waitFor();
  } },

  { name: "journey-goal-rail", path: p("journey"), widths: [1440, 390], ready: both(heading("目标与里程碑"), text("首个可用版本")),
    prepare: async page => {
      if (page.viewportSize()?.width === 390) await page.getByRole("button", { name: "打开项目导航" }).click();
      await page.getByRole("navigation", { name: "目标与里程碑", exact: true }).getByText("首个可用版本", { exact: true }).waitFor();
    } },

  // The component samples (no project, no reads).
  { name: "ui-samples", path: "/ui", login: false, ready: heading("按钮与输入") },
];
