// Agents (owned sessions) of the screenshot fixture: the directory, one agent's snapshot and conversation, runtime facts.
import { refMarkdown } from "./refs.mjs";
import { actorId, agentKey, agents, ago, id, metadata, projectId, roles } from "./common.mjs";
import { revisionIdOf, runIdOf, tasks } from "./work.mjs";
import { groupRole, groupSessions, groupsOn } from "./groups.mjs";

/** How a line took a Run in (Task c58b83e2): the five sources the agent page words differently. `none` is a Run no entry names. */
const entry = (source, who, extra = {}) => ({ source, actorId: who, viaController: who === "leader-codex-agent", scheduleId: null, scheduleTitle: null,
  reworkObservationId: null, reworkDeliveryId: null, ...extra });
export const dispatches = {
  leader: entry("leader", "leader-codex-agent"),
  proxy: entry("leader", "requirements-claude-agent"),
  schedule: entry("schedule", "scheduler-actor", { scheduleId: id(880), scheduleTitle: "每日评估" }),
  rework: entry("rework", "system", { reworkObservationId: id(881), reworkDeliveryId: id(882) }),
  me: entry("leader", actorId),
  none: null,
};

const capability = { available: true, reason: null };
const unavailable = { available: false, reason: "当前不可用" };
// The same standing as the role records (team.mjs): 独立验收 and 体验设计 are on trial.
const observedRole = key => ({ ...roles[key], state: key === "verify" || key === "design" ? "trial" : "active" });
// FIXTURE_TWO_DUTIES=1: 前端实现 also holds 文档整理, so the agent page has two duties whose materials it lists (inventory B30). Off, nothing changes.
const extraDuties = name => process.env.FIXTURE_TWO_DUTIES === "1" && name === "dev" ? [observedRole("docs")] : [];

// Three kinds of agent for the right column: 前端实现 runs a Task, 文档整理 is idle with two Tasks in its line, 设计走查 is idle.
const devTaskTurnId = "turn-3";
const devMessageTurnId = "turn-5";

export function directInputTurnId(name) {
  const row = name.startsWith("row:");
  const session = row ? rowSession(name) : agents[name] && observedSession(name);
  if (!session?.busy || session.target.kind !== "owned" || session.runtime?.provider !== "codex") return null;
  if (name === "dev") return process.env.FIXTURE_ACTIVE_ROUND === "1" ? devMessageTurnId : devTaskTurnId;
  return "turn-" + (row ? session.target.sessionId : name);
}

const currentTaskOf = {
  dev: tasks.t2, verify: tasks.t6, design: null, docs: null, lead: null,
};
/** Tasks assigned to an agent besides its current one (the 统筹安排 board shows the same ones under 已分派). */
const otherAssignedOf = { dev: [tasks.t1, tasks.t3], docs: [tasks.t8] };
export function observedTask(t, relation = "accepted") {
  return { id: t.id, title: t.title, state: t.state, revisionId: revisionIdOf(t), owner: roles[t.owner].title, relation,
    source: { kind: "task", id: t.id, revision: revisionIdOf(t), evidence: "project-record", href: "" } };
}

