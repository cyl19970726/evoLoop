// Tasks, documents, goals and stages of the screenshot fixture.
import { refMarkdown, refPlain } from "./refs.mjs";
import { actorId, agents, ago, hash, id, later, projectId, roles } from "./common.mjs";

// ---------- documents ----------
const markdownBody = [
  "# 工作台改版：本轮需求总图", "",
  "这一轮把任务、文档和团队三个空间换到新的布局：双左栏导航、中间内容、右栏信息。", "",
  "## 本轮切片", "",
  "1. 任务列表与任务页：列表进内层栏，表格视图给统筹对账。",
  "2. 文档阅读：原件按固定版本读出，右栏放版本、来源和引用它的任务。",
  "3. 团队：职责、运行与接入、分工讨论分开成页。", "",
  "## 完成条件", "",
  "| 条件 | 怎样核对 |", "| --- | --- |",
  "| 三个宽度都能读 | 1440、1024、390 截图，窄屏没有横向滚动 |",
  "| 读取失败不下结论 | 断开接口后写“无法判断”，不写“没有” |",
  "| 旧功能都在 | 按功能对照表逐项核对 |", "",
  "## 不做什么", "",
  "- 不改服务端接口。",
  "- 不在这一轮做实时事件流。", "",
  "## 风险", "",
  "旧样式没有分层，会压过新组件；每迁移一页就删掉那一页的旧样式。",
].join("\n");

export const docs = {
  map: { id: id(100), rev: id(101), title: "本轮需求总图", kind: "spec", status: "published", body: markdownBody },
  rule: { id: id(102), rev: id(104), oldRev: id(103), title: "对账规则", kind: "spec", status: "published",
    body: "# 对账规则\n\n## 第 2 版\n\n已分派、已接受、正在运行分开写；交付通过不等于已验收。\n\n- 读取失败写“无法判断”。\n- 只说记录能证明的事。",
    oldBody: "# 对账规则\n\n## 第 1 版\n\n已分派与已接受分开写。" },
  taskBody: { id: id(105), rev: id(106), title: "右栏信息核对：任务正文", kind: "task", status: "published",
    body: "# 右栏信息核对\n\n右栏要和中间说同一件事：选中哪一项，右栏就换成这一项的状态、承接和关联文档。" },
  report: { id: id(107), rev: id(108), title: "试用反馈汇总", kind: "report", status: "published",
    body: "# 试用反馈汇总\n\n五位试用者用了三天。\n\n## 主要发现\n\n- 表格视图适合统筹对账。\n- 窄屏下右栏要从底部升起。\n- 文档页需要返回来源。" },
  review: { id: id(109), rev: id(110), title: "十一月第一周组织复盘", kind: "organization_review", status: "published",
    body: "# 十一月第一周组织复盘\n\n本周三个职责都按时交付，验收排队偏长。" },
  issue: { id: id(111), rev: id(112), title: "窄屏下内层栏遮住正文", kind: "issue", status: "draft",
    body: "# 窄屏下内层栏遮住正文\n\n390 宽度下打开内层栏后，关闭按钮不明显。" },
  discussion: { id: id(113), rev: id(114), title: "验收排队怎样分担", kind: "discussion", status: "draft",
    body: "# 验收排队怎样分担\n\n两种做法：增加一位常驻验收，或让设计走查分担界面验收。" },
  // The briefs carry their day in the title, as the organisation writes them; the newest is the day of the fixture's clock (common.mjs NOW).
  brief: { id: id(117), rev: id(118), title: "每日简报 2026-11-10", kind: "brief", status: "published",
    body: ["# 每日简报 2026-11-10", "", "## 一、只有你能做的事",
      "- **待你验收：右栏信息核对。** 功能开发昨晚交付，按任务的验收范围走一遍即可。",
      "- 团队试用的时间要不要顺延到 12-09 之后（已挂 2 天）", "- 模型服务额度：这周用量比上周高三成，要不要调高每日上限", "",
      "## 二、昨天：交付与决定", "- 两项任务通过验收：任务列表与筛选、智能体返回入口", "- 一项被阻塞：导航图标对齐，等设计走查的结论",
      "- 定了 1 件：验收排队由设计走查分担界面验收", "",
      "## 三、队伍与用量", "- 排着 3 个待办、4 个进行中", "- 昨天用量 12.40 美元，功能开发占七成", "",
      "## 四、里程碑", "- “首个可用版本”还有 22 天，名下 5 项未关闭"].join("\n") },
  briefYesterday: { id: id(131), rev: id(132), title: "每日简报 2026-11-09", kind: "brief", status: "published",
    body: "# 每日简报 2026-11-09\n\n## 一、只有你能做的事\n- 没有新的事项\n\n## 二、昨天：交付与决定\n- 右栏信息核对开始实现\n- 试用反馈汇总写完" },
  briefEarlier: { id: id(133), rev: id(134), title: "每日简报 2026-11-07", kind: "brief", status: "published",
    body: "# 每日简报 2026-11-07\n\n本周三个职责都按时交付，验收排队偏长。" },
  dailyReview: { id: id(135), rev: id(136), title: "每日复盘", kind: "organization_review", status: "draft",
    body: "# 每日复盘\n\n两项任务已完成。团队今天开始验收。详细记录在下方。" },
  dailyPlan: { id: id(137), rev: id(138), oldRev: id(139), publishedRev: id(139), oldBody: "# 每日排程对账\n\n上次排程安排了两项验收。", title: "Leader 编制评估（接入后）", kind: "organization_review", status: "published",
    body: "# 每日排程对账\n\n今天有三项任务待接手。先复核新版任务页。下午再看排队情况。" },
  html: { id: id(115), rev: id(116), title: "首轮试用报告", kind: "report", status: "published", html: [
    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>首轮试用报告</title><style>",
    "body{font-family:system-ui,sans-serif;margin:0;padding:32px 40px;color:#1f2a2e;line-height:1.7}h1{font-size:26px;margin:0 0 8px}",
    "h2{font-size:19px;margin:28px 0 8px}.meta{color:#5d6b70;font-size:13px}table{border-collapse:collapse;margin:12px 0}",
    "td,th{border:1px solid #d5dcdf;padding:6px 12px;text-align:left}th{background:#eef2f3}.bar{height:10px;background:#5b7fd6;border-radius:4px}",
    "</style></head><body><h1>首轮试用报告</h1><p class=\"meta\">五位试用者 · 三天 · 合成示例</p>",
    "<h2>每天打开工作台的人数</h2><table><tr><th>日期</th><th>人数</th><th></th></tr>",
    "<tr><td>第 1 天</td><td>3</td><td><div class=\"bar\" style=\"width:120px\"></div></td></tr>",
    "<tr><td>第 2 天</td><td>4</td><td><div class=\"bar\" style=\"width:160px\"></div></td></tr>",
    "<tr><td>第 3 天</td><td>5</td><td><div class=\"bar\" style=\"width:200px\"></div></td></tr></table>",
    "<h2>主要发现</h2><ul><li>表格视图适合统筹对账，列设置用得最多。</li><li>窄屏下右栏要从底部升起，不能遮住正文。</li>",
    "<li>文档页需要“返回来源”，从任务进入后能回到原处。</li></ul>",
    "<h2>下一步</h2><p>按发现调整右栏与返回入口，第二轮试用加入周末数据。</p></body></html>",
  ].join("") },
};
const docList = Object.values(docs);

