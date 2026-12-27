/**
 * The one door every 改进任务 goes through before anybody starts on it (docs/architecture/contracts.md): nothing missing, given out by whoever has
 * to agree to it, and no other one still on trial. Registering is never held back. The rules themselves are in ./improvement-tasks.ts.
 */
import type { ImprovementSettings, LiveUseRecord, Task } from "@evoloop/contracts";
import { DomainError, type Reader, type Transaction } from "@evoloop/contracts/ports";
import type { DecisionRequest } from "@evoloop/contracts/decision-requests";
import { agreedTo, dayHasCome, improvementGaps, meets, placeOf, readImprovement, seatKind, whoAgrees, type Improvement, type Place, type Seat } from "./improvement-tasks.js";
import { assertAcceptanceComplete, liveUseStore, stripAcceptanceBlock } from "./live-use.js";
import { standingOf } from "./roles/index.js";
import { wantedParts } from "./task-parts.js";

export const IMPROVEMENT_METHOD = "method-improve-one-thing";

export interface ImprovementTeam { seats: Seat[]; leaders: string[]; leaderNames: string[] }
/** Everyone in the team file by name, and every name the Leader goes by. A Task may be on them, or raised by the Leader. */
export async function improvementTeam(tx: Reader, settings: ImprovementSettings): Promise<ImprovementTeam> {
  const members = (await tx.team?.current())?.spec?.members ?? [], seats: Seat[] = [];
  for (const { name, roleId, sessionId } of members) {
    // By what was accepted of the Role last: one that never was, or is on its way out, says nothing about whose seat it is.
    const proposal = (await standingOf(await tx.getRole(roleId), tx))?.proposal;
    seats.push({ name, kind: seatKind({ templateKey: proposal?.templateKey, roleClass: proposal?.roleClass, takesNotices: roleId === settings.leaderRoleId }),
      group: !!sessionId && !!await tx.messageGroups?.findMessageGroupBySession(sessionId) });
  }
  const lead = members.filter((_, index) => seats[index]!.kind === "lead"), leaders = lead.map(member => member.actorId);
  const shown = (await tx.listMemberNames?.() ?? []).flatMap(member => leaders.includes(member.memberId) && member.displayName ? [member.displayName] : []);
  return { seats, leaders, leaderNames: [...leaders, ...lead.map(member => member.name), ...shown] };
}

/** What is still missing before anybody may start on it. */
export async function improvementLacks(tx: Reader, task: Task, change: Improvement, settings: ImprovementSettings): Promise<string[]> {
  const proposal = await tx.getTaskProposal(task.id);
  return [...improvementGaps(change, await liveUseStore(tx).getLiveUsePlan(task.id), settings.timeZone),
    ...proposal?.completionBoundary === "used" ? [] : ["完成边界（completionBoundary 写 used）"],
    // Handed in is what says that it is in place; a pull request alone would count as handed in when it is merged.
    // The page leaves out what stands between these marks: words put there by hand would be read by whoever works on it, and by nobody who agrees to it.
    ...!proposal?.acceptanceItems && stripAcceptanceBlock(task.content) !== task.content.trimEnd() ? ["验收（正文里有一段手写的验收表，任务页上看不到。删掉它，验收写进 acceptanceItems）"] : [],
    ...wantedParts(proposal?.parts).some(part => part.kind === "document") ? [] : ["交什么（parts 里要有一份文档，写装在哪、什么时候装的、到哪看得出来）"]];
}

