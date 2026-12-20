#!/usr/bin/env node
// Merge entry that refuses to merge a Task's PR without an acceptance pass for its CURRENT head, and
// lists PRs that are accepted and waiting to be merged. Read-only unless `merge --execute` is given.
//
// Merge-boundary Tasks use the latest fixed PR URL and full revision. Legacy text mapping is described below.
//   PR -> Task:     Task ids written in the PR description (8+ hex or a full UUID), resolved against the project.
//   PR head -> Delivery: the Delivery text (technicalEvidence/reason) must name "#<PR number> <head commit prefix>",
//                   e.g. "#339 bb46b90a". A later push changes the head, so an older Delivery no longer matches.
//   Acceptance:     the latest Observation on that Delivery must be `used`, signed by the Task's designated
//                   consumer, and not by the Delivery's own submitter.
// The deployment owns the acceptance origin, project and CLI. All commands read the same fixed config.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cliWrite } from "./merge-cli-write.mjs";
import { notifyAwaitingReview, assessArchitecture, requestReview, reviewerRole } from "./architecture-review.mjs";
import { describeOpenPrConflicts, openPrMigrationConflicts } from "../lib/migration-numbers.mjs";
import { checkedPrFiles, readOpenPrState } from "../check-open-pr-migrations.mjs";

import { automationProblems, finishIntent, mergeWithJournal, releaseState, requiredCheckProblems, sweep } from "./merge-worker.mjs";
import { pullRequestBinding, pullRequestUrl } from "../../packages/contracts/src/pull-request.ts";

import { reconcileUpdate, updateResolution } from "./merge-update-intent.mjs";
import { attemptLog, auditRequest, githubRefused, githubRequestId } from "./merge-attempt-log.mjs";
import { buildLineage } from "./merge-lineage.mjs";
import { formatMergeQueue, mergeStateDirectory, readMergeQueue, withMergeQueue } from "./merge-queue.mjs";
export { buildLineage };

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function loadConfig(text, path) {
  const real = (() => { try { return realpathSync(path); } catch { return resolve(path); } })();
  if (!isAbsolute(path) || real.startsWith(repoRoot + sep)) throw new Error("Merge config must be an absolute path outside the repository");
  const config = JSON.parse(text);
  if (!Array.isArray(config.cli) || !config.cli.length || config.cli.some(part => typeof part !== "string") || !isAbsolute(config.cli[0])) throw new Error("config.cli must be an argv array starting with an absolute path");
  if (!/^[0-9a-f-]{36}$/i.test(config.project ?? "")) throw new Error("config.project must be the project UUID");
  if (!URL.canParse(config.apiUrl)) throw new Error("config.apiUrl must be the development instance HTTP(S) origin");
  const api = new URL(config.apiUrl);
  if (!["http:", "https:"].includes(api.protocol) || ![api.origin, api.origin + "/"].includes(config.apiUrl))
    throw new Error("config.apiUrl must be the development instance HTTP(S) origin");
  return { baseBranch: "main", mergeMethod: "merge", ...config, apiUrl: api.origin };
}

const HEX = "[0-9a-fA-F]";
/** Task id candidates written in a PR description: full UUIDs and 8-hex prefixes after a "Task" word. */
export function taskReferences(body = "") {
  const found = new Set();
  for (const match of body.matchAll(new RegExp(`\\b(${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12})\\b`, "g"))) found.add(match[1].toLowerCase());
  for (const match of body.matchAll(new RegExp(`task[^0-9a-zA-Z]{0,12}(${HEX}{8})\\b(?!-)`, "gi"))) found.add(match[1].toLowerCase());
  return [...found];
}

/** Resolve references to project Task ids (a reference may be a Document id or a prefix of nothing). */
export function resolveTasks(references, taskIds) {
  const ids = taskIds.map(id => id.toLowerCase());
  return [...new Set(references.flatMap(ref => ids.filter(id => id === ref || (ref.length === 8 && id.startsWith(ref)))))];
}

/**
 * How far after "#N" a commit prefix still counts as written about that PR. A rebase delivery names main's commit first and the new
 * head after it ("#414 rebased onto main 01cf998f, migration 105 kept, all five CI checks green on head 8c8010f" puts the head
 * 64 characters in), so 40 characters missed it; 120 covers a sentence of that shape and stops well before the next sentence.
 */
export const CLAIM_WINDOW = 120;

/**
 * "(#339, bb46b90a)" pairs written in Delivery text: every commit prefix in the window after a PR number (up to the next "#N", a line
 * end, or CLAIM_WINDOW characters), each one a candidate. Only a candidate that is the PR's head, or on its update chain, is ever used
 * (sameCommit against the lineage), so main's commit in the same sentence never matches and cannot be mistaken for the head.
 */