export function documentRecord(d) {
  return { projectId, id: d.id, title: d.title, version: d.oldRev ? 2 : 1, currentRevisionId: d.rev,
    adoptedRevisionId: d.status === "published" ? d.publishedRev ?? d.rev : null, kind: d.kind, status: d.status,
    primaryTaskId: d === docs.taskBody ? tasks.t1.id : null, createdAt: ago(60 * 24 * 4), updatedAt: ago(90 + docList.indexOf(d) * 60), origin: null };
}
export function revisionRecord(d, revisionId = d.rev) {
  const old = revisionId === d.oldRev;
  // An HTML report is kept only as its original (no inline body); the page reads it from /original.
  const html = d.html ? { body: null, format: "html", mediaType: "text/html", originalName: "report.html", payloadRef: revisionId, entrypoint: "report.html" }
    
    : { body: old ? d.oldBody : d.body + (d === docs.map && refMarkdown() ? `\n\n${refMarkdown()}\n` : ""), format: "markdown", mediaType: "text/markdown", originalName: `${d.title}.md`, payloadRef: null, entrypoint: null };
  const currentAt = [docs.dailyPlan, docs.dailyReview].includes(d) ? documentRecord(d).updatedAt : ago(90);
  return { projectId, documentId: d.id, id: revisionId, ...html, assetsManifest: [], contentHash: hash(old ? "b" : "a"),
    author: actorId, createdAt: old ? ago(60 * 24 * 3) : currentAt, previousRevisionId: !old && d.oldRev ? d.oldRev : null,
    reason: old ? "建立对账规则" : "补充交付与验收的区分", revisionNumber: old || !d.oldRev ? 1 : 2 };
}
/**
 * GET /documents as the service answers it: newest current revision first; the type (交付报告 is a relation, here the two reports
 * a Delivery names), the lifecycle and a title search are applied before the page is cut.
 */
const delivered = new Set([docs.report, docs.html]);
export const documentList = ({ kind = null, status = null, search = "" } = {}) => docList
  .filter(d => !kind || (kind === "delivery_report" ? delivered.has(d) : kind === "other_report" ? d.kind === "report" && !delivered.has(d) : d.kind === kind))
  .filter(d => !status || (status === "active" ? d.status !== "archived" : d.status === status))
  .filter(d => !search || d.title.toLowerCase().includes(search.toLowerCase()))
  .map(documentRecord).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
