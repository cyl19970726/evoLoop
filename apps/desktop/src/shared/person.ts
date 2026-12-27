/** What is known of one agent of the team besides what it is at: since when it is there, and what it was seen to be able to do (canvas board 43). */
import type { Capability, CapabilityTrial } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { ResourceTypes } from "./resources";
import { vendorOf, type TeamMember } from "./team";
import { dayOf } from "./day";
import type { GoalMap, GoalMapTask } from "./goal-map";

export interface Tried { capability: Capability; name: string; can: boolean; at: string; /** Why, in the service's words. */ reason: string }

/**
 * What came out of the last trial that settled it, for each thing that was ever tried. One that could not be tried says nothing, and neither does
 * one with another engine or model than it runs on now: that was somebody else. One engine runs the models of several houses (`vendorOf`): where a
 * model is not said, the house has to be the same. Nor does any when it is not known what it runs on.
 */
export function triedOf(trials: ReadonlyArray<Pick<CapabilityTrial, "provider" | "model" | "results">>, runtime: TeamMember["runtime"]): Tried[] {
  const settled = new Map<Capability, Tried>();
  for (const { provider, model, results } of trials) {
    if (!runtime || runtime.provider !== provider || (model && runtime.model ? model !== runtime.model : vendorOf({ provider, model }) !== vendorOf(runtime))) continue;
    for (const { capability, outcome, at, reason } of results) {
      if (outcome === "unsure" || !(capability in capabilityName) || (settled.get(capability)?.at ?? "") >= at) continue;
      settled.set(capability, { capability, name: capabilityName[capability], can: outcome === "has", at, reason });
    }
  }
  return (Object.keys(capabilityName) as Capability[]).flatMap(capability => settled.get(capability) ?? []);
}

/**
 * Since when it is in the team. A seat may have been written down long after its first Session took it: then that one's beginning counts, and once
 * that Session was changed for another before the seat was written down, nothing says when it was. One without a seat is there since its role is.
 */
export function joinedAt(member: Pick<TeamMember, "id" | "roleId">, role: Pick<RoleRecord, "createdAtUtc"> | null | undefined, seat: ResourceTypes["seat"] | null | undefined): string | null {
  if (member.id === member.roleId) return role?.createdAtUtc ?? null;
  if (!seat) return null;
  const { seat: { createdAt, current }, segments } = seat.detail, began = current?.seq === 1 ? current.startedAt : createdAt;
  const at = Date.parse(began) < Date.parse(createdAt) ? began : createdAt, left = segments.at(-1)?.to;
  return left && Date.parse(left) < Date.parse(at) ? null : at;
}
/** By the calendar: one that came last night is there since yesterday. */
export function joinedWords(at: string, now: number, zone: string): string {
  const days = Math.round((Date.parse(`${dayOf(now, zone)}T00:00:00Z`) - Date.parse(`${dayOf(at, zone)}T00:00:00Z`)) / 86_400_000);
  return days > 0 ? `入队 ${days} 天` : "今天入队";
}

/**
 * The Sessions whose Tasks are this agent's: those its seat had, one after the other. Null where they cannot all be told: its seat was not read, or
 * not back to its first one (what a Session of long ago did may be used only today), or it has no seat, and nothing says which it had before. One
 * beside the seat's own is told of only while it is open: it is not among them, or the number would fall when that one is closed.
 */
export function sessionsOf(member: Pick<TeamMember, "id" | "roleId" | "sessionId">, seat: ResourceTypes["seat"] | null | undefined,
  members: ReadonlyArray<Pick<TeamMember, "id" | "sessionIds">>): ReadonlySet<string> | null {
  if (member.id === member.roleId || !seat || seat.detail.olderSeq !== null) return null;
  // Who has a Session now counts before who had it, as in the hours of the day.
  const others = new Set(members.flatMap(each => each.id === member.id ? [] : each.sessionIds));
  return new Set([...member.sessionId ? [member.sessionId] : [], ...seat.detail.segments.map(segment => segment.sessionKey.slice("owned:".length)).filter(id => !others.has(id))]);
}

const daysShown = 7, weekdays = [..."日一二三四五六"];
/**
 * The Tasks that are the work of these Sessions. Null: the service does not say whose work a Task is, or not all Tasks were read. Whose it cannot tell
 * is nobody's, so there may be fewer than there were.
 */
const workOf = (map: Pick<GoalMap, "tasks" | "truncated">, sessions: ReadonlySet<string>): GoalMapTask[] | null =>
  !map.truncated && map.tasks.some(task => task.workSessionId !== undefined) ? map.tasks.filter(task => task.workSessionId && sessions.has(task.workSessionId)) : null;

export interface Week { days: Array<{ day: string; name: string; used: number; handed: number }>; used: number; handed: number; /** Sent back by somebody and being redone now, since whenever. Null: not read which of them were. */ rework: number | null }
/** What came of its Tasks in the last seven days, today the last. Handed over is not used: they are never added up in words. `back`: the open Tasks somebody sent back; the map's rework is wider, taking in a Run that broke off and a check that failed. */
export function weekOf(map: Pick<GoalMap, "tasks" | "truncated">, sessions: ReadonlySet<string>, now: number, zone: string, back: ReadonlySet<string> | null): Week | null {
  const tasks = workOf(map, sessions);
  if (!tasks) return null;
  const today = Date.parse(`${dayOf(now, zone)}T00:00:00Z`);
  const days = Array.from({ length: daysShown }, (_, n) => { const at = new Date(today - (daysShown - 1 - n) * 86_400_000); return { day: at.toISOString().slice(0, 10), name: weekdays[at.getUTCDay()]!, used: 0, handed: 0 }; });
  const on = new Map(days.map(day => [day.day, day]));
  for (const { place, since } of tasks) {
    const day = since && (place === "used" || place === "handed_over") ? on.get(dayOf(since, zone)) : undefined;
    if (day) day[place === "used" ? "used" : "handed"] += 1;
  }
  const sum = (what: "used" | "handed") => days.reduce((all, day) => all + day[what], 0);
  return { days, used: sum("used"), handed: sum("handed"), rework: back && tasks.filter(task => task.place === "rework" && back.has(task.id)).length };
}
/** Who looked at a delivery of its Tasks last, whatever they said of it. */
export function checkedLast(map: Pick<GoalMap, "tasks" | "truncated">, sessions: ReadonlySet<string>): NonNullable<GoalMapTask["checkedBy"]> | null {
  return (workOf(map, sessions) ?? []).flatMap(task => task.checkedBy ?? []).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}
