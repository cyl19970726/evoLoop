// What one duty's page says, kept apart from rendering so every sentence can be checked without a browser
// (docs/frontend/pages/team.md, 一项职责). The page answers three questions: who confirmed this text, whether it took
// effect (which agent works by which version), and whether it stays in effect (the last work done with it). Each answer
// is read from the duty's revisions, its trial reviews and the live standing read (GET …/roles/:id/standing).
import type { RoleRecord, RoleRevision, RoleTrialReview, StoredRoleProposal } from "@evoloop/contracts/roles";
import type { RoleDescriptionDelivery, RoleStanding } from "@evoloop/contracts/role-skills";
import { dayKeyOf, shortWhen } from "../../shared/dayTime";
import { calendarDaysBetween } from "../../shared/duties";
import { revisionReasonText } from "./rolePresentation";

const dayMs = 86_400_000;
const pad = (value: number) => String(value).padStart(2, "0");
/** `12-19` in the reader's calendar. */
/** The service refuses an accept once the agreed review date has passed. */
export const reviewDatePassed = (reviewAtUtc: string, now: number) => Date.parse(reviewAtUtc) <= now;
export type PendingChoice = "accept-trial" | "defer" | "reject";
/** What the chosen decision on a pending revision does, said before it is made. `revised`: a text of this duty is already in force. */
export function decisionNote(choice: PendingChoice | null, pending: { revised: boolean; deferred: boolean; reviewAtUtc: string }, now: number): string {
  const review = monthDay(pending.reviewAtUtc);
  const does = choice === "accept-trial" ? `${pending.revised ? `接受以后从今天重新试行，到 ${review} 回看；` : "接受后它成为生效版，"}每个担这项职责的智能体会收到新的职责说明。`
    : choice === "defer" ? `暂缓后这一版继续待定；${pending.revised ? "智能体仍按现在的生效版做" : "不会发给任何智能体"}。`
      : pending.revised ? "不采纳后职责回到现在的生效版，可以再提修订。" : "不采纳后这项职责结束，只保留历史。";
  if (!reviewDatePassed(pending.reviewAtUtc, now)) return does;
  const head = `回看日 ${review} 已过，接受不了：${pending.deferred ? "先不采纳，改过回看日再提。" : "改过回看日再提一版。"}`;
  if (choice === null || choice === "accept-trial") return head;
  // Putting it off closes the way to send it again with a new date: only a candidate, trial or active duty can be revised.
  return choice === "defer" && !pending.deferred ? `${head}暂缓以后就不能再提修订，只剩不采纳。` : `${head}${does}`;
}

export const monthDay = (iso: string | null | undefined) => {
  const at = iso ? new Date(iso) : null;
  return at && Number.isFinite(at.getTime()) ? `${pad(at.getMonth() + 1)}-${pad(at.getDate())}` : "—";
};
/** 刚才, 13 分钟前, 3 小时前, 2 天前: how long ago, as a figure the eye compares. */
export function ago(iso: string | null | undefined, now: number): string {
  const at = Date.parse(iso ?? "");
  if (!Number.isFinite(at)) return "—";
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "刚才";
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / (24 * 60))} 天前`;
}
const when = (iso: string | null | undefined, now: number) => shortWhen(iso, dayKeyOf(new Date(now)));
/** A person's reason, cut to what fits in a sentence. */
export const excerpt = (text: string, limit = 28) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`;
};

// ---------------------------------------------------------------------------------------------------------------
// Revisions: what each version of the duty is.

export type RevisionKind = "proposed" | "revised" | "accepted" | "restored" | "bound" | "activated" | "continued" | "closing"
  | "deferred" | "rejected" | "retired" | "handoff" | "classified";