export function deliveryClaims(text = "") {
  const claims = [];
  for (const match of text.matchAll(/#(\d+)([^#\n]*)/g)) {
    const window = match[2].slice(0, CLAIM_WINDOW);
    for (const commit of window.matchAll(/\b([0-9a-f]{7,40})\b/g)) claims.push({ pr: Number(match[1]), commit: commit[1] });
  }
  return claims;
}

const docsOnly = files => files.length > 0 && files.every(file => file.startsWith("docs/") || /\.md$/i.test(file));
const nonDocs = files => files.filter(file => !(file.startsWith("docs/") || /\.md$/i.test(file)));
const TERMINAL_OK = ["SUCCESS", "SKIPPED", "NEUTRAL"];
const stateOf = check => (check.conclusion || check.state || check.status || "unknown").toUpperCase();
const RUNNING = ["IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "REQUESTED", "EXPECTED"];

export function checksProblem(rollup = []) {
  // A running CheckRun has conclusion "" and a status; a StatusContext has only a state.
  return rollup.filter(check => !TERMINAL_OK.includes(stateOf(check))).map(check => `${check.name ?? check.context}: ${stateOf(check).toLowerCase()}`);
}

/** Checks of a head after an update: still running (or not started yet) versus finished and not successful. */
export function checksProgress(rollup = []) {
  if (!rollup.length) return { running: ["(检查还没有开始)"], failed: [] };
  return {
    running: rollup.filter(check => RUNNING.includes(stateOf(check))).map(check => `${check.name ?? check.context}: ${stateOf(check).toLowerCase()}`),
    failed: rollup.filter(check => !TERMINAL_OK.includes(stateOf(check)) && !RUNNING.includes(stateOf(check))).map(check => `${check.name ?? check.context}: ${stateOf(check).toLowerCase()}`),
  };
}

const short = sha => (sha ?? "").slice(0, 8);

const sameCommit = (claim, sha) => (sha ?? "").toLowerCase().startsWith(claim.toLowerCase());

// GitHub supplies pr.url for the repository selected by the deployment.
function namesPullRequest(delivery, pr) {
  const url = pr.url && pullRequestUrl(pr.url);
  return Boolean(url && delivery.artifactRef && pullRequestUrl(delivery.artifactRef) === url);
}

function latestDeliveryForPr(data, pr) {
  return [...data.deliveries].reverse().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).find(delivery =>
    namesPullRequest(delivery, pr) || deliveryClaims(`${delivery.technicalEvidence ?? ""}\n${delivery.reason ?? ""}`).some(claim => claim.pr === pr.number));
}

function deliveryForMergedTask(data, pr) {
  if (data.proposal?.completionBoundary !== "merged") return null;
  // The task API returns deliveries in task revision order, including failed attempts.
  const delivery = data.deliveries.at(-1);
  const binding = pullRequestBinding(data.deliveries);
  if (binding.problem) return { problem: binding.problem };
  const prUrl = pr.url && pullRequestUrl(pr.url);
  if (!delivery || !prUrl || binding.url !== prUrl || pullRequestUrl(delivery.artifactRef) !== prUrl)
    return { problem: "最新交付须指向本仓库的这个 PR" };
  if (!data.task.currentRevisionId || delivery.taskRevisionId !== data.task.currentRevisionId)
    return { problem: "最新交付不属于当前任务修订，请按当前验收条件交付并验收" };
  if (delivery.technicalResult !== "passed") return { problem: "最新交付的技术检查未通过" };
  if (!/^[0-9a-f]{40}$/i.test(delivery.artifactRevision)) return { problem: "最新交付缺少完整的头提交" };
  return { delivery, head: delivery.artifactRevision.toLowerCase() };
}

/** Does anything the Deliveries say about this PR need to be located in the head's history? */
export function needsLineage({ pr, tasks, options = {} }) {
  for (const data of tasks.values()) {
    const fixed = deliveryForMergedTask(data, pr);
    if (fixed?.head && fixed.head !== pr.headRefOid.toLowerCase()) return true;
  }
  if (options.automatic) {
    return [...tasks.values()].some(data => {
      const delivery = latestDeliveryForPr(data, pr);
      return delivery && namesPullRequest(delivery, pr) && /^[0-9a-f]{40}$/i.test(delivery.artifactRevision) &&
        delivery.artifactRevision.toLowerCase() !== pr.headRefOid.toLowerCase();
    });
  }
  if (options.manual?.anchor) return true;
  const claims = [...tasks.values()].flatMap(data => data.deliveries).flatMap(delivery =>
    deliveryClaims(`${delivery.technicalEvidence ?? ""}\n${delivery.reason ?? ""}`)).filter(claim => claim.pr === pr.number);
  return claims.length > 0 && !claims.some(claim => sameCommit(claim.commit, pr.headRefOid));
}

/**
 * Decide whether `pr` may be merged. `tasks` maps Task id -> the Task read (task, deliveries, observations, proposal).
 * `lineage` is the head's history from buildLineage (index 0 = current head); without it only the head itself counts.
 * Returns { verdict: "allow"|"refuse", via, reasons, warnings, accepted?, needsUpdate? }.
 */
export function evaluatePr({ pr, files, tasks, taskIds, options = {}, baseBranch = "main", lineage }) {
  const reasons = [], warnings = [];
  if (pr.state !== "OPEN") reasons.push(`PR #${pr.number} 不是打开状态(${pr.state})`);
  if (pr.isDraft) reasons.push(`PR #${pr.number} 是草稿`);
  if (pr.baseRefName !== baseBranch) reasons.push(`PR #${pr.number} 的目标分支是 ${pr.baseRefName},不是 ${baseBranch}`);
  const checks = checksProblem(pr.statusCheckRollup);
  if (checks.length) reasons.push(`检查没有全部通过: ${checks.join("; ")}`);

  const linked = resolveTasks(taskReferences(pr.body), taskIds);
  const head = (pr.headRefOid ?? "").toLowerCase();
  const chain = lineage?.length ? lineage : [{ sha: head, safe: false, why: "" }];
  const manual = options.manual;
  const candidates = manual?.taskId ? [manual.taskId.toLowerCase()] : linked;
  let accepted = null;
  const taskNotes = [];

  /** Walk down from the head to index `at`: every commit above it must be a proven update of main. */
  const stopped = chain.at(-1) && !chain.at(-1).safe && chain.at(-1).why ? `;更新链在 ${chain.at(-1).why} 处中断` : "";
  const pathProblem = at => {
    for (let index = 0; index < at; index += 1) if (!chain[index].safe) return `头 ${short(head)} 之上的提交不是只把 main 合进来的更新(${chain[index].why || short(chain[index].sha)}),作者新增了内容,需重新交付和验收`;
    return null;
  };

  const acceptance = (id, data, delivery, at) => {
    const consumer = data.proposal?.consumer;
    const where = `Task ${id.slice(0, 8)} 的交付 ${delivery.id.slice(0, 8)}`;
    const problem = pathProblem(at);
    if (problem) return { note: `${where}对应 ${short(chain[at].sha)},但${problem}` };
    // The task read preserves the service's persistent write order. A later observation by any permitted
    // observer wins, so a non-used result cannot be hidden by looking only at the designated consumer.
    const latest = data.observations.filter(item => item.deliveryId === delivery.id).at(-1);
    if (!latest) return { note: `${where}对应 ${short(chain[at].sha)},但还没有验收观察(约定验收者是 ${consumer ?? "未指定"}，需签 used)` };
    if (latest.result !== "used") return { note: `${where}的最新观察是 ${latest.result}(${latest.observer}, ${latest.createdAt}),不是 used` };
    if (consumer && latest.observer !== consumer) return { note: `${where}的 used 由 ${latest.observer} 签,约定验收者是 ${consumer}` };
    if (options.automatic && (consumer !== "dev-check" || latest.observer !== consumer ||
        latest.actorId !== consumer || latest.observerKind !== "agent" || !delivery.submittedByActorId?.trim()))
      return { note: `${where}缺少可核实的提交者或 dev-check 本人的独立验收签名` };
    if (data.proposal?.acceptanceMode === "human_required" && (latest.observerKind !== "human" || latest.actorId !== consumer))
      return { note: `${where}缺少具名使用者本人的签名` };
    if (data.proposal?.completionBoundary === "merged" && (!consumer || !delivery.submittedByActorId ||
        latest.actorId !== consumer || (data.proposal.acceptanceMode === "independent_agent" && latest.observerKind !== "agent")))
      return { note: `${where}缺少独立验收者本人的签名或交付者身份` };
    if (latest.observer === delivery.submittedByActorId) return { note: `${where}的 used 与提交者同为 ${latest.observer},不是独立验收` };
    return { accepted: { taskId: id, deliveryId: delivery.id, observer: latest.observer, observerKind: latest.observerKind, passedAt: latest.createdAt, title: data.task.title, headSha: chain[at].sha, updated: at > 0 } };
  };

  const linkedMergeTasks = linked.filter(id => tasks.get(id)?.proposal?.completionBoundary === "merged");
  const mergeTasks = candidates.filter(id => tasks.get(id)?.proposal?.completionBoundary === "merged");
  if (manual?.taskId && linkedMergeTasks.length && !linkedMergeTasks.includes(manual.taskId.toLowerCase()))
    reasons.push("该 PR 已有绑定任务，请按绑定任务的最新交付核对");
  if (mergeTasks.length) {
    for (const id of mergeTasks) {
      const data = tasks.get(id);
      const fixed = deliveryForMergedTask(data, pr);
      if (fixed.problem) { taskNotes.push(fixed.problem); continue; }
      if (manual && fixed.delivery.id !== manual.deliveryId) { taskNotes.push("指定的交付已不是这项任务的最新交付"); continue; }
      const at = chain.findIndex(entry => entry.sha.toLowerCase() === fixed.head);
      if (at < 0) { taskNotes.push(`当前头不在最新交付验收头的纯主干更新链上，请核对更新依据或在原任务交付新头并验收${stopped}`); continue; }
      const outcome = acceptance(id, data, fixed.delivery, at);
      if (outcome.accepted) { accepted = { ...outcome.accepted, fixedDelivery: true }; break; }
      taskNotes.push(outcome.note);
    }
    if (!accepted) return { verdict: "refuse", via: "task", reasons: reasons.concat(taskNotes), warnings };
  } else if (options.automatic) {
    for (const id of linked) {
      const data = tasks.get(id);
      const delivery = data && latestDeliveryForPr(data, pr);
      const where = `Task ${id.slice(0, 8)}`;
      if (!delivery || !namesPullRequest(delivery, pr)) {
        taskNotes.push(`${where} 缺少对应本仓库和 PR 的固定交付地址`);
        continue;
      }
      const revision = delivery.artifactRevision?.toLowerCase();
      const at = chain.findIndex(entry => entry.sha.toLowerCase() === revision);
      if (!/^[0-9a-f]{40}$/.test(revision) || at < 0) {
        taskNotes.push(`${where} 的固定交付须指向当前头或纯主干更新链上的完整提交${stopped}`);
        continue;
      }
      if (delivery.technicalResult !== "passed") {
        taskNotes.push(`${where} 的固定交付缺少通过的技术结果`);
        continue;
      }
      const outcome = acceptance(id, data, delivery, at);
      if (outcome.accepted) { accepted = outcome.accepted; break; }
      taskNotes.push(outcome.note);
    }
  } else if (manual) {
    // Transitional hand mapping: the merger names the Delivery; Task ownership, the observation and independence are still checked.
    const holder = candidates.find(id => tasks.get(id)?.deliveries.some(delivery => delivery.id.toLowerCase() === manual.deliveryId.toLowerCase()));
    if (!holder) {
      reasons.push(manual.taskId
        ? `交付 ${manual.deliveryId.slice(0, 8)} 不属于 Task ${manual.taskId.slice(0, 8)}(或该 Task 读取失败)`
        : `交付 ${manual.deliveryId.slice(0, 8)} 不属于 PR 描述里关联的 Task${linked.length ? `(${linked.map(i => i.slice(0, 8)).join(", ")})` : "(描述里没有可解析的 Task ID)"};请加 --task TASK_ID`);
    } else {
      const data = tasks.get(holder);
      const delivery = data.deliveries.find(item => item.id.toLowerCase() === manual.deliveryId.toLowerCase());
      const anchor = (manual.anchor ?? head).toLowerCase();
      const at = chain.findIndex(entry => entry.sha.toLowerCase() === anchor);
      if (at < 0) reasons.push(`人工声明的头 ${short(anchor)} 已不在 PR 的更新链上(作者在其后新增了提交或改写了历史)${stopped},需重新交付和验收`);
      else {
        const outcome = acceptance(holder, data, delivery, at);
        if (outcome.note) reasons.push(outcome.note); else accepted = outcome.accepted;
      }
      const claims = deliveryClaims(`${delivery.technicalEvidence ?? ""}\n${delivery.reason ?? ""}`);
      const verified = claims.some(claim => claim.pr === pr.number && sameCommit(claim.commit, chain[Math.max(at, 0)].sha));
      warnings.push(`【人工声明·仅过渡期】发布负责人声明交付 ${delivery.id.slice(0, 8)}(Task ${holder.slice(0, 8)})覆盖 PR #${pr.number} 的头 ${short(anchor)}。`
        + (verified ? "交付文本里写的 PR 号与头提交与此一致,这一项已自动核对。" : `交付文本里没有写明 "#${pr.number} ${short(anchor)}",PR 与头提交的对应关系**没有被自动核对,由声明者负责**。`));
      if (claims.some(claim => claim.pr === pr.number) && !verified) warnings.push(`注意:交付里写的是 ${[...new Set(claims.filter(claim => claim.pr === pr.number).map(claim => short(claim.commit)))].join(", ")},与声明的头不同。`);
      if (manual.taskId && !linked.includes(manual.taskId.toLowerCase())) warnings.push(`PR 描述里没有 Task ${manual.taskId.slice(0, 8)},这是人工指定的归属。`);
    }
  } else {
    for (const id of candidates) {
      const data = tasks.get(id);
      if (!data) { taskNotes.push(`Task ${id.slice(0, 8)} 读取失败`); continue; }
      const claimed = [];
      for (const delivery of [...data.deliveries].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
        const claims = deliveryClaims(`${delivery.technicalEvidence ?? ""}\n${delivery.reason ?? ""}`).filter(claim => claim.pr === pr.number);
        claimed.push(...claims.map(claim => claim.commit));
        const at = chain.findIndex(entry => claims.some(claim => sameCommit(claim.commit, entry.sha)));
        if (at < 0) continue;
        const outcome = acceptance(id, data, delivery, at);
        if (outcome.note) {
          taskNotes.push(outcome.note);
          continue;
        }
        accepted = outcome.accepted;
        break;
      }
      if (accepted) break;
      if (!taskNotes.some(note => note.startsWith(`Task ${id.slice(0, 8)} 的交付`)))
        taskNotes.push(`Task ${id.slice(0, 8)}(${data.task.title.slice(0, 30)})没有交付写明 "#${pr.number} ${head.slice(0, 8)}"` + (claimed.length ? `;交付里写的是 ${[...new Set(claimed)].map(c => c.slice(0, 8)).join(", ")}(PR 头已变或写错;若只是落后 main,脚本逐步核对两父的干净合并树)${stopped}` : ""));
    }
  }

  if (accepted) {
    let needsUpdate = false;
    if (pr.mergeStateStatus === "BEHIND") { needsUpdate = true; reasons.push(`已验收,但 PR 落后于 ${baseBranch}(BEHIND)。加 --update-branch:脚本请求 GitHub 更新、等检查通过,只接受第一父提交是 ${short(accepted.headSha)}、另一父在 ${baseBranch} 上的更新`); }
    if (pr.mergeStateStatus === "DIRTY") reasons.push("PR 与目标分支有冲突,需要作者解决并重新交付和验收");
    return { verdict: reasons.length ? "refuse" : "allow", via: "task", reasons, warnings, accepted, needsUpdate };
  }
  if (manual) return { verdict: "refuse", via: "task", reasons, warnings };

  // No acceptance for this head. Only a documentation-only PR may go in on an explicit declaration.
  if (options.noTaskReason) {
    const code = nonDocs(files);
    if (code.length) reasons.push(`--no-task-reason 只用于文档/决定 PR,但这个 PR 改了非文档文件: ${code.slice(0, 5).join(", ")}${code.length > 5 ? " …" : ""}${linked.length ? `;它还关联 Task ${linked.map(i => i.slice(0, 8)).join(", ")}(是否输错了 PR 号?)` : ""}`);
    else if (!docsOnly(files)) reasons.push("PR 没有改动文件,无法按文档 PR 放行");
    else {
      warnings.push(`按“无 Task 文档/决定 PR”放行: ${options.noTaskReason}。这一步没有验收记录,请确认号码和内容(PR #${pr.number} ${pr.title})。`);
      if (linked.length) warnings.push(`它的描述里提到 Task ${linked.map(i => i.slice(0, 8)).join(", ")},这些 Task 对本头没有通过的验收。`);
      return reasons.length ? { verdict: "refuse", via: "no-task", reasons, warnings } : { verdict: "allow", via: "no-task", reasons, warnings };
    }
  } else if (linked.length) {
    reasons.push(...taskNotes);
  } else {
    reasons.push(`PR #${pr.number} 没有关联到项目里的 Task(描述里没有可解析的 Task ID)。若它是文档/决定 PR,加 --no-task-reason "原因" 放行;若是旧交付,用 --delivery 交付ID --task TASK_ID 人工对应`);
  }
  return { verdict: "refuse", via: linked.length ? "task" : "no-task", reasons, warnings };
}

// ---- adapters (thin; tests inject fakes) ----

export function makeAdapters(config, exec = execFileSync) {
  const run = (file, args) => exec(file, args, { encoding: "utf8", maxBuffer: 64 << 20 });
  const boundCli = (argv, name) => (...args) => {
    if (!Array.isArray(argv) || !isAbsolute(argv[0] ?? "") || argv.some(part => typeof part !== "string"))
      throw Error("部署配置缺少有效的 " + name);
    const output = exec(argv[0], [...argv.slice(1), ...args], {
      encoding: "utf8", maxBuffer: 64 << 20, env: { ...process.env, EVOLOOP_API_URL: config.apiUrl }
    });
    return JSON.parse(output.trim().split("\n").at(-1));
  };
  const cli = boundCli(config.cli, "cli");
  const writeNotice = boundCli(config.reviewNoticeCli, "reviewNoticeCli");
  const writeProgress = boundCli(config.automation?.progressCli, "automation.progressCli");
  const gh = (...args) => run("gh", args);
  const repoArgs = config.repo ? ["--repo", config.repo] : [];
  let slug = config.repo ?? null;
  const repo = () => slug ??= JSON.parse(gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;
  const api = (path, ...extra) => JSON.parse(gh("api", ...extra, `repos/${repo()}/${path}`));
  const fields = "number,title,state,isDraft,baseRefName,headRefName,headRefOid,body,statusCheckRollup,mergeStateStatus,url,mergeCommit,mergedAt";
  return {
    repository: repo,
    prView: number => JSON.parse(gh("pr", "view", String(number), ...repoArgs, "--json", `${fields},baseRefOid`)),
    prFiles: pr => {
      // Pinned trees include both names of renames, deletions and every path beyond GitHub's file-list cap.
      const git = (...args) => run("git", ["-C", repoRoot, ...args]);
      const diff = () => git("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", pr.baseRefOid + "..." + pr.headRefOid, "--");
      try { return diff().split("\0").filter(Boolean); }
      catch { git("fetch", "--quiet", config.remote ?? "origin", pr.baseRefOid, pr.headRefOid); return diff().split("\0").filter(Boolean); }
    },
    reviewFacts: number => {
      const repository = repo().toLowerCase();
      const facts = cli("get", `/api/projects/${config.project}/merge-review?repository=${encodeURIComponent(repository)}&pr=${number}`);
      if (facts.projectId !== config.project || facts.repository !== repository || facts.pr !== number || facts.roleId !== reviewerRole ||
          !Array.isArray(facts.nominatedTasks) || !Array.isArray(facts.reviews)) throw Error("开发实例返回的架构审核记录与项目或 PR 不符");
      return facts;
    },
    notifyReview: (pr, taskId, leader) => requestReview(writeNotice, config.project, repo().toLowerCase(), leader, pr, taskId),
    write: command => cliWrite(writeProgress, command),
    openNumbers: () => gh("api", "--paginate",
      `repos/${repo()}/pulls?state=open&base=${encodeURIComponent(config.baseBranch)}&per_page=100`,
      "--jq", ".[].number").trim().split(/\s+/).filter(Boolean).map(Number),
    taskIds: () => { const ids = []; let cursor = null; do { const page = cli("list", "tasks", "--project", config.project, "--limit", "100", ...(cursor ? ["--cursor", cursor] : [])); ids.push(...page.items.map(item => item.id)); cursor = page.nextCursor ?? null; } while (cursor); return ids; },
    task: id => cli("task", id, "--project", config.project),
    commit: sha => { const data = api(`commits/${sha}`); return { sha: data.sha, parents: data.parents.map(parent => parent.sha), tree: data.commit.tree.sha }; },
    // A commit is on main when comparing main...commit says the commit is behind or identical.
    onMain: (sha, baseSha) => {
      const comparison = api(`compare/${baseSha ?? config.baseBranch ?? "main"}...${sha}`);
      const {status} = comparison;
      if (!["behind", "identical", "ahead", "diverged"].includes(status)) throw Error("GitHub 没有返回可核对的提交关系");
      const ancestor = status === "behind" || status === "identical";
      if (baseSha) {
        const common = comparison.merge_base_commit?.sha;
        const expected = sha === baseSha ? "identical" : common === sha ? "behind" : common === baseSha ? "ahead" : "diverged";
        if (comparison.base_commit?.sha !== baseSha || !/^[0-9a-f]{40}$/i.test(common ?? "") ||
            status !== expected || (status === "identical" && common !== baseSha))
          throw Error("GitHub 比较结果与固定的目标提交不符");
      }
      return ancestor;
    },
    // Clean merge of two commits computed locally (needs the objects); null when it cannot be computed or conflicts.
    cleanMergeTree: (first, second) => {
      try { run("git", ["-C", repoRoot, "fetch", "--quiet", "origin", first, second]); return run("git", ["-C", repoRoot, "merge-tree", "--write-tree", first, second]).trim().split("\n")[0]; } catch { return null; }
    },
    // The open PRs with their files and the base branch's migration files (fetched first), for the migration-number check.
    openMigrationState: () => { run("git", ["-C", repoRoot, "fetch", "--quiet", config.remote ?? "origin", config.baseBranch ?? "main"]); return readOpenPrState({ repo: config.repo, base: `${config.remote ?? "origin"}/${config.baseBranch ?? "main"}`, exec }); },
    updateBranch: (number, head) => gh("api", "-X", "PUT", `repos/${repo()}/pulls/${number}/update-branch`, "-f", `expected_head_sha=${head}`, "--include"),
    merge: (number, head) => gh("pr", "merge", String(number), ...repoArgs, `--${config.mergeMethod}`, "--match-head-commit", head),
  };
}

async function loadTasks(adapter, pr, taskIds, options = {}) {
  const wanted = new Set(resolveTasks(taskReferences(pr.body), taskIds));
  if (options.manual?.taskId) wanted.add(options.manual.taskId.toLowerCase());
  const tasks = new Map();
  for (const id of wanted) { try { tasks.set(id, adapter.task(id)); } catch { /* reported as unreadable */ } }
  return tasks;
}

function readCandidate(adapter, number) {
  try {
    const pr = adapter.prView(number);
    if (pr.number !== number || !/^[a-f0-9]{40}$/i.test(pr.headRefOid)) throw Error("PR 编号或完整头不符");
    return {pr, files: adapter.prFiles ? adapter.prFiles(pr) : checkedPrFiles(pr).map(file => file.path)};
  } catch (error) {
    const reason = `PR #${number} 的详情或文件无法核对：${String(error.message).split("\n")[0]}`;
    return {pr: {number}, result: {verdict: "refuse", warnings: [], reasons: [reason], unreadable: true}};
  }
}

export async function checkPr({ adapter, number, options = {}, baseBranch = "main", taskIds, previousReviewNotice }) {
  const candidate = readCandidate(adapter, number);
  if (candidate.result) return candidate;
  const {pr, files} = candidate;
  const ids = taskIds ?? adapter.taskIds();
  if (options.manual?.taskId && !ids.map(id => id.toLowerCase()).includes(options.manual.taskId.toLowerCase())) throw new Error(`--task ${options.manual.taskId} 不是这个项目的 Task`);
  const tasks = await loadTasks(adapter, pr, ids, options);
  let facts, reviewReadError;
  try { facts = await adapter.reviewFacts(number); }
  catch (error) { reviewReadError = `无法读取开发实例对 PR #${number} 的架构审核及点名记录：${error.message}`; }
  const priorReview = facts?.reviews.some(r => r.head !== pr.headRefOid);
  const lineage = priorReview || needsLineage({ pr, tasks, options })
    ? await buildLineage(adapter, pr.headRefOid, priorReview ? { maxDepth: Infinity } : undefined)
    : undefined;
  const result = evaluatePr({ pr, files, tasks, taskIds: ids, options, baseBranch, lineage });
  const linked = resolveTasks(taskReferences(pr.body), ids);
  if (linked.length === 1) result.linkedTaskId = linked[0];
  if (reviewReadError) {
    result.verdict = "refuse";
    result.reasons.push(reviewReadError);
    if (previousReviewNotice?.head === pr.headRefOid) result.awaitingReview = previousReviewNotice;
    return {pr, files, result};
  }
  const review = assessArchitecture({ files, facts, chain:lineage ?? [{sha:pr.headRefOid, safe:false}],
    acceptedTask:result.accepted?.taskId, linked });
  // A read outage can hide a new nomination even on a previously low-risk PR.
  // Keep the last known notification address separate from permission to merge.
  const noticeTasks = review.tasks ?? (result.accepted ? [result.accepted.taskId] : linked);
  result.reviewNotice = {head: pr.headRefOid, tasks: noticeTasks.length ? noticeTasks : [null], leader: facts.leaderActorId};
  if (review.required && (review.noTask || review.missing.length)) {
    result.verdict = "refuse";
    result.reasons.push(`缺架构审核通过（${review.reasons.join("、")}）：PR #${number} ${short(pr.headRefOid)}，${review.noTask ? "请关联业务 Task" : "Task " + review.missing.join(", ")}`);
    result.reasons.push(...review.blockingVerdicts);
    result.awaitingReview = { tasks:review.noTask ? [null] : review.missing, leader:facts.leaderActorId };
  }
  // Another OPEN PR with the same migration number cannot both land: refuse before the merge, naming both (the CI check sees this only when it last ran).
  if (typeof adapter.openMigrationState === "function" && files.some(file => /^packages\/adapter-postgres\/(?:migrations|schema)\/\d{3}_/.test(file))) {
    let clash = null, unreadable = null;
    try {
      const state = adapter.openMigrationState();
      if (!state.prs.some(item => item.number === number && item.headRefOid === pr.headRefOid))
        throw Error(`开放 PR 清单缺少 #${number} 的当前头`);
      clash = openPrMigrationConflicts({...state, only: number});
    } catch (error) { unreadable = String(error.message).split("\n")[0]; }
    if (unreadable) { result.verdict = "refuse"; result.reasons.push(`无法核对其他开放 PR 是否占用同一个迁移号(${unreadable}):这个 PR 改了迁移文件,核对不了就不放行`); }
    else if (clash.conflicts.length) { result.verdict = "refuse"; result.reasons.push(describeOpenPrConflicts(clash)); result.migrationConflicts = clash.conflicts; }
  }
  if (options.automatic) {
    const extra = automationProblems(pr, result);
    if (extra.length) { result.reasons.push(...extra); result.verdict = "refuse"; }
  }
  if (!options.automatic && (options.needsUpdateChecks?.(number, pr.headRefOid) ||
      (options.requireUpdatedHeadChecks && result.accepted?.updated))) {
    const missing = requiredCheckProblems(pr);
    if (missing.length) { result.reasons.push(...missing); result.verdict = "refuse"; }
  }
  result.canUpdate = Boolean(result.needsUpdate && result.reasons.length === 1);
  return { pr, files, result };
}

const hours = ms => { const m = Math.floor(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m` : `${m}m`; };

/** Open PRs that are accepted for their current head (or a proven update of it), with how long each has been waiting. */
export async function pendingMerges({ adapter, baseBranch = "main", now = Date.now(), all = false }) {
  const ids = adapter.taskIds();
  const rows = [];
  for (const number of adapter.openNumbers()) {
    let checked;
    try { checked = await auditRequest(adapter, "check", number, observed => checkPr({adapter:observed, number, baseBranch, taskIds:ids})); }
    catch (error) {
      rows.push({ pr:number, title:"", branch:"", head:"",
        ready:false, needsUpdate:false, updatedSinceAcceptance:false, blockedBy:[error.message], task:null,
        taskTitle:null, acceptedBy:null, passedAt:null, waitedMs:null });
      continue;
    }
    const { pr, result } = checked;
    const accepted = result.accepted;
    if (accepted || all) rows.push({ pr: pr.number, title: pr.title ?? "", branch: pr.headRefName ?? null, head: short(pr.headRefOid), ready: result.verdict === "allow", needsUpdate: Boolean(result.needsUpdate),
      updatedSinceAcceptance: Boolean(accepted?.updated), blockedBy: result.verdict === "allow" ? [] : result.reasons, task: accepted?.taskId ?? null, taskTitle: accepted?.title ?? null,
      acceptedBy: accepted?.observer ?? null, passedAt: accepted?.passedAt ?? null, waitedMs: accepted ? now - new Date(accepted.passedAt).getTime() : null });
  }
  return rows.sort((a, b) => (b.waitedMs ?? -1) - (a.waitedMs ?? -1));
}

export function formatPending(rows) {
  if (!rows.length) return "没有“已验收、PR 仍打开”的项目。";
  return rows.map(row => `#${row.pr} ${row.head} ${row.ready ? "可合并" : row.needsUpdate ? "已验收，需更新分支" : row.task ? "已验收但受阻" : "未验收"}` +
    (row.passedAt ? ` · 已等 ${hours(row.waitedMs)}(${row.acceptedBy} 于 ${row.passedAt} 签 used)` : "") + ` · ${row.title}` +
    (row.blockedBy.length ? `\n    受阻: ${row.blockedBy.join("; ")}` : "")).join("\n");
}

const defaultSleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms));
const MAX_BRANCH_UPDATES = 3;
const DEFAULT_WAITS = { headMs: 120_000, checksMs: 1_200_000, intervalMs: 5_000 };

