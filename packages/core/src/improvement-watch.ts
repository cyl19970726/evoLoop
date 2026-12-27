/**
 * What the service does by itself for the 改进任务 of a project that names somebody to write as: what to ask the user, whose turn it is, and which stand
 * still (docs/architecture/contracts.md). Read afresh at every round; who hears it, and whether they heard it already, is found by the caller.
 */
import type { ImprovementSettings, LiveUsePlan, LiveUseRecord, OpenImprovement, Task } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import { chaseFrom, DAY_MS, type ChaseStage } from "./improvement-chase.js";
import { asksInNameOf, IMPROVEMENT_METHOD, improvementLacks, improvementTeam, isReady, onTrial, seatsThen, userSaid } from "./improvement-gate.js";
import { dayHasCome, meets, placeOf, readImprovement, sameChange, whoAgrees, withNames, type Place } from "./improvement-tasks.js";
import { judgingObservation, liveUseStore } from "./live-use.js";
import { standingOf } from "./roles/index.js";

export interface ImprovementChase {
  taskId: string; title: string; stage: ChaseStage; from: string;
  /** What cannot start while it stands there. */
  place: Place;
  /** Which wait this is. Another day, another one who has it, or anything done to it since, is another wait and begins at the first step. */
  key: (string | number)[];
  /** Whoever has to move: a Session or an actor. Null: nobody is known for it, and `nobody` says why. */
  /** `name`: in the team file, for an agent. `shown`: as the user knows them, null when there is no such name. */
  first: { id: string; name: string; shown: string | null } | null;
  /** Not given out; given to a Session and not started, which only the Leader or the user can do; on somebody not written down; checked by nobody named. */
  nobody: "not_given_out" | "not_started" | "no_holder" | "no_checker" | null;
  installBy: string | null;
  /** It says that it is in place and waits to be checked there; and the day it said so. */
  handedIn: string | null; handedInAt: string | null;
  /** Whoever checked it found that it is not right. It may stand there all the same. */
  turnedDown: boolean;
  /** It was said to be in place, was not found bad, and that counts no more: it may stand there all the same. `since`: it was reopened; the Task was changed; or it was handed in once more, as not done. */
  installedOnce: { at: string; since: "put_back" | "changed" | "not_done" } | null;
  /** What was tried last was found bad, and this is another try, not looked at yet: the bad one may stand there still. */
  triedBad: boolean;
  /** The text of the Task with the names the user knows, and what is accepted. */
  content: string; acceptance: string;
  /** The Delivery to look at, and what was agreed about looking. */
  look: { deliveryId: string; plan: LiveUsePlan; planVersion: number } | null;
}
/** What came of it the last time, as the user is told: names, and in the words of whoever wrote them. */
export interface LastTry { /** When it was said to be in place. */ handedInAt: string | null; foundBy: string; seen: string; reopened: { /** Null: nobody the user knows by a name. */ by: string | null; reason: string } | null; /** It was started again after that, and nobody concluded. */ since: boolean; /** What was tried then is, word for word, what is asked about now. */ sameChange: boolean }
export interface ImprovementWatch {
  sender: string; owner: string; everyMs: number;
  /** `last`: it was given out before and found bad. */
  ask: { taskId: string; title: string; requestId: string; why: string; content: string; acceptance: string; last: LastTry | null }[];
  /** Requests for a yes that still ask what is to be asked. */
  standing: string[];
  chase: ImprovementChase[];
  /** Those that waited and can be given out now: of any that share a group, the first one. */
  turns: { taskId: string; title: string; freedAt: string }[];
}

const latest = (...times: (string | null | undefined)[]): string => times.filter((time): time is string => !!time).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1)!;