export const revisionKindText: Record<RevisionKind, string> = {
  proposed: "提出", revised: "提修订", accepted: "接受试行", restored: "修订未采纳，回到原文", bound: "绑定", activated: "转为持续",
  continued: "延长试行", closing: "准备撤回", deferred: "暂缓", rejected: "未采纳", retired: "撤回", handoff: "交接", classified: "改分类",
};
/** Versions that only record a fact about the duty (an agent bound, a handoff, a class) and repeat its text: a small mark on the track. */
const administrative = new Set<RevisionKind>(["bound", "handoff", "classified", "restored"]);
export const isAdministrative = (kind: RevisionKind) => administrative.has(kind);

const stable = (value: unknown): string => Array.isArray(value) ? `[${value.map(stable).join(",")}]`
  : value && typeof value === "object" ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(",")}}`
    : JSON.stringify(value);
/** The working text without its classification: what a Session is told. */
export function sameText(a: StoredRoleProposal, b: StoredRoleProposal): boolean {
  const strip = ({ roleClass: _c, templateKey: _t, ...rest }: StoredRoleProposal) => rest;
  return stable(strip(a)) === stable(strip(b));
}

/** What each revision is, in version order. A trial review names its own revision; a decision is read from the state it moved the duty to. */
export function revisionKinds(revisions: readonly RoleRevision[], reviews: readonly RoleTrialReview[]): RevisionKind[] {
  const reviewed = new Map(reviews.map(review => [review.revisionId, review.decision] as const));
  return revisions.map((revision, index): RevisionKind => {
    const before = revisions[index - 1];
    const review = reviewed.get(revision.id);
    if (review) return review === "activate" ? "activated" : review === "continue-trial" ? "continued" : "closing";
    if (/^prepared (task|knowledge|session) handoff$/.test(revision.reason) || revision.reason === "handoff acknowledged") return "handoff";
    if (revision.reason === "runtime session binding") return "bound";
    if (!before) return revision.state === "candidate" ? "proposed" : "accepted";
    const pendingBefore = before.state === "candidate" || before.state === "deferred";
    switch (revision.state) {
      case "candidate": return before.state === "candidate" && sameText(before.proposal, revision.proposal) ? "classified" : "revised";
      case "deferred": return "deferred";
      case "rejected": return "rejected";
      case "retired": return "retired";
      case "retirement-pending": return "closing";
      default: return pendingBefore ? sameText(before.proposal, revision.proposal) ? "accepted" : "restored" : "classified";
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// 谁确认的: the steps the text went through, and the decision that put the text in force.

// ---------------------------------------------------------------------------------------------------------------
// What is in force: read live (GET …/standing), or, when that read is missing, worked out from the versions and reviews.

export interface ForceDecision { actorId: string; atUtc: string; reason: string; version: number; decision: "accept-trial" | "activate" | "continue-trial" }
export interface PendingText { revisionId: string; version: number; state: "candidate" | "deferred"; proposedBy: string; proposedAtUtc: string; reason: string;
  deferred: { actorId: string; reason: string; atUtc: string } | null }
export interface InForce {
  /** The version agents are told; null when no version was ever accepted. */
  revisionId: string | null; version: number | null;
  /** The decision or review that put it in force. */
  decision: ForceDecision | null;
  pending: PendingText | null;
  /** False: the standing was not read, and this was worked out from the versions and reviews alone. */
  live: boolean;
}
const lastIndex = <T>(items: readonly T[], test: (item: T, at: number) => boolean) => {
  for (let at = items.length - 1; at >= 0; at -= 1) if (test(items[at]!, at)) return at;
  return -1;
};
export const decisionText: Record<ForceDecision["decision"], string> = { "accept-trial": "接受试行", activate: "转为持续", "continue-trial": "延长试行" };

/**
 * The text in force. Live, it is what the service says. Worked out, it is the latest trial or active version that a decision
 * accepted, a review kept or a binding repeated (as the service reads it), and its decision is the last acceptance or keeping
 * at or before it. A version restored after a rejected revision is not an acceptance.
 */
export function inForce(role: RoleRecord, revisions: readonly RoleRevision[], kinds: readonly RevisionKind[], reviews: readonly RoleTrialReview[],
  standing: RoleStanding | null): InForce {
  if (standing) {
    const effective = standing.effective;
    return { revisionId: effective?.revisionId ?? null, version: effective?.version ?? null, live: true, pending: standing.pending,
      decision: effective ? { actorId: effective.actorId, atUtc: effective.atUtc, reason: effective.reason, version: effective.version, decision: effective.decision } : null };
  }
  const index = lastIndex(revisions, (revision, at) => (revision.state === "trial" || revision.state === "active")
    && ["accepted", "activated", "continued", "bound"].includes(kinds[at]!));
  const kept = index < 0 ? -1 : lastIndex(revisions, (_, at) => at <= index && ["accepted", "activated", "continued"].includes(kinds[at]!));
  const reviewOf = new Map(reviews.map(review => [review.revisionId, review] as const));
  let decision: ForceDecision | null = null;
  if (kept >= 0) {
    const revision = revisions[kept]!, review = reviewOf.get(revision.id);
    decision = review
      ? { actorId: review.actorId, atUtc: review.createdAtUtc, reason: review.reason, version: revision.version, decision: review.decision === "activate" ? "activate" : "continue-trial" }
      : { actorId: revision.actorId, atUtc: revision.createdAtUtc, reason: reasonWords(revision.reason), version: revision.version, decision: "accept-trial" };
  }
  const proposed = [...revisions].reverse().find(revision => revision.state === "candidate");
  const pending: PendingText | null = role.state === "candidate" || role.state === "deferred"
    ? { revisionId: role.currentRevisionId, version: role.version, state: role.state, proposedBy: proposed?.actorId ?? role.proposedBy,
      proposedAtUtc: proposed?.createdAtUtc ?? role.createdAtUtc, reason: proposed?.reason ?? "", deferred: null } : null;
  return { revisionId: index < 0 ? null : revisions[index]!.id, version: index < 0 ? null : revisions[index]!.version, decision, pending, live: false };
}

// ---------------------------------------------------------------------------------------------------------------
// 谁确认的: the steps the text went through, and the decision that put the text in force.

export interface ConfirmStep { label: string; note: string }
export interface Confirmation {
  steps: ConfirmStep[];
  /** The step in progress: `steps.length` when all are done. */
  current: number;
  /** One line for the block's corner: how many versions and what they were. */
  outline: string;
}

export function confirmation(role: RoleRecord, revisions: readonly RoleRevision[], kinds: readonly RevisionKind[], force: InForce,
  name: (actorId: string) => string, now: number): Confirmation {
  const first = revisions[0];
  const byKind = (kind: RevisionKind) => revisions.filter((_, index) => kinds[index] === kind);
  const accepted = byKind("accepted").at(-1);
  const kept = [...byKind("activated"), ...byKind("continued"), ...byKind("closing")].sort((a, b) => a.version - b.version).at(-1);
  const bindings = byKind("bound").length;
  const start = role.trialStartedAtUtc, review = role.reviewAtUtc;
  const trialDay = start ? Math.max(1, calendarDaysBetween(Date.parse(start), now) + 1) : 0;
  const steps: ConfirmStep[] = [
    { label: "提出", note: first ? `${name(first.actorId)} · ${monthDay(first.createdAtUtc)}` : "—" },
    { label: "接受试行", note: accepted ? `${name(accepted.actorId)} · ${monthDay(accepted.createdAtUtc)}` : "等人定" },
  ];
  let current: number;
  if (role.state === "active" || role.state === "retirement-pending" || role.state === "retired") {
    const outcome = role.state === "active" ? "转为持续" : "撤回";
    steps.push({ label: "试行", note: start ? `${monthDay(start)} 起${bindings ? ` · ${bindings} 次绑定承载` : ""}` : "—" },
      { label: "回看", note: kept ? `${name(kept.actorId)} · ${monthDay(kept.createdAtUtc)}` : "—" },
      { label: outcome, note: kept ? when(kept.createdAtUtc, now) : "—" });
    current = role.state === "retired" ? steps.length : steps.length - 1;
  } else if (start && (role.state === "trial" || force.revisionId)) {
    steps.push({ label: "试行", note: `第 ${trialDay} 天 / 共 ${role.proposal.trialDays} 天` },
      { label: "回看", note: monthDay(review) }, { label: "转正或撤回", note: "回看时定" });
    current = 2;
  } else {
    steps.push({ label: "试行", note: "接受后开始" }, { label: "回看", note: monthDay(review) }, { label: "转正或撤回", note: "回看时定" });
    current = accepted ? 2 : 1;
  }
  const counted = new Map<string, number>();
  for (const kind of kinds) counted.set(revisionKindText[kind], (counted.get(revisionKindText[kind]) ?? 0) + 1);
  const outline = `${revisions.length} 版：${[...counted].map(([text, count]) => count > 1 ? `${count} 次${text}` : text).join("、")}`;
  return { steps, current, outline };
}

// ---------------------------------------------------------------------------------------------------------------
// 有没有生效: the version track and who works by which version.

/** The text in force is green, a pending one amber and hollow, a record that repeats the text (a binding, a handoff) a small grey mark. */
export interface VersionPoint { version: number; label: string; note: string; tone: "green" | "waiting" | "blue" | "idle"; filled: boolean; minor: boolean }

/** The track of versions, newest last. Past `limit` the earliest are left to 历次修订 (`hidden`). */
export function versionTrack(revisions: readonly RoleRevision[], kinds: readonly RevisionKind[], force: InForce, limit = 12):
  { points: VersionPoint[]; hidden: number } {
  const points = revisions.map((revision, index): VersionPoint => {
    const kind = kinds[index]!;
    const effective = force.revisionId === revision.id;
    const pending = force.pending?.revisionId === revision.id;
    const minor = isAdministrative(kind) && !effective;
    return {
      version: revision.version, label: `第 ${revision.version} 版`,
      note: effective ? `${revisionKindText[kind]} · 生效` : pending ? `${revisionKindText[kind]} · 待定` : revisionKindText[kind],
      tone: effective ? "green" : pending ? "waiting" : minor ? "idle" : "blue", filled: !pending && !minor, minor,
    };
  });
  const hidden = Math.max(0, points.length - limit);
  return { points: points.slice(hidden), hidden };
}

export type SessionStanding = "current" | "undelivered" | "behind";
export interface SessionLine extends RoleDescriptionDelivery { standing: SessionStanding; standingText: string }

/** Each bound agent by what it works with: behind first, then not yet delivered, then the ones that have the text in force. */
export function sessionLines(sessions: readonly RoleDescriptionDelivery[], effectiveVersion: number | null): SessionLine[] {
  const rank: Record<SessionStanding, number> = { behind: 0, undelivered: 1, current: 2 };
  return sessions.map((session): SessionLine => {
    const standing: SessionStanding = session.sameTextAsRole === false ? "behind"
      : session.deliveredVersion === null || session.deliveredVersion < session.currentVersion ? "undelivered" : "current";
    const standingText = standing === "behind" ? `停在第 ${session.currentVersion} 版 · 就绪时补发`
      : standing === "undelivered" ? `第 ${session.currentVersion} 版还没送到 · 就绪时补发`
        : effectiveVersion !== null && session.currentVersion < effectiveVersion ? "跟上了 · 内容和生效版一样" : "跟上了";
    return { ...session, standing, standingText };
  }).sort((a, b) => rank[a.standing] - rank[b.standing] || (a.name ?? "").localeCompare(b.name ?? "", "zh-CN"));
}

/** 一次执行 / 一轮对话, and the version that work carried. */
export function workText(session: RoleDescriptionDelivery, now: number): string {
  if (!session.lastWorkedAt) return "还没有带着它干过活";
  const kind = session.lastWorkedKind === "run" ? "一次执行" : "一轮对话";
  return `${when(session.lastWorkedAt, now)} · ${kind}${session.lastWorkedVersion ? `（第 ${session.lastWorkedVersion} 版）` : ""}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The head of the page: one sentence and four tiles.