export function observedSession(name) {
  const a = agents[name];
  const task = currentTaskOf[name];
  return {
    key: agentKey(name), target: { kind: "owned", sessionId: a.sessionId }, aliases: [], title: a.title,
    profile: { projectId, target: { kind: "owned", sessionId: a.sessionId }, version: 1, displayName: a.title, purpose: roles[a.role].responsibility,
      membership: "current", tenure: name === "lead" || name === "verify" ? "resident" : "temporary", actorId, reason: "建立智能体", updatedAt: ago(60 * 24 * 5) },
    identity: { projectId, target: { kind: "owned", sessionId: a.sessionId }, version: 1, color: a.color, mark: a.mark,
      actorId, reason: "建立时选定", updatedAt: ago(60 * 24 * 5) },
    kind: "owned", roles: [observedRole(a.role), ...extraDuties(name)], membership: "current", membershipReason: "verified", runtime: { provider: "codex", model: "gpt-6-sol" }, runtimeState: "ready",
    // 设计走查 asked the reader a question that is still open: the one agent that 等你.
    busy: a.busy, awaitingReader: name === "design", currentTask: task ? observedTask(task) : null,
    latestBusinessRun: name === "dev" ? { id: runIdOf(tasks.t2), taskId: tasks.t2.id, state: "running", updatedAt: ago(3),
      source: { kind: "run", id: runIdOf(tasks.t2), revision: null, evidence: "project-record", href: "" },
      ...(process.env.FIXTURE_HEADER_DISPATCH ? { dispatch: dispatches[process.env.FIXTURE_HEADER_DISPATCH] ?? null } : {}) } : null,
    lastProgressAt: ago(name === "dev" ? 3 : name === "verify" ? 12 : 60 * 5),
    // ordinaryExecution as a configured service sends it (apps/coordinator/src/session-messages/execution-capability.ts), in its own words.
    capabilities: { observe: capability, send: { ...capability, mode: "owned-conversation" }, open: { ...unavailable, ref: null },
      interrupt: unavailable, close: unavailable,
      ordinaryExecution: { state: "unverified", reasonCode: "NATIVE_EXECUTION_UNVERIFIED",
        reason: "配置准入已核对；执行前仍需核对原生完整执行配置、Task 答复顺序与持久占用。保存消息不保证回复。", observedAt: ago(1) } },
    source: { kind: "session", id: a.sessionId, revision: null, evidence: "project-record", href: "" }, metadata,
  };
}
const order = ["lead", "dev", "verify", "design", "docs"];
// FIXTURE_ROWS=1: eight more agents for the directory rows, one per status the row can say (Task f1e8829a): a long task title, replying to
// a message, idle, waiting for the reader, paused by a provider (with FIXTURE_HOLD=1 on claude), status unread (external), one in 历史, and two same-named.
export const rowAgentId = n => { const h = n.toString(16); return `${h}1f${h}a00${h}-0000-4000-8000-00000000${1100 + n}`; };
const rowAgent = (n, over) => {
  const base = observedSession("dev");
  const sessionId = rowAgentId(n);
  const key = `owned:${sessionId}`;
  const title = over.title;
  return { ...base, key, target: { kind: "owned", sessionId }, title,
    profile: { ...base.profile, target: { kind: "owned", sessionId }, displayName: title, membership: over.membership ?? "current" },
    identity: { ...base.identity, target: { kind: "owned", sessionId } }, membership: over.membership ?? "current",
    latestBusinessRun: null, currentTask: null, busy: false, source: { ...base.source, id: sessionId }, ...over.fields };
};
const rowAgents = () => [
  rowAgent(1, { title: "长标题执行者", fields: { busy: true, currentTask: observedTask({ ...tasks.t2, title: "把项目协作页的智能体列表改成每行写它是谁、现在在做什么，并把工程标识收进右栏" }) } }),
  rowAgent(2, { title: "回复消息者", fields: { busy: true } }),
  rowAgent(3, { title: "空闲值守者", fields: {} }),
  rowAgent(4, { title: "等你处理者", fields: { awaitingReader: true } }),
  rowAgent(5, { title: "被暂停的智能体", fields: { runtime: { provider: "claude", model: "claude-sonnet-5-5" } } }),
  rowAgent(6, { title: "状态未读者", fields: { kind: "external", target: { kind: "external", linkId: rowAgentId(6) }, busy: null, runtime: null, runtimeState: null, awaitingReader: undefined } }),
  rowAgent(7, { title: "同名智能体", fields: {} }),
  rowAgent(8, { title: "同名智能体", fields: { busy: true } }),
  rowAgent(9, { title: "早先的智能体", membership: "historical", fields: {} }),
  // A name of exactly twelve Chinese characters (not cut) and one of thirty (cut, full name on hover).
  rowAgent(10, { title: "一二三四五六七八九十一二", fields: {} }),
  rowAgent(11, { title: "十六个字的显示名称用来测截断否十六个字的显示名称用来测截断否", fields: {} }),
];
// FIXTURE_GROUPS=1: one session per chat group, all under the duty 群助手 (groups.mjs). They open like the FIXTURE_ROWS agents.
const groupAgents = () => groupSessions().map(({ sessionId, title }) => {
  const base = observedSession("design");
  return { ...base, key: `owned:${sessionId}`, target: { kind: "owned", sessionId }, title,
    profile: { ...base.profile, target: { kind: "owned", sessionId }, displayName: title, purpose: groupRole.responsibility },
    identity: { ...base.identity, target: { kind: "owned", sessionId }, color: "green", mark: "dot" }, roles: [{ ...groupRole, state: "trial" }],
    busy: false, awaitingReader: false, currentTask: null, latestBusinessRun: null, lastProgressAt: ago(20), source: { ...base.source, id: sessionId } };
});
const extraAgents = () => [...(process.env.FIXTURE_ROWS ? rowAgents() : []), ...(groupsOn() ? groupAgents() : [])];
export const directory = (search = "", membership = "current") => {
  // The Leader duty still exists in these scenes. Its directory can be complete and vacant, or a partial read.
  const scenario = process.env.FIXTURE_LEADER_DIRECTORY;
  const names = scenario === "vacant" || scenario === "partial" ? order.filter(name => name !== "lead") : order;
  const all = [...names.map(observedSession), ...extraAgents()];
  const count = m => all.filter(item => item.membership === m).length;
  const observed = scenario === "partial" && membership === "current"
    ? { ...metadata, partial: true, limitations: ["演示目录只读到部分智能体"] } : metadata;
  return { items: all.filter(item => item.title.includes(search) && item.membership === membership),
    nextCursor: null, observationCursor: "12", metadata: observed,
    totals: { current: count("current"), historical: count("historical"), unclassified: 0 },
    attention: { unansweredQuestions: 1, pendingMessages: 2, pendingAcceptance: 1, unclassifiedSessions: 0 } };
};
export const sessionNameOf = key => order.find(name => agentKey(name) === key)
  ?? (extraAgents().some(item => item.key === key) ? `row:${key}` : null);
