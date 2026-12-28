/** What is known of a role (`shared/abilities`), out of what was read: the table of all of them and what is opened beside it go by the same. */
import { useState } from "react";
import type { RoleFacts, RoleStanding } from "../../../shared/abilities";
import type { Snapshot } from "../../../shared/bridge";
import type { ResourceTypes } from "../../../shared/resources";
import { notThere } from "../trust";

export const answered = (read: Snapshot<unknown>) => !!read.data || read.freshness === "failed" || read.freshness === "saved";
/** One that failed is asked for again and again, and each time it is `checking` with nothing in it: till it is answered it is the one that failed (as `useResources` has it). */
export function useAnswered<T>(read: Snapshot<T>): Snapshot<T> {
  const [failed, setFailed] = useState<Snapshot<T> | null>(null), next = read.freshness === "failed" ? read : answered(read) ? null : failed;
  if (next !== failed) setFailed(next);
  return answered(read) ? read : next ?? read;
}
/** The service has nothing of the kind to tell: that is not one that was not read. */
export const without = (read: Snapshot<unknown>) => notThere(read) || read.error?.code === "CAPABILITY_UNAVAILABLE";

/** What was read of one role, where it was read already. Whoever comes to it later finds one that is asked for again empty, and would wait for it. */
export interface RoleReads { trials: Snapshot<ResourceTypes["roleTrials"]> | undefined; standing: Snapshot<ResourceTypes["roleStanding"]> | undefined; settings: Snapshot<ResourceTypes["roleSettings"]>; skills: Snapshot<ResourceTypes["roleSkills"]> }

/** `trials`: null while they, or what the service holds of them, are on their way. */
export function roleFacts(roleId: string, { trials, standing, settings, skills }: { trials: Snapshot<ResourceTypes["roleTrials"]> | null; standing: RoleStanding | null; settings: Snapshot<ResourceTypes["roleSettings"]>; skills: Snapshot<ResourceTypes["roleSkills"]> }): RoleFacts {
  return { trials: trials && (trials.data?.items ?? (without(trials) ? [] : null)), standing,
    skills: skills.data ? skills.data.items.find(item => item.roleId === roleId) ?? { skills: [], missing: [] } : without(skills) ? undefined : null,
    needs: settings.data ? settings.data.items.find(item => item.roleId === roleId)?.spec?.needs ?? [] : null };
}