/** The revision list of a document (GET /documents/:id/revisions): newest first, metadata only, with the head and count. */
export function revisionPage(d) {
  const head = documentRecord(d);
  const items = [d.rev, ...d.oldRev ? [d.oldRev] : []].map(revisionId => {
    const { body: _body, ...metadata } = revisionRecord(d, revisionId);
    const current = revisionId === head.currentRevisionId, published = revisionId === head.adoptedRevisionId;
    return { ...metadata, current, published, state: current ? "current" : published ? "published" : "historical" };
  });
  const { id, title, kind, version, currentRevisionId, adoptedRevisionId, status } = head;
  return { items, nextCursor: null, document: { id, title, kind, version, currentRevisionId, adoptedRevisionId, status }, revisionCount: items.length };
}
/** The tasks that reference a document (文档页右栏 “引用它的任务”). */
export const documentReferences = d => references(d).map(ref => {
  const t = findTask(ref.taskId);
  return { projectId, id: t.id, title: t.title, state: t.state, owner: roles[t.owner].id, kind: t.kind, version: 2,
    currentRevisionId: revisionId(t), relations: ref.relations };
});
const references = d => d === docs.map ? [{ taskId: tasks.t1.id, title: tasks.t1.title, state: "in_progress", relations: ["basis"] },
    { taskId: tasks.t2.id, title: tasks.t2.title, state: "in_progress", relations: ["link"] }]
    : d === docs.rule ? [{ taskId: tasks.t1.id, title: tasks.t1.title, state: "in_progress", relations: ["basis"] }]
      : d === docs.taskBody ? [{ taskId: tasks.t1.id, title: tasks.t1.title, state: "in_progress", relations: ["content"] }]
        : d === docs.report ? [{ taskId: tasks.t1.id, title: tasks.t1.title, state: "in_progress", relations: ["link"] }] : [];
/** The documents view of the work index: use and referencing tasks of each document. */
export const documentWorkIndex = () => {
  const items = docList.map((d, n) => ({ kind: "document", documentId: d.id, version: d.oldRev ? 2 : 1, title: d.title, documentKind: d.kind,
    status: d.status, currentRevisionId: d.rev, adoptedRevisionId: documentRecord(d).adoptedRevisionId,
    nextAction: d.status === "draft" ? "补充后发布" : "", dates: { createdAt: ago(60 * 24 * 4), currentRevisionAt: ago(90 + n * 60),
      adoptedAt: d.status === "published" ? ago(90 + n * 60) : null, changedAt: ago(90 + n * 60), observedAt: ago(1) },
    author: revisionRecord(d).author,
    references: (d === docs.html ? [{ taskId: tasks.t1.id, title: tasks.t1.title, state: tasks.t1.state,
      relations: ["observation"], reportRevisionId: d.rev }] : references(d))
      .map(ref => ({ ...ref, stage: { id: stages.s1.id, title: stages.s1.shortName || stages.s1.deliverable } })),
    actionKey: `document:${d.id}` }));
  return { items, nextCursor: null, total: items.length, counts: {}, changeSequence: 48, observedAt: ago(1), partial: false };
};
export const findDocument = documentId => docList.find(d => d.id === documentId) ?? null;

