// Roles (持续职责), the runtime behind them, discussions, organization reviews and collaboration receipts.
import { actorId, agents, ago, id, projectId, roles } from "./common.mjs";
import { docs, projection, revisionIdOf, runIdOf, tasks, workIndex } from "./work.mjs";
import { groupRole, groupsOn } from "./groups.mjs";

const evidence = [
  { kind: "rework", observation: "上月任务页返工三次", sourceRef: `task://${tasks.t3.id}`, observedAtUtc: ago(60 * 24 * 12) },
  { kind: "effect", observation: "同一人连续负责后返工减少", sourceRef: `task://${tasks.t1.id}`, observedAtUtc: ago(60 * 24 * 6) },
  { kind: "cost", observation: "每周约两个工作日", sourceRef: `task://${tasks.t2.id}`, observedAtUtc: ago(60 * 24 * 6) },
];
const alternatives = [
  { kind: "method", assessment: "写进开发规范仍需有人持续判断", estimatedCost: "低" },
  { kind: "knowledge", assessment: "知识页不能代替交付", estimatedCost: "低" },
  { kind: "another-instance", assessment: "已有职责没有空余实例", estimatedCost: "中" },
  { kind: "temporary-assignment", assessment: "临时安排不能持续", estimatedCost: "中" },
];
const templateOf = { lead: "lead", dev: "functional-development", verify: null, design: "product", docs: null };
export function roleRecord(key) {
  const r = roles[key];
  // 独立验收 is on trial with its review date two days behind (待回看); 体验设计 is on trial with five days to go; 文档整理 is still a proposal.
  const leadOnTrial = key === "lead" && !!process.env.FIXTURE_LEADER_DIRECTORY;
  const state = key === "docs" ? "candidate" : key === "design" || key === "verify" || leadOnTrial ? "trial" : "active";
  const reviewAtUtc = key === "verify" ? ago(60 * 24 * 2) : ago(-60 * 24 * 5);
  return { projectId, id: r.id, version: 3, currentRevisionId: id(1100 + Object.keys(roles).indexOf(key)), state,
    proposal: { title: r.title, roleClass: r.roleClass, templateKey: templateOf[key], goal: r.responsibility,
      independentResponsibility: "需要持续判断交付边界", ownerScope: key === "dev" ? "工作台页面" : r.title, inputs: ["任务", "需求总图"],
      writableAssets: key === "dev" ? ["apps/workbench"] : ["docs/frontend"], deliverables: ["可核对的交付"], triggers: ["任务分派"],
      workflow: "读依据、实现、验证、交付", handoffBoundary: "服务端接口归后端职责", evidence, alternatives, firstTaskId: tasks.t1.id,
      baseline: "每周返工三次", expectedEffect: "每周不超过一次", costLimit: "两周", trialDays: 14, reviewAtUtc,
      exitCriteria: "两周后返工没有减少" },
    proposedBy: "leader-actor", createdAtUtc: ago(60 * 24 * 20), trialStartedAtUtc: state === "candidate" ? null : ago(60 * 24 * (key === "verify" ? 16 : 9)),
    reviewAtUtc, mergeTargetRoleId: null };
}
const roleKeys = Object.keys(roles);
export const roleList = () => [...roleKeys.map(roleRecord), ...(groupsOn() ? [groupRoleRecord()] : [])];
/** FIXTURE_GROUPS=1: the duty every group's session holds, on trial (groups.mjs). */
function groupRoleRecord() {
  const base = roleRecord("design");
  return { ...base, id: groupRole.id, currentRevisionId: id(1115), proposal: { ...base.proposal, title: groupRole.title, roleClass: "business", templateKey: null, goal: groupRole.responsibility,
    ownerScope: "群消息", writableAssets: ["群名册"] } };
}
export const roleKeyOf = roleId => roleKeys.find(key => roles[key].id === roleId) ?? null;

const templates = [
  { key: "lead", title: "Lead", roleClass: "system" }, { key: "cognition", title: "认知", roleClass: "system" },
  { key: "division", title: "分工", roleClass: "system" }, { key: "product", title: "产品", roleClass: "business" },
  { key: "architecture", title: "架构", roleClass: "business" }, { key: "development-workflow", title: "开发流程与规范", roleClass: "business" },
  { key: "functional-development", title: "功能开发", roleClass: "business" },
];
export const roleTemplates = () => ({
  templates: templates.map(t => {
    const owner = roleKeys.find(key => templateOf[key] === t.key);
    return { ...t, state: owner ? "established" : "not-established", roleIds: owner ? [roles[owner].id] : [] };
  }),
  roles: roleKeys.filter(key => templateOf[key]).map(roleRecord), nextCursor: null,
});