export interface Tile { label: string; figure: string; unit: string; note: string; tone?: "waiting" | "blocked" | undefined }

export const noVisibleSessions = "当前权限范围内没有可见的承担会话";

/** `standing` null: the live read is missing, and what only it knows (each agent's version, the last work) is said as not read. */
export function headTiles(role: RoleRecord, force: InForce, standing: RoleStanding | null, lines: readonly SessionLine[], name: (actorId: string) => string, now: number): Tile[] {
  const decision = force.decision;
  const who: Tile = decision
    ? { label: "谁确认的", figure: name(decision.actorId), unit: decisionText[decision.decision], note: `${when(decision.atUtc, now)} · 第 ${decision.version} 版` }
    : { label: "谁确认的", figure: "还没有", unit: "", note: role.state === "candidate" || role.state === "deferred" ? "提出了，等人定" : "没有被接受过", tone: "waiting" };
  const current = lines.filter(line => line.standing === "current").length;
  const restricted = standing?.sessionScope === "restricted";
  const took: Tile = !standing ? { label: "有没有生效", figure: "—", unit: "", note: "各智能体收到哪一版，这次没读到" }
    : lines.length
      ? { label: "有没有生效", figure: `${current} / ${lines.length}`, unit: `个按第 ${force.version ?? "—"} 版在做`,
        note: (restricted ? "在可见会话中，" : "") + (current === lines.length ? "都收到了，没有落后的" : `${lines.length - current} 个还没跟上，就绪时补发`),
        tone: current === lines.length ? undefined : "blocked" }
      : restricted ? { label: "有没有生效", figure: "—", unit: "", note: noVisibleSessions }
        : { label: "有没有生效", figure: "0", unit: "个智能体在按它做", note: force.revisionId ? "当前还没有智能体担这项职责" : "接受之后才会发给智能体" };
  const latest = [...lines].filter(line => line.lastWorkedAt).sort((a, b) => Date.parse(b.lastWorkedAt!) - Date.parse(a.lastWorkedAt!))[0];
  const stays: Tile = !standing ? { label: "一直生效吗", figure: "—", unit: "", note: "最近一次带着它干活，这次没读到" }
    : latest
      ? { label: "一直生效吗", figure: ago(latest.lastWorkedAt, now), unit: "", note: `最近一次带着第 ${latest.lastWorkedVersion ?? "—"} 版干活 · ${latest.name ?? "未命名的智能体"}` }
      : { label: "一直生效吗", figure: "—", unit: "", note: lines.length ? "当前承担会话还没有带着它干过活"
        : restricted ? "当前权限范围内没有可见的工作记录" : "当前没有承担会话的工作记录" };
  const review = Date.parse(role.reviewAtUtc);
  const days = Number.isFinite(review) ? calendarDaysBetween(now, review) : NaN;
  const back: Tile = role.state !== "trial"
    ? { label: "回看", figure: "—", unit: "", note: role.state === "active" ? "持续职责不设回看日；有修订时重新定" : "不在试行，没有回看日" }
    : days >= 0
      ? { label: "回看", figure: days === 0 ? "今天" : `${days}`, unit: days === 0 ? "" : "天后", note: `${monthDay(role.reviewAtUtc)} · 试行 ${role.proposal.trialDays} 天` }
      : { label: "回看", figure: `过了 ${-days}`, unit: "天", note: "还没有回看记录", tone: "blocked" };
  return [who, took, stays, back];
}