export const AGREE = "可以改", NOT_NOW = "先不改";
/** Why the service takes back what it asked. Its own words: what somebody else took back is not asked again. */
export const MOVED_ON = "这件改进任务后来变了，不用再答这一条";
type Hash = (text: string) => string;
/** An id made from what it stands for: the same thing always has the same one. */
const idOf = (hash: Hash, ...parts: (string | number)[]): string => { const h = hash(parts.join(":"));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
/** Whose name it may ask in: not the Leader's, who could then ask one thing and give out another, and not the user's own. */
export const asksInNameOf = (settings: ImprovementSettings, leaders: readonly string[]): string | null =>
  settings.sender && settings.owner && settings.sender !== settings.owner && !leaders.includes(settings.sender) ? settings.sender : null;
/**
 * What the user said to exactly this text. Only a request the service raised itself, to the user, about this Task counts: an id can be worked out,
 * so somebody else may hold it. Nobody but the one it asks can answer a request; what they read first can be rewritten by others, and then it is asked
 * again. `ask`: nothing was said, and under which id it is asked. What they said before it was last found bad is over; `bad` is that finding, while it is
 * still the last thing found: once it was found good after that, nobody is told that it did not work.
 */
export async function userSaid(tx: Reader, task: Task, settings: ImprovementSettings, leaders: readonly string[], hash: Hash):
  Promise<{ said: "ask" | "open" | "agreed" | "refused" | "unasked"; requestId: string | null; at: string | null; bad: LiveUseRecord | null }> {
  const sender = asksInNameOf(settings, leaders), store = tx.decisionRequests;
  const uses = await liveUseStore(tx).listLiveUses(task.id), over = uses.filter(use => use.result === "bad").at(-1), bad = over && over === uses.at(-1) ? over : null, none = { said: "unasked" as const, requestId: null, at: null, bad };
  if (!sender || !store) return none;
  // Raised is version 1 and the answer the next one: in between nobody touched it.
  const ours = (request: DecisionRequest) => request.requestedBy === sender && request.requestedFrom === settings.owner && request.taskId === task.id &&
    (request.state === "withdrawn" || request.version === (request.state === "answered" ? 2 : 1));
  // It ends: every turn has an id of its own, and there are only so many requests.
  for (let turn = 0; ; turn++) {
    const requestId = idOf(hash, "improvement-agree", task.projectId, task.id, hash(agreedTo(task)), ...over ? [over.id] : [], turn), request = await store.getDecisionRequest(requestId);
    if (!request) return { said: "ask", requestId, at: null, bad };
    // The text went away and came back, or the id was taken: the next one.
    if (!ours(request) || request.state === "withdrawn" && request.withdrawnReason === MOVED_ON) continue;
    if (request.state === "open" || request.state === "pending_recipient") return { said: "open", requestId, at: request.createdAt, bad };
    if (request.state !== "answered") return none;
    return { said: request.answer === AGREE ? "agreed" : "refused", requestId, at: request.answeredAt, bad };
  }
}

/**
 * Giving it out is the agreement, so what counts is who did. A step the line takes for its entry was given out by whoever put the entry there, for
 * the text as it stood then; an entry the clock put there was given out by nobody.
 */
async function givenOutBy(tx: Transaction, task: Task, operationId: string): Promise<{ actorId: string; fromLine: boolean; inLine: boolean }> {
  const entry = await tx.sessionLines?.getLiveSessionLineEntryForTask(task.id) ?? null;
  if (entry?.state !== "starting" || ![entry.assignOperationId, entry.startOperationId].includes(operationId)) {
    if (tx.improvement!.by === null) throw new DomainError("IMPROVEMENT_NOT_AGREED", "这一步是系统自动做的，没有人点过头。请统筹或者使用者本人来派。");
    return { actorId: tx.improvement!.by, fromLine: false, inLine: !!entry };
  }
  if (entry.source !== "leader") throw new DomainError("IMPROVEMENT_NOT_AGREED", "这件改进任务是系统自动排进队伍的，没有人点过头。先拿出队伍（line.remove），再请统筹或者使用者本人来派。");
  const then = (await tx.listTaskRevisions(task.id)).filter(revision => revision.createdAt <= entry.appendedAt).sort((a, b) => a.version - b.version).at(-1);
  if (!then || agreedTo(then) !== agreedTo(task))
    throw new DomainError("IMPROVEMENT_NOT_AGREED", "派了以后，这件改进任务的正文或者验收又改过，点头的不是现在这一份。先拿出队伍（line.remove），看过再派一次。");
  return { actorId: entry.sourceActorId, fromLine: true, inLine: true };
}

export interface OnTrial { taskId: string; title: string; started: boolean; place: Place }
/** Every one that takes up its place now, by what its text says and who is in the team today. */
export const onTrial = async (tx: Reader, seats: readonly Seat[]): Promise<OnTrial[]> =>
  (await liveUseStore(tx).onTrial(IMPROVEMENT_METHOD)).map(({ content, ...one }) => ({ ...one, place: placeOf(readImprovement(content).members, seats) }));
/**
 * As the team was when one gave up its place, and as it is now: who served a group then did, whatever became of that seat. Judged by today alone, another Session
 * for one group would make what was tried there long ago stand in the way of every other group. Without a team then, nobody was known: it took up everything.
 */
export async function seatsThen(reader: Reader, seats: readonly Seat[], members: readonly { name: string; sessionId?: string }[] | null): Promise<Seat[]> {
  if (!members) return [];
  const then: Seat[] = [];
  for (const { name, sessionId } of members) {
    const seat = seats.find(item => item.name === name) ?? { name, kind: null };
    if (!seat.group && sessionId && await reader.messageGroups?.findMessageGroupBySession(sessionId)) then.push({ ...seat, group: true });
  }
  return [...then, ...seats];
}
/**
 * Whether it could start but for what is on trial, and its day has come. While something keeps such a one, those registered after it let it go first: without
 * this, one for more than one group would wait for ever, for there is always one of them that tries something. What is the Leader's to agree to is agreed to by
 * giving it out, so nothing says yet whether they will; where it is the user's, they said yes.
 */
export async function isReady(tx: Reader, task: Task, change: Improvement, settings: ImprovementSettings, { seats, leaders, leaderNames }: ImprovementTeam, now: string, hash: Hash): Promise<boolean> {
  if (!dayHasCome(change, now, settings.timeZone) || (await improvementLacks(tx, task, change, settings)).length) return false;
  // Refused for that as well, whatever is on trial.
  if (!await assertAcceptanceComplete(tx, task.id).then(() => true, error => { if (error instanceof DomainError) return false; throw error; })) return false;
  return whoAgrees(change, { seats, leaderNames }).by === "leader" || (await userSaid(tx, task, settings, leaders, hash)).said === "agreed";
}
/** The one it has to let go first, if there is one: registered before it, and in no line, for there it is on trial already. */
async function letsFirst(tx: Transaction, task: Task, place: Place, trial: readonly OnTrial[], settings: ImprovementSettings, team: ImprovementTeam) {
  for (const { taskId } of (await liveUseStore(tx).improvements(IMPROVEMENT_METHOD)).open) {
    if (taskId === task.id) return null;
    const other = await tx.getTask(taskId);
    if (other?.state !== "todo") continue;
    const change = readImprovement(other.content), its = placeOf(change.members, team.seats);
    if (meets(its, place) && trial.some(one => meets(one.place, its)) && await isReady(tx, other, change, settings, team, tx.improvement!.now, tx.improvement!.hash))
      return { title: other.title, taskId, place: its, installBy: change.installBy! };
  }
  return null;
}
/** In whose way it is, in words: `mine` is the place of the one that has to wait. */
const inTheWay = (title: string, place: Place, mine: Place): string => !mine.groups ? `这件占全部（${mine.why}），「${title}」` : !place.groups ? `「${title}」占全部（${place.why}），`
  : `「${title}」也改到${place.groups.filter(name => mine.groups!.includes(name)).map(name => `「${name}」`).join("")}，`;

/** For a Task that is still todo, at each of the ways to give it out. A Task of another method, or a project that has not turned this on, passes. */
export async function assertImprovementAgreed(tx: Transaction, task: Task, operationId: string): Promise<void> {
  if (!tx.improvement || task.state !== "todo") return;
  if ((await tx.getTaskRevision(task.id, task.currentRevisionId))?.method !== IMPROVEMENT_METHOD) return;
  // Wrong is not off: what cannot be read is thrown on, and the caller is told which section it is and who corrects it.
  const settings = await tx.improvement.settings();
  if (!settings) return;
  const change = readImprovement(task.content), gaps = await improvementLacks(tx, task, change, settings);
  if (gaps.length) throw new DomainError("IMPROVEMENT_INCOMPLETE", `这件改进任务还不能开工，要补 ${gaps.length} 处：${gaps.join("；")}。写法见方法页 ${IMPROVEMENT_METHOD}。`);

  const team = await improvementTeam(tx, settings), { seats, leaders, leaderNames } = team, giver = await givenOutBy(tx, task, operationId);
  const { by, why } = whoAgrees(change, { seats, leaderNames });
  if (giver.actorId !== settings.owner) {
    if (!leaders.includes(giver.actorId) && by === "leader") throw new DomainError("IMPROVEMENT_NOT_AGREED", "谁派就是谁点头，所以这件改进任务只能由统筹或者使用者本人来派。");
    if (by === "user") {
      const { said, bad } = await userSaid(tx, task, settings, leaders, tx.improvement.hash), again = bad && (said === "ask" || said === "open") ? `上次试过判了不好，那以前答的“${AGREE}”不算了。` : "";
      const next = { ask: `系统几分钟内会去问使用者，答了“${AGREE}”再派。`, open: `已经在使用者的“等你处理”里问了，答了“${AGREE}”再派。`,
        refused: `使用者答了“${NOT_NOW}”。要再提，先照答复改正文，系统会重新问。`, agreed: `使用者答了“${AGREE}”，请统筹来派。`,
        unasked: "请使用者本人把它排进队伍，或者点“开始任务”；只分派给会话不算。" }[said];
      if (said !== "agreed" || !leaders.includes(giver.actorId))
        throw new DomainError("IMPROVEMENT_NOT_AGREED", `这件改进任务要使用者点头：${why}。${settings.owner ? again + next : "配置里没写使用者是谁（projectOwners），请实例管理员补上。"}`);
    }
  }
  // One whose turn has come waits only for those that started: two that both waited would hold each other up.
  const place = placeOf(change.members, seats), trial = (await onTrial(tx, seats)).filter(one => one.taskId !== task.id);
  const others = trial.filter(one => (one.started || !giver.fromLine) && meets(one.place, place)), other = others[0];
  if (other) throw new DomainError("IMPROVEMENT_ON_TRIAL", `同一个群一次只试一处，${inTheWay(other.title, other.place, place)}${other.started ? "还没有结论" : "已经排在队伍里，还没开工"}（${other.taskId}）。` +
    (others.length > 1 ? `前面一共 ${others.length} 件，都要等。` : "") + (other.started ? "等它记了好用，或者撤掉并取消了，再派这件。" : "等它先试完，或者把它拿出队伍（line.remove），再派这件。"));
  const first = giver.inLine ? null : await letsFirst(tx, task, place, trial, settings, team);
  if (first) throw new DomainError("IMPROVEMENT_ON_TRIAL", `先让「${first.title}」（${first.taskId}）：${inTheWay(first.title, first.place, place)}登记得早，说好 ${first.installBy} 装，在等前面的试完。` +
    "要先派这件，就把那件的“哪天装”往后挪，或者取消那件。");
}
