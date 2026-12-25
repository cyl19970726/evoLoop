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
  // What the five required checks run, and how strict they are. The workflows themselves stand above. How long each browser test took only
  // says which group it runs in.
  ["检查怎么跑", /^(?:package\.json$|\.oxlintrc\.json$|scripts\/(?:check-|test-|lib\/(?!browser-test-times\.json$)|docs\/)|apps\/workbench\/bundle-budget\.json$)/],
];
const testFile = /(?:(?:^|\/)(?:tests?|__tests__)\/.*|\.(?:spec|test))\.[cm]?[jt]sx?$/;

export function riskReasons(files, deleted = []) {
  const reasons = new Set();
  // A whole test taken away loosens the checks as much as a change of the command that runs it.
  if (deleted.some(file => testFile.test(file))) reasons.add("检查怎么跑");
  for (const file of files) {
    if (/^(?:docs|tests)\//.test(file) || /\.(?:md|css|scss)$/.test(file)) continue;
    if (/(?:^|\/)(?:test|__tests__)\//.test(file) || /\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file)) continue;
    for (const [reason, path] of riskPaths) if (path.test(file)) reasons.add(reason);
  }
  return [...reasons];
}

const oneMoreLine = "结论那一行照写，紧接着另起一行：放松检查：没有；或者 放松检查：有，哪一道；或者 放松检查：说不准，为什么。";

/** `named`: for a Task that goes by itself the review must also say, in a line of its own, whether any check is loosened. */
export function assessArchitecture({ files, deleted, facts, chain, acceptedTasks, linked, named = false }) {
  const reasons = riskReasons(files, deleted);
  const required = new Set(facts.nominatedTasks);
  if (required.size) reasons.push("统筹或需求点名");
  for (const review of facts.reviews) required.add(review.taskId);
  if (facts.reviews.length) reasons.push("已有架构审核记录");
  if (!reasons.length) return { required:false, missing:[], relaxed:[], unsaid:[] };
  if (acceptedTasks.length) for (const id of acceptedTasks) required.add(id);
  else if (required.size === 0) for (const id of linked) required.add(id);
  const heads = [];
  for (const entry of chain) {
    heads.push(entry.sha);
    if (!entry.safe) break;
  }
  const blockingVerdicts = [], relaxed = [], unsaid = [];
  const missing = [...required].filter(taskId => {
    // Facts arrive newest first. A tied negative verdict is conservative.
    const applicable = facts.reviews.filter(record => record.taskId === taskId && heads.includes(record.head));
    const latest = applicable[0];
    const blocked = applicable.find(r => r.at === latest.at && r.passed !== true);
    if (blocked) blockingVerdicts.push(`Task ${taskId} 最近具名结论：${blocked.verdict ?? "未通过"}（${blocked.at}）`);
    if (!latest || blocked) return true;
    const lines = applicable.filter(r => r.at === latest.at).flatMap(r => r.relaxed ?? []);
    relaxed.push(...lines);
    if (!named || lines.length) return false;
    unsaid.push(taskId);
    blockingVerdicts.push(`Task ${taskId} 的架构审没写“放松检查”那一行。${oneMoreLine}`);
    return true;
  });
  return { required:true, reasons, missing, relaxed, unsaid, blockingVerdicts, tasks:[...required], noTask:!required.size };
}

function operationId(parts) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return [h.slice(0,8), h.slice(8,12), "8"+h.slice(13,16), "a"+h.slice(17,20), h.slice(20,32)].join("-");
}

// An absent journal row may still be in flight. Only a confirmed refusal of
// this exact command can advance the attempt number.
function noticeReceipt(cli, command) {
  let row;
  try {
    row = cli("get", `/api/projects/${command.projectId}/operations/${command.operationId}`);
  } catch (error) {
    let failure;
    try { failure = JSON.parse(String(error.stderr).trim().split("\n").at(-1)).error; } catch { /* preserve the CLI error */ }
    if (error.status === 1 && failure?.status === 404 && failure.code === "OPERATION_NOT_FOUND") return null;
    throw error;
  }
  // The decision command has flat fields and an empty options array. Match
  // WorkflowService's canonical hash, including the CLI's default options.
  const ordered = Object.fromEntries(Object.keys(command).sort().map(key => [key, command[key]]));
  const packet = JSON.stringify({actorId: row?.actorId, command: ordered});
  const hash = createHash("sha256").update(packet).digest("hex");
  if (row?.projectId !== command.projectId || row.id !== command.operationId ||
      row.commandType !== command.type || row.commandHash !== hash || row.result?.operationId !== command.operationId)
    throw Error("待审提示的操作回执与原命令不符");
  return row.result;
}

/** `unsaid`: it was reviewed, and only that line is missing. That is another request: the first one has been answered by the review. */
export function requestReview(cli, projectId, repo, leader, pr, taskId, unsaid = false) {
  if (!leader) throw Error("开发实例未配置统筹通知接收身份");
  const key = ["merge-gate/architecture", projectId, repo, pr.number, pr.headRefOid, taskId, leader, ...unsaid ? ["relaxed"] : []];
  const requestId = operationId([...key, "request"]);
  function readAttempt(index) {
    const operationKey = [...key, "operation"];
    if (index > 0) operationKey.push(index);
    const command = {
      projectId, operationId: operationId(operationKey), requestId, type: "decision.request.create",
      requestedFrom: leader, ...(taskId && {taskId}), options: [],
      subject: `${unsaid ? "架构审核差一行" : "待架构审核"} · ${repo}#${pr.number} ${pr.headRefOid.slice(0,8)}`,
      question: unsaid ? `${repo}#${pr.number} 的提交 ${pr.headRefOid} 审过了，差“放松检查”那一行，不补不会合。请架构审核职责 ${reviewerRole} 再交一份。${oneMoreLine}`
        : `请安排架构审核职责 ${reviewerRole} 核对 ${repo}#${pr.number} 的提交 ${pr.headRefOid}。`,
    };
    const receipt = noticeReceipt(cli, command);
    return {command, receipt, retryable: receipt?.status === "rejected" && receipt.code === "INVALID_DECIDER"};
  }

  // Rejections form an immutable prefix. Bound it, then find its end without
  // scanning the entire history every time the worker wakes up.
  let attempt = readAttempt(0);
  if (attempt.retryable) {
    let lower = 0, upper = 1;
    attempt = readAttempt(upper);
    while (attempt.retryable) {
      lower = upper;
      upper *= 2;
      attempt = readAttempt(upper);
    }
    while (upper - lower > 1) {
      const middle = lower + Math.floor((upper - lower) / 2);
      const probe = readAttempt(middle);
      if (probe.retryable) lower = middle;
      else {
        upper = middle;
        attempt = probe;
      }
    }
  }
  const result = attempt.receipt ?? cliWrite(cli, attempt.command);
  if (result?.status !== "applied" || result.operationId !== attempt.command.operationId || result.entityId !== requestId)
    throw Error(`待审提示的原操作回执未核实${result?.code ? "：" + result.code : ""}`);
}

export async function notifyAwaitingReview(adapter, pr, result) {
  if (!result.awaitingReview) return;
  for (const taskId of result.awaitingReview.tasks) {
    try { await adapter.notifyReview(pr, taskId, result.awaitingReview.leader, result.awaitingReview.unsaid?.includes(taskId) ?? false); }
    catch (error) { result.reasons.push("待架构审核提示未确认：" + error.message); }
  }
}
