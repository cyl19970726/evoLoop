/**
 * The open work as it stands now (shared/steps.ts), from the five readings that tell it, and what was written of the pieces that wait too long. 协作
 * lists it, 成员 says how much of it is held up, and 今天 says 停住了 of what stands with somebody: all go by this one, so that they say the same.
 */
import { useMemo, useState } from "react";
import { dayOf, turned } from "../../../shared/day";
import type { AtThem } from "../../../shared/piles";
import { atNow, flowOf, isSeatOf, type Item, type Known } from "../../../shared/steps";
import { seenTo, withPast } from "../../../shared/team-day";
import { stillWaiting, type TeamMember } from "../../../shared/team";
import { carded, sinceStop } from "../../../shared/waiting";
import { meansOneOf, type Among } from "../../../shared/who";
import { useLink, useResource, useResources, useZone } from "../../data/hooks";
import { useStops } from "../today/useStops";
import { notThere, useTrust } from "../trust";
import { useOfToday } from "./useOfToday";
import { useWho } from "./useWho";

/** Of those that wait too long, for as many it is read what is being done about them: each is one more thing to ask for. */
export const asked = 20;

/**
 * What a wait is counted to. With no link no wait grows past the last time the service was heard from: what stood then is all that is known. With a
 * link and a reading that could not be taken again, nothing has grown past the reading. The team's pages count to this; a page
 * that writes other waits beside the open work's goes by `useHeldAt`.
 */
export function useCountedTo(clock: number): number {
  const link = useLink(), read = useResource("openWork"), fresh = useTrust(read) === "fresh";
  const readAt = read.readAt ? Date.parse(read.readAt) : 0;
  // The open work is read again only when something in it changed, so it can be days older than the last word from the service.
  if (link.state === "offline") return Math.max(readAt, Date.parse(link.heardAt ?? link.since) || 0) || clock;
  return (link.state === "stopped" || !fresh) && readAt ? readAt : Math.max(clock, readAt);
}

/**
 * What a page that goes by the clock counts its waits to: the clock, and with no link the last time the service was heard from. It writes waits
 * that are not told by the open work as well, a question's among them, so an old reading of that must not stop them.
 */
export function useHeldAt(clock: number): number {
  const counted = useCountedTo(clock);
  return useLink().state === "offline" ? counted : clock;
}