// ---------- tasks ----------
const task = (n, title, state, owner, extra = {}) => ({ id: id(200 + n), n, title, state, owner, kind: "implementation", ...extra });
export const tasks = {
  t1: task(1, "右栏信息核对", "in_progress", "dev", { phase: "awaiting_acceptance", agent: "dev", ack: "accepted", priority: 1, due: 1,
    run: "completed", delivery: true, impact: true, stage: "s1" }),
  t2: task(2, "任务列表与筛选", "in_progress", "dev", { phase: "running", agent: "dev", ack: "accepted", priority: 2, due: 3, run: "running", stage: "s1" }),
  t3: task(3, "智能体返回入口", "in_progress", "dev", { phase: "rework", agent: "dev", ack: "accepted", priority: 1, due: -1, stage: "s1" }),
  t4: task(4, "日程提醒接入", "in_progress", "dev", { phase: "blocked", priority: 2, dependsOn: 2, stage: "s1" }),
  t5: task(5, "页面截图由脚本生成", "todo", "docs", { phase: "unassigned", priority: 3, kind: "validation" }),
  t6: task(6, "验收新版外壳", "in_progress", "verify", { phase: "awaiting_delivery", agent: "verify", ack: "assigned", stage: "s1" }),
  t7: task(7, "汇总试用反馈", "done", "design", { phase: "closed", agent: "design", ack: "accepted", kind: "research", stage: "s2" }),
  t8: task(8, "整理旧文档", "todo", "docs", { phase: "ready", agent: "docs", ack: "accepted", priority: 3, noStage: true }),
};
const taskList = Object.values(tasks);
// Seven samples of the task page's "现在" line and relation bar. They are reachable by address only (not in the lists),
// so the lists the other pages count stay as they are. a rework, 2 days on an agent, last acceptance failed;
// b awaiting acceptance by the declared consumer for 3 hours; c acceptance used, waiting to be closed; d nothing registered;
// e made by a schedule; f a daily-repeat series member whose previous task is a; g closed.
export const nowTasks = {
  a: task(11, "返工：选中行字重", "in_progress", "dev", { phase: "rework", agent: "dev", ack: "accepted", run: "completed", delivery: true, obs: "failed", stage: "s1", basis: true, elapsedMin: 2 * 24 * 60 }),
  b: task(12, "待验收：右栏抽屉", "in_progress", "dev", { phase: "awaiting_acceptance", agent: "dev", ack: "accepted", delivery: true, priorDelivery: true, stage: "s1", basis: true, elapsedMin: 180 }),
  c: task(13, "已使用：三宽度回归", "in_progress", "dev", { phase: "awaiting_close", agent: "dev", ack: "accepted", delivery: true, obs: "used", stage: "s1", basis: true, elapsedMin: 40,
    acceptance: "1. **右栏**随选中项切换，见 `data-task-facts`。\n2. 三个宽度都不出现横向滚动，详见 [设计语言](https://example.test/design)。\n3. <script>window.__ran = true</script> 只作为文字显示。" }),
  d: task(14, "什么都没登记的任务", "todo", "docs", { phase: "unassigned", elapsedMin: 20 }),
  e: task(15, "每日验收巡检（今日）", "in_progress", "verify", { phase: "running", agent: "verify", ack: "accepted", run: "running", noStage: true, scheduleOrigin: true, elapsedMin: 25 }),
  f: task(16, "每日整理草稿（第二天）", "todo", "docs", { phase: "ready", agent: "docs", ack: "accepted", noStage: true, dailyOf: "a", elapsedMin: 50 }),
  g: task(17, "已收尾的试用汇总", "done", "design", { phase: "closed", agent: "design", ack: "accepted", delivery: true, obs: "used", stage: "s2" }),
};
export const opinionTask = task(18, "讨论分工调整", "in_progress", "dev", {
  phase: "awaiting_acceptance", delivery: true, opinion: true,
  content: [
    "## 请你给意见", "",
    "决定：流程改进由现有开发负责、文档随每次代码一同修改、架构评审先按需安排。", "",
    "问题：你希望哪一项改为专人负责，为什么？", "",
    "## 背景", "", "讨论职责是否需要调整。",
  ].join("\n"),
});
export const formalAcceptanceTask = task(19, "验收两个月的汇总报告", "in_progress", "dev", {
  phase: "awaiting_acceptance", delivery: true, formalAcceptance: true,
  content: "## 核对报告\n\n打开固定报告，核对十月和十一月的总数，再登记验收。",
  acceptance: "核对十月和十一月各自的总数及合计，登记使用观察。",
});
export const personalTask = task(20, "核对代理端的申请进度", "todo", "verify", {
  phase: "ready", personal: true, stage: "s1", elapsedMin: 25, due: 1,
  content: "代理看不到已提交申请的进展。请用测试身份走一次原路径，记录哪里看不到下一步。",
  acceptance: "1. 说明代理能否找到当前状态和下一步。\n2. 附上脱敏的复现步骤和测试版本。",
});
const personalRecord = t => ({ projectId, taskId: t.id, taskRevisionId: revisionId(t), version: 2, teamVersion: 1,
  recipientActorId: actorId, assignedBy: "leader", actorId, at: ago(25), note: "已拿到测试样本，正在核对代理端。", state: "accepted" });
export const findTask = taskId => taskList.find(t => t.id === taskId) ?? Object.values(nowTasks).find(t => t.id === taskId)
  ?? (taskId === personalTask.id ? personalTask : taskId === opinionTask.id ? opinionTask : taskId === formalAcceptanceTask.id ? formalAcceptanceTask : null);
/** The schedule occurrence that made a task (null when none), as GET …/tasks/{id}/origin answers. */
export const originOf = t => t.scheduleOrigin ? { scheduleId: id(1400), scheduleName: "每日验收巡检", scheduleRevisionId: id(1400),
  plannedAtUtc: ago(60 * 2), observedAtUtc: ago(60 * 2) } : null;
/** The timing of a task: only the daily-repeat sample has one. */
export const timingRecordOf = t => t.dailyOf ? { projectId, taskId: t.id, seriesId: id(950), rootTaskId: nowTasks[t.dailyOf].id, version: 2,
  seriesState: "active", previousTaskId: nowTasks[t.dailyOf].id, nextTaskId: null, nextAtUtc: later(1), waitingReason: null,
  executeAtUtc: ago(50), timezone: "Asia/Shanghai", repeat: "daily", futureTemplate: { title: t.title, content: "整理草稿", acceptance: "草稿已整理" },
  occurrences: [{ taskId: nowTasks[t.dailyOf].id, executeAtUtc: ago(60 * 24), state: "in_progress" }, { taskId: t.id, executeAtUtc: ago(50), state: "todo" }] } : null;
const revisionId = t => id(300 + t.n);
const runId = t => id(400 + t.n);
const deliveryId = t => id(500 + t.n);
const priorDeliveryId = t => id(540 + t.n);