function submitGitHubWrite(send, includesHeaders = false) {
  try {
    return send();
  } catch (error) {
    if (includesHeaders) {
      error.githubWriteRefused = githubRefused(error.stdout);
      error.githubWriteRequestId = githubRequestId(error.stdout);
    }
    if (error.syscall === "spawnSync gh" && ["ENOENT", "EACCES"].includes(error.code)) error.writeDidNotStart = true;
    throw error;
  }
}

/**
 * Ask GitHub to update the PR branch from main at the accepted head H, wait for the new head and its checks.
 * Returns { ok: true } or { ok: false, reason }. Nothing is merged here.
 */
async function updateAcceptedBranch({ adapter, number, expectedHead, waits, sleep, log, writeSubmitted }) {
  const response = submitGitHubWrite(() => adapter.updateBranch(number, expectedHead), true);
  writeSubmitted?.(response);
  log(`已请求 GitHub 更新 PR #${number}(expected head ${short(expectedHead)}),等待新头…`);
  const started = Date.now();
  let view;
  for (;;) {
    const next = readCandidate(adapter, number);
    if (next.result) return {ok: false, reason: next.result.reasons[0]};
    view = next.pr;
    if (view.headRefOid !== expectedHead) break;
    if (Date.now() - started > waits.headMs) return { ok: false, reason: `请求更新后 ${Math.round(waits.headMs / 1000)} 秒内 PR 头没有变化,未合并` };
    await sleep(waits.intervalMs);
  }
  const updatedHead = view.headRefOid;
  log(`新头 ${short(updatedHead)},等待检查…`);
  const waitStart = Date.now();
  for (;;) {
    const progress = checksProgress(view.statusCheckRollup);
    if (progress.failed.length) return { ok: false, reason: `更新后的检查没有通过: ${progress.failed.join("; ")},未合并` };
    if (!progress.running.length) return { ok: true, head: view.headRefOid };
    if (Date.now() - waitStart > waits.checksMs) return { ok: false, reason: `更新后的检查在 ${Math.round(waits.checksMs / 60000)} 分钟内没有完成(${progress.running.join("; ")}),未合并` };
    await sleep(waits.intervalMs);
    const next = readCandidate(adapter, number);
    if (next.result) return {ok: false, reason: next.result.reasons[0]};
    view = next.pr;
    if (view.headRefOid !== updatedHead)
      return {ok: false, reason: `等待检查期间 PR 头从 ${short(updatedHead)} 变为 ${view.headRefOid}，请重新核对。`};
  }
}