export async function watchImprovements(reader: Reader, settings: ImprovementSettings, hash: (text: string) => string, now: string): Promise<ImprovementWatch | null> {
  const team = await improvementTeam(reader, settings), { seats, leaders, leaderNames } = team, sender = asksInNameOf(settings, leaders);
  if (!sender) return null;
  const everyMs = settings.everyMs ?? DAY_MS, liveUse = liveUseStore(reader), { open, freed, moved } = await liveUse.improvements(IMPROVEMENT_METHOD), trial = await onTrial(reader, seats);
  const left: { taskId: string; at: string; place: Place }[] = [];
  for (const one of freed) left.push({ taskId: one.taskId, at: one.at, place: placeOf(readImprovement(one.content).members, await seatsThen(reader, seats, one.members)) });
  /** Those that may have gone first until then: their day had come, and they were written anew or cancelled. */
  const gaveWay = moved.map(({ content, ...one }) => ({ ...one, change: readImprovement(content) })).filter(one => dayHasCome(one.change, one.at, settings.timeZone))
    .map(({ change, ...one }) => ({ ...one, place: placeOf(change.members, seats) }));
  /** What those registered after it leave free this round: `told`, for one that was told to go, or would keep the rest waiting once that one went; `ahead`, for one that goes first. */
  const told: Place[] = [], ahead: Place[] = [];
  const members = (await reader.team?.current())?.spec?.members ?? [];
  const watch: ImprovementWatch = { sender, owner: settings.owner!, everyMs, ask: [], standing: [], chase: [], turns: [] };
  // One identity may stand there more than once: a Session is one of them, and what is sent to the identity goes to the primary one (`teamMemberSession`).
  const memberOf = (id: string) => members.find(member => member.sessionId === id) ?? members.find(member => member.actorId === id && member.primary) ?? members.find(member => member.actorId === id), seated = await reader.seats?.list() ?? [];
  /**
   * What the user knows them by: the seat, as in the list of the team; else what their Session is called, for a Role may have several; then the Role. Null:
   * there is none of these. A name of the team file or an id is for commands, and says nothing to them: a seat that took its name from there is passed over.
   */
  const shownAs = async (id: string, member = memberOf(id), sessionId: string | null = member?.sessionId ?? null): Promise<string | null> => {
    const isShort = (name: string) => members.some(one => one.name === name);
    if (leaders.includes(member?.actorId ?? id)) return "统筹";
    const seat = sessionId && seated.find(one => one.kind !== "own" && one.currentSessionId === sessionId)?.name;
    if (seat && !isShort(seat)) return seat;
    const called = sessionId && (await reader.sessionAssignments?.getSessionProfile({ kind: "owned", sessionId }))?.displayName?.trim();
    if (called && !isShort(called)) return called;
    const roleId = member?.roleId ?? (sessionId ? (await reader.getRuntimeSession(sessionId))?.roleId : undefined), role = roleId ? await reader.getRole(roleId) : null;
    return (await standingOf(role, reader) ?? role)?.proposal.title?.trim() || null;
  };
  const named = async (id: string, sessionId?: string) => ({ id, name: memberOf(id)?.name ?? id, shown: await shownAs(id, memberOf(id), sessionId) });
  /** Those of the team that a text names, as the user knows them. */
  const namesIn = async (content: string) => {
    const names = new Map<string, string>();
    for (const member of members) { const known = content.includes(member.name) && await shownAs(member.actorId, member); if (known) names.set(member.name, known); }
    return names;
  };
  /**
   * Who was given it: by name, by Session, or the only one of the team in the Role that owns it. `at` and `mark` are of the last time that changed, so
   * whoever gets it back after somebody else had it has it anew. `given`: it was given out as it stands now; what was reopened keeps its old assignment.
   */
  const holding = async (task: Task) => {
    const assignment = await reader.sessionAssignments?.getTaskSessionAssignment(task.id) ?? null, handoff = await reader.team?.handoff(task.id) ?? null;
    const assigned = assignment && assignment.state !== "released" ? assignment : null, handed = handoff && handoff.state !== "released" && handoff.state !== "returned" ? handoff : null;
    const inRole = members.filter(member => member.roleId === task.owner);
    return { who: assigned ? await (assigned.target.kind === "owned" ? named(assigned.target.sessionId, assigned.target.sessionId) : named(assigned.recipientActorId ?? assigned.target.linkId))
      : handed ? await named(handed.recipientActorId) : inRole.length === 1 ? await named(inRole[0]!.actorId) : null,
      given: (assigned ?? handed)?.taskRevisionId === task.currentRevisionId,
      at: [assignment?.updatedAt, handoff?.at], mark: `${assignment?.version ?? 0}.${handoff?.version ?? 0}` };
  };

  /** Whoever wrote a record is kept as an identity alone. Where several of the team share it, nothing says which of them it was: it is the Role they share. */
  const nameOf = async (id: string) => id === settings.owner ? "你" : shownAs(id, memberOf(id), members.filter(member => member.actorId === id).length > 1 ? null : undefined);
  /** Nothing records whether it was put back as it was. What was written when it was last reopened is all there is. */
  const lastTry = async (bad: LiveUseRecord, content: string): Promise<LastTry> => {
    const revisions = [...await reader.listTaskRevisions(bad.taskId)].sort((a, b) => a.version - b.version), then = revisions.findIndex(revision => revision.id === bad.taskRevisionId);
    const back = revisions.filter((revision, at) => at > then && revision.state === "todo" && revisions[at - 1]?.state !== "todo"), out = back[0] ? revisions.slice(revisions.indexOf(back[0])) : [];
    return { sameChange: then >= 0 && sameChange(revisions[then]!.content, content), handedInAt: (await reader.getDelivery(bad.deliveryId))?.createdAt ?? null, foundBy: await nameOf(bad.actorId) ?? "约好的人", seen: bad.seen, reopened: back.length ? { by: await nameOf(back.at(-1)!.actorId), reason: back.at(-1)!.reason } : null, since: out.some(revision => revision.state === "in_progress") };
  };

  for (const item of open) {
    const task = await reader.getTask(item.taskId);
    if (!task) continue;
    const change = readImprovement(task.content), place = placeOf(change.members, seats), plan = await liveUse.getLiveUsePlan(task.id), revision = await reader.getTaskRevision(task.id, task.currentRevisionId);
    // Judged by the last time that it was said to be in place: what was handed in after that as not done took nothing out of there.
    const revisions = item.delivery ? await reader.listTaskRevisions(task.id) : [], versionOf = (id: string) => revisions.find(version => version.id === id)?.version ?? 0;
    const said = item.delivery && [...await reader.listDeliveries(task.id)].filter(one => one.technicalResult === "passed")
      .sort((a, b) => versionOf(a.taskRevisionId) - versionOf(b.taskRevisionId) || Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1)).at(-1);
    const putBack = !!said && revisions.some(version => version.state === "todo" && version.version > versionOf(said.taskRevisionId));
    const uses = item.delivery ? await liveUse.listLiveUses(task.id) : [];
    const bad = !said ? null : said.id === item.delivery!.id ? item.delivery!.bad : uses.find(use => use.deliveryId === said.id && use.result === "bad") ?? null;
    // Put back after it was found bad, it is another try, and nobody has to take it out. Taking it out writes a version as well: only one that is todo says so.
    const delivery = item.delivery && { ...item.delivery, bad: putBack ? null : bad };
    // It stays so for whoever gets it next, until it is said to be in place again. That it was not looked at yet says nothing, nor does the last try about this one.
    const checked = item.delivery && judgingObservation((await reader.listObservations(task.id)).filter(seen => seen.deliveryId === (said ?? item.delivery!).id), (await reader.getTaskProposal(task.id))?.flowName), turnedDown = !!checked && checked.result !== "used" && !(putBack && bad);
    const installedOnce = said && delivery!.now === "none" && !bad ? { at: said.createdAt, since: said.id !== item.delivery!.id ? "not_done" as const : putBack ? "put_back" as const : "changed" as const } : null;
    const add = async (first: ImprovementChase["first"], nobody: ImprovementChase["nobody"], heldSince: string, delivery: OpenImprovement["delivery"], ...since: (string | number | null | undefined)[]) => {
      const from = chaseFrom({ installBy: change.installBy, timeZone: settings.timeZone, heldSince, handedOver: delivery?.now === "handed_over",
        dueAt: plan?.dueAt ?? null, badAt: delivery?.bad?.createdAt ?? null }, everyMs);
      if (!from) return;
      const key = from.stage === "undo" ? [task.id, "undo", delivery!.bad!.id, first?.id ?? "-", ...since.map(value => value ?? "-")] : from.stage === "look" ? [task.id, "look", delivery!.id, plan!.version]
        : [task.id, "install", task.currentRevisionId, delivery?.now ?? "-", delivery?.id ?? "-", first?.id ?? "-", ...since.map(value => value ?? "-")];
      watch.chase.push({ taskId: task.id, title: task.title, ...from, place, key, first, nobody: first ? null : nobody, installBy: change.installBy, ...delivery?.now === "handed_in" ? { handedIn: delivery.id, handedInAt: delivery.createdAt } : { handedIn: null, handedInAt: null }, turnedDown, installedOnce,
        triedBad: from.stage === "install" && uses.at(-1)?.result === "bad", content: withNames(task.content, await namesIn(task.content), seats.map(seat => seat.name)), acceptance: task.acceptance,
        look: from.stage === "look" ? { deliveryId: delivery!.id, plan: { by: plan!.by, dueAt: plan!.dueAt, where: plan!.where }, planVersion: plan!.version } : null });
    };

    if (task.state === "in_progress") {
      if (delivery?.now === "handed_over") { if (!delivery.concluded && plan) await add(await named(plan.by), null, delivery.createdAt, delivery); }
      // Counted from when it was found bad, so not from another confirmation either: that would tell the same one again at once.
      else if (delivery?.bad) { const held = await holding(task); await add(held.who, "no_holder", delivery.bad.createdAt, delivery); }
      else if (delivery?.now === "handed_in") {
        const consumer = (await reader.getTaskProposal(task.id))?.consumer;
        await add(consumer ? await named(consumer) : null, "no_checker", delivery.createdAt, delivery);
      } else {
        const held = await holding(task);
        await add(held.who, "no_holder", latest(revision?.createdAt ?? item.createdAt, delivery?.createdAt, checked?.createdAt, ...held.at), delivery, held.mark);
      }
      continue;
    }

    const lacks = (await improvementLacks(reader, task, change, settings)).length > 0, entry = await reader.sessionLines?.getLiveSessionLineEntryForTask(task.id) ?? null;
    const { by, why } = whoAgrees(change, { seats, leaderNames }), byUser = !lacks && by === "user" && !(entry?.source === "leader" && entry.sourceActorId === settings.owner);
    const answer = byUser ? await userSaid(reader, task, settings, leaders, hash) : null;
    if (answer?.said === "ask") { const names = await namesIn(task.content);
      watch.ask.push({ taskId: task.id, title: task.title, requestId: answer.requestId!, why: [...names].reduce((words, [name, shown]) => words.replaceAll(`「${name}」`, `「${shown}」`), why),
        content: withNames(task.content, names, seats.map(seat => seat.name)), acceptance: task.acceptance, last: answer.bad && await lastTry(answer.bad, task.content) }); }
    if (answer?.said === "open") watch.standing.push(answer.requestId!);
    // With the user, or turned down by them: nobody else has to move, and the Leader was told what they said.
    if (answer && ["ask", "open", "refused"].includes(answer.said)) continue;
    // Behind another one it is not late, whatever its day says.
    const since = <T extends { taskId: string; at: string; place: Place }>(all: readonly T[]) => all.filter(one => one.taskId !== task.id && Date.parse(one.at) > Date.parse(item.createdAt) && meets(one.place, place));
    // Only what stood in its own way, and since it was registered: another group's place says nothing about it, and changes nothing about how long it stands still.
    const kept = trial.some(one => one.taskId !== task.id && meets(one.place, place)), behind = !entry && ahead.some(one => meets(one, place)), frees = since(left), freedAt = frees.at(-1)?.at ?? null;
    if (!entry && await isReady(reader, task, change, settings, team, now, hash)) {
      // Also once nothing keeps it any more: those that let it go first could not have moved, so they are not late the moment that it can. For as long as somebody
      // is told of it, the Leader twice and then the user: when it stays after that, nobody would hear of the rest either, and they can go.
      if (kept || frees.some(one => dayHasCome(change, one.at, settings.timeZone) && Date.parse(now) < Date.parse(one.at) + 3 * everyMs)) ahead.push(place);
      else if (told.some(one => meets(one, place))) told.push(place);
    }
    if (kept || behind) continue;
    if (freedAt && !lacks && !entry && answer?.said !== "unasked" && !told.some(one => meets(one, place))) { told.push(place); watch.turns.push({ taskId: task.id, title: task.title, freedAt }); }
    // In a line it is with that Session. Only assigned it is still the Leader's to start; whoever has it cannot.
    const held = await holding(task);
    // Not part of what the wait is known by: it only waits a while longer, and what stands with the user stays there.
    const gave = since(gaveWay.filter(one => Date.parse(one.createdAt) < Date.parse(item.createdAt))).at(-1)?.at;
    await add(entry ? await named(entry.sessionId, entry.sessionId) : null, held.given ? "not_started" : "not_given_out", latest(revision?.createdAt ?? item.createdAt, freedAt, gave, entry?.appendedAt ?? item.line.leftAt, answer?.at,
      ...held.at), null, entry?.id, item.line.entries, held.mark, freedAt);
  }
  return watch;
}

/** The Tasks whose look is told by the rounds above and not by the reminder every live use has; null: the project names nobody to write as. */
export async function improvementLooks(reader: Reader, settings: ImprovementSettings): Promise<Set<string> | null> {
  if (!asksInNameOf(settings, (await improvementTeam(reader, settings)).leaders)) return null;
  const { open } = await liveUseStore(reader).improvements(IMPROVEMENT_METHOD);
  return new Set(open.filter(item => item.delivery?.now === "handed_over" && !item.delivery.concluded).map(item => item.taskId));
}