export function taskRecord(t) {
  return { projectId, id: t.id, version: 2, currentRevisionId: revisionId(t), title: t.title,
    content: t.content ?? (t === tasks.t1 ? docs.taskBody.body + (refMarkdown() ? `\n\n## 编号\n\n${refMarkdown()}\n` : "") : `# ${t.title}\n\n${t.title}的正文：说明要做什么、为什么做。`),
    contentDocumentId: t === tasks.t1 ? docs.taskBody.id : id(600 + t.n), contentRevisionId: t === tasks.t1 ? docs.taskBody.rev : id(650 + t.n),
    kind: t.kind, acceptance: (t === tasks.t1 && refMarkdown()) || t.acceptance || "1. 选中哪一项，右栏就换成这一项。\n2. 1024 以下右栏是抽屉，不会自己弹出。\n3. 读取失败写“无法判断”。",
    owner: roles[t.owner].id, state: t.state };
}

export const stages = {
  // `shortName` and `dueOn` are the milestone's registered short name and due date: the stage projection and the work index both give these, so a
  // task's chip, the table on 今天 and the task page's milestone card name the same milestone the same way.
  s1: { id: id(700), goal: "g1", deliverable: "新版任务与文档页", state: "active", version: 2, shortName: "首个可用版本", dueOn: "2026-12-02" },
  s2: { id: id(701), goal: "g1", deliverable: "试用反馈", state: "reviewed", version: 3 },
  s3: { id: id(702), goal: "g2", deliverable: "对外说明初稿", state: "proposed", version: 1, shortName: "团队试用", dueOn: "2026-12-09" },
  // Accepted, and no Task works towards it: the 里程碑 table says 没人在推 (step 4).
  s4: { id: id(703), goal: "g1", deliverable: "分工按负载收紧", state: "active", version: 1, shortName: "分工按负载收紧", dueOn: "2026-12-07" },
};
export const goals = {
  g1: { id: id(710), outcome: "让试用团队每天用上新版工作台" },
  g2: { id: id(711), outcome: "整理第二季度的对外说明" },
};

export function projection(t) {
  const agent = t.agent ? agents[t.agent] : null;
  const stage = t.stage ? stages[t.stage] : null;
  const nextAction = { awaiting_acceptance: "由声明验收责任者核对当前交付与实际使用", running: "等待当前运行的真实终态",
    rework: "按验收意见返工后重新交付", blocked: "等待前置任务通过验收", unassigned: "负责人选择真实职责并按当前版本正式分派",
    awaiting_delivery: "核对运行终态与本人提交", closed: "", ready: "可以开始" }[t.phase] ?? "";
  const responsible = t.formalAcceptance ? { kind: "consumer", id: actorId, label: "指定使用者" } : t.phase === "awaiting_acceptance" ? { kind: "consumer", id: agents.verify.sessionId, label: "独立验收" }
    : t.phase === "unassigned" ? { kind: "leader", id: null, label: "统筹" } : { kind: "role", id: roles[t.owner].id, label: roles[t.owner].title };
  return {
    kind: "task", taskId: t.id, version: 2, currentRevisionId: revisionId(t), workChangeSequence: 40 + t.n, title: t.title,
    taskKind: t.kind, taskState: t.state, phase: t.phase, nextAction, responsible,
    ...(t.personal ? { personalHandoff: personalRecord(t), responsible: { kind: "user", id: actorId, label: "指定成员" }, nextAction: "等待指定成员提交证据" } : {}),
    ...(t.formalAcceptance ? { reader: { kind: "acceptance", consumer: actorId } } : {}),
    assignment: agent ? { state: t.ack, targetKind: "owned", targetId: agent.sessionId, recipientActorId: `agent-${t.agent}` } : null,
    latestRun: t.run ? { runId: runId(t), state: t.run } : null,
    delivery: t.delivery ? { deliveryId: deliveryId(t), taskRevisionId: revisionId(t), technicalResult: "passed", consumer: t.formalAcceptance ? actorId : "独立验收",
      useRequired: true, observationResult: null, observationActorId: null, observationKind: null } : null,
    pendingImpactCount: t.impact ? 1 : 0, queueHold: null,
    goal: stage ? { goalId: goals[stage.goal].id, outcome: goals[stage.goal].outcome } : null,
    stage: stage ? { stageId: stage.id, deliverable: stage.deliverable, shortName: stage.shortName ?? stage.deliverable.split("\n")[0].slice(0, 12), dueOn: stage.dueOn ?? null } : null,
    stageOwnership: stage ? { state: "stage", reason: null } : t.noStage ? { state: "none", reason: "不属于阶段（日程例行）" } : { state: "unassigned", reason: null },
    plan: t.priority || t.due !== undefined ? { plannedStartAt: null, dueAt: t.due !== undefined ? later(t.due) : null, priority: t.priority ?? null } : null,
    dependencies: t.dependsOn ? [{ taskId: tasks[`t${t.dependsOn}`].id, title: tasks[`t${t.dependsOn}`].title, state: "in_progress",
      currentRevisionId: revisionId(tasks[`t${t.dependsOn}`]), acceptanceSatisfied: false }] : [],
    dependencyVersion: t.dependsOn ? 1 : 0, review: null,
    dates: { createdAt: ago(60 * 24 * (9 - t.n)), businessChangedAt: ago(15 * t.n), startedAt: t.state === "todo" ? null : ago(60 * 24 * 2),
      completedAt: t.state === "done" ? ago(60 * 20) : null, observedAt: ago(1) },
    latestProgress: { sequence: 40 + t.n, entityKind: "task", entityId: t.id, eventName: "task.revised", changedAt: ago(15 * t.n) },
    timing: timingOf(t), actionKey: `task:${t.id}:v2:${t.phase}`,
  };
}
const timingStage = { awaiting_close: "awaiting_acceptance", awaiting_acceptance: "awaiting_acceptance", running: "running", rework: "rework", blocked: "blocked", unassigned: "unassigned",
  awaiting_delivery: "awaiting_delivery", closed: "closed", ready: "awaiting_run" };