// Each duty's three versions: 统筹 proposed it, the reader accepted a trial, then an agent was bound (the same text under a
// new version). An active duty's third version is the review that made it last. 文档整理 is a proposal revised once, still
// waiting for a decision.
const keyIndex = key => Object.keys(roles).indexOf(key);
const versionId = (key, version) => version === 3 ? roleRecord(key).currentRevisionId : id(1150 + keyIndex(key) * 2 + version - 1);
export function roleRevisions(key) {
  const record = roleRecord(key);
  const revision = (version, state, proposal, actor, reason, minutesAgo) => ({ projectId, roleId: record.id, id: versionId(key, version), version, state, proposal,
    actorId: actor, reason, createdAtUtc: ago(minutesAgo), reviewAtUtc: record.reviewAtUtc, mergeTargetRoleId: null });
  if (record.state === "candidate") {
    const first = { ...record.proposal, workflow: "读依据、整理、交付" };
    return [revision(1, "candidate", first, "leader-actor", "proposed", 60 * 24 * 20), revision(2, "candidate", first, "leader-actor", "classified", 60 * 24 * 19),
      revision(3, "candidate", record.proposal, "leader-actor", "整理前先核对链接，交付前读一遍", 60 * 3)];
  }
  const started = record.state === "active" ? 60 * 24 * 16 : key === "verify" ? 60 * 24 * 16 : 60 * 24 * 9;
  const accepted = revision(2, "trial", record.proposal, actorId, "先试两周，看返工能不能降下来", started);
  return [revision(1, "candidate", record.proposal, "leader-actor", "proposed", 60 * 24 * 20), accepted,
    record.state === "active" ? revision(3, "active", record.proposal, actorId, "trial review", 60 * 24 * 2)
      : revision(3, "trial", record.proposal, "leader-actor", "runtime session binding", started - 60 * 24)];
}
/** The review that made an active duty last; a duty on trial has none yet. */
export const roleReviews = key => roleRecord(key).state !== "active" ? [] : [{ projectId, id: id(1170 + keyIndex(key)), roleId: roles[key].id,
  revisionId: versionId(key, 3), decision: "activate", effectEvidence: "两周里返工从三次降到一次", effectEvidenceRefs: [`task://${tasks.t1.id}`],
  costEvidence: "每周约一个工作日", costEvidenceRefs: [`task://${tasks.t2.id}`], baselineComparison: "比试行前每周少两次返工", actorId,
  reason: "效果达到预期，转为持续职责", createdAtUtc: ago(60 * 24 * 2) }];
/** GET …/roles/:id/standing: the text in force, a pending revision, each bound agent's version and last work, the last seven days. */
export function roleStanding(key) {
  const record = roleRecord(key);
  const [, accepted, third] = roleRevisions(key);
  const live = record.state === "trial" || record.state === "active";
  const review = roleReviews(key)[0];
  const bound = Object.values(agents).filter(agent => agent.role === key);
  return { projectId, roleId: record.id, windowDays: 7, sinceUtc: ago(60 * 24 * 7),
    effective: live ? { revisionId: third.id, version: 3, state: record.state, decision: review ? "activate" : "accept-trial", actorId,
      reason: review ? review.reason : accepted.reason, atUtc: review ? review.createdAtUtc : accepted.createdAtUtc } : null,
    pending: record.state === "candidate" ? { revisionId: third.id, version: 3, state: "candidate", proposedBy: "leader-actor", proposedAtUtc: third.createdAtUtc,
      reason: third.reason, deferred: null } : null,
    sessions: live ? bound.map(agent => ({ sessionId: agent.sessionId, name: agent.title, currentVersion: 3, deliveredVersion: 3, deliveredAt: third.createdAtUtc,
      lastWorkedAt: ago(agent.busy ? 12 : 60 * 26), lastWorkedKind: agent.busy ? "run" : "message", lastWorkedVersion: 3, sameTextAsRole: true })) : [],
    evidence: live ? { firstTask: { id: tasks.t1.id, title: tasks.t1.title, state: tasks.t1.state }, tasks: { in_progress: 1, todo: 2, done: 3 },
      runs: { completed: 5, interrupted: 1, ...key === "verify" ? { failed: 1 } : {} }, deliveries: { count: 4, tasks: 3, reworkedTasks: 1, used: 2 } }
      : { firstTask: null, tasks: {}, runs: {}, deliveries: { count: 0, tasks: 0, reworkedTasks: 0, used: 0 } } };
}
export const roleBindings = key => Object.entries(agents).filter(([, a]) => a.role === key).map(([, a], n) => ({ projectId, id: id(1120 + n),
  roleId: roles[key].id, sessionId: a.sessionId, roleRevisionId: roleRecord(key).currentRevisionId, actorId: "leader-actor", note: "主承载", createdAtUtc: ago(60 * 24 * 8) }));
export const roleRuntime = key => ({ projectId, roleId: roles[key].id, binding: null, history: [], provider: "codex", providerSource: "default",
  availableProviders: ["codex"], providerAvailable: true, selection: { project: true, personal: false, builtin: true, add: [], remove: [] },
  selectionSource: "default", workDirectory: { cwd: "/srv/evoloop/workbench", source: "grant" },
  skills: [{ name: "evoloop-workflow", source: "evoloop", selected: true, reason: "business", description: "业务流程：接手、交付、使用回执",
    location: ".agents/skills/evoloop-workflow", contentHash: null, delivery: "role_context" },
  { name: "frontend-design", source: "project", selected: true, reason: "project", description: "页面设计与走查",
    location: ".claude/skills/frontend-design", contentHash: null, delivery: "role_context" }],
  missing: [], skillsReportedBy: "files", plugins: [], mcpServers: [], notes: [], observedAtUtc: ago(10) });

