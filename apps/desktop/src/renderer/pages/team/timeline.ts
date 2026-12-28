/**
 * One handing-on of a Task, step by step, from when it was handed over to now (canvas board 56): what the records of the Task say, what was written
 * on how it is seen to, and what the one it waits for was at meanwhile. What none of them tells is not said. What came before stands on the Task's
 * own page, under 记录.
 */
import type { ConsumerObservation, Delivery, TaskDetail, TaskRevision } from "@evoloop/contracts";
import type { PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { TaskSessionAssignment } from "@evoloop/contracts/session-assignments";
import type { Handoff } from "@evoloop/contracts/team";
import { isSeatOf, type Item } from "../../../shared/steps";
import type { TeamMember } from "../../../shared/team";
import { stretchesOf, turnsOfEach, type DayTurn, type Stretch, type TeamDay } from "../../../shared/team-day";
import { deliveryOf, returns, toldByService, wordsOf } from "../task/model";
import { nobodyTries } from "./handed";

/** `now`: goes on. `yours`: for the person. `bad`: it went wrong, or back. `late`: that is where it lies, and too long. */
export type Look = "done" | "now" | "quiet" | "yours" | "bad" | "late";
export interface Mark { key: string; /** Null: as it is now. */ at: string | null; text: string; look: Look; /** Said on the way over it. */ title?: string }
/** `signed`: who that is, is told by what they sign with alone. */
export interface Said { key: string; by: string | null; at: string; words: string; signed?: true }

export interface Known {
  detail: TaskDetail;
  /** The steps of its hand-offs to a person, in any order. */
  handoffs: readonly Handoff[];
  assignment: TaskSessionAssignment | null;
  /** Every wording, oldest first; null: not read. Only asked for while nothing was handed over. */
  revisions: readonly TaskRevision[] | null;
  /** `noted`: written by the service itself. */
  followUp: { at: string; text: string; noted?: true } | null;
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
  /** With no connection nothing is known to be going on, nor to be tried again. */
  offline?: boolean;
  /** How many stand still in it: each has a line under these. */
  stops: number;
  now: number;
  /** Whom an identifier stands for: `id` is that of the member, where it is one of the team. */
  who: (id: string) => { id: string; name: string | null } | null;
  /** Who is signed in. */
  me: string;
  clock: (at: number) => string;
}

/** As many lines, those of the stops among them. */
export const most = 6;
/** The service gives it out anew when the work on it begins: who gave it, when, and that it was taken are gone then. */
const begun = (given: TaskSessionAssignment): boolean => /^Session line: assigned on the started revision \(|^Runtime dispatch reserved with unchanged Task input$/.test(given.reason);
/** A step of a hand-off to a person, in the two halves of a sentence: who, and what they did. The Task's 记录 says it in the same words. */
export const handoffSaid: Record<Handoff["state"], (step: Handoff, who: (id: string) => string) => [by: string, did: string, look: Look]> = {
  assigned: (step, who) => [who(step.assignedBy), `交给${who(step.recipientActorId)}`, "done"], accepted: (step, who) => [who(step.recipientActorId), "接了", "done"],
  returned: (step, who) => [who(step.recipientActorId), "退回了", "bad"], submitted: (step, who) => [who(step.recipientActorId), "交回来了", "done"],
  released: (step, who) => [who(step.actorId), "收回了", "quiet"], reviewed: (step, who) => [who(step.actorId), "核对过了", "done"],
};
/** Who has it by its Session, the same way. Null: nobody does. */
export function givenSaid(assignment: TaskSessionAssignment | null, who: (id: string) => string): { at: string; by: string; did: string } | null {
  const given = assignment && assignment.state !== "released" ? assignment : null, to = given && (given.target.kind === "owned" ? given.target.sessionId : given.recipientActorId);
  if (!given || !to) return null;
  // Once it was taken, who gave it and when is not in it any more.
  const at = given.ack?.at ?? given.updatedAt;
  return begun(given) ? { at, by: "", did: "开工了" } : given.state === "accepted" ? { at, by: who(to), did: "接了" } : { at, by: who(given.actorId), did: `交给${who(to)}` };
}
/** Put back to be done, in the same words in 协作 and in the Task's 记录. Null: the wording did not put it back. */
export const putBack = (state: string, before: string): string | null => state !== "todo" || before === "todo" ? null : before === "in_progress" ? "退回待办" : "重开了";
/** What the service writes when the end of a Task lets its Session go; 办完了 or 取消了 says that. And what it writes before what a Session lacked. */
const ended = "任务已结束", sentBack = /^Returned by the Session: /, removed = /^Removed from the Session line: /;
/**
 * Each time it was given to a Session, taken on or taken back, from the versions of that, oldest first. Written anew for whoever has it already (before
 * they took it, or by the service as work began) is not said again.
 */
export function givenHistory(versions: readonly TaskSessionAssignment[], who: (id: string) => string): Array<{ key: string; at: string; by: string; did: string; why: string }> {
  let has: string | null = null, took = false;
  return [...versions].sort((a, b) => a.version - b.version).flatMap(given => {
    const to = given.target.kind === "owned" ? given.target.sessionId : given.recipientActorId;
    const line = (by: string, did: string, why = "") => [{ key: `assignment ${given.version}`, at: given.updatedAt, by, did, why }];
    if (given.state === "released") {
      const had = has ?? to;
      has = null; took = false;
      if (given.reason === ended) return [];
      return had && sentBack.test(given.reason) ? line(who(had), "退回了", given.reason.replace(sentBack, "")) : line(who(given.actorId), "收回了", given.reason.replace(removed, ""));
    }
    const same = has === to;
    has = to; took &&= same;
    if (!to || begun(given)) return [];
    if (given.state === "assigned") {
      // Given to them again once they had taken it: that is a new handing, to be taken anew.
      if (same && !took) return [];
      took = false;
      return line(who(given.actorId), `交给${who(to)}`);
    }
    if (took) return [];
    took = true;
    return line(who(to), "接了");
  });
}
/** What was handed back by hand is written down as handed over once it was looked at: whoever did that spoke of no check, and did it before then. */
const lookedAt = (handoffs: readonly Handoff[], deliveryId: string): Handoff | undefined => handoffs.find(step => step.state === "reviewed" && step.deliveryId === deliveryId);
export const byHand = (handoffs: readonly Handoff[], deliveryId: string): boolean => !!lookedAt(handoffs, deliveryId);
/** When it was handed over by whoever did. */
function handedAt(item: Delivery, handoffs: readonly Handoff[]): string {
  const seen = lookedAt(handoffs, item.id), own = seen ? handoffs.filter(step => (step.state === "submitted" || step.state === "returned") && step.version < seen.version) : [];
  return own.sort((a, b) => a.version - b.version).at(-1)?.at ?? item.createdAt;
}
/** What the button writes for who takes a hand-off over (task/Mine.tsx). */
const pressed = "接手了";
/** What was said with a step of a hand-off, by whoever took it. */
export const handoffWords = (step: Handoff): string => step.note === pressed ? "" : step.note;

/** The service lets go of a hand-off by itself as it closes or cancels the Task, at the same instant: nobody took it back. */
export function toldHandoffs(handoffs: readonly Handoff[], detail: { closures?: ReadonlyArray<{ createdAt: string }>; revision: { state: string; createdAt: string } },
  revisions: ReadonlyArray<{ state: string; createdAt: string }> | null): Handoff[] {
  const over = new Set([...detail.closures ?? [], ...[...revisions ?? [], detail.revision].filter(one => one.state === "cancelled")].map(one => time(one.createdAt)));
  return handoffs.filter(step => step.state !== "released" || !over.has(time(step.at)));
}

const time = (at: string): number => Date.parse(at);
const inOrder = (a: { at: string | null }, b: { at: string | null }): number => (a.at === null ? Infinity : time(a.at)) - (b.at === null ? Infinity : time(b.at)) || 0;
const last = <T>(items: readonly T[], count: number): T[] => count > 0 ? items.slice(-count) : [];
/** What the service did by itself for the Session of a person's own (`own-sessions/work.ts`), by what it wrote of why: it signs as one of the team, who did nothing of it. */
const byItself = /^(?:检查过了，服务替自己开的会话交付|PR (?:没合就关了|又打开了)，服务代办(?:取消|重开))。$/;
/** Whoever signed for it; what an agent hands in may be written down by another. Null: the service did, for somebody else. */
const authorOf = (delivery: { submittedByActorId?: string | null; actorId: string; reason?: string }): string | null => byItself.test(delivery.reason ?? "") ? null : delivery.submittedByActorId ?? delivery.actorId;

/** When it was handed on last: what is there of it handed over, else when who has it got it, else as it is written now. */
export function beganAt(detail: TaskDetail, handoffs: readonly Handoff[], assignment: TaskSessionAssignment | null): string {
  const delivery = deliveryOf(detail);
  if (delivery) return handedAt(delivery, handoffs);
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
function recorded({ detail, handoffs, assignment, revisions, followUp, item: now, who: known }: Known): Array<Mark & { at: string }> {
  const who = (id: string | null): string => (id === null ? null : known(id)?.name) ?? "有人", flow = detail.proposal?.flowName, use = detail.completion?.liveUse;
  const own = new Set((detail.deliveries ?? []).map(item => item.taskRevisionId));
  const given = givenSaid(assignment, who);
  return [
    // Handed back by hand, the steps of that say it.
    ...(detail.deliveries ?? []).filter(item => !byHand(handoffs, item.id)).map(item => { const well = item.technicalResult === "passed"; return { key: item.id, at: item.createdAt, text: `${who(authorOf(item))}交了${well ? "" : "，自己检查没过"}`, look: well ? "done" as const : "bad" as const }; }),
    ...(detail.observations ?? []).map(item => { const [text, look] = verdict(item, flow); return { key: item.id, at: item.createdAt, text: `${who(item.observer)}${text}`, look }; }),
    ...toldHandoffs(handoffs, detail, revisions).map(step => { const [by, did, look] = handoffSaid[step.state](step, who); return { key: `handoff ${step.version}`, at: step.at, text: by + did, look }; }),
    ...given ? [{ key: "assignment", at: given.at, text: given.by + given.did, look: "done" as const }] : [],
    ...detail.completion?.handedOver ? [{ key: "handed over", at: detail.completion.handedOver.handedOverAt, text: "交出去给人用了", look: "done" as const }] : [],
    ...(use?.records ?? []).map(item => ({ key: item.id, at: item.createdAt, ...item.result === "good" ? { text: `${who(item.actorId)}用过，好用`, look: "done" as const } : { text: `${who(item.actorId)}用过，不好用`, look: "bad" as const } })),
    ...(detail.closures ?? []).map(item => ({ key: item.id, at: item.createdAt, text: "办完了", look: "done" as const })),
    ...(revisions ?? []).flatMap((item, index) => {
      const before = revisions![index - 1], by = byItself.test(item.reason) ? null : item.actorId, text = item.state === "cancelled" ? `${who(by)}取消了` : !before ? `${who(item.actorId)}写下的` : before.state === "todo" && item.state === "in_progress" ? "开工了"
        // The service writes it anew for its own ends, too, and each time something is handed over.
        : item.state === "done" || own.has(item.id) || toldByService(item.reason) ? null : `${who(by)}${putBack(item.state, before.state) ?? "改了任务"}`;
      return text ? [{ key: item.id, at: item.createdAt, text, look: item.state === "cancelled" ? "quiet" as const : "done" as const }] : [];
    }),
    // Left to the lead, the service's own note of it is what is said last of all; not where the person is asked.
    ...followUp && !(followUp.noted && now?.waits === "lead" && !now.yours) ? [{ key: "follow-up", at: followUp.at, text: followUp.text, look: "quiet" as const }] : [],
  ];
}

const minute = 60_000;
/** Taken up by whom it waits for, and put down again, with nothing to show for it. */
const nothingSaid: Partial<Record<Item["waits"], string>> = { try: "还没说结果", take: "还没说接不接", hand: "还没交", again: "还没交" };
/** It waits for whoever makes it, or makes it again. */
const toMake: ReadonlySet<Item["waits"]> = new Set(["take", "turn", "work", "unsure", "hand", "again"]);
/** A word is said in less. Longer than that at nothing that is told, they may have been at this. */
const wordMs = 10 * minute;
/** When a Turn ended and since when something waits are read from two clocks. */
const clocksMs = 1_000;

/** What the one it waits for was at since, and who else was at it; and where it lies, if they are at nothing now. */
function meanwhile({ detail, handoffs, began, item, late, day, members, awaited, offline, now, clock, who, me }: Known): { marks: Mark[]; going: boolean; lies: Mark | null } {
  if (!item || !day) return { marks: [], going: false, lies: null };
  const delivery = deliveryOf(detail), from = Math.max(time(began), day.start), turns = turnsOfEach(day, members), flow = detail.proposal?.flowName, consumer = detail.proposal?.consumer;
  const is = (member: TeamMember, id: string | null | undefined): boolean => !!id && (isSeatOf(member, id) || who(id)?.id === member.id);
  const makers = [delivery && authorOf(delivery), detail.task.owner, item.step === "试" ? item.from : toMake.has(item.waits) ? item.by : null], makes = (member: TeamMember): boolean => makers.some(id => is(member, id));
  // To make it, or to try it, is what it waits for; anything else they are asked is neither.
  const toTry = item.waits === "try", other = !toTry && !toMake.has(item.waits);
  // Nobody was written down to try it: it lies with who made it.
  const lone = !!awaited && item.step === "试" && [item.from, delivery && authorOf(delivery)].some(id => !!id && (awaited.sessionIds.includes(id) || who(id)?.id === awaited.id || id === awaited.roleId && isSeatOf(awaited, item.from)));
  const seen = (detail.observations ?? []).filter(each => delivery && each.deliveryId === delivery.id);
  const person = consumer === me || detail.proposal?.acceptanceMode === "human_required" || item.yours && item.step === "试";
  // Who was asked to try it, or did: where that is told as one of the team, the others only speak of it, as in the list (`atNow`).
  const asked = members.filter(member => member === awaited && toTry && !lone || !makes(member) && [consumer, toTry ? item.by : null, ...seen.map(each => each.observer)].some(id => is(member, id)));
  // Who gave their word on it only speaks of it since, unless it waits for them again.
  const spokeLast = (member: TeamMember): number => Math.max(...seen.filter(each => is(member, each.observer)).map(each => time(each.createdAt)));
  const tries = (member: TeamMember, at: number): boolean => asked.length ? asked.includes(member) && (toTry && member === awaited || spokeLast(member) === -Infinity || at < spokeLast(member)) : !makes(member) && !member.lead && !person && !(other && member === awaited);
  // Handed over it is tried, until it came back: sent back, found bad in use, or by its own check. From then on it is made again, whatever others say of it.
  const back = [...seen.filter(each => returns(each, flow)).map(each => each.createdAt), ...(detail.completion?.liveUse?.records ?? []).filter(each => each.deliveryId === delivery?.id && each.result === "bad").map(each => each.createdAt),
    ...delivery?.technicalResult === "failed" ? [handedAt(delivery, handoffs)] : []].map(time);
  // It did come back, and by what is not among these.
  if (!back.length && item.step === "做" && item.since && !item.yours && !item.stop) back.push(time(item.since));
  const good = seen.filter(each => each.result === "used").map(each => time(each.createdAt));
  type Doing = "试" | "做" | "办" | "看";
  const doing = (at: number): Doing => {
    const returned = Math.max(...back.filter(each => each <= at)), passed = Math.max(...good.filter(each => each <= at));
    if (!delivery || returned > -Infinity && (item.step === "做" || returned > passed)) return "做";
    return passed > -Infinity && item.step !== "试" ? "办" : "试";
  };
  /** What that member was doing with it. Null: only a word on it. */
  const did = (member: TeamMember, at: number): Doing | null => {
    const what = doing(at), theirs = member === awaited;
    if (theirs && other) return what === "试" && tries(member, at) ? what : "办";
    // Asked whether they take it, they read it: it is not being made before that is said.
    if (theirs && item.waits === "take" && reaches(at)) return "看";
    return what === "试" ? tries(member, at) ? what : null : what === "做" ? theirs && toTry && !lone ? "试" : makes(member) || theirs ? what : null : theirs ? what : null;
  };
  // Theirs since then, which may be later than when it was handed over. Null: that is not told.
  const since = item.since ? time(item.since) : toMake.has(item.waits) && back.length ? Math.max(...back) : null, reaches = (at: number): boolean => since === null || at >= since - clocksMs;
  // `free`: until when they were at something, and whether that was this. `untold`: they are not at it any more, and since when was never told. `aside`: at something nobody wrote down.
  let going = false, touched: number | null = null, free = 0, freeOf: string | null = null, untold = false, aside = false;
  const marks = members.flatMap((member): Mark[] => {
    const theirs = member === awaited, made = makes(member), all = turns.get(member.id) ?? [];
    // The state is the one of the Session it is talked to in; another of its Sessions is at work while its Turn has no end.
    const bars = (of: typeof all) => stretchesOf(of, { start: from, at: now, whole: day.whole, works: session => session !== member.sessionId || member.state === "working" });
    const ended = (bar: Stretch): boolean => !all.some(turn => turn.to === null && turn.taskId === bar.taskId && time(turn.last) === bar.to);
    // The Turn in which it was handed over ends a little later: it is not at it again, unless it came back meanwhile.
    const handing = (turn: DayTurn): boolean => !!delivery && made && turn.taskId === item.taskId && time(turn.from) < time(began), cameBack = since !== null && since > time(began) + clocksMs;
    if (theirs) for (const bar of bars(all)) {
      const on = bar.look === "now", to = on ? Infinity : bar.to;
      if (to >= free) { free = to; freeOf = bar.taskId; }
      untold ||= !on && !ended(bar); aside ||= !bar.taskId && reaches(bar.to) && bar.to - bar.from >= wordMs;
      if (bar.taskId === item.taskId && reaches(to) && all.some(turn => turn.taskId === bar.taskId && (cameBack || !handing(turn)) && time(turn.from) <= bar.to && time(turn.to ?? turn.last) >= bar.from)) touched = bar.from;
    }
    return bars(all.filter(turn => !handing(turn))).flatMap((bar): Mark[] => {
      const what = bar.taskId === item.taskId ? did(member, bar.from) : null, on = bar.look === "now", over = ended(bar);
      if (!what && (bar.taskId === item.taskId || !theirs || !bar.taskId || !on && over && bar.to - bar.from < minute)) return [];
      if (what && on) going = true;
      const until = on || !over ? "" : clock(bar.to);
      return [{ key: `${member.id} ${bar.from}`, at: new Date(bar.from).toISOString(), look: on ? "now" : "quiet",
        text: `${member.name}${on ? "正在" : "在"}${what ? `${what}这件` : bar.title ? `忙“${bar.title}”` : "忙别的活"}${until && `，到 ${until}`}` }];
    });
  }).sort(inOrder);
  const left = nothingSaid[item.waits];
  if (!awaited || !left || item.stop || item.yours || item.going || item.over || !day.whole || awaited.state !== "idle" || free === Infinity) return { marks, going, lies: null };
  // The service asks their model again for what they were told: nothing is held against them for that.
  if (awaited.retryAt && !offline) return { marks, going, lies: { key: "lies", at: null, look: late ? "late" : "quiet", text: `${awaited.name}正在接上`, ...Date.parse(awaited.retryAt) > now && { title: `${clock(Date.parse(awaited.retryAt))} 再试` } } };
  // Nothing is held against them where they did say something of it, where it never left them, or where it is not told since when it is theirs or what they were at: before today, or for long.
  const spoke = toTry ? spokeLast(awaited) : -Infinity, own = item.waits === "again" && delivery?.technicalResult === "failed";
  const short = item.waits === "hand" ? `，${left}` : touched !== null ? spoke >= touched ? "" : `，${left}` : lone || own || aside || since === null || spoke >= since || since < day.start ? "" : "，这件还没动静";
  // At nothing since before it was theirs, that is how it is, and not since when.
  const at = !untold && free > 0 && (since === null ? touched !== null : reaches(free)) ? new Date(free).toISOString() : null;
  return { marks, going, lies: { key: "lies", at, look: late ? "late" : "quiet", text: `${awaited.name}${!at ? "手上空着" : freeOf === item.taskId && short && touched !== null ? "停下了" : "手上空了"}${short}` } };
}

/** As it is now, where nothing above says it. */
function standing({ item, late, words, day }: Known, going: boolean): Mark | null {
  if (!item || item.stop && !item.yours) return null;
  const as = (text: string, look: Look): Mark => ({ key: "now", at: null, text, look });
  if (item.yours) return as("在“今天”等你", "yours");
  // That somebody is at it a Run or the goal map tells; what only the Turns of the day tell, and those not read again, is not said.
  if (item.going) return going || item.byTurns && day && !day.whole ? null : as(words, "now");
  // Whom that waits for, and how long, stands over the lines, and that who has it stands still; but not that it is for nobody.
  if (item.halted || nothingSaid[item.waits] && !item.over && words !== nobodyTries) return null;
  return item.waits === "turn" && item.place === 1 ? as("下一件就是这件", "now") : as(words, late ? "late" : "quiet");
}

/** The lines, the oldest first. What was written down goes before what somebody was at, where there is no room for all. */
export function marksOf(known: Known): Mark[] {
  const { marks, going, lies } = meanwhile(known), end = lies ?? standing(known, going);
  const told = recorded(known).filter(mark => time(mark.at) >= time(known.began)).sort(inOrder), room = most - known.stops - (end ? 1 : 0), kept = last(told, room);
  return [...[...kept, ...last(marks, room - kept.length), ...end?.at ? [end] : []].sort(inOrder), ...end && !end.at ? [end] : []];
}

/** What they said when they handed it on, the oldest first. `wrote`: what was written of how it is seen to, where the lines above have only the first sentence of it; whether it is of this is told already (`seenTo`). */
export function saidOf(detail: TaskDetail, handoffs: readonly Handoff[], began: string, wrote: Pick<Said, "by" | "at" | "words"> | null = null): Said[] {
  const all: Said[] = [
    // Handed back by hand, that step has the words, and when they were said.
    ...(detail.deliveries ?? []).filter(item => !byHand(handoffs, item.id)).map(item => ({ key: item.id, by: authorOf(item), at: item.createdAt, words: item.technicalEvidence })),
    ...(detail.observations ?? []).map(item => ({ key: item.id, by: item.observer, at: item.createdAt, words: wordsOf(item) })),
    ...handoffs.filter(step => step.note !== pressed).map(step => ({ key: `handoff ${step.version}`, by: step.actorId, at: step.at, words: step.note })),
    ...(detail.completion?.liveUse?.records ?? []).map(item => ({ key: item.id, by: item.actorId, at: item.createdAt, words: item.seen })),
    ...wrote ? [{ key: "follow-up", ...wrote, signed: true as const }] : [],
  ];
  return last(all.filter(item => item.words.trim() && (item.signed || time(item.at) >= time(began))).sort(inOrder), most);
}

/** The checks of the pull request, apart from what who handed it in found themselves. Null: it has none. */
export function checksOf({ stale, snapshot }: Pick<PullRequestStatus, "stale" | "snapshot">, revision: string): { text: string; look: "good" | "bad" | "going" | "unread" } | null {
  if (stale || !snapshot) return { text: "PR 的检查没读到", look: "unread" };
  const { checks, headSha } = snapshot, failed = checks.filter(check => check.status === "failure" || check.status === "cancelled").length;
  if (!checks.length) return null;
  // It may be written down short.
  const since = /^[0-9a-f]{7,40}$/i.test(revision) && !headSha.toLowerCase().startsWith(revision.toLowerCase()) ? "，交了以后又改过" : "";
  return failed ? { text: `PR 的检查，${failed} 项没过${since}`, look: "bad" } : checks.some(check => check.status === "pending") ? { text: `PR 的检查还在跑${since}`, look: "going" } : { text: `PR 的检查全过${since}`, look: "good" };
}