const waitingFor = { awaiting_close: "leader", awaiting_acceptance: "consumer", running: "session", rework: "session", blocked: "task", unassigned: "leader",
  awaiting_delivery: "session", closed: "unknown", ready: "session" };
function timingOf(t) {
  const minutes = t.elapsedMin ?? 15 * t.n + 30;
  const started = ago(minutes);
  const current = { stage: t.personal ? "awaiting_submission" : timingStage[t.phase], startedAt: started, endedAt: null, source: { kind: "task", id: t.id },
    waitingFor: t.personal ? { kind: "user", id: actorId } : { kind: waitingFor[t.phase], id: null }, elapsedMs: minutes * 60000 };
  return { createdAt: ago(60 * 24 * (9 - t.n)), publication: { at: null, source: "unknown" }, current,
    rounds: [{ number: 1, startedAt: ago(60 * 24 * (9 - t.n)), endedAt: null, elapsedMs: null, intervals: [current] }],
    latestEffectiveProgress: { kind: "task.revised", sourceId: t.id, at: ago(15 * t.n) }, executionActivity: null, observedAt: ago(1) };
}
export const workIndex = (includeClosed = true) => {
  const items = taskList.filter(t => includeClosed || t.phase !== "closed").map(projection);
  const counts = {};
  for (const item of items) counts[item.phase] = (counts[item.phase] ?? 0) + 1;
  return { items, nextCursor: null, total: items.length, counts, changeSequence: 48, observedAt: ago(1), partial: false };
};