/** The one sentence under the title: where the duty stands, in the order the three questions ask. */
export function headSentence(role: RoleRecord, force: InForce, standing: RoleStanding | null, lines: readonly SessionLine[], name: (actorId: string) => string, now: number): string {
  const title = role.proposal.title;
  const { decision, pending } = force;
  const parts: string[] = [];
  if (!force.revisionId) {
    if (pending) return `${title}是${name(pending.proposedBy)} ${ago(pending.proposedAtUtc, now)}提出的新职责，${pending.state === "deferred" ? "暂缓了" : "等人定"}；接受之前，职责书不会发给任何智能体。`;
    return role.state === "rejected" ? `${title}没有被采纳，只保留历史。` : role.state === "retired" ? `${title}已撤回，只保留历史。` : `${title}还没有被接受。`;
  }
  if (pending) parts.push(`${title}有一版修订${pending.state === "deferred" ? "暂缓了" : "等人定"}：${name(pending.proposedBy)} ${ago(pending.proposedAtUtc, now)}提的，接受之前智能体仍按第 ${force.version} 版做。`);
  if (!pending) {
    const where = role.state === "active" ? "是持续职责" : role.state === "trial" ? "在试行" : `现在是“${role.state === "retirement-pending" ? "待交接关闭" : "已结束"}”`;
    const decided = decision ? decision.decision === "accept-trial" ? "接受" : decisionText[decision.decision] : "";
    const said = decision?.reason.trim() ? `（“${excerpt(decision.reason)}”）` : "";
    parts.push(decision ? `${title}${where}：${when(decision.atUtc, now)} 由${name(decision.actorId)}${decided}${said}。` : `${title}${where}。`);
  }
  if (!standing) parts.push("各智能体收到哪一版、最近一次带着它干活，这次没读到。");
  else {
    const current = lines.filter(line => line.standing === "current").length;
    const restricted = standing.sessionScope === "restricted";
    const visible = restricted ? "当前可见的 " : "";
    if (!lines.length) parts.push(restricted ? `${noVisibleSessions}。` : "当前还没有智能体担这项职责。");
    else if (current === lines.length) parts.push(`${visible}${lines.length} 个智能体都收到了第 ${force.version} 版`);
    else parts.push(`${visible}${lines.length} 个智能体里 ${current} 个按第 ${force.version} 版在做，${lines.length - current} 个还没跟上（就绪时补发）`);
    const latest = [...lines].filter(line => line.lastWorkedAt).sort((a, b) => Date.parse(b.lastWorkedAt!) - Date.parse(a.lastWorkedAt!))[0];
    if (lines.length) parts[parts.length - 1] += latest ? `，最近一次带着它干活是 ${ago(latest.lastWorkedAt, now)}。` : "，还没有带着它干过活。";
    const delivered = standing.evidence.deliveries;
    if (delivered.count > 0) parts.push(`近 ${standing.windowDays} 天交付 ${delivered.count} 份${delivered.reworkedTasks ? `，${delivered.reworkedTasks} 项交了不止一次` : ""}。`);
  }
  if (role.state === "trial") {
    const days = calendarDaysBetween(now, Date.parse(role.reviewAtUtc));
    parts.push(days >= 0 ? `${monthDay(role.reviewAtUtc)} 回看，${days === 0 ? "就是今天" : `还有 ${days} 天`}。` : `回看日已过 ${-days} 天，还没有回看记录。`);
  }
  return parts.join("");
}

