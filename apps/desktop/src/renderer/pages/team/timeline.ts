/**
 * One handing-on of a Task, step by step, from when it was handed over to now (canvas board 56): what the records of the Task say, what was written
 * on how it is seen to, and what the one it waits for was at meanwhile. What none of them tells is not said. What came before stands on the Task's
 * own page, under 记录.
 */
import type { ConsumerObservation, TaskDetail, TaskRevision } from "@evoloop/contracts";
import type { PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { Handoff } from "@evoloop/contracts/team";
import { isSeatOf, type Item } from "../../../shared/steps";
import type { TeamMember } from "../../../shared/team";
import { stretchesOf, turnsOfEach, type TeamDay } from "../../../shared/team-day";
import { deliveryOf, returns, toldByService, wordsOf } from "../task/model";

/** `now`: goes on. `yours`: for the person. `bad`: it went wrong, or back. `late`: that is where it lies, and too long. */
export type Look = "done" | "now" | "quiet" | "yours" | "bad" | "late";
export interface Mark { key: string; /** Null: as it is now. */ at: string | null; text: string; look: Look }
export interface Said { key: string; by: string; at: string; words: string }

export interface Known {
  detail: TaskDetail;
  /** The steps of its hand-offs to a person, in any order. */
  handoffs: readonly Handoff[];
  assignment: TaskSessionAssignment | null;
  /** Every wording, oldest first; null: not read. Only asked for while nothing was handed over. */
  revisions: readonly TaskRevision[] | null;
  followUp: { at: string; text: string } | null;
  /** `beganAt`. */
  began: string;
  /** Its line in the list. Null: it is not there any more. */
  item: Item | null;
  late: boolean;
  /** What that line says (`waitWords`). */
  words: string;
  /** What the team was at today; null: not read. `start`: when the day began. */
  day: (Pick<TeamDay, "turns" | "owners" | "whole"> & { start: number }) | null;
  members: readonly TeamMember[];
  /** Whom it waits for, where that is one of the team. */
  awaited: TeamMember | null;
  /** How many stand still in it: each has a line under these. */
  stops: number;
  now: number;
  name: (id: string) => string | null;
  clock: (at: number) => string;
}

/** As many lines, those of the stops among them. */
export const most = 6;
/** What the button writes for who takes a hand-off over (task/Mine.tsx). */
const pressed = "接手了";

const time = (at: string): number => Date.parse(at);
const inOrder = (a: { at: string | null }, b: { at: string | null }): number => (a.at === null ? Infinity : time(a.at)) - (b.at === null ? Infinity : time(b.at)) || 0;
const last = <T>(items: readonly T[], count: number): T[] => count > 0 ? items.slice(-count) : [];
/** Whoever signed for it; what an agent hands in may be written down by another. */
const authorOf = (delivery: { submittedByActorId?: string | null; actorId: string }): string => delivery.submittedByActorId ?? delivery.actorId;

/** When it was handed on last: what is there of it handed over, else when who has it got it, else as it is written now. */
export function beganAt(detail: TaskDetail, handoffs: readonly Handoff[], assignment: TaskSessionAssignment | null): string {
  const delivery = deliveryOf(detail);
  if (delivery) return delivery.createdAt;
  const given = [...handoffs.filter(step => step.state === "assigned").map(step => step.at), ...assignment && assignment.state !== "released" ? [assignment.ack?.at ?? assignment.updatedAt] : []];
  return given.sort((a, b) => time(a) - time(b)).at(-1) ?? detail.revision.createdAt;
}

function verdict(item: ConsumerObservation, flowName: string | null | undefined): [text: string, look: Look] {
  if (returns(item, flowName)) return ["退回了", "bad"];
  if (item.result !== "used") return ["试过，还有没核到的", "quiet"];
  const unseen = item.conditionReview?.results.filter(each => each.result === "notChecked").length;
  return [unseen ? `试过，有 ${unseen} 条没看成` : "试过，通过", "done"];
}

/** What the records say, whenever it was. */
function recorded({ detail, handoffs, assignment, revisions, followUp, name }: Known): Array<Mark & { at: string }> {
  const who = (id: string): string => name(id) ?? "有人", flow = detail.proposal?.flowName, use = detail.completion?.liveUse;
  const handed: Record<Handoff["state"], (step: Handoff) => [text: string, look: Look]> = {
    assigned: step => [`${who(step.assignedBy)}交给${who(step.recipientActorId)}`, "done"], accepted: step => [`${who(step.recipientActorId)}接了`, "done"],
    returned: step => [`${who(step.recipientActorId)}退回了`, "bad"], submitted: step => [`${who(step.recipientActorId)}交回来了`, "done"],
    released: step => [`${who(step.actorId)}收回了`, "quiet"], reviewed: step => [`${who(step.actorId)}核对过了`, "done"],
  };
  const given = assignment && assignment.state !== "released" ? assignment : null, to = given && (given.target.kind === "owned" ? given.target.sessionId : given.recipientActorId);
  return [
    ...(detail.deliveries ?? []).map(item => ({ key: item.id, at: item.createdAt, ...item.technicalResult === "passed" ? { text: `${who(authorOf(item))}交了`, look: "done" as const } : { text: `${who(authorOf(item))}交了，自己检查没过`, look: "bad" as const } })),
    ...(detail.observations ?? []).map(item => { const [text, look] = verdict(item, flow); return { key: item.id, at: item.createdAt, text: `${who(item.observer)}${text}`, look }; }),
    ...handoffs.map(step => { const [text, look] = handed[step.state](step); return { key: `handoff ${step.version}`, at: step.at, text, look }; }),
    // Once it was taken, who gave it and when is not in it any more.
    ...given && to ? [{ key: "assignment", at: given.ack?.at ?? given.updatedAt, text: given.state === "accepted" ? `${who(to)}接了` : `${who(given.actorId)}交给${who(to)}`, look: "done" as const }] : [],
    ...detail.completion?.handedOver ? [{ key: "handed over", at: detail.completion.handedOver.handedOverAt, text: "交出去给人用了", look: "done" as const }] : [],
    ...(use?.records ?? []).map(item => ({ key: item.id, at: item.createdAt, ...item.result === "good" ? { text: `${who(item.actorId)}用过，好用`, look: "done" as const } : { text: `${who(item.actorId)}用过，不好用`, look: "bad" as const } })),
    ...(detail.closures ?? []).map(item => ({ key: item.id, at: item.createdAt, text: "办完了", look: "done" as const })),
    ...(revisions ?? []).flatMap((item, index) => {
      const before = revisions![index - 1], text = item.state === "cancelled" ? `${who(item.actorId)}取消了` : !before ? `${who(item.actorId)}写下的` : before.state === "todo" && item.state === "in_progress" ? "开工了"
        // The service writes it anew for its own ends, too.
        : item.state === "done" || toldByService(item.reason) ? null : `${who(item.actorId)}改了任务`;
      return text ? [{ key: item.id, at: item.createdAt, text, look: item.state === "cancelled" ? "quiet" as const : "done" as const }] : [];
    }),
    ...followUp ? [{ key: "follow-up", at: followUp.at, text: followUp.text, look: "quiet" as const }] : [],
  ];
}

const minute = 60_000;
/** Taken up by whom it waits for, and put down again, with nothing to show for it. */
const nothingSaid: Partial<Record<Item["waits"], string>> = { try: "还没说结果", take: "还没说接不接", hand: "还没交", again: "还没交" };

/** What the one it waits for was at since, and who else was at it; and where it lies, if they are at nothing now. */
function meanwhile({ detail, began, item, late, day, members, awaited, now, clock }: Known): { marks: Mark[]; going: boolean; lies: Mark | null } {
  if (!item || !day) return { marks: [], going: false, lies: null };
  const delivery = deliveryOf(detail), from = Math.max(time(began), day.start), turns = turnsOfEach(day, members), flow = detail.proposal?.flowName;
  const makers = [delivery && authorOf(delivery), delivery?.actorId, detail.task.owner, item.step === "试" ? item.from : null];
  // Nobody was written down to try it: it lies with who made it.
  const lone = !!awaited && item.step === "试" && [item.from, delivery && authorOf(delivery)].some(id => !!id && (awaited.sessionIds.includes(id) || id === awaited.roleId && isSeatOf(awaited, item.from)));
  // Said of what was handed over, before then: it is made again after it went back, and tried until then.
  const said = (detail.observations ?? []).filter(each => delivery && each.deliveryId === delivery.id).map(each => ({ at: each.createdAt, back: returns(each, flow) })).sort(inOrder);
  const doing = (at: number): "试" | "做" | "办" => {
    const before = said.filter(each => time(each.at) <= at).at(-1);
    return !delivery || before?.back ? "做" : before && item.step !== "试" && item.step !== "做" ? "办" : "试";
  };
  // `free`: until when they were at something. `untold`: they are not at it any more, and since when was never told.
  let going = false, touched = false, free = 0, untold = false;
  const marks = members.flatMap((member): Mark[] => {
    const theirs = member === awaited, tries = theirs && item.step === "试" && !lone, makes = makers.some(id => isSeatOf(member, id)), all = turns.get(member.id) ?? [];
    // The state is the one of the Session it is talked to in; another of its Sessions is at work while its Turn has no end.
    const bars = stretchesOf(all, { start: from, at: now, whole: day.whole, works: session => session !== member.sessionId || member.state === "working" });
    return bars.flatMap((bar): Mark[] => {
      const here = bar.taskId === item.taskId, what = doing(bar.from), on = bar.look === "now", ended = !all.some(turn => turn.to === null && turn.taskId === bar.taskId && time(turn.last) === bar.to);
      if (theirs) { free = Math.max(free, on ? Infinity : bar.to); untold ||= !on && !ended; }
      // Who made it does not try it, and the lead has a word about everything: only where it was asked of them are they trying it.
      if (here ? what === "试" ? !tries && (makes || member.lead) : what === "做" ? !makes && !theirs : !theirs : !theirs || !bar.taskId || !on && ended && bar.to - bar.from < minute) return [];
      if (here && theirs) touched = true;
      if (here && on) going = true;
      const until = on || !ended ? "" : clock(bar.to);
      return [{ key: `${member.id} ${bar.from}`, at: new Date(bar.from).toISOString(), look: on ? "now" : "quiet",
        text: `${member.name}${on ? "正在" : "在"}${here ? `${what}这件` : bar.title ? `忙“${bar.title}”` : "忙别的活"}${until && `，到 ${until}`}` }];
    });
  }).sort(inOrder);
  const left = nothingSaid[item.waits];
  if (!awaited || !left || item.stop || item.yours || item.going || item.over || !day.whole || awaited.state !== "idle" || free === Infinity) return { marks, going, lies: null };
  // From before today it is not told whether they looked at it then.
  const never = time(began) >= day.start && !lone ? "，没接这件" : "", since = free && !untold ? new Date(free).toISOString() : null;
  return { marks, going, lies: { key: "lies", at: since, look: late ? "late" : "quiet",
    text: `${awaited.name}${touched ? `停下了，${left}` : `${since ? "手上空了" : "手上空着"}${never}`}` } };
}

/** As it is now, where nothing above says it. */
function standing({ item, late, words }: Known, going: boolean): Mark | null {
  if (!item || item.stop) return null;
  const as = (text: string, look: Look): Mark => ({ key: "now", at: null, text, look });
  if (item.yours) return as("在“今天”等你", "yours");
  if (item.going) return going ? null : as(words, "now");
  // Whom that waits for, and how long, stands over the lines.
  if (nothingSaid[item.waits] && !item.over) return null;
  return item.waits === "turn" && item.place === 1 ? as("下一件就是这件", "now") : as(words, late ? "late" : "quiet");
}

/** The lines, the oldest first. What was written down goes before what somebody was at, where there is no room for all. */
export function marksOf(known: Known): Mark[] {
  const { marks, going, lies } = meanwhile(known), end = lies ?? standing(known, going);
  const told = recorded(known).filter(mark => time(mark.at) >= time(known.began)).sort(inOrder), room = most - known.stops - (end ? 1 : 0), kept = last(told, room);
  return [...[...kept, ...last(marks, room - kept.length), ...end?.at ? [end] : []].sort(inOrder), ...end && !end.at ? [end] : []];
}

/** What they said when they handed it on, the oldest first. */
export function saidOf(detail: TaskDetail, handoffs: readonly Handoff[], began: string): Said[] {
  return last([
    ...(detail.deliveries ?? []).map(item => ({ key: item.id, by: authorOf(item), at: item.createdAt, words: item.technicalEvidence })),
    ...(detail.observations ?? []).map(item => ({ key: item.id, by: item.observer, at: item.createdAt, words: wordsOf(item) })),
    ...handoffs.filter(step => step.note !== pressed).map(step => ({ key: `handoff ${step.version}`, by: step.actorId, at: step.at, words: step.note })),
    ...(detail.completion?.liveUse?.records ?? []).map(item => ({ key: item.id, by: item.actorId, at: item.createdAt, words: item.seen })),
  ].filter(item => item.words.trim() && time(item.at) >= time(began)).sort(inOrder), most);
}

/** The checks of the pull request, apart from what who handed it in found themselves. Null: it has none. */
export function checksOf({ stale, snapshot }: Pick<PullRequestStatus, "stale" | "snapshot">, revision: string): { text: string; look: "good" | "bad" | "going" | "unread" } | null {
  if (stale || !snapshot) return { text: "PR 的检查没读到", look: "unread" };
  const { checks, headSha } = snapshot, failed = checks.filter(check => check.status === "failure" || check.status === "cancelled").length;
  if (!checks.length) return null;
  const since = /^[0-9a-f]{40}$/i.test(revision) && headSha.toLowerCase() !== revision.toLowerCase() ? "，交了以后又改过" : "";
  return failed ? { text: `PR 的检查，${failed} 项没过${since}`, look: "bad" } : checks.some(check => check.status === "pending") ? { text: `PR 的检查还在跑${since}`, look: "going" } : { text: `PR 的检查全过${since}`, look: "good" };
}
