/** What is known of a role (`shared/abilities`), out of what was read: the table of all of them and what is opened beside it go by the same. */
import type { RoleFacts, RoleStanding } from "../../../shared/abilities";
import type { Snapshot } from "../../../shared/bridge";
import type { ResourceTypes } from "../../../shared/resources";
import { notThere } from "../trust";

export const answered = (read: Snapshot<unknown>) => !!read.data || read.freshness === "failed" || read.freshness === "saved";
/** The service has nothing of the kind to tell: that is not one that was not read. */
export const without = (read: Snapshot<unknown>) => notThere(read) || read.error?.code === "CAPABILITY_UNAVAILABLE";

/** `trials`: null while they, or what the service holds of them, are on their way. */
export function roleFacts(roleId: string, { trials, standing, settings, skills }: { trials: Snapshot<ResourceTypes["roleTrials"]> | null; standing: RoleStanding | null; settings: Snapshot<ResourceTypes["roleSettings"]>; skills: Snapshot<ResourceTypes["roleSkills"]> }): RoleFacts {
  return { trials: trials && (trials.data?.items ?? (without(trials) ? [] : null)), standing,
    skills: skills.data ? skills.data.items.find(item => item.roleId === roleId) ?? { skills: [], missing: [] } : without(skills) ? undefined : null,
    needs: settings.data ? settings.data.items.find(item => item.roleId === roleId)?.spec?.needs ?? [] : null };
}
