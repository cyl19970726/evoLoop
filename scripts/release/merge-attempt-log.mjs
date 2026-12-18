// Only emit gate-owned fields. GitHub titles, Task reasons, CLI output and errors can contain secrets.
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const fullHead = value => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value) ? value : null;
const requestIdPattern = /^[0-9a-f]{1,24}(?::[0-9a-f]{1,24}){1,8}$/i;
const safeRequestId = value => typeof value === "string" && requestIdPattern.test(value) ? value : null;

export function githubRequestId(response) {
  // gh api --include emits response headers followed by an empty line and the body.
  const [header, body] = String(response ?? "").split(/\r?\n\r?\n/, 2);
  if (body === undefined) return null;
  if (!/^HTTP\/\S+ \d{3}\b/i.test(header)) return null;
  return safeRequestId(/^x-github-request-id:[ \t]*([^\s]+)[ \t]*\r?$/im.exec(header)?.[1]);
}

export function attemptLog(config, repository, entry) {
  const directory = config.automation?.stateDir ?? join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "evoloop", "merge-gate");
  return row => {
    try {
      if (!isAbsolute(directory)) throw Error("relative directory");
      const scope = [config.project, config.apiUrl, repository().toLowerCase(), config.baseBranch];
      const key = createHash("sha256").update(JSON.stringify(scope)).digest("hex");
      mkdirSync(directory, {recursive: true, mode: 0o700});
      const head = fullHead(row.head);
      const line = {
        time: new Date().toISOString(), scope: key, entry, attemptId: row.attemptId ?? randomUUID(),
        pr: row.pr, head, ...(!head && {headReason: "not-observed"}),
        action: row.action, stage: row.stage, sent: row.sent, result: row.result,
        reasons: row.reasons, requestId: safeRequestId(row.requestId),
      };
      if (row.originalAction) {
        Object.assign(line, {originalAction: row.originalAction, originalAttemptId: row.originalAttemptId,
          originalRequestId: safeRequestId(row.originalRequestId), currentHead: fullHead(row.currentHead),
          baseHead: fullHead(row.baseHead)});
      }
      appendFileSync(join(directory, key + ".attempts.jsonl"), JSON.stringify(line) + "\n", {mode: 0o600, flush: true});
    } catch {
      console.error("MERGE_AUDIT_WRITE_FAILED：逐次日志写入失败，请发布负责人检查日志目录与磁盘。");
    }
  };
}

export function githubRefused(response) {
  // Only a definitive status from this write response, never a phrase in a body or later read.
  return /^HTTP\/\S+ (?:400|401|403|404|405|409|412|422)\b[^\n]*\n[\s\S]*?\r?\n/.test(String(response ?? ""));
}

function reasons(result) {
  const categories = new Set();
  for (const text of result?.reasons ?? []) {
    if (/^缺架构|^无法读取开发实例|架构审核/.test(text)) categories.add("architecture-review");
    else if (/^检查|^等待必需检查|^更新后的检查/.test(text)) categories.add("checks");
    else if (/^已验收,但 PR 落后/.test(text)) categories.add("behind");
    else if (/迁移号/.test(text)) categories.add("migration");
    else if (/冲突/.test(text)) categories.add("conflict");
    else if (/是草稿/.test(text)) categories.add("draft");
    else if (/不是打开状态/.test(text)) categories.add("closed");
    else if (/GitHub 尚未允许合并/.test(text)) categories.add("github-blocked");
    else if (/目标分支|目标主干/.test(text)) categories.add("base");
    else if (/头.*变|提交已变/.test(text)) categories.add("head-changed");
    else if (/没有关联|不属于|还没有验收|交付|Task/.test(text)) categories.add("task-or-acceptance");
    else if (/标题/.test(text)) categories.add("title");
    else categories.add(result.unreadable ? "unreadable" : "gate-refused");
  }
  return [...categories];
}

// Each caller records one user or sweep request. An update nested in a merge is a distinct write.
export async function auditRequest(adapter, action, number, work) {
  if (!adapter.audit) return work(adapter);
  let head = null;
  let wroteMerge = false;
  let recovered = false;
  const observed = Object.create(adapter);
  const attemptId = randomUUID();
  observed.attemptIds = {merge: attemptId, update: randomUUID()};
  observed.prView = n => {
    const pr = adapter.prView(n);
    if (n === number && pr.number === number && !wroteMerge) head = fullHead(pr.headRefOid);
    return pr;
  };
  // Append the logical write once, after the intent is durable and before gh can receive it.
  // Losing the process after dispatch then loses only the receipt. Recovery references this attempt.
  function send(kind, n, sha, invoke) {
    const originalAttemptId = observed.attemptIds[kind];
    const common = {pr: n, head: fullHead(sha), reasons: [], requestId: null};
    adapter.audit({...common, attemptId: originalAttemptId, stage: "dispatch", action: kind, sent: null, result: "pending"});
    const receipt = {...common, originalAttemptId, originalAction: kind, stage: "receipt", action: "receipt", sent: null, result: "unknown"};
    try {
      const response = invoke(n, sha);
      receipt.sent = true;
      receipt.result = "submitted";
      receipt.requestId = githubRequestId(response);
      return response;
    } catch (error) {
      if (kind === "update") receipt.requestId = githubRequestId(error.stdout);
      if (kind === "update" && githubRefused(error.stdout)) {
        receipt.result = "refused";
        receipt.reasons = ["github-refused"];
        receipt.sent = true;
      } else if (error.syscall === "spawnSync gh" && ["ENOENT","EACCES"].includes(error.code)) {
        receipt.result = "not-started";
        receipt.sent = false;
      }
      throw error;
    } finally {
      adapter.audit(receipt);
    }
  }
  observed.merge = (n, sha) => {
    wroteMerge = true;
    return send("merge", n, sha, adapter.merge.bind(adapter));
  };
  observed.updateBranch = (n, sha) => send("update", n, sha, adapter.updateBranch.bind(adapter));
  let result;
  let why = [];
  try {
    const out = await work(observed);
    recovered = Boolean(out.recovered);
    if (out.busy) {
      result = "refused";
      why = ["release-lock-busy"];
    } else if (out.headMoved) {
      result = "refused";
      why = ["head-changed"];
    } else if (out.waiting) {
      result = "waiting";
      why = ["original-intent"];
    } else if (out.result?.verdict === "refuse") {
      result = "refused";
      why = reasons(out.result);
    } else if (out.merged) {
      result = out.confirmed ? "merged" : "submitted";
    } else {
      result = "allowed";
    }
    return out;
  } catch (error) {
    result = "refused";
    why = [["head-changed", "original-intent", "state-changed"].includes(error.auditReason) ? error.auditReason : "gate-error"];
    throw error;
  } finally {
    if (!wroteMerge && !recovered) {
      adapter.audit({attemptId, pr: number, head, action, stage: action === "check" ? "check" : "gate",
        sent: false, result, reasons: why, requestId: null});
    }
  }
}
