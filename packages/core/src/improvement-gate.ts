/**
 * The one door every 改进任务 goes through before anybody starts on it (docs/architecture/contracts.md): nothing missing, given out by whoever has
 * to agree to it, and no other one still on trial. Registering is never held back. The rules themselves are in ./improvement-tasks.ts.
 */
import type { ImprovementSettings, Task } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import { agreedText, improvementGaps, readImprovement, seatKind, whoAgrees, type Seat } from "./improvement-tasks.js";
import { liveUseStore } from "./live-use.js";
import { standingOf } from "./roles/index.js";
import { wantedParts } from "./task-parts.js";

export const IMPROVEMENT_METHOD = "method-improve-one-thing";

/** Everyone in the team file by name, and every name the Leader goes by. A Task may be on them, or raised by the Leader. */
async function team(tx: Transaction, settings: ImprovementSettings): Promise<{ seats: Seat[]; leaders: string[]; leaderNames: string[] }> {
  const members = (await tx.team?.current())?.spec?.members ?? [], seats: Seat[] = [];
  for (const { name, roleId } of members) {
    // By what was accepted of the Role last: one that never was, or is on its way out, says nothing about whose seat it is.
    const proposal = (await standingOf(await tx.getRole(roleId), tx))?.proposal;
    seats.push({ name, kind: seatKind({ templateKey: proposal?.templateKey, roleClass: proposal?.roleClass, takesNotices: roleId === settings.leaderRoleId }) });
  }
  const lead = members.filter((_, index) => seats[index]!.kind === "lead"), leaders = lead.map(member => member.actorId);
  const shown = (await tx.listMemberNames?.() ?? []).flatMap(member => leaders.includes(member.memberId) && member.displayName ? [member.displayName] : []);
  return { seats, leaders, leaderNames: [...leaders, ...lead.map(member => member.name), ...shown] };
}

/**
 * Giving it out is the agreement, so what counts is who did. A step the line takes for its entry was given out by whoever put the entry there, for
 * the text as it stood then; an entry the clock put there was given out by nobody.
 */
async function givenOutBy(tx: Transaction, task: Task, operationId: string): Promise<{ actorId: string; fromLine: boolean }> {
  const entry = await tx.sessionLines?.getLiveSessionLineEntryForTask(task.id) ?? null;
  if (entry?.state !== "starting" || ![entry.assignOperationId, entry.startOperationId].includes(operationId)) {
    if (tx.improvement!.by === null) throw new DomainError("IMPROVEMENT_NOT_AGREED", "这一步是系统自动做的，没有人点过头。请统筹或者使用者本人来派。");
    return { actorId: tx.improvement!.by, fromLine: false };
  }
  if (entry.source !== "leader") throw new DomainError("IMPROVEMENT_NOT_AGREED", "这件改进任务是系统自动排进队伍的，没有人点过头。先拿出队伍（line.remove），再请统筹或者使用者本人来派。");
  const then = (await tx.listTaskRevisions(task.id)).filter(revision => revision.createdAt <= entry.appendedAt).sort((a, b) => a.version - b.version).at(-1);
  if (!then || agreedText(then.content) !== agreedText(task.content))
    throw new DomainError("IMPROVEMENT_NOT_AGREED", "派了以后，这件改进任务的正文又改过，点头的不是现在这一份。先拿出队伍（line.remove），看过再派一次。");
  return { actorId: entry.sourceActorId, fromLine: true };
}

/** For a Task that is still todo, at each of the ways to give it out. A Task of another method, or a project that has not turned this on, passes. */
export async function assertImprovementAgreed(tx: Transaction, task: Task, operationId: string): Promise<void> {
  if (!tx.improvement || task.state !== "todo") return;
  if ((await tx.getTaskRevision(task.id, task.currentRevisionId))?.method !== IMPROVEMENT_METHOD) return;
  // Wrong is not off: what cannot be read is thrown on, and the caller is told which section it is and who corrects it.
  const settings = await tx.improvement.settings();
  if (!settings) return;
  const change = readImprovement(task.content), proposal = await tx.getTaskProposal(task.id), liveUse = liveUseStore(tx);
  const gaps = [...improvementGaps(change, await liveUse.getLiveUsePlan(task.id), settings.timeZone),
    ...proposal?.completionBoundary === "used" ? [] : ["完成边界（completionBoundary 写 used）"],
    // Handed in is what says that it is in place; a pull request alone would count as handed in when it is merged.
    ...wantedParts(proposal?.parts).some(part => part.kind === "document") ? [] : ["交什么（parts 里要有一份文档，写装在哪、什么时候装的、到哪看得出来）"]];
  if (gaps.length) throw new DomainError("IMPROVEMENT_INCOMPLETE", `这件改进任务还不能开工，要补 ${gaps.length} 处：${gaps.join("；")}。写法见方法页 ${IMPROVEMENT_METHOD}。`);

  const { seats, leaders, leaderNames } = await team(tx, settings), giver = await givenOutBy(tx, task, operationId);
  const { by, why } = whoAgrees(change, { seats, leaderNames });
  if (giver.actorId !== settings.owner && !(by === "leader" && leaders.includes(giver.actorId)))
    throw new DomainError("IMPROVEMENT_NOT_AGREED", by === "leader" ? "谁派就是谁点头，所以这件改进任务只能由统筹或者使用者本人来派。"
      : `这件改进任务要使用者点头：${why}。${settings.owner ? "请使用者本人把它排进队伍，或者点“开始任务”；只分派给会话不算。" : "配置里没写使用者是谁（projectOwners），请实例管理员补上。"}`);
  // One whose turn has come waits only for those that started: two that both waited would hold each other up.
  const other = await liveUse.onTrial(IMPROVEMENT_METHOD, task.id, !giver.fromLine);
  if (other) throw new DomainError("IMPROVEMENT_ON_TRIAL", `一次只试一处，「${other.title}」${other.started ? "还没有结论" : "已经排在队伍里，还没开工"}（${other.taskId}）。` +
    (other.started ? "等它记了好用，或者撤掉并取消了，再派这件。" : "等它先试完，或者把它拿出队伍（line.remove），再派这件。"));
}
