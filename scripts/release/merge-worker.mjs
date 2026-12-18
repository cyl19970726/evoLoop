// One invocation is one timer tick. All writes run on the release host under the same lock as manual merges.
import { auditRequest, githubRequestId } from "./merge-attempt-log.mjs";
import { reconcileUpdate } from "./merge-update-intent.mjs";
import { notifyAwaitingReview } from "./architecture-review.mjs";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";

export async function withReleaseLock(directory, work) {
  // The directory inode is stable across atomic config replacements. Closing the pipe releases the kernel lock.
  const locker = spawn("python3", ["-c", [
    "import fcntl, os, sys",
    "fd = os.open(sys.argv[1], os.O_RDONLY)",
    "try: fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)",
    "except BlockingIOError: sys.exit(75)",
    "print('locked', flush=True)",
    "sys.stdin.buffer.read()",
  ].join("\n"), directory], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(locker, "exit");
  // Consume spawn failures as well as early exits.
  const ready = await Promise.race([once(locker.stdout, "data").then(([data]) => data.toString().trim() === "locked"),
    exited.then(([code]) => { if (code === 75) return false; throw Error("无法取得发布主机合并锁"); })]);
  if (!ready) return { busy: true };
  try { return await work(); }
  finally { locker.stdin.end(); await exited; }
}

const requiredChecks = ["app", "unit", "integration", "docs", "browser"];
export function requiredCheckProblems(pr) {
  const issues = [];
  for (const name of requiredChecks) {
    const matches = (pr.statusCheckRollup ?? []).filter(c => (c.name ?? c.context) === name);
    if (!matches.length || matches.some(c => (c.conclusion || c.state) !== "SUCCESS")) issues.push("等待必需检查通过：" + name);
  }
  return issues;
}
export function automationProblems(pr, result) {
  const issues = requiredCheckProblems(pr);
  if (!["CLEAN","BEHIND"].includes(pr.mergeStateStatus)) issues.push("GitHub 尚未允许合并：" + pr.mergeStateStatus);
  if (!result.accepted) return issues;
  if (result.accepted.observer !== "dev-check") issues.push("缺少 dev-check 对当前交付的 used");
  return issues;
}

// Save changes before handing an operation to another process. Retried document writes use the original operation ID.
function stableId(parts) {
  const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), "8" + hex.slice(13, 16), "a" + hex.slice(17, 20), hex.slice(20, 32)].join("-");
}