const rowSession = name => extraAgents().find(item => `row:${item.key}` === name);
/** A FIXTURE_ROWS agent shows 开发's activity; a group's session (FIXTURE_GROUPS) has none of its own yet, under its own key. */
export function rowTimeline(name) {
  const session = rowSession(name);
  const base = timeline("dev");
  return session.roles[0]?.id === groupRole.id ? { ...base, sessionKey: session.key, sessionTitle: session.title, entries: [], turns: [] } : base;
}

const resource = (value, unit, unavailableReason = null) => ({ value, unit, source: value === null ? null : "runtime", scope: "session",
  observedAt: value === null ? null : ago(3), interval: null, unavailableReason });
const assignmentOf = (name, t) => ({ assignment: { projectId, taskId: t.id, version: 1, taskRevisionId: revisionIdOf(t),
  target: { kind: "owned", sessionId: agents[name].sessionId }, recipientActorId: `agent-${name}`, state: "accepted",
  ack: { method: "direct", actorId: `agent-${name}`, observerActorId: `agent-${name}`, evidence: "读过固定输入后接手", sourceRef: null, at: ago(60 * 26) },
  actorId: "leader-actor", reason: "按职责安排", updatedAt: ago(60 * 26) }, task: observedTask(t), stale: false });
export function snapshot(name) {
  // A FIXTURE_ROWS agent has the same snapshot as 开发 with its own session, no assignments and no native observation.
  if (name.startsWith("row:")) return { ...snapshot("dev"), session: rowSession(name), currentWork: rowSession(name).currentTask, assignments: [], queue: [], results: [], nativeObservation: null };
  const session = observedSession(name);
  const t = currentTaskOf[name];
  return {
    session, observationCursor: "12", currentWork: session.currentTask,
    assignments: [...(t ? [t] : []), ...(otherAssignedOf[name] ?? [])].map(task => assignmentOf(name, task)),
    roleTasks: [], queue: name === "dev" ? [{ queueId: id(900), entryId: id(901), taskId: tasks.t4.id, taskTitle: tasks.t4.title, position: 1,
      state: "held", holdCode: "dependency", holdReason: null, dependsOn: [tasks.t2.id],
      source: { kind: "queue", id: id(900), revision: null, evidence: "project-record", href: "" } }] : [],
    results: name === "dev" ? [{ deliveryId: id(501), taskId: tasks.t1.id, taskTitle: tasks.t1.title, technicalResult: "passed",
      artifactRef: "git:evoloop/workbench", artifactRevision: "4f1c2ab", contentHash: "c".repeat(64), submittedAt: ago(45), latestUse: null,
      source: { kind: "delivery", id: id(501), revision: null, evidence: "project-record", href: "" } }] : [],
    questions: [], activity: [],
    // A Turn reported its model for the agents that ran; 文档整理 and 设计走查 have no report, so the page shows the target.
    resources: { configuredModel: resource("gpt-6-sol", ""), actualModel: ["docs", "design"].includes(name) ? resource(null, "", "未报告") : resource("gpt-6-sol", ""), inputTokens: resource(182400, "tokens"),
      outputTokens: resource(23150, "tokens"), cost: resource(null, "", "未记录"), processMemory: resource(null, "", "未记录") },
    metadata,
    nativeObservation: name === "dev" ? { projectId, sessionId: agents.dev.sessionId, threadId: "thread-dev", version: 4, observedAt: ago(1),
      lastEventAt: ago(1), freshness: "live", staleReason: null, status: "active",
      currentTurn: { id: devTaskTurnId, status: "inProgress", source: { kind: "run", runId: runIdOf(tasks.t2), taskId: tasks.t2.id, taskRevisionId: tasks.t2.id, operationId: id(902), actorId: "leader-codex-agent" } },
      items: [{ id: "tool-a", kind: "commandExecution", name: "运行单元测试", status: "completed", summary: "48 项通过", truncated: false },
        { id: "tool-b", kind: "commandExecution", name: "构建工作台", status: "inProgress", summary: "正在构建", truncated: false }],
      plan: null, diff: null, usage: null } : null,
  };
}

