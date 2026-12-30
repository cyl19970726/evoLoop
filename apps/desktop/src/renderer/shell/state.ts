import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { TeamMember } from "../../shared/team";
import { readTime, type Zone } from "../../shared/day";
import { circling } from "../../shared/troubles";

/** Nothing is known for sure, or somebody else is waited on: a hollow grey dot, neither the person's to act on nor stopped. */
export const hollowDot = "border-[1.5px] border-muted-foreground";
/** A Session's state in the words and colours of the canvas. */
export const sessionStates: Record<ProjectSessionState, { word: string; dot: string }> = {
  working: { word: "在做", dot: "bg-running" },
  idle: { word: "空闲", dot: "bg-idle" },
  starting: { word: "启动中", dot: "bg-idle" },
  blocked: { word: "停住了", dot: "bg-destructive" },
  unknown: { word: "待核对", dot: hollowDot },
  closed: { word: "已关闭", dot: "bg-idle" },
};
export const waitingForYou = { word: "等你", dot: "bg-warning" };
/** It stopped, and comes back by itself. */
export const comingOn = { word: "正在接上", dot: "bg-idle" };
/** When the service asks again, said on the way over 正在接上. Not once that time has passed: what came of it is not heard yet. */
export const triesAt = (at: string | undefined, zone: Zone, now: Date = new Date()): string | undefined =>
  at && zone && Date.parse(at) > now.getTime() ? `${readTime(at, zone, now)} 再试` : undefined;
/** It is working, and compacts in circles. */
export const maybeStuck = { word: "可能卡住", dot: hollowDot };
/** One's own session in a list: what it does, or, when it does nothing, the day it was last used. */
export function ownState(session: OwnSession, asks: boolean, offline: boolean, day: string, replied = false): { dot: string; side: string; sideClass?: string; fresh?: true } {
  if (asks || session.work?.step === "asks_owner") return { dot: waitingForYou.dot, side: waitingForYou.word, sideClass: "text-warning" };
  if (session.state === "preparing") return { dot: "bg-idle", side: "正在准备" };
  if (session.state === "failed") return { dot: "bg-destructive", side: "没建成" };
  if (session.state === "kept") return { dot: "bg-idle", side: "先留着" };
  if (session.state === "ending") return { dot: "bg-idle", side: "正在结束" };
  if (circling({ state: session.activity, troubles: session.troubles }, offline)) return { dot: maybeStuck.dot, side: maybeStuck.word };
  const now = stateNow(session.activity, offline);
  if (session.activity !== "idle" && session.activity !== "closed") return { dot: now.dot, side: now.word };
  // Its own Turn is over, and a helper it opened goes on: it is not done, whatever it has replied.
  if (session.helpersAtWork && session.activity === "idle") { const on = stateNow("working", offline); return { dot: on.dot, side: on.word }; }
  // It has answered since the person last looked: the row stands out until it is opened. What it is doing or asking is said first.
  if (replied) return { dot: "bg-foreground", side: "回完了", sideClass: "text-foreground", fresh: true };
  // 用过了 stands where the day would: while the session is doing something, that is what is said.
  return session.work?.step === "used" ? { dot: "bg-(--role-green)", side: "用过了" } : { dot: now.dot, side: day };
}

/** With no connection nothing is known to be going on: an agent last seen working is not said to be. */
export const stateNow = (state: ProjectSessionState, offline: boolean): { word: string; dot: string } =>
  offline && (state === "working" || state === "starting") ? { word: "离线", dot: "bg-idle" } : sessionStates[state];

/**
 * One agent of the team, said the same way beside its name in the sidebar and on 团队. Two things at once: the dot says whether it is working, the
 * words say whether it waits for the person. `own`: the Sessions the one here stopped.
 */
export function memberNow(member: TeamMember, waiting: ReadonlySet<string>, own: ReadonlySet<string>, offline: boolean, /** The Sessions that are coming back by themselves. */ returning: ReadonlySet<string> = new Set()): { asks: boolean; stuck: boolean; now: ProjectSessionState | null; word: string | null; dot: string;
  /** Stopped, or resting, and coming back by itself. */ coming: boolean } {
  const asks = member.sessionIds.some(id => waiting.has(id));
  // What one stopped oneself is not stuck: it rests until something is said.
  const now = member.state === "blocked" && member.sessionId && own.has(member.sessionId) ? "idle" : member.state;
  // One that asks waits for an answer, whatever it did before it asked.
  const stuck = !asks && circling(member, offline) !== null;
  // Stopped and coming back, or resting until the service asks the model again.
  const on = !offline && (now === "blocked" ? !!member.sessionId && returning.has(member.sessionId) : now === "idle" && !!member.retryAt);
  // Coming back by itself it is not stopped: said as at the head of its page.
  const state = stuck ? maybeStuck : on ? comingOn : now ? stateNow(now, offline) : null;
  // Working and stopped keep their own colour; a resting one that waits for the person takes the waiting yellow.
  return { asks, stuck, coming: on && !stuck, now, word: state?.word ?? null, dot: asks && (offline || now !== "working") && (now !== "blocked" || on) ? waitingForYou.dot : state?.dot ?? "bg-idle" };
}
