/** What is known of one agent of the team besides what it is at: since when it is there, and what it was seen to be able to do (canvas board 43). */
import type { Capability, CapabilityTrial } from "@evoloop/contracts/capabilities";
import { capabilityName } from "@evoloop/contracts/capability-names";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { ResourceTypes } from "./resources";
import type { TeamMember } from "./team";
import { dayOf } from "./day";

export interface Tried { capability: Capability; name: string; can: boolean; at: string; /** Why, in the service's words. */ reason: string }

/**
 * What came out of the last trial that settled it, for each thing that was ever tried. One that could not be tried says nothing, and neither does
 * one with another engine or model than it runs on now: that was somebody else.
 */
export function triedOf(trials: ReadonlyArray<Pick<CapabilityTrial, "provider" | "model" | "results">>, runtime: TeamMember["runtime"]): Tried[] {
  const settled = new Map<Capability, Tried>();
  for (const { provider, model, results } of trials) {
    if (runtime && (runtime.provider !== provider || model && runtime.model && model !== runtime.model)) continue;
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