const at = minutes => ago(minutes);
// The whole of the reply the source cut inside a code block (Task b2daa3b1): the item read returns it, so 读取完整回复 can expand it.
const fullLongReply = `## 逐项结果\n\n第一段说明，已经完整。\n\n第二段说明，也完整。\n\n| 项 | 结果 |\n| --- | --- |\n| 表格第一行 | 通过 |\n| 表格第二行 | 通过 |\n\n\`\`\`js\nconst a = 1;\n\nconst b = 2;\nconst c = compute(a, b);\nconsole.log(c);\n\`\`\`\n\n${Array.from({ length: 8 }, (_, index) => `后续第 ${index + 1} 段说明，在被截断的位置之后。`).join("\n\n")}\n`;
const stepsScenario = name => name === "dev" && ["1", "reader"].includes(process.env.FIXTURE_TIMELINE_STEPS);
export const restrictedStepFixture = name => stepsScenario(name) && process.env.FIXTURE_TIMELINE_STEPS === "reader";
const longCommandPreview = "evoloop work list --project DEMO --membership current --search example-with-a-long-argument --limit 30";
export const timelineItem = (name, turnId, itemId) => {
  const item = timeline(name).entries.find(entry => entry.nativeItemId === itemId && entry.turnId === turnId);
  if (item?.id === "steps-command" && !restrictedStepFixture(name)) {
    const output = `输出开头\n${"a".repeat(2100)}\n输出中段证据\n${"b".repeat(1200)}\n输出结尾`;
    return { ...item, detail: { input: `/bin/zsh -lc '${longCommandPreview}'`, output, error: null, resources: [] } };
  }
  return item?.id === "answer-long" ? { ...item, body: fullLongReply, truncated: false } : item ?? null;
};
const message = (key, body, minutes, extra = {}) => ({ id: `message:${key}`, kind: "message", role: "input", phase: "unknown", body, clientId: key,
  state: "completed", turnId: null, nativeItemId: null, nativeKind: null, author: { kind: "actor", id: actorId, label: actorId },
  origin: { kind: "message", id: key, taskId: null, taskRevisionId: null, initiatingActorId: actorId },
  occurredAt: at(minutes), observedAt: at(minutes), freshness: "persisted", truncated: false, ...extra });
const assistant = (key, body, minutes, turnId) => ({ id: key, kind: "message", role: "assistant", phase: "final_answer", body, clientId: null,
  state: "completed", turnId, nativeItemId: key, nativeKind: "agentMessage", author: { kind: "session", id: agents.dev.sessionId, label: agents.dev.title },
  origin: null, occurredAt: at(minutes), observedAt: at(minutes), freshness: "persisted", truncated: false });
const tool = (key, name, summary, minutes, turnId, state = "completed") => ({ id: key, kind: "tool", name, summary, state, turnId, nativeItemId: key,
  nativeKind: "commandExecution", author: { kind: "native", id: null, label: "原生工具" }, origin: null, occurredAt: at(minutes),
  observedAt: at(minutes), freshness: "persisted", truncated: false, durationMs: 4200, exitCode: state === "failed" ? 1 : 0, detailAvailable: false, detailReason: null });

