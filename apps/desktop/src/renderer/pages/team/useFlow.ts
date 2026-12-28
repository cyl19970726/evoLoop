/**
 * The open work as it stands now (shared/steps.ts), from the five readings that tell it, and what was written of the pieces that wait too long. 协作
 * lists it, 成员 says how much of it waits, and 今天 says 停住了 of what stands with somebody: all go by this one, so that they say the same.
 */
import { useState } from "react";
import { dayOf, turned } from "../../../shared/day";
import type { GoalMapTask } from "../../../shared/goal-map";
import { atNow, flowOf, isSeatOf, type Item, type Known } from "../../../shared/steps";
import { seenTo, withPast } from "../../../shared/team-day";
import { stillWaiting, type TeamMember } from "../../../shared/team";
import { carded, sinceStop } from "../../../shared/waiting";
import { useLink, useResource, useResources, useSpace, useZone } from "../../data/hooks";
import { named } from "../task/side";
import { useStops } from "../today/useStops";
import { notThere, useTrust } from "../trust";
import { useOfToday } from "./useOfToday";
import { useSigners } from "./useSigners";

/** Of those that wait too long, for as many it is read what is being done about them: each is one more thing to ask for. */
export const asked = 20;

function useStanding(clock: number, /** The Turns of the day are wanted though nobody is stopped. */ ofDay: boolean) {
  const { actorId } = useSpace(), zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped";
  const workRead = useResource("openWork"), teamRead = useResource("team"), mapRead = useResource("goalMap"), askedRead = useResource("decisions"), { stops } = useStops();
  const { read: dayRead, past } = useOfToday("teamDay", clock, ofDay || stops.length > 0);
  const work = workRead.data, team = teamRead.data, map = mapRead.data, workNew = useTrust(workRead) === "fresh";
  // Read some time ago and not since, it is known up to then how things stand: no wait has grown longer than that.
  const readAt = workRead.readAt ? Date.parse(workRead.readAt) : 0, now = (offline || !workNew) && readAt ? readAt : Math.max(clock, readAt), today = zone ? dayOf(now, zone) : "";
  const turns = zone && !turned(dayRead.data, now, zone) && dayRead.data?.whole ? dayRead.data.turns : null;
  // Who took it up, and whether it is the person's, is in three more readings. Until they are there nothing is said to wait too long; one that could
  // not be read is said to be missing, for what it would have told may be taken up already.
  const rest = [{ read: mapRead, here: !!map, trust: useTrust(mapRead) }, { read: askedRead, here: !!askedRead.data, trust: useTrust(askedRead) }, { read: dayRead, here: !!turns, trust: useTrust(dayRead) }];
  const known = rest.every(({ read, here, trust }) => here || trust === "old" || notThere(read) || trust === "fresh" && !(past && read === dayRead)), missing = known && rest.some(({ here, trust }) => !here || trust === "old" && !offline);

  const places = new Map(map?.tasks.map(task => [task.id, task])), listed = withPast(team?.members ?? [], dayRead.data?.owners);
  const { signs, alone, nameOf } = useSigners(listed);
  // A Session of somebody who only works under the role of another is among those of that other in the list. What is done in it is not theirs.
  const members = !alone.size ? listed : listed.map(member => member.sessionIds.some(id => alone.has(id)) ? { ...member, sessionIds: member.sessionIds.filter(id => !alone.has(id)) } : member), lead = members.find(member => member.lead);
  /** How the map calls who it waits for. Not where that is whose Task it is, in the place of who was asked to try it: they do not stand in for them. */
  const heardOf = (task: GoalMapTask | undefined, { waits, misnamed }: Pick<Item, "waits" | "misnamed">) => task && !task.waitingTaskId && !(waits === "try" && misnamed) ? named(task)?.waitingOn : null;
  const signerOf = (id: string | null): TeamMember | undefined => members.find(each => each.id === signs.get(id ?? ""));
  /** With no seat, the Session one is talked to in may be of somebody who only works under the role. */
  const sessionOf = (member: TeamMember | null | undefined): string | null => member?.sessionIds.find(id => id === member.sessionId) ?? member?.sessionIds[0] ?? null;
  /** An agent goes by an identity of its own in what it is asked to try: the team file says whose, and where it does not, by its name it is known again. */
  const calledSo = (name: string | null | undefined): TeamMember | null => { const found = name ? members.filter(each => each.name === name) : []; return found.length === 1 ? found[0]! : null; };
  const byOf = (id: string | null, at: Pick<Item, "by" | "waits" | "misnamed">): string | null => {
    // Who makes it is known by the Session it is in: the Turns of the day and what waits for it go by that.
    if (at.waits !== "try" || !at.by || at.by === actorId) return at.by;
    const by = alone.get(at.by) ?? at.by;
    return members.some(each => isSeatOf(each, by)) ? by : sessionOf(signerOf(by) ?? calledSo(heardOf(id ? places.get(id) : undefined, at) ?? nameOf(by))) ?? by;
  };
  const seated = (work?.tasks ?? []).map(task => { const by = byOf(task.id, task.at), from = sessionOf(signerOf(task.at.from)) ?? task.at.from; return by === task.at.by && from === task.at.from ? task : { ...task, at: { ...task.at, by, from } }; });
  const stands = useResources("recovery", stops.map(stop => stop.sessionId)), stopped = stops.map(({ id, sessionId, member, since, cause, taskId }) => {
    const read = stands.get(sessionId), reading = !read || read.freshness === "checking" && !sinceStop(read);
    return { id, memberId: member.id, since, cause, ...taskId !== undefined && { taskId }, ...reading && { reading: true as const } };
  });
  // Of a role with several seats, all of them. The goal map calls one of the team by their name, or by the title of their role.
  const still = new Set(stops.filter(stop => !alone.has(stop.sessionId)).map(stop => stop.member.id)), roles = useResources("role", [...new Set(stops.map(stop => stop.member.roleId))]);
  const standsStill = (id: string, called?: string): boolean => {
    const sat = members.filter(each => each.sessionIds.includes(id)), of = sat.length ? sat : members.filter(each => each.roleId === id);
    return of.length > 0 && of.every(each => still.has(each.id)) && (called === undefined || of.some(each => called === each.name || called === roles.get(each.roleId)?.data?.proposal.title));
  };
  const facts: Known = { map: places, stands: standsStill, carded: carded(askedRead.data && stillWaiting(askedRead.data, new Date(now))), ...atNow(seated, turns ?? [], members, rest[2]!.trust === "fresh"), today, dayOf: at => zone ? dayOf(at, zone) : "" };
  const drawn = (more: Partial<Known>) => flowOf(work?.tasks ?? [], stopped, { ...facts, ...more }, now);
  return { drawn, stopped, known, workRead, teamRead, mapRead, stops, work, team, map, now, rest, missing, places, members, lead, offline, dayRead, turns, heardOf, calledSo, signs, nameOf, /** Whose turn it is, as the team lists them. */ byOf };
}