export function taskDetail(t) {
  const record = taskRecord(t);
  const featured = t === tasks.t1 || !!t.basis;
  return {
    task: record,
    ...(t.personal ? { personalHandoff: personalRecord(t) } : {}),
    revision: { ...record, taskId: t.id, id: revisionId(t), basisSetId: featured ? id(800) : null, actorId: "leader-actor",
      reason: "按本轮需求总图补充完成条件", createdAt: ago(60 * 24) },
    basis: featured ? { projectId, taskId: t.id, taskRevisionId: revisionId(t), id: id(800), sealed: true,
      members: [{ documentId: docs.map.id, revisionId: docs.map.rev }, { documentId: docs.rule.id, revisionId: docs.rule.oldRev }] } : null,
    links: featured ? [{ projectId, id: id(801), taskId: t.id, documentId: docs.report.id, actorId: "leader-actor", createdAt: ago(60 * 30) }] : [],
    impacts: featured ? [{ projectId, id: id(802), taskId: t.id, taskRevisionId: revisionId(t), documentId: docs.rule.id,
      fromRevisionId: docs.rule.oldRev, toRevisionId: docs.rule.rev, state: "pending", decisionId: null, createdAt: ago(90) }] : [],
    decisions: [],
    ...(t.opinion || t.formalAcceptance ? { proposal: { projectId, taskId: t.id, taskRevisionId: revisionId(t), stageId: null,
      consumer: actorId, useRequired: true, acceptanceMode: "human_required", acceptanceTarget: "human", acceptancePurpose: t.opinion ? "opinion" : "acceptance",
      acceptancePrecondition: "none", evidence: t.formalAcceptance ? "核对固定成果" : "准备意见", stopCondition: t.formalAcceptance ? "收到使用观察" : "收到指定使用者的意见", createdAt: ago(60) } } : {}),
    deliveries: t.delivery ? [...t.priorDelivery ? [{ projectId, id: priorDeliveryId(t), taskId: t.id, taskRevisionId: revisionId(t), runId: runId(t), sourceRunVersion: 2,
      submittedByActorId: "agent-dev", artifactRef: "git:evoloop/workbench", artifactRevision: "3a9d0ce", contentHash: hash("b"),
      technicalResult: "passed", technicalEvidence: "第一轮交付", reason: "第一份交付", actorId: "agent-dev", createdAt: ago(60 * 30) }] : [], { projectId, id: deliveryId(t), taskId: t.id, taskRevisionId: revisionId(t), runId: runId(t), sourceRunVersion: 3,
      submittedByActorId: "agent-dev",
      artifactRef: t.opinion || t.formalAcceptance ? `#/p/${projectId}/documents/${docs.report.id}?revision=${docs.report.rev}` : "git:evoloop/workbench",
      artifactRevision: t.opinion || t.formalAcceptance ? docs.report.rev : "4f1c2ab", contentHash: t.opinion || t.formalAcceptance ? hash("a") : hash("c"),
      technicalResult: "passed", technicalEvidence: t === tasks.t1 && refPlain() ? refPlain() : "类型检查、单元测试和三个宽度的浏览器回归通过", reason: "交付右栏信息核对",
      actorId: "agent-dev", createdAt: ago(45) }] : [],
    // FIXTURE_REWORK_OBS: the return opinion a rework round's link points to (?observation=ID), id(881) like agents.mjs's rework dispatch.
    observations: t.priorDelivery ? [{ projectId, id: id(860 + t.n), taskId: t.id, deliveryId: priorDeliveryId(t), observer: "acceptance-claude-agent",
      observerKind: "agent", result: "used", evidence: "第一份交付已使用", reason: "验收结论", actorId: "acceptance-claude-agent", createdAt: ago(60 * 29) }]
    : t.obs ? [{ projectId, id: id(880 + t.n), taskId: t.id, deliveryId: deliveryId(t), observer: "acceptance-claude-agent",
      observerKind: "agent", result: t.obs, evidence: t === tasks.t1 && refPlain() ? refPlain() : "按完成条件逐条使用", reason: "验收结论", actorId: "acceptance-claude-agent", createdAt: ago(40) }]
    : t.delivery && process.env.FIXTURE_REWORK_OBS === "1" ? [{ projectId, id: id(881), taskId: t.id, deliveryId: deliveryId(t), observer: "acceptance-claude-agent",
      observerKind: "agent", result: "failed", evidence: "退回：任务列表页默认视图的选中行标题仍是中等字重，不满足“选中字重不低于 600”。", reason: "验收未通过，退回返工",
      actorId: "acceptance-claude-agent", createdAt: ago(40) }] : [], closures: [],
  };
}
/** Oldest first, as the coordinator lists them (ORDER BY version). */
export const taskRevisions = t => [
  { revision: { ...taskRecord(t), taskId: t.id, id: id(350 + t.n), version: 1, state: "todo", acceptance: "选中哪一项，右栏就换成这一项。",
    basisSetId: null, actorId: "leader-actor", reason: "建立任务", createdAt: ago(60 * 24 * 3) }, basis: null },
  { revision: { ...taskRecord(t), taskId: t.id, id: revisionId(t), version: 2, basisSetId: t === tasks.t1 ? id(800) : null, actorId: "leader-actor",
    reason: "按本轮需求总图补充完成条件", createdAt: ago(60 * 24) }, basis: taskDetail(t).basis },
];
export const assignmentOf = t => t.agent ? { projectId, taskId: t.id, version: 1, taskRevisionId: revisionId(t),
  target: { kind: "owned", sessionId: agents[t.agent].sessionId }, recipientActorId: `agent-${t.agent}`, state: t.ack,
  ack: t.ack === "accepted" ? { method: "direct", actorId: `agent-${t.agent}`, observerActorId: `agent-${t.agent}`, evidence: "读过固定输入后接手", sourceRef: null, at: ago(60 * 26) } : null,
  actorId: "leader-actor", reason: "按职责安排", updatedAt: ago(60 * 26) } : null;
export const runOf = t => t.run ? { projectId, id: runId(t), taskId: t.id, taskRevisionId: revisionId(t), sessionId: agents[t.agent].sessionId,
  state: t.run, version: 3, createdAt: ago(120), updatedAt: ago(t.run === "running" ? 3 : 50) } : null;
export const runIdOf = runId;
export const revisionIdOf = revisionId;
// One open attention item: the reworked task t3 has stayed in its stage too long, so the task list marks its row "1 项要跟进" and the task page
// says it under the amber block (the forms that follow it up are in 当前关注).
export const attentionItems = () => [{ id: id(1980), taskId: tasks.t3.id, taskRevisionId: revisionId(tasks.t3), stageId: stages.s1.id, phase: "rework",
  signal: "stage_overdue", waitingOn: { kind: "session", id: null }, reason: "stage overdue", state: "open", severity: "watch", version: 1,
  firstDetectedAt: ago(180), lastDetectedAt: ago(20), sourceObservedAt: ago(20), evidence: { elapsedMs: 3 * 3_600_000 }, noticeId: null, resolvedAt: null, resolutionReason: null }];
export const taskListPage = () => ({ items: taskList.map(taskRecord), nextCursor: null });
export const allTasks = taskList;