function stepsTimeline(name) {
  const turnId = "steps-fixture-turn";
  const permitted = !restrictedStepFixture(name);
  const record = (id, nativeKind, fields = {}) => ({ id, kind: "notice", turnId, nativeItemId: id, nativeKind,
    author: { kind: "native", id: null, label: "原生记录" }, origin: null, occurredAt: at(3), observedAt: at(3),
    freshness: "persisted", truncated: false, state: "completed", label: "Image", body: "", ...fields });
  const image = (id, imageName) => record(id, "imageView", permitted ? { imageName } : {});
  const reasoning = (id, body, unavailableReason = null) => record(id, "reasoning",
    { kind: "reasoning", readable: body.length > 0, source: body ? "summary" : "none", body, unavailableReason });
  const step = (id, nativeKind, title, preview, extra = {}) => ({
    ...tool(id, title, title, 3, turnId), nativeKind, durationMs: 0, ...(permitted && preview ? { preview } : {}), ...extra,
  });
  const entries = [
    ...Array.from({ length: 18 }, (_, index) => step(`steps-earlier-${index}`, "commandExecution", "Command", "npm run test:unit")),
    step("steps-command", "commandExecution", "Command", longCommandPreview, { detailAvailable: permitted, state: "failed", exitCode: 7 }),
    step("steps-change", "fileChange", "File change", "3 个文件 · App.tsx、SessionTimeline.tsx", {
      durationMs: 1500, summary: "Changed src/App.tsx, src/SessionTimeline.tsx, src/LegacyOnly.ts",
    }),
    step("steps-tool", "mcpToolCall", "fixture/lookup", "fixture/lookup"),
    reasoning("steps-reasoning-body", "**核对输入与输出**\n\n这里是来源提供的推理摘要。"),
    reasoning("steps-reasoning-title", "**只返回标题**"),
    reasoning("steps-reasoning-unavailable", "", "来源未提供可读摘要。"),
    ...Array.from({ length: 5 }, (_, index) => image(`steps-image-${index}`, `fixture-compare-${index + 1}.png`)),
    record("steps-wait", "sleep", { label: "Wait" }),
    image("steps-image-alone", "fixture-single.png"),
    record("steps-generation", "imageGeneration", { label: "Image generation" }),
    record("steps-compaction", "contextCompaction", { label: "Context compacted" }),
    assistant("steps-answer", "完成了这轮步骤预览演示。", 2, turnId),
  ];
  return { sessionKey: agentKey(name), sessionTitle: agents[name].title, entries, pending: [],
    turns: [{ id: turnId, state: "completed", startedAt: at(4), completedAt: at(2), origin: null,
      usage: { reasoningOutputTokens: 106, outputTokens: 4369, source: "codex-token-usage", complete: true } }],
    nextCursor: null, messagesCursor: null, observedAt: at(1), partial: false, limitations: [], unsupportedKinds: [],
    live: { cursor: "3", resetRequired: false, entries: [], turns: [], freshness: "live", limitations: [], activeTurnId: null },
    capabilities: { history: true, live: true, originalToolDetail: permitted, reason: null } };
}