// ---------- runtime (运行与接入) ----------
const grant = { projectId, actorId, roleId: roles.dev.id, authorizationScope: "前端任务", cwd: "/srv/evoloop/workbench", sandbox: "workspace-write",
  approvalPolicy: "never", networkAccess: true, models: ["gpt-6-sol"] };
export const runtime = () => ({ available: true, error: null, allowedCwds: ["/srv/evoloop/workbench"], grants: [grant] });
// One member is working on t2 and still owns t4, whose prerequisite is t2.
export function teamTaskBlockageIndex() {
  const running = projection(tasks.t2);
  const waiting = { ...projection(tasks.t4), assignment: running.assignment, queueHold: "dependency" };
  return { ...workIndex(false), items: [running, waiting], total: 2, counts: { running: 1, blocked: 1 } };
}
export const runtimeRuns = () => [tasks.t2, tasks.t1].map(t => ({ projectId, id: runIdOf(t), taskId: t.id, taskRevisionId: revisionIdOf(t),
  basisSetId: null, sessionId: agents.dev.sessionId, operationId: runIdOf(t), input: `执行任务：${t.title}`, inputHash: "a",
  state: t.run, version: 3, nativeTurnId: "turn", interruptRequested: false, resultSummary: t.run === "completed" ? "已交付，等待验收" : null,
  actorId: "leader-actor", createdAt: ago(t === tasks.t2 ? 40 : 160), updatedAt: ago(t === tasks.t2 ? 3 : 50) }));
export const orchestrationStatus = () => ({ state: "active", running: true, busy: false, faults: [], lastError: null, observedAt: ago(1) });

// ---------- discussions (分工讨论) ----------
export const discussionId = id(1200);
const discussion = { projectId, id: discussionId, version: 2, kind: "allocation", status: "handed_off", documentId: docs.discussion.id,
  preparedDocumentRevisionId: docs.discussion.rev, currentDocumentRevisionId: docs.discussion.rev, latestDecisionEventId: null,
  goal: { id: id(710), version: 1 }, stage: { id: id(700), version: 2 }, task: { id: tasks.t6.id, revisionId: revisionIdOf(tasks.t6) },
  adoptedDocuments: [{ documentId: docs.map.id, revisionId: docs.map.rev }], question: "验收排队偏长，谁来分担界面验收？",
  options: ["增加一位常驻验收", "设计走查分担界面验收"], authorizationBoundary: "不改验收标准，不跳过独立验收", targetSessionLabel: "统筹",
  targetSessionRef: null, actorId: "leader-actor", createdAt: ago(60 * 5), updatedAt: ago(40), collaboration: null };
const eventBase = { projectId, discussionId, documentRevisionId: docs.discussion.rev, evidence: null, reason: null, choice: null, unresolved: null,
  relookCondition: null, supersedesDecisionEventId: null, decisionEventId: null, target: null, actorId: "leader-actor" };
export const discussionList = kind => ({ items: !kind || kind === "allocation" ? [discussion] : [], nextCursor: null });
export const discussionDetail = discussionKey => discussionKey === discussionId ? discussion : null;
export const discussionEvents = () => [
  { ...eventBase, id: id(1210), version: 1, kind: "prepared", createdAt: ago(60 * 5) },
  { ...eventBase, id: id(1211), version: 2, kind: "handoff", evidence: "统筹已读讨论稿", reason: "交给统筹决定", createdAt: ago(40) },
];
export const allocationRelations = () => ({ items: [], nextCursor: null, resetRequired: false, canonicalSessionKey: null,
  metadata: { generatedAt: ago(1), sourceObservedAt: ago(1), partial: false, limitations: [] } });

// ---------- collaboration receipts (协作回执) ----------
const deliveryRecord = (n, state, reason) => ({ projectId, eventId: id(1250 + n), consumerId: "feishu", operationId: id(1260 + n),
  effectKey: `task:${tasks[`t${n}`].id}`, taskId: tasks[`t${n}`].id, taskVersion: 2, state, fence: 1, leaseOwner: null, leaseUntilUtc: null,
  nextRetryAtUtc: null, lastReason: reason, updatedAtUtc: ago(10 * n) });
export const collaboration = () => ({ configured: true, verifiedAtUtc: ago(60 * 3), error: null,
  deliveries: { items: [deliveryRecord(1, "applied", "已写入飞书任务"), deliveryRecord(2, "unknown", "写入后没有收到回执"), deliveryRecord(3, "pending", null)], nextCursor: null },
  incoming: { items: [], nextCursor: null }, incomingPending: 0 });