// ---------------------------------------------------------------------------------------------------------------
// 效果: what was done under the duty in the window.

export interface EvidenceFigures {
  firstTask: { title: string; id: string; done: boolean; stateText: string } | null;
  tasks: { total: number; doing: number; todo: number; done: number };
  runs: { total: number; completed: number; interrupted: number; failed: number; running: number; queued: number; other: number };
  deliveries: { count: number; tasks: number; reworked: number; used: number };
}
const taskStateText: Record<string, string> = { todo: "没开始", in_progress: "在做", blocked: "受阻", done: "做完了", cancelled: "取消了" };
export function evidenceFigures(standing: RoleStanding): EvidenceFigures {
  const { firstTask, tasks, runs, deliveries } = standing.evidence;
  const count = (record: Record<string, number>, ...keys: string[]) => keys.reduce((sum, key) => sum + (record[key] ?? 0), 0);
  const total = (record: Record<string, number>) => Object.values(record).reduce((sum, value) => sum + value, 0);
  // A Run only reserved (requested) has not started yet; one dispatching or running has started and not ended.
  const runTotal = total(runs), completed = count(runs, "completed"), interrupted = count(runs, "interrupted", "stopped", "cancelled"), failed = count(runs, "failed"),
    running = count(runs, "dispatching", "running"), queued = count(runs, "requested");
  return {
    firstTask: firstTask ? { title: firstTask.title, id: firstTask.id, done: firstTask.state === "done", stateText: taskStateText[firstTask.state] ?? firstTask.state } : null,
    tasks: { total: total(tasks), doing: count(tasks, "in_progress", "blocked"), todo: count(tasks, "todo"), done: count(tasks, "done") },
    runs: { total: runTotal, completed, interrupted, failed, running, queued, other: runTotal - completed - interrupted - failed - running - queued },
    deliveries: { count: deliveries.count, tasks: deliveries.tasks, reworked: deliveries.reworkedTasks, used: deliveries.used },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// 原文: the fields of the text, and what changed between two versions.

export const fieldLabels: Array<[keyof StoredRoleProposal & string, string]> = [
  ["title", "职责"], ["goal", "目标"], ["ownerScope", "负责范围"], ["triggers", "什么时候做"], ["inputs", "用到的输入"],
  ["writableAssets", "可以改的"], ["workflow", "做法"], ["deliverables", "交付"], ["handoffBoundary", "交接边界"],
  ["independentResponsibility", "为什么要独立"], ["firstTaskId", "首项任务"], ["baseline", "试行前"], ["expectedEffect", "期望效果"],
  ["costLimit", "成本上限"], ["trialDays", "试行天数"], ["reviewAtUtc", "回看日"], ["exitCriteria", "什么时候提前回看"],
  ["evidence", "依据"], ["alternatives", "备选办法"], ["roleClass", "分类"], ["templateKey", "模板"],
];
/** The fields an agent is told in its notice, in that order. */
export const workingFields = new Set(["title", "goal", "ownerScope", "triggers", "inputs", "writableAssets", "workflow", "deliverables", "handoffBoundary"]);

export interface FieldChange { key: string; label: string; before: string; after: string }
const shown = (value: unknown) => value === undefined || value === null ? "" : Array.isArray(value)
  ? value.map(item => typeof item === "object" ? stable(item) : String(item)).join("；") : String(value);
/** The fields that differ between two texts, in the page's order. */
export function textChanges(before: StoredRoleProposal, after: StoredRoleProposal): FieldChange[] {
  return fieldLabels.flatMap(([key, label]) => {
    const a = (before as Record<string, unknown>)[key], b = (after as Record<string, unknown>)[key];
    return stable(a ?? null) === stable(b ?? null) ? [] : [{ key, label, before: shown(a), after: shown(b) }];
  });
}

/** The version a text was last in force before `revision`: what 和上一版比 compares against. */
export function previousInForce(revisions: readonly RoleRevision[], kinds: readonly RevisionKind[], revisionId: string): RoleRevision | null {
  const index = revisions.findIndex(revision => revision.id === revisionId);
  for (let at = index - 1; at >= 0; at -= 1) {
    const kind = kinds[at]!;
    if ((revisions[at]!.state === "trial" || revisions[at]!.state === "active") && !sameText(revisions[at]!.proposal, revisions[index]!.proposal)
      && (kind === "accepted" || kind === "activated" || kind === "continued")) return revisions[at]!;
  }
  return null;
}

/** A revision's reason in words (the service's own sentences translated). */
export const reasonWords = (reason: string) => revisionReasonText(reason).text;

/** The duty strip: past eight, only the duties with something the reader should look at, the rest counted. */
export function stripDuties<T extends { id: string }>(ordered: readonly T[], attention: (item: T) => boolean, selectedId: string, limit = 8): { shown: T[]; more: number } {
  if (ordered.length <= limit) return { shown: [...ordered], more: 0 };
  const shown = ordered.filter(item => item.id === selectedId || attention(item));
  return { shown, more: ordered.length - shown.length };
}

/** Days into a trial, for the rail: 第 3 天. */
export const trialDayOf = (role: RoleRecord, now: number) => role.trialStartedAtUtc ? Math.max(1, Math.floor((now - Date.parse(role.trialStartedAtUtc)) / dayMs) + 1) : null;