export function releaseState(config, adapter, {replayReport = true} = {}) {
  const { stateDir, mirror } = config.automation ?? {};
  if (!config.repo || !isAbsolute(stateDir ?? "") || !isAbsolute(mirror ?? ""))
    throw Error("部署配置须指定 repo、automation.stateDir 和已登记的绝对镜像目录 mirror");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const scope = [config.project, config.apiUrl, config.repo, config.baseBranch];
  const file = join(stateDir, stableId(scope) + ".json");
  function readSnapshot() {
    try { return readFileSync(file, "utf8"); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  let snapshot = readSnapshot();
  let state = snapshot === null ? {reports: {}, intent: null, pendingReport: null} : JSON.parse(snapshot);
  function requireSnapshot() {
    if (readSnapshot() !== snapshot)
      throw Object.assign(Error("持久意图已变化，本轮停止，下轮从磁盘重新核对。"), {auditReason:"state-changed"});
  }
  function save(next = state) {
    requireSnapshot();
    const bytes = JSON.stringify(next);
    writeFileSync(file + ".tmp", bytes, {mode: 0o600, flush: true});
    requireSnapshot();
    renameSync(file + ".tmp", file);
    state = next;
    snapshot = bytes;
  }
  function writePendingReport() {
    const command = state.pendingReport;
    if (!command) return;
    requireSnapshot();
    const receipt = adapter.write(command);
    if (receipt.status !== "applied" || receipt.operationId !== command.operationId ||
        receipt.entityId !== command.documentId || receipt.version !== (command.expectedVersion ?? 0) + 1)
      throw Error("合并进度写入后未取得对应回执");
    state.reports[command.documentId] = { version: receipt.version, body: command.body };
    state.pendingReport = null;
    save();
  }
  // A crash can leave the service one version ahead even if GitHub's status has since changed.
  if (replayReport) writePendingReport();
  return {
    baseBranch: config.baseBranch,
    repo: config.repo,
    get intent() { return state.intent; },
    intentMatchesDisk(intent) {
      return state.intent === intent && readSnapshot() === snapshot;
    },
    finishUpdate(intent, currentHead) {
      requireSnapshot();
      if (state.intent !== intent) throw Error("待核更新意图已变");
      save({...state, intent: null, updatedHeads: {...state.updatedHeads, [intent.number]: currentHead}});
    },
    needsUpdateChecks(number, head) { return state.updatedHeads?.[number] === head; },
    archiveUpdate(intent, resolution) {
      // Only the release identity that owns the private recovery directory can dispose an intent.
      const directory = statSync(stateDir);
      if (directory.uid !== process.geteuid() || (directory.mode & 0o022))
        throw Error("处置须由持久目录的发布身份执行，并须移除组或其他身份的目录写权限");
      if (!this.intentMatchesDisk(intent)) throw Error("持久意图已变，请重新核对");
      save({...state, intent: null, resolvedUpdates: [...(state.resolvedUpdates ?? []), {intent, resolution}]});
    },
    alreadyResolved(resolution) {
      return state.resolvedUpdates?.some(record => Object.entries(resolution)
        .every(([key,value]) => record.resolution[key] === value));
    },
    remember(intent) {
      save({...state, intent});
    },
    publish(number, taskId, body) {
      const documentId = stableId([...scope, number, taskId]);
      const previous = state.reports[documentId];
      if (previous?.body === body) return;
      const operationId = stableId([documentId, previous?.version ?? 0, body]);
      const common = { projectId: config.project, operationId, documentId, body };
      state.pendingReport = previous
        ? { ...common, type: "document.revise", expectedVersion: previous.version, reason: "合并状态变化" }
        : { ...common, type: "document.create", kind: "report", title: `合并进度 · ${config.repo} #${number}`,
            ...(taskId && { origin: {taskId} }) };
      save();
      writePendingReport();
    },
    refresh(number, commit) {
      const git = (...args) => execFileSync("git", ["-C", mirror, ...args], {encoding: "utf8"});
      const bare = git("rev-parse", "--is-bare-repository").trim() === "true";
      const baseRef = "refs/remotes/origin/" + config.baseBranch;
      git("fetch", "--atomic", "origin", "refs/heads/" + config.baseBranch + ":" + baseRef,
        "+refs/pull/" + number + "/head:refs/evoloop/pull/" + number + "/head",
        ...(bare ? ["refs/heads/" + config.baseBranch + ":refs/heads/" + config.baseBranch] : []));
      git("merge-base", "--is-ancestor", commit, baseRef);
    },
  };
}

export async function finishIntent(adapter, journal) {
  const intent = journal.intent;
  if (!intent) return;
  let pr;
  try {
    pr = adapter.prView(intent.number);
    if (pr.number !== intent.number || !/^[a-f0-9]{40}$/i.test(pr.headRefOid)) throw Error("incomplete PR");
  } catch {
    adapter.audit?.({pr: intent.number, head: intent.head, action: "reconcile", stage: "reconcile", sent: false,
      originalAction: intent.kind === "update" ? "update" : "merge", originalAttemptId: intent.attemptId ?? null,
      originalRequestId: intent.requestId ?? null, result: "waiting", reasons: ["unreadable"], requestId: null});
    throw Error(`证据不足：无法核对原 PR #${intent.number} 的完整头提交，保留原请求 ${intent.head}。`);
  }
  const record = (result, reasons = []) => adapter.audit?.({
    pr: intent.number, head: intent.head, currentHead: pr.headRefOid, action: "reconcile",
    originalAction: intent.kind === "update" ? "update" : "merge", stage: "reconcile", sent: false,
    originalAttemptId: intent.attemptId ?? null, originalRequestId: intent.requestId ?? null, result, reasons, requestId: null,
  });
  if (intent.kind === "update") {
    await reconcileUpdate(adapter, journal, intent, pr);
    return;
  }
  if (pr.state === "MERGED") {
    if (pr.headRefOid !== intent.head || !pr.mergeCommit?.oid || !pr.mergedAt)
      throw Error("待记合并事实与 GitHub 头不一致，需发布方核对 PR #"+intent.number);
    record("merged");
    journal.refresh(intent.number, pr.mergeCommit.oid);
    journal.publish(intent.number,intent.taskId,
      `PR #${intent.number} 已合并。\n\n头提交 ${intent.head}\n\n合并提交 ${pr.mergeCommit.oid}\n\n合并时间 ${pr.mergedAt}\n\n项目镜像已刷新。`);
  } else if (pr.state === "OPEN" && pr.headRefOid === intent.head) {
    record(intent.rejected ? "refused" : "waiting", [intent.rejected ? "github-refused" : "original-intent"]);
    const status = intent.rejected ? `GitHub 已拒绝原合并请求（请求号 ${intent.requestId ?? "未知"}）`
      : intent.submitted ? "已请求合并" : "原合并请求回执未知";
    journal.publish(intent.number, intent.taskId, `PR #${intent.number} · ${intent.head} ${status}。${intent.rejected ? "保留原意图供发布负责人核对。" : "等待 GitHub 确认。"}`);
    return;
  } else if (!["OPEN", "CLOSED"].includes(pr.state)) throw Error("无法核对上一次合并结果");
  if (pr.state !== "MERGED") {
    record("refused", [pr.state === "CLOSED" ? "closed" : "head-changed"]);
    journal.publish(intent.number, intent.taskId,
      `PR #${intent.number} 原头 ${intent.head} 未合并。GitHub 状态 ${pr.state}，当前头 ${pr.headRefOid}。`);
  }
  journal.remember(null);
  if (pr.state === "MERGED") return intent.number;
}

export async function sweep({ adapter, journal, baseBranch, checkPr, mergePr }) {
  await finishIntent(adapter, journal);
  if (journal.intent) return { merged: false, waiting: journal.intent.number };

  const ids = adapter.taskIds();
  const options = { automatic: true, updateBranch: true };
  const ready = [];
  for (const number of adapter.openNumbers().sort((a, b) => a - b)) {
    const args = { adapter, number, baseBranch, options, taskIds: ids };
    let checked;
    try {
      checked = await auditRequest(adapter, "check", number, observed => checkPr({...args, adapter:observed}));
    } catch (error) {
      journal.publish(number, null, `PR #${number} 无法核对候选：${String(error.message).split("\n")[0]}`);
      continue;
    }
    const { pr, result } = checked;
    await notifyAwaitingReview(adapter, pr, result);
    const taskId = result.accepted?.taskId ?? result.linkedTaskId ?? null;
    const body = result.reasons.join("\n") || "条件已齐，等待串行合并。";
    journal.publish(number, taskId, pr.headRefOid ? `PR #${number} · ${pr.headRefOid}\n\n${body}` : body);
    if (result.verdict === "allow" || result.canUpdate) ready.push({args: {...args, previousReviewNotice: result.reviewNotice}, taskId});
  }
  for (const {args, taskId} of ready) {
    const outcome = await auditRequest(adapter, "merge", args.number, observed =>
      mergeWithJournal({adapter:observed, journal, mergePr, args:{...args, adapter:observed}, progressTaskId:taskId}));
    if (outcome.merged || outcome.waiting || outcome.branchUpdated) return outcome;
  }
  return {merged: false};
}

export async function mergeWithJournal({ adapter, journal, mergePr, args, progressTaskId }) {
  let outcome;
  try {
    outcome = await mergePr({ ...args, execute: true,
      options: {...args.options, requireUpdatedHeadChecks: true, needsUpdateChecks: journal.needsUpdateChecks},
      beforeMerge: intent => journal.remember({...intent, attemptId: adapter.attemptIds?.merge ?? null}),
      beforeUpdate: intent => journal.remember({...intent, attemptId: adapter.attemptIds?.update ?? null}),
      writeSubmitted: response => journal.remember({...journal.intent, submitted: true, requestId: githubRequestId(response)}),
      reconcileUpdate: async () => {
        await finishIntent(adapter, journal);
        return !journal.intent;
      },
    });
  } catch (error) {
    const intent = journal.intent;
    if (!intent || error.auditReason) throw error;
    // execFileSync reports a spawn failure before gh starts. Other errors can arrive after GitHub acted.
    if (error.writeDidNotStart) {
      journal.remember(null);
      journal.publish(intent.number, intent.taskId, `PR #${intent.number} · ${intent.head} 未能启动 gh，下轮重新核对。`);
    } else if (error.githubWriteRefused) {
      journal.remember({...intent, rejected: true, requestId: error.githubWriteRequestId});
      journal.publish(intent.number, intent.taskId, `PR #${intent.number} · ${intent.head} GitHub 已拒绝本次请求，原意图保留供核对。`);
    } else {
      if (error.githubWriteRequestId) journal.remember({...intent, requestId: error.githubWriteRequestId});
      journal.publish(intent.number, intent.taskId, `PR #${intent.number} · ${intent.head} 原${intent.kind === "update" ? "分支更新" : "合并"}请求回执未知，等待 GitHub 确认。`);
    }
    throw error;
  }
  if (outcome.merged) {
    if (!journal.intent?.submitted) journal.remember({ ...journal.intent, submitted: true });
    const completed = await finishIntent(adapter, journal);
    if (journal.intent) return { ...outcome, merged: false, waiting: args.number };
    if (completed === args.number) return {...outcome, confirmed:true};
    const reason = "GitHub 核对结果为原头未合并，原意图已结清。";
    (args.log ?? console.log)(reason);
    return {...outcome, merged: false, result: {...outcome.result, verdict: "refuse", reasons: [reason]}};
  } else if (args.options.automatic) {
    const { result } = outcome;
    journal.publish(args.number, progressTaskId ?? result.accepted?.taskId ?? result.linkedTaskId ?? null,
      `PR #${args.number}\n\n${outcome.headMoved ? "提交已变，等待重新核对。" : result.reasons.join("\n")}`);
  }
  return outcome;
}