export function timeline(name) {
  if (stepsScenario(name)) return stepsTimeline(name);
  const key = agentKey(name);
  // FIXTURE_ROUND_SOURCES=1: one Run round per source, for the screenshots of the five labels and the unread one.
  const sourceRounds = Object.keys(dispatches).flatMap((variant, index) => {
    const task = [tasks.t2, tasks.t3, tasks.t4, tasks.t6, tasks.t1, tasks.t8][index];
    const run = { kind: "run", id: runIdOf(task), taskId: task.id, taskRevisionId: revisionIdOf(task), initiatingActorId: "leader-codex-agent", dispatch: dispatches[variant] };
    return [{ id: `run-input-${variant}`, kind: "message", role: "input", phase: "unknown", body: "项目派发任务", clientId: null, state: "completed", turnId: `turn-${variant}`,
      nativeItemId: `in-${variant}`, nativeKind: "userMessage", author: { kind: "actor", id: "leader-codex-agent", label: "leader-codex-agent" }, origin: run,
      occurredAt: at(120 - index * 15), observedAt: at(120 - index * 15), freshness: "persisted", truncated: false },
    assistant(`answer-${variant}`, `已接手「${task.title}」。`, 118 - index * 15, `turn-${variant}`)];
  });
  const entries = process.env.FIXTURE_ROUND_SOURCES ? sourceRounds : name !== "dev" ? [] : [
    message("m1", "任务列表的筛选要写进地址，返回时保留。先做这一项。" + (refMarkdown() ? `\n\n${refMarkdown()}` : ""), 95,
      { origin: { kind: "message", id: "m1", taskId: tasks.t2.id, taskRevisionId: revisionIdOf(tasks.t2), initiatingActorId: actorId } }),
    tool("tool-1", "读取需求总图", "读到第 1 版，共 4 节", 93, "turn-1"),
    tool("tool-2", "运行单元测试", "48 项通过", 80, "turn-1"),
    assistant("answer-1", "## 已接手\n\n- 筛选和排序写进地址：`state`、`sort`。\n- 返回任务列表时保留筛选。\n- 下一步做表格视图的列设置。", 78, "turn-1"),
    message("m2", "表格视图在 1024 宽度下右栏要收成抽屉，别自己弹出来。", 20),
    tool("tool-3", "截图 1024 宽度", "右栏收起，按钮在页首右侧", 12, "turn-2"),
    assistant("answer-2", "已核对：1024 下右栏默认收起，只有点“展开右栏”才会打开抽屉。", 10, "turn-2"),
  ];
  // FIXTURE_CHAT_ASK=1 (对话与确认, ChatDone): a reply that delivers a small page as an ```html block and a file as a link.
  if (name === "dev" && process.env.FIXTURE_CHAT_ASK === "1") entries.push(assistant("answer-page", [
    "表格视图的列设置做好了，先看效果：",
    "",
    "```html",
    "<title>列设置预览</title>",
    "<style>body{font:14px system-ui;margin:16px;color:#1f2328}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d0d7de;padding:6px 10px;text-align:left}th{background:#f6f8fa}</style>",
    "<h1 style=\"font-size:16px\">任务表格 · 列设置</h1>",
    "<table><tr><th>标题</th><th>状态</th><th>负责</th></tr><tr><td>任务列表与筛选</td><td>进行中</td><td>前端实现</td></tr><tr><td>日程提醒接入</td><td>已暂停</td><td>前端实现</td></tr></table>",
    "```",
    "",
    "截图和说明在 [列设置对比.png](https://files.example.com/shots/列设置对比.png \"改前改后两张截图\")。",
  ].join("\n"), 4, "turn-2"));
  // FIXTURE_LONG_TEXT: the long texts the chat has to show (Task b2daa3b1): a long message with an unbroken path and a code fence,
  // a reply the source cut inside a code block, and a reply with complete web addresses.
  if (name === "dev" && process.env.FIXTURE_LONG_TEXT === "1") {
    const longReply = fullLongReply;
    const path = `/Users/shared/workspaces/evoloop/${"deep-directory-name-".repeat(12)}final.log`;
    entries.push(
      message("m-long", `请看这个日志：${path}\n再看下面的命令：\n\`\`\`sh\n${"npm run test:unit -- --reporter=spec --some-very-long-option=value ".repeat(3)}\n\`\`\`\n${Array.from({ length: 14 }, (_, index) => `补充第 ${index + 1} 行说明。`).join("\n")}`, 8),
      assistant("answer-url", "参考：https://example.com/docs/chat-panel?tab=long#section 和 https://github.com/cyl19970726/evoLoop/pull/516，详见 www.example.org。\n\n```sh\nnpm run build && npm run test:unit\n```", 7, "turn-3"),
      { ...assistant("answer-long", longReply.slice(0, longReply.indexOf("const c = comp") + "const c = comp".length), 5, "turn-4"), truncated: true });
  }
  // FIXTURE_ACTIVE_ROUND=1: a round still in progress (the drawing AgentE): a message, two files read, the reply so far between them in time, and a
  // change still running. The page shows the reply first and the activity card under it, open; the right column lists the files read.
  const activeRound = name === "dev" && process.env.FIXTURE_ACTIVE_ROUND === "1";
  if (activeRound) entries.push(
    message("m3", "把导航分区那一步做了：外层栏改成今天、工作、团队。", 6),
    { ...tool("tool-read-1", "Read file", "Read file docs/frontend/core-layout-design.md", 5, devMessageTurnId), nativeKind: null },
    assistant("answer-active", "收到。我先读设计说明和导航表，改完给你看改前改后的截图。", 4.5, devMessageTurnId),
    { ...tool("tool-read-2", "Read file", "Read file apps/workbench/src/app/shell/spaces.ts", 4, devMessageTurnId), nativeKind: null },
    { ...tool("tool-change", "File change", "Changed apps/workbench/src/app/shell/spaces.ts", 3, devMessageTurnId, "running"), nativeKind: "fileChange", freshness: "live", durationMs: null });
  const activeTurn = { id: devMessageTurnId, state: "running", startedAt: at(6), completedAt: null,
    origin: { kind: "message", id: "m3", taskId: null, taskRevisionId: null, initiatingActorId: actorId } };
  return { sessionKey: key, sessionTitle: agents[name].title, entries, pending: [], turns: process.env.FIXTURE_ROUND_SOURCES ? sourceRounds.filter(item => item.kind === "message" && item.role === "input").map(item => ({ id: item.turnId, state: "completed", startedAt: item.occurredAt, completedAt: item.occurredAt, origin: item.origin })) : activeRound ? [activeTurn] : [], nextCursor: null, messagesCursor: null,
    observedAt: ago(1), partial: false, limitations: [], unsupportedKinds: [],
    live: { cursor: "3", resetRequired: false, entries: [], turns: activeRound ? [activeTurn] : [], freshness: "live", limitations: [], activeTurnId: activeRound ? devMessageTurnId : null },
    capabilities: { history: true, live: true, originalToolDetail: false, reason: null } };
}

