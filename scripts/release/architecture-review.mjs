import { createHash } from "node:crypto";
import { cliWrite } from "./merge-cli-write.mjs";

export const reviewerRole = "b14ec6d9-348a-4737-96c1-42047d023bd8";

// File boundaries used for a conservative review of production changes. The documentation lists each family.
const riskPaths = [
  ["数据库迁移", /^(?:packages\/adapter-postgres\/(?:migrations|schema)\/|apps\/hub\/(?:migrations\/|src\/migrations\.ts$))/],
  ["发布或合并关卡", /^(?:bin\/merge-gate$|scripts\/(?:release\/|release-drain\.mjs|lib\/(?:release-drain|migration-numbers)\.mjs|check-(?:open-pr-)?migration[^/]*\.mjs)|\.github\/(?:workflows|actions)\/)/],
  ["核心命令或持久状态", /^packages\/(?:core|adapter-postgres)\/src\/(?:index\.ts$|workflow\.ts$|(?:command-policy|required-lines|resubmission-guard)\.ts$|(?:task|session|decision|delivery|ordinary-run-submission|message-groups|native-input|roles|acceptance|orchestration|queues|runtime|team)(?:[./-]|$))/],
  ["跨模块合同", /^(?:packages\/contracts\/src\/|packages\/[^/]+\/(?:src\/index\.ts|package\.json)$|apps\/coordinator\/src\/(?:main|server|merge-review)\.ts$)/],
  ["跨模块入口", /(?:^|\/)(?:routes|ports|[^/]+-ports|contracts)\.[cm]?[jt]s$/],
  ["连接器收发或重试", /^(?:packages\/connector-[^/]+\/src\/|apps\/coordinator\/src\/(?:message-connectors\/|hub\/connector\.ts$)|packages\/adapter-postgres\/src\/(?:connector-|message-connectors\.ts))/],
  ["授权、会话恢复或派发", /^(?:apps\/(?:coordinator|hub)\/src\/(?:auth\.ts|configuration\.ts|project-configuration\/|identity\.ts|hub\/(?:identity|credentials|roots)\.ts|runtime\/(?:recovery-authority|runner|recipient-preflight|session-usability)\.ts|session-messages\/|session-line\/|ordinary-run-submission\/|direct-input\/|acceptance-relay\/|scheduling\/direct-authorization\.ts)|scripts\/prepare-unlimited-message-grants\.mjs)/],
];

export function riskReasons(files) {
  const reasons = new Set();
  for (const file of files) {
    if (/^(?:docs|tests)\//.test(file) || /\.(?:md|css|scss)$/.test(file)) continue;
    if (/(?:^|\/)(?:test|__tests__)\//.test(file) || /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const [reason, path] of riskPaths) if (path.test(file)) reasons.add(reason);
  }
  return [...reasons];
}

export function assessArchitecture({ files, facts, chain, acceptedTask, linked }) {
  const reasons = riskReasons(files);
  const required = new Set(facts.nominatedTasks);
  if (required.size) reasons.push("统筹或需求点名");
  for (const review of facts.reviews) required.add(review.taskId);
  if (facts.reviews.length) reasons.push("已有架构审核记录");
  if (!reasons.length) return { required:false, missing:[] };
  if (acceptedTask) required.add(acceptedTask);
  else if (required.size === 0) for (const id of linked) required.add(id);
  const heads = [];
  for (const entry of chain) {
    heads.push(entry.sha);
    if (!entry.safe) break;
  }
  const blockingVerdicts = [];
  const missing = [...required].filter(taskId => {
    // Facts arrive newest first. A tied negative verdict is conservative.
    const applicable = facts.reviews.filter(record => record.taskId === taskId && heads.includes(record.head));
    const latest = applicable[0];
    const blocked = applicable.find(r => r.at === latest.at && r.passed !== true);
    if (blocked) blockingVerdicts.push(`Task ${taskId} 最近具名结论：${blocked.verdict ?? "未通过"}（${blocked.at}）`);
    return !latest || Boolean(blocked);
  });
  return { required:true, reasons, missing, blockingVerdicts, tasks:[...required], noTask:!required.size };
}

function operationId(parts) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return [h.slice(0,8), h.slice(8,12), "8"+h.slice(13,16), "a"+h.slice(17,20), h.slice(20,32)].join("-");
}

export function requestReview(cli, projectId, repo, leader, pr, taskId) {
  if (!leader) throw Error("开发实例未配置统筹通知接收身份");
  const key = ["merge-gate/architecture", projectId, repo, pr.number, pr.headRefOid, taskId, leader];
  const command = { projectId, operationId:operationId([...key,"operation"]), requestId:operationId([...key,"request"]),
    type:"decision.request.create", requestedFrom:leader, ...(taskId && {taskId}),
    subject:`待架构审核 · ${repo}#${pr.number} ${pr.headRefOid.slice(0,8)}`,
    question:`请安排架构审核职责 ${reviewerRole} 核对 ${repo}#${pr.number} 的提交 ${pr.headRefOid}。` };
  const result = cliWrite(cli, command);
  if (result?.status !== "applied" || result.operationId !== command.operationId || result.entityId !== command.requestId)
    throw Error("待审提示的原操作回执未核实");
}

export async function notifyAwaitingReview(adapter, pr, result) {
  if (!result.awaitingReview) return;
  for (const taskId of result.awaitingReview.tasks) {
    try { await adapter.notifyReview(pr, taskId, result.awaitingReview.leader); }
    catch (error) { result.reasons.push("待架构审核提示未确认：" + error.message); }
  }
}