export async function mergePr({ adapter, number, options = {}, baseBranch = "main", execute = false, beforeMerge, beforeUpdate, writeSubmitted, reconcileUpdate, previousReviewNotice, log = console.log, taskIds, waits = DEFAULT_WAITS, sleep = defaultSleep }) {
  async function readForExecution(currentOptions = options) {
    try {
      const checked = await checkPr({adapter, number, options: currentOptions, baseBranch, taskIds, previousReviewNotice});
      previousReviewNotice = checked.result.reviewNotice;
      return checked;
    } catch (error) {
      if (!options.automatic) throw error;
      const reason = `PR #${number} 执行前无法核对候选：${String(error.message).split("\n")[0]}`;
      return {pr: {number}, result: {verdict: "refuse", reasons: [reason], warnings: [], unreadable: true}};
    }
  }
  let { pr, result } = await readForExecution();
  if (result.unreadable) {
    log(result.reasons.join("\n"));
    return {merged: false, result};
  }
  let updateCount = 0;
  let updatedFromBase;
  let approved;
  log(`PR #${pr.number} ${pr.headRefName} @ ${short(pr.headRefOid)} — ${pr.title}`);
  const checkTitle = () => {
    if (options.expectTitle && !pr.title.includes(options.expectTitle)) {
      result.reasons.push(`标题不含 "${options.expectTitle}",实际是 "${pr.title}"(号码输错了吗?)`);
      result.verdict = "refuse";
    }
  };
  checkTitle();
  const printWarnings = () => { for (const warning of result.warnings) log(`提醒: ${warning}`); };
  printWarnings();

  while (result.needsUpdate && options.updateBranch) {
    // Only BEHIND may be resolved by updating. Every other stop condition still applies.
    if (result.reasons.some(reason => !reason.startsWith("已验收,但 PR 落后于"))) break;
    if (!execute) {
      log(`预演:验收头 ${short(result.accepted.headSha)} 已核对,将请求 GitHub 更新分支、等检查,再只合并“把 ${baseBranch} 合进来”的新头。加 --execute 才会执行。`);
      return { merged: false, result };
    }
    if (updateCount) {
      // Retry only when the target advanced, and only once the previous intent has settled.
      if (pr.baseRefOid === updatedFromBase) break;
      if (updateCount >= MAX_BRANCH_UPDATES) {
        result.reasons.push(`等待检查时主干再次变化，已达到 ${MAX_BRANCH_UPDATES} 次更新上限，当前 PR 头 ${pr.headRefOid}。`);
        break;
      }
      let advanced = false;
      try { advanced = await adapter.onMain(updatedFromBase, pr.baseRefOid); }
      catch { /* The fixed branch relation is unverified. */ }
      if (!advanced) {
        result.reasons.push(`无法证明目标主干从 ${updatedFromBase} 前进到 ${pr.baseRefOid}，当前 PR 头 ${pr.headRefOid}。`);
        break;
      }
      log(`主干从 ${short(updatedFromBase)} 前进到 ${short(pr.baseRefOid)}，重新更新 PR #${number}（第 ${updateCount + 1}/${MAX_BRANCH_UPDATES} 次）。`);
    }
    approved ??= result.accepted;
    updatedFromBase = pr.baseRefOid;
    beforeUpdate?.({kind: "update", number, head: pr.headRefOid, taskId: approved.taskId});
    updateCount++;
    const update = await updateAcceptedBranch({ adapter, number, expectedHead: pr.headRefOid, waits, sleep, log, writeSubmitted });
    if (!update.ok) {
      log(`拒绝合并 PR #${number}:
  - ${update.reason}`);
      return { merged: false, branchUpdated: true, result: { ...result, verdict: "refuse", reasons: [update.reason] } };
    }
    if (reconcileUpdate && !await reconcileUpdate()) {
      const reason = "原分支更新尚未核实，等待按原头对账。";
      return {merged: false, branchUpdated: true, waiting: number, result: {...result, verdict: "refuse", reasons: [reason]}};
    }
    if (options.manual) options = {...options, manual: {...options.manual, anchor: approved.headSha}};
    ({ pr, result } = await readForExecution());
    log(`更新后重新核对 PR #${number} @ ${short(pr.headRefOid)}`);
    if (result.unreadable) { log(result.reasons[0]); return {merged: false, result, branchUpdated: true}; }
    checkTitle();
    printWarnings();
    if (pr.headRefOid !== update.head || (result.accepted &&
        (result.accepted.deliveryId !== approved.deliveryId || result.accepted.taskId !== approved.taskId ||
          result.accepted.headSha !== approved.headSha))) {
      result.reasons.push("更新后 PR 头或采用的交付已变化，等待重新核对。");
      result.verdict = "refuse";
      break;
    }
    if (result.accepted) log(`验收头 ${short(approved.headSha)} → 当前头 ${short(pr.headRefOid)}:${result.accepted.updated ? "只是把 main 合进来的更新" : "头没有变化"}`);
  }
  const branchUpdated = updateCount > 0;
  if (result.verdict !== "allow") { if (execute) await notifyAwaitingReview(adapter, pr, result);
    log(`拒绝合并 PR #${pr.number}:\n${result.reasons.map(reason => `  - ${reason}`).join("\n")}`); return { merged: false, result, branchUpdated }; }
  if (result.accepted) log(`验收: ${result.accepted.observer} 对 Task ${result.accepted.taskId.slice(0, 8)} 的交付 ${result.accepted.deliveryId.slice(0, 8)} 签了 used(${result.accepted.passedAt})`);
  if (!execute) { log("核对通过。加 --execute 才会真正合并(这是预演)。"); return { merged: false, result }; }
  // Re-read the head right before merging, and ask GitHub to merge only that exact commit.
  const freshView = readCandidate(adapter, number);
  if (freshView.result) { log(freshView.result.reasons[0]); return {merged: false, result: freshView.result, branchUpdated}; }
  const fresh = freshView.pr;
  if (fresh.headRefOid !== pr.headRefOid) { log(`拒绝合并:核对之后 PR 头从 ${short(pr.headRefOid)} 变成 ${short(fresh.headRefOid)},请重新核对`); return { merged: false, result, headMoved: true, branchUpdated }; }
  if (fresh.baseRefOid !== pr.baseRefOid || fresh.baseRefName !== pr.baseRefName) {
    const reason = "目标分支在差异核对后已变化，请重新核对风险路径";
    log("拒绝合并：" + reason);
    return { merged: false, result: { ...result, verdict: "refuse", reasons: [reason] } };
  }
  if (options.automatic && !beforeMerge) throw Error("定时合并需要持久保存原意图");
  const final = await readForExecution();
  const headMoved = !final.result.unreadable && final.pr.headRefOid !== pr.headRefOid;
  if (headMoved) final.result.reasons.push("提交已变，等待重新核对。");
  if (!final.result.unreadable && (final.pr.baseRefName !== pr.baseRefName || final.pr.baseRefOid !== pr.baseRefOid))
    final.result.reasons.push("目标主干已变化，等待重新核对。");
  if (final.result.accepted?.deliveryId !== result.accepted?.deliveryId || final.result.accepted?.taskId !== result.accepted?.taskId)
    final.result.reasons.push("采用的交付或 Task 已变化，等待重新核对。");
  if (options.expectTitle && !final.pr.title?.includes(options.expectTitle)) final.result.reasons.push("标题与预期不符。");
  if (final.result.verdict !== "allow" || final.result.reasons.length) {
    await notifyAwaitingReview(adapter, final.pr, final.result);
    log(`拒绝合并 PR #${number}：${final.result.reasons.join("；")}`);
    return {merged:false, result:{...final.result, verdict:"refuse"}, branchUpdated, headMoved};
  }
  result = final.result;
  beforeMerge?.({kind: "merge", number, head: pr.headRefOid, taskId: result.accepted?.taskId ?? null});
  const response = submitGitHubWrite(() => adapter.merge(number, pr.headRefOid));
  writeSubmitted?.(response);
  log(`已请求合并 PR #${number}(${short(pr.headRefOid)})`);
  return { merged: true, result };
}

