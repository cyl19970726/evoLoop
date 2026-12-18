// Both callers run under the release lock. The GitHub branch can still move while we inspect it.
import { buildLineage } from "./merge-lineage.mjs";
import { userInfo } from "node:os";

const sha = value => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);

async function inspectUpdate(adapter, journal, intent, pr) {
  const base = journal.baseBranch;
  if (pr.number !== intent.number || !sha(intent.head) || !sha(pr.headRefOid) || !sha(pr.baseRefOid) ||
      pr.baseRefName !== base || !["OPEN", "MERGED", "CLOSED"].includes(pr.state))
    return {status: "waiting", reason: "证据不足，请核对原 PR、目标分支及完整头。"};
  let status, reason;
  if (pr.state !== "OPEN") {
    status = "closed";
    reason = `GitHub 当前状态 ${pr.state}`;
  } else if (pr.headRefOid === intent.head) {
    return {status: "waiting", reason: intent.rejected ? "仍见原头，原请求已被拒绝，保留回执供核对。" : "仍见原头，等待 GitHub 确认原请求。"};
  } else {
    const chain = await buildLineage(adapter, pr.headRefOid, {maxDepth: Infinity, baseSha: pr.baseRefOid, stopAt: intent.head});
    const last = chain.at(-1);
    if (last?.sha === intent.head) {
      status = "updated";
      reason = "纯主干更新已核实";
    } else if (last?.divergent) {
      status = "conflict";
      reason = `提交 ${last.sha}：${last.why}`;
    } else {
      return {status: "waiting", reason: `证据不足：${last?.why || "未取得完整提交链"}`};
    }
  }
  let fresh;
  try {
    fresh = adapter.prView(intent.number);
    if (journal.intentMatchesDisk && !journal.intentMatchesDisk(intent))
      return {status: "waiting", stale: true, reason: "取证期间持久意图已变化，等待重新核对。"};
  } catch {
    return {status: "waiting", stale: true, reason: "证据不足：无法终读远端 PR 或持久意图，等待重新核对。"};
  }
  if (journal.intent !== intent || fresh.number !== intent.number || fresh.state !== pr.state ||
      fresh.headRefOid !== pr.headRefOid || fresh.baseRefName !== base || fresh.baseRefOid !== pr.baseRefOid)
    return {status: "waiting", reason: "取证期间 PR、目标主干或原意图已变化，等待下一轮重读。"};
  return {status, reason};
}

export async function reconcileUpdate(adapter, journal, intent, pr, resolution) {
  const {status, reason, stale} = await inspectUpdate(adapter, journal, intent, pr);
  const audit = (action, result) => adapter.audit?.({
    action, stage: action, result, sent: false, pr: intent.number, head: intent.head, currentHead: sha(pr.headRefOid) ? pr.headRefOid : null,
    baseHead: sha(pr.baseRefOid) ? pr.baseRefOid : null, originalAction: "update", originalAttemptId: intent.attemptId ?? null,
    originalRequestId: intent.requestId ?? null, requestId: null, reasons: status === "conflict" ? ["head-changed"] : [],
  });
  audit("reconcile", status);
  const details = `${journal.repo} PR #${intent.number} 原更新头 ${intent.head}，当前头 ${pr.headRefOid}，目标主干 ${pr.baseRefName} @ ${pr.baseRefOid}。原尝试 ${intent.attemptId ?? "legacy"}，GitHub 请求号 ${intent.requestId ?? "未知"}。`;
  if (resolution) {
    if (status !== "conflict" || resolution.head !== intent.head || resolution.currentHead !== pr.headRefOid ||
        resolution.baseHead !== pr.baseRefOid || resolution.attempt !== (intent.attemptId ?? "legacy"))
      throw Error(`${details} 处置条件不符，原意图保留。${reason}`);
    journal.archiveUpdate(intent, {...resolution, pr: intent.number, operator: userInfo().username, at: new Date().toISOString()});
    audit("resolve", "archived");
    return;
  }
  if (status === "waiting") {
    const message = `${details} 原分支更新等待核对：${reason}`;
    console.error(message);
    if (!stale) journal.publish(intent.number, intent.taskId, message);
    return;
  }
  if (status === "conflict") {
    const message = `${details} 已改写：${reason}。请发布负责人核对原请求回执、分支更新与后续提交，确认已结算或原写已失效后持锁执行 resolve-update（见开发规范）。`;
    journal.publish(intent.number, intent.taskId, message);
    throw Object.assign(Error(message), {auditReason: "head-changed"});
  }
  journal.publish(intent.number, intent.taskId, `${details} ${reason}。原更新回执：${intent.submitted ? "已受理" : intent.rejected ? "已拒绝" : "未知"}。`);
  if (status === "updated" && journal.finishUpdate) journal.finishUpdate(intent, pr.headRefOid);
  else journal.remember(null);
}

export function updateResolution(values) {
  const {pr, attempt, head, disposition, evidence, execute} = values;
  const currentHead = values["current-head"], baseHead = values["base-head"];
  if (!execute || !/^\d+$/.test(pr ?? "") || ![head,currentHead,baseHead].every(sha) || head === currentHead ||
      !(attempt === "legacy" || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(attempt ?? "")) ||
      !["settled","superseded"].includes(disposition) || !/^[0-9a-f]{64}$/i.test(evidence ?? ""))
    throw Error("resolve-update 需要 --execute、--pr、--attempt、--head、--current-head、--base-head、--disposition settled|superseded 和 --evidence 证据摘要");
  return {pr: Number(pr), attempt, head, currentHead, baseHead, disposition, evidence};
}