export const executionProfile = name => {
  const revision = { projectId, sessionId: agents[name].sessionId, revisionId: id(950 + order.indexOf(name)), version: 1, previousRevisionId: null,
    model: "gpt-6-sol", reasoningEffort: "high", sandbox: "workspace-write", approvalPolicy: "never", cwd: "/srv/evoloop/workbench",
    authorizationScope: "project", provenance: "reserved", operationId: id(960), actorId, reason: "建立智能体", evidenceRef: null, createdAt: ago(60 * 24 * 5) };
  // 前端实现 runs with full access, as managed agents do, so its model can be adjusted; the others show why they cannot.
  if (name === "dev") Object.assign(revision, { sandbox: "danger-full-access" });
  // 验收 has a new target saved that its next turn applies (运行环境 shows “下一轮改为 …”).
  if (name === "verify") return { revision: { ...revision, revisionId: id(959), version: 2, previousRevisionId: revision.revisionId,
    model: "gpt-6-astra", reasoningEffort: "max", provenance: "revised", reason: "验收需要更强的推理" },
    activationState: "pending", activeRevisionId: revision.revisionId, activeModel: "gpt-6-sol", activeReasoningEffort: "high",
    activationOperationId: null, attemptedAt: null, activationEvidence: "运行时读回" };
  return { revision, activationState: "active", activeRevisionId: revision.revisionId, activeModel: "gpt-6-sol", activeReasoningEffort: "high",
    activationOperationId: null, attemptedAt: null, activationEvidence: "运行时读回" };
};
export const runtimeSessions = () => order.map(name => ({ projectId, id: agents[name].sessionId, version: 1, state: "ready",
  roleId: roles[agents[name].role].id, sandbox: name === "dev" ? "danger-full-access" : "workspace-write", approvalPolicy: "never", model: "gpt-6-sol",
  cwd: "/srv/evoloop/workbench", authorizationScope: "前端任务", nativeThreadId: `thread-${name}`, nativeSessionId: `native-${name}`,
  operationId: id(970 + order.indexOf(name)), actorId, createdAt: ago(60 * 24 * 5), updatedAt: ago(30),
  executionProfile: executionProfile(name) }));
export const runtimeModels = { status: "available", models: ["gpt-6-sol", "gpt-6-astra"], options: [
  { model: "gpt-6-sol", supportedReasoningEfforts: ["medium", "high"], defaultReasoningEffort: "high" },
  { model: "gpt-6-astra", supportedReasoningEfforts: ["high", "max"], defaultReasoningEffort: "high" }], error: null, observedAtUtc: ago(5) };
export const recovery = name => ({ sessionId: agents[name].sessionId, executionProfile: executionProfile(name), gate: null, decisions: [], queues: [],
  nextAction: "normal_work", partial: false, observedAtUtc: ago(1) });

/** Who could take an acceptance now (表格视图 “阶段与验收容量”). */
export const acceptanceCapacity = () => ["verify", "design"].map(name => ({ sessionId: agents[name].sessionId, roleId: roles[agents[name].role].id,
  sessionActorId: `agent-${name}`, cwd: "/srv/evoloop/workbench", state: "ready", nativeThreadId: `thread-${name}`,
  tenure: name === "verify" ? "resident" : "temporary", isLeader: false, activeRuns: name === "verify" ? 1 : 0, pendingMessages: 0,
  queueEntries: 0, openAssignments: name === "verify" ? 1 : 0, openAcceptance: name === "verify" ? 1 : 0, persistedWorkIdle: name !== "verify",
  missingCapabilities: name === "design" ? ["MESSAGE_GRANT_MISSING"] : [], readyForAcceptance: false }));

/** Session lines (DEC-045): 文档整理 waits on two Tasks, the second paused. */
export const sessionLines = () => ({ lines: [{ projectId, sessionId: agents.docs.sessionId, controllerActorId: "leader-actor", version: 3,
  createdAt: ago(60 * 30), updatedAt: ago(40), entries: [
    { projectId, id: id(980), sessionId: agents.docs.sessionId, taskId: tasks.t8.id, position: 1, state: "queued", step: null, attempt: 0, stepTry: 0,
      assignOperationId: null, startOperationId: null, reassignOperationId: null, reserveOperationId: null, messageId: null, suspendReason: null,
      withdrawnReason: null, source: "leader", sourceActorId: "leader-actor", scheduleId: null, releaseRule: "run_end", runId: null, runEndedAt: null,
      version: 1, appendedAt: ago(60 * 3), updatedAt: ago(60 * 3) },
    { projectId, id: id(981), sessionId: agents.docs.sessionId, taskId: tasks.t5.id, position: 2, state: "suspended", step: null, attempt: 1, stepTry: 0,
      assignOperationId: null, startOperationId: null, reassignOperationId: null, reserveOperationId: null, messageId: null,
      suspendReason: "等页面说明的模板定稿", withdrawnReason: null, source: "leader", sourceActorId: "leader-actor", scheduleId: null,
      releaseRule: "run_end", runId: null, runEndedAt: null, version: 2, appendedAt: ago(60 * 2), updatedAt: ago(40) },
  ] }] });