/** The open Tasks that stand still with somebody, as 协作 has them, and who of the team that is, where it is one. */
export function useHeld(clock: number): ReadonlyMap<string, TeamMember | null> {
  const { drawn, stops, members } = useStanding(clock, false), held = new Map<string, TeamMember | null>();
  if (!stops.length) return held;
  const flow = drawn({});
  for (const item of [...flow.long, ...flow.fine, ...flow.rest]) {
    // The line of a Task itself, not the line of somebody stopped beside it.
    if (item.key !== item.taskId || !item.stop && !item.halted) continue;
    const of = members.filter(member => item.stop ? member.id === item.stop.memberId : isSeatOf(member, item.by));
    held.set(item.key, of.length === 1 ? of[0]! : null);
  }
  return held;
}

export function useFlow(clock: number) {
  const { drawn, stopped, known, ...standing } = useStanding(clock, true), { work, team } = standing;
  // What was written is asked for only of what would wait too long without it.
  const wanted = [...new Set(drawn({}).long.flatMap(item => item.taskId && !item.yours ? [item.taskId] : []))].slice(0, asked), follows = useResources("taskFollowUp", wanted);
  const flow = drawn({ again: (id, since) => {
    const read = follows.get(id);
    if (!wanted.includes(id)) return null;
    if (!read) return "reading";
    const seen = seenTo(read.data?.followUp, since);
    return seen?.again ? { at: seen.again, by: seen.by } : null;
  } });
  // The first time it is waited for, and what there is to ask for is known from the list itself; later one that has just come to wait too long stays where it is until that is read.
  const [opened, setOpened] = useState(false), settled = !!work && !!team && known && (opened || !stopped.some(stop => stop.reading) && wanted.every(id => follows.has(id)));
  if (settled && !opened) setOpened(true);
  return { ...standing, settled, flow, follows };
}