const isMain = () => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } };
const deploymentConfigPath = "/etc/evoloop/merge-gate.json";

export async function main(readConfigFile = readFileSync, lockDirectory = dirname(deploymentConfigPath)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    attempt: {type:"string"}, head: {type:"string"}, "current-head": {type:"string"}, "base-head": {type:"string"},
    disposition: {type:"string"}, evidence: {type:"string"},
    pr: { type: "string" }, execute: { type: "boolean", default: false }, "no-task-reason": { type: "string" }, "expect-title": { type: "string" },
    "update-branch": { type: "boolean", default: false }, delivery: { type: "string" }, task: { type: "string" },
    json: { type: "boolean", default: false }, all: { type: "boolean", default: false }, config: { type: "string" },
  } });
  const command = positionals[0];
  const resolveFlags = ["attempt", "head", "current-head", "base-head", "disposition", "evidence"];
  const mismatchedOptions = command === "resolve-update"
    ? Object.keys(values).some(key => ![...resolveFlags, "pr", "execute", "config", "json", "all", "update-branch"].includes(key)) ||
      values.json || values.all || values["update-branch"]
    : resolveFlags.some(key => values[key] !== undefined);
  const requestedPath = values.config ?? process.env.EVOLOOP_MERGE_CONFIG;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (mismatchedOptions || !["check", "merge", "pending", "queue", "sweep", "resolve-update"].includes(command) || (["check","merge"].includes(command) && !/^\d+$/.test(values.pr ?? "")) ||
      (values.delivery && !uuid.test(values.delivery)) || (values.task && !uuid.test(values.task)) || (values.task && !values.delivery)) {
    console.error("usage: merge-gate.mjs resolve-update --execute --pr N --attempt ID --head H --current-head N_SHA --base-head B --disposition settled|superseded --evidence SHA256\n       merge-gate.mjs sweep --execute\n       merge-gate.mjs queue [--json]\n       merge-gate.mjs pending [--all] [--json]\n       merge-gate.mjs check|merge --pr N [--no-task-reason TEXT] [--delivery DELIVERY_UUID [--task TASK_UUID]] [--update-branch] [--expect-title TEXT] [--execute]\nconfig: /etc/evoloop/merge-gate.json (fixed development deployment config)");
    process.exit(2);
  }
  try {
    if (requestedPath !== undefined && requestedPath !== deploymentConfigPath)
      throw new Error("验收只信任开发实例的固定配置 " + deploymentConfigPath + "，请移除其他配置路径。");
    const config = loadConfig(readConfigFile(deploymentConfigPath, "utf8"), deploymentConfigPath);
    if (command === "queue") {
      if (positionals.length !== 1 || Object.keys(values).some(key => !["config","json","execute","update-branch","all"].includes(key)) ||
          values.execute || values["update-branch"] || values.all) throw Error("排队读回命令为 queue [--json]");
      const snapshot = readMergeQueue(mergeStateDirectory(config));
      console.log(values.json ? JSON.stringify(snapshot, null, 2) : formatMergeQueue(snapshot));
      return;
    }
    const adapter = makeAdapters(config);
    const queue = (entry, work, pr = null) => withMergeQueue({
      stateDir: mergeStateDirectory(config), lockDirectory, entry, pr,
    }, work);
    adapter.audit = attemptLog(config, adapter.repository, command === "sweep" ? "timer" : "manual");
    const options = { requireUpdatedHeadChecks: true, noTaskReason: values["no-task-reason"], expectTitle: values["expect-title"], updateBranch: values["update-branch"],
      manual: values.delivery ? { deliveryId: values.delivery, taskId: values.task } : undefined };
    if (command === "resolve-update") {
      const resolution = updateResolution(values);
      const outcome = await queue("resolve-update", async () => {
        const journal = releaseState(config, adapter, {replayReport: false});
        if (journal.alreadyResolved(resolution)) return "本次处置已登记。";
        const intent = journal.intent;
        if (intent?.kind !== "update" || intent.number !== resolution.pr) throw Error("没有对应的旧分支更新意图");
        await reconcileUpdate(adapter, journal, intent, adapter.prView(resolution.pr), resolution);
        return "旧更新意图已归档；下一轮重新核验当前头。";
      }, resolution.pr);
      if (outcome.busy) throw Error("发布主机正在处理其他请求，请稍后重新核对");
      console.log(outcome);
    } else if (command === "sweep") {
      if (!values.execute || Object.keys(values).some(k => !["execute","json","all","update-branch","config"].includes(k)) || values.all || values["update-branch"])
        throw Error("定时执行命令为 sweep --execute；只读检查请用 pending");
      const outcome = await queue("timer", () =>
        sweep({adapter,journal:releaseState(config,adapter),baseBranch:config.baseBranch,checkPr,mergePr}));
      console.log(JSON.stringify(outcome));
    } else if (command === "pending") {
      const rows = await pendingMerges({ adapter, baseBranch: config.baseBranch, all: values.all });
      console.log(values.json ? JSON.stringify(rows, null, 2) : formatPending(rows));
    } else {
      const execute = command === "merge" && values.execute;
      if (execute && config.automation?.stateDir) options.updateBranch = true;
      const run = async adapter => {
        const args = { adapter, number: Number(values.pr), options, baseBranch: config.baseBranch, execute };
        if (execute && config.automation?.stateDir) {
          const journal = releaseState(config, adapter);
          const completed = await finishIntent(adapter, journal);
          if (completed === args.number) {
            console.log(`已核对 PR #${completed} 的合并终态，项目镜像与合并记录已更新。`);
            return {merged: true, confirmed:true, recovered:true, result: {verdict: "allow"}};
          }
          if (journal.intent) throw Object.assign(Error(`等待 GitHub 确认原${journal.intent.kind === "update" ? "分支更新" : "合并"}请求 #${journal.intent.number} · ${journal.intent.head}`), {auditReason:"original-intent"});
          return mergeWithJournal({adapter, journal, mergePr, args});
        }
        if (execute && options.updateBranch) throw Error("更新分支需要配置持久的 automation.stateDir 与 mirror");
        return mergePr(args);
      };
      const outcome = await auditRequest(adapter, execute ? "merge" : "check", Number(values.pr), observed =>
        execute ? queue("manual", () => run(observed), Number(values.pr)) : run(observed));
      if (outcome.busy) throw Error("发布主机正在合并或更新分支，请等待下一轮");
      if (outcome.result.verdict !== "allow" || outcome.headMoved) process.exit(1);
    }
  } catch (error) { console.error(error.message); process.exit(1); }
}

if (isMain()) await main();