function useStanding(clock: number, /** The Turns of the day are wanted though nobody is stopped. */ ofDay: boolean) {
  const zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped";
  const workRead = useResource("openWork"), teamRead = useResource("team"), mapRead = useResource("goalMap"), askedRead = useResource("decisions"), { stops } = useStops();
  const { read: dayRead, past } = useOfToday("teamDay", clock, ofDay || stops.length > 0);
  const work = workRead.data, team = teamRead.data, map = mapRead.data;
  const now = useCountedTo(clock), today = zone ? dayOf(now, zone) : "";
  const turns = zone && !turned(dayRead.data, now, zone) && dayRead.data?.whole ? dayRead.data.turns : null;
  // Who took it up, and whether it is the person's, is in three more readings. Until they are there nothing is said to wait too long; one that could
  // not be read is said to be missing, for what it would have told may be taken up already.
  const rest = [{ read: mapRead, here: !!map, trust: useTrust(mapRead) }, { read: askedRead, here: !!askedRead.data, trust: useTrust(askedRead) }, { read: dayRead, here: !!turns, trust: useTrust(dayRead) }];
  const known = rest.every(({ read, here, trust }) => here || trust === "old" || notThere(read) || trust === "fresh" && !(past && read === dayRead)), missing = known && rest.some(({ here, trust }) => !here || trust === "old" && !offline);

  const places = new Map(map?.tasks.map(task => [task.id, task])), listed = withPast(team?.members ?? [], dayRead.data?.owners);
  const { among, signs, alone, nameOf, members, lead, heardOf, awaitedOf, calledSo, byOf: seatOf, fromOf } = useWho(listed, ofDay || stops.length > 0);
  /** Whose turn it is, as the team lists them. */
  const byOf = (id: string | null, at: Pick<Item, "by" | "waits" | "misnamed">): string | null => seatOf(id ? places.get(id) : undefined, at);
  const seated = (work?.tasks ?? []).map(task => { const by = byOf(task.id, task.at), from = fromOf(task.at.from); return by === task.at.by && from === task.at.from ? task : { ...task, at: { ...task.at, by, from } }; });
  const stands = useResources("recovery", stops.map(stop => stop.sessionId)), stopped = stops.map(({ id, sessionId, member, since, cause, taskId }) => {
    const read = stands.get(sessionId), reading = !read || read.freshness === "checking" && !sinceStop(read);
    return { id, memberId: member.id, since, cause, ...taskId !== undefined && { taskId }, ...reading && { reading: true as const } };
  });
  // Of a role with several seats, all of them. Whether the goal map means one of them: `meansOneOf`.
  const still = new Set(stops.filter(stop => !alone.has(stop.sessionId)).map(stop => stop.member.id)), roles = useResources("role", [...new Set(stops.map(stop => stop.member.roleId))]);
  const standsStill = (id: string, called?: string, identity?: string | null): boolean => {
    const sat = members.filter(each => each.sessionIds.includes(id)), of = sat.length ? sat : members.filter(each => each.roleId === id);
    return of.length > 0 && of.every(each => still.has(each.id)) && meansOneOf(among, of, called, identity, roleId => roles.get(roleId)?.data?.proposal.title);
  };
  const facts: Known = { map: places, stands: standsStill, carded: carded(askedRead.data && stillWaiting(askedRead.data, new Date(now))), ...atNow(seated, turns ?? [], members, rest[2]!.trust === "fresh"), today, dayOf: at => zone ? dayOf(at, zone) : "" };
  const drawn = (more: Partial<Known>) => flowOf(work?.tasks ?? [], stopped, { ...facts, ...more }, now);
  return { drawn, stopped, known, workRead, teamRead, mapRead, stops, work, team, map, now, rest, missing, places, members, lead, offline, dayRead, turns, among, heardOf, awaitedOf, calledSo, signs, nameOf, byOf, facts };
}

/** The open Tasks that stand still with somebody, as 协作 has them, and who of the team that is, where it is one. `among`: by what it tells who is meant. */
export function useStoppedTasks(clock: number): { held: ReadonlyMap<string, TeamMember | null>; among: Among } {
  const { drawn, stops, members, among } = useStanding(clock, false), held = new Map<string, TeamMember | null>();
  if (!stops.length) return { held, among };
  // A card about a Task does not take it out of the hands of who stands still: 今天 says 停住了 of it before 等你.
  const flow = drawn({ carded: new Map() });
  for (const item of [...flow.long, ...flow.fine, ...flow.rest]) {
    // The line of a Task itself, not the line of somebody stopped beside it.
    if (item.key !== item.taskId || !item.stop && !item.halted) continue;
    const of = members.filter(member => item.stop ? member.id === item.stop.memberId : isSeatOf(member, item.by));
    held.set(item.key, of.length === 1 ? of[0]! : null);
  }
  return { held, among };
}

/**
 * Who has a Turn on which Task and what a card asks the person about, for telling what is left alone (shared/piles.ts): as 协作 has them. `them` is null
 * till both are read, where the day's Turns were not read to their end, and where either could not be read again though the service is there: a Turn or a
 * card may have come since. `now` stops where the readings are from before.
 */
export function useAtThem(clock: number, wanted: boolean): { them: AtThem | null; now: number } {
  const { facts, now, turns, dayRead, rest, offline } = useStanding(clock, wanted), decisions = rest[1]!, day = rest[2]!;
  const told = ({ read, here, trust }: typeof day): boolean => notThere(read) || here && (offline || trust !== "old");
  const heard = told(decisions) && (turns !== null || notThere(dayRead)) && told(day);
  // Told apart by what is in it, so that nothing is drawn again for the same.
  const key = heard ? JSON.stringify([[...facts.carded.keys()].sort(), [...new Set([...facts.made, ...facts.tried])].sort()]) : "";
  const them = useMemo((): AtThem | null => {
    if (!key) return null;
    const [asked, atIt] = JSON.parse(key) as [string[], string[]];
    return { asked: new Map(asked.map(id => [id, true])), atIt: new Set(atIt) };
  }, [key]);
  return { them, now };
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