/** Usage and the daily budget (用量与上下文). Only 前端实现 has recorded usage. */
/**
 * Usage (上下文与用量), one sample each: 前端实现 normal context, 验收 close to its hand-off threshold, 文档整理 used today but
 * with no threshold set, 设计走查 with no usage record at all, 统筹 past its threshold (needs a new thread).
 */
export const usage = () => {
  const day = (d, inputTokens, outputTokens) => ({ day: d, inputTokens, outputTokens, cachedInputTokens: Math.round(inputTokens / 2), costUsd: null, costReported: false });
  const context = (inputTokens, limit) => limit === null
    ? { configured: false, state: "unconfigured", inputTokens, limit: null, ratio: null, warningRatio: 0.8, pauseOrdinaryTurns: false, observedAt: ago(3), reason: null }
    : { configured: true, state: inputTokens / limit >= 1 ? "handoff_required" : inputTokens / limit >= 0.8 ? "warning" : "ok", inputTokens, limit,
      ratio: inputTokens / limit, warningRatio: 0.8, pauseOrdinaryTurns: true, observedAt: ago(3), reason: null };
  const samples = {
    dev: { today: day("2026-11-10", 182400, 23150), total: day("2026-11-10", 642000, 81300), context: context(96000, 200000) },
    verify: { today: day("2026-11-10", 88000, 9200), total: day("2026-11-10", 310500, 30100), context: context(172000, 200000) },
    docs: { today: day("2026-11-10", 12600, 1800), total: day("2026-11-10", 12600, 1800), context: context(31000, null) },
    lead: { today: day("2026-11-10", 240000, 18000), total: day("2026-11-10", 1880000, 140000), context: context(212000, 200000) },
  };
  return { projectId, from: "2026-10-28", to: "2026-11-11", timeZone: "Asia/Shanghai", observedAt: ago(1),
    sessions: order.filter(name => samples[name]).map(name => ({ sessionId: agents[name].sessionId, roleId: roles[agents[name].role].id,
      nativeThreadId: `thread-${name}`, recorded: true, days: [samples[name].today], today: samples[name].today, total: samples[name].total,
      contextInputTokens: samples[name].context.inputTokens, observedAt: ago(3), context: samples[name].context })),
    // 项目用量 on 统筹安排: the service lists only days with ledger rows, so 11-08 (nothing recorded) is absent and reads
    // 没有记录; today is at a third of a configured daily input limit (no reminder on the agents).
    daily: [day("2026-11-04", 288000, 30100), day("2026-11-05", 352400, 41000), day("2026-11-06", 198000, 22400), day("2026-11-07", 61200, 7300),
      day("2026-11-09", 401200, 51800), day("2026-11-10", 523000, 52150)],
    budget: { configured: true, state: "ok", limitKind: "input_tokens", limit: 1500000, used: 523000, ratio: 523000 / 1500000, warningRatio: 0.8,
      pauseOrdinaryTurns: false, costComplete: true, reason: null } };
};

export const residentQueues = () => [{ projectId, id: id(900), version: 2, adoptedVersion: 2, maxRuns: 5, reason: "先完成列表，再接日程", actorId: "leader-actor",
  entries: [
    { projectId, queueId: id(900), id: id(901), taskId: tasks.t4.id, taskRevisionId: revisionIdOf(tasks.t4), sourceInputJson: "{}",
      sessionId: agents.dev.sessionId, roleId: roles.dev.id, position: 1, dependsOn: [tasks.t2.id], consumerId: "acceptance-owner",
      useRequired: true, releaseRule: "accepted", state: "held", holdCode: "dependency", holdReason: null, claimId: null, version: 1 },
    { projectId, queueId: id(900), id: id(902), taskId: tasks.t2.id, taskRevisionId: revisionIdOf(tasks.t2), sourceInputJson: "{}",
      sessionId: agents.dev.sessionId, roleId: roles.dev.id, position: 0, dependsOn: [], consumerId: "acceptance-owner",
      useRequired: true, releaseRule: "accepted", state: "claimed", holdCode: null, holdReason: null, claimId: id(903), version: 2 },
  ] }];