/** The acceptance arranged for a delivered task: sent to the verifying agent, not yet used. */
export const acceptanceRelays = t => !t.delivery ? [] : [{ relayId: id(820), version: 1, operationId: id(821), supersedesRelayId: null,
  arrangedBy: "leader-actor", taskId: t.id, taskRevisionId: revisionId(t), deliveryId: deliveryId(t), stage: "candidate", scopeKey: "human-use",
  scopeDescription: "在 1440、1024、390 三个宽度打开任务页，核对右栏", entrypoint: null, publicationRef: null, reason: "交付后安排独立验收",
  mode: "session", recipientActorId: "agent-verify", sessionId: agents.verify.sessionId, roleId: roles.verify.id, senderActorId: "leader-actor",
  state: "linked", blockedReason: null, messageId: id(822), messageOperationId: id(823), messageState: "delivered", processingState: "running",
  nativeTurnId: "turn-v1", readActorId: null, humanReadAt: null, observationId: null, observationResult: null, observationActorId: null,
  evidenceLevel: null, independenceEvidence: "distinct_runtime_session", createdAt: ago(40), updatedAt: ago(20) }];

/** The orchestration status of one task (none of the fixture's tasks is a cognition record). */
export const workStatus = taskId => {
  const t = findTask(taskId);
  return { taskId, cognition: false, dispatchId: null, dispatchState: null, outcome: null, runId: t?.run ? runId(t) : null,
    runState: t?.run ?? null, unsettledRunState: null, loopState: null, goalOutcome: null, stageDeliverable: null, sourceKind: null,
    sourceTaskId: null, sourceTaskTitle: null, decisionKind: null, decisionReason: null, useRequired: t?.delivery ? true : null,
    deliveryId: t?.delivery ? deliveryId(t) : null, technicalResult: t?.delivery ? "passed" : null, observationResult: null,
    observerKind: null, hasClosure: t?.state === "done", readyForAcceptance: t?.phase === "awaiting_acceptance" };
};

export const goalRecord =(key, version = 1) => ({ projectId, id: goals[key].id, version, outcome: goals[key].outcome,
  constraints: "保留原始证据，不改服务端接口", consumer: "试用团队", authority: "可以调整工作台读写", scope: "本季度",
  owner: roles.lead.id, actorId: "leader-actor", createdAt: ago(60 * 24 * 10) });
export const stageRecord = key => { const s = stages[key]; return { projectId, id: s.id, goalId: goals[s.goal].id, version: s.version,
  deliverable: s.deliverable, learningQuestion: `${s.deliverable}能否被真实使用？`, state: s.state, actorId: "leader-actor", createdAt: ago(60 * 24 * 8) }; };
export const stageReviews = { [stages.s2.id]: [{ projectId, id: id(720), stageId: stages.s2.id, stageVersion: 3, supersedesReviewId: null,
  adopted: "每天打开工作台的人变多", rejected: "提醒能代替使用", gap: "缺少周末数据", nextChoice: "stop", evidence: "试用反馈汇总",
  reason: "阶段目标已达成", actorId: "leader-actor", createdAt: ago(60 * 30) }] };

// ---------- the stage projection and the verification ladder ----------
const zero = { inProgress: 0, blocked: 0, notStarted: 0, closed: 0, total: 0 };
export function stageProjection() {
  const entry = (key, extra) => ({ ...stageRecord(key), shortName: null, dueOn: null, checkMethod: null, ladderKeys: [], latestReview: null, tasks: zero, inMainTable: true, ...extra });
  const s1 = entry("s1", { shortName: "首个可用版本", dueOn: "2026-12-02", checkMethod: "使用者自己沿三条路径用一遍工作台：打开总览、处理待办、交付一项任务；任何一条卡住就算没到。由验收者写结论。",
    ladderKeys: ["M1"], status: "in_progress", statusLabel: "进行中", tasks: { inProgress: 4, blocked: 1, notStarted: 0, closed: 0, total: 5 } });
  const s2 = entry("s2", { inMainTable: false, status: "partially_achieved", statusLabel: "部分达成", tasks: { inProgress: 0, blocked: 0, notStarted: 0, closed: 1, total: 1 },
    latestReview: { id: id(720), adopted: "每天打开工作台的人变多", rejected: "提醒能代替使用", gap: "缺少周末数据", nextChoice: "stop", createdAt: ago(60 * 30) } });
  const s3 = entry("s3", { shortName: "团队试用", dueOn: "2026-12-09", checkMethod: "接入第二个项目并跑通第一个任务。", status: "not_accepted", statusLabel: "未接受" });
  const s4 = entry("s4", { shortName: "分工按负载收紧", dueOn: "2026-12-07", checkMethod: "接不到活的智能体关掉，连续三天空等的职责重新分配；由验收者写结论。",
    ladderKeys: ["M1"], status: "accepted_no_tasks", statusLabel: "已接受还没有任务" });
  return { asOf: ago(0), today: "2026-11-23", timeZone: "UTC", stages: [s1, s2, s3, s4], tasksNoStage: { unowned: 1, declared: 1 }, currentStageId: s1.id, currentNote: null };
}
export const ladder = () => ({ available: true, source: { commit: "0000000000000000000000000000000000000000" }, levels: [
  { key: "M0", name: "最小闭环", status: "已完成：任务、交付、验收各有记录", evidenceStages: [] },
  { key: "M0.5", name: "可观测", status: null, evidenceStages: [] },
  { key: "M1", name: "可用工作台", status: "进行中", evidenceStages: [{ id: stages.s1.id, shortName: "首个可用版本" }] }] });
