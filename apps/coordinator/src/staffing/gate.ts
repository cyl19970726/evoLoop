// The team growth rules at the door (DEC-038, DEC-055). A request to reserve a business Session is refused while a trial Role is past its review date
// or the last addition has no accepted delivery, unless the request states its exception. The judgment is the staffing check's own (core), read from
// the same records the 分工检查 page and CLI show, so what a person reads and what the door does cannot differ. Nothing is written here.
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { staffingReadLimitCode, type StaffingBypassCode, type StaffingCheck } from "@evoloop/contracts/staffing";
import { staffingRefusal } from "@evoloop/core/staffing";

export interface StaffingConfiguration { enabled: boolean; projectIds: string[]; idleDays: number }
export interface StaffingGateDeps {
  /** Read on each use: a changed configuration file takes effect without a restart. Absent: no staffing section. */
  configuration(): Promise<StaffingConfiguration | undefined>;
  check(principal: Principal, projectId: string, options: { idleDays?: number; excludeSessionIds?: string[] }): Promise<StaffingCheck>;
  /** The Sessions a managed loop created for itself; the rules do not cover them. */
  dynamicSessionIds(projectId: string): Promise<string[]>;
}

const gateEnabled = (configuration: StaffingConfiguration | undefined, projectId: string) =>
  configuration?.enabled === true && configuration.projectIds.includes(projectId);

const factOptions = (configuration: StaffingConfiguration | undefined, excludeSessionIds: string[]) =>
  ({ ...(configuration ? { idleDays: configuration.idleDays } : {}), excludeSessionIds });

/** What every staffing read passes to the check: the configured idle threshold and the Sessions left out. */
export const staffingReadOptions = (deps: Pick<StaffingGateDeps, "configuration" | "dynamicSessionIds">) => async (projectId: string) => {
  const configuration = await deps.configuration();
  return { gateEnabled: gateEnabled(configuration, projectId), ...factOptions(configuration, await deps.dynamicSessionIds(projectId)) };
};

/**
 * Returns the codes actually bypassed by this reservation, or throws the refusal. A disabled gate does no further reads.
 * A journalled operation already has its original decision and event.
 */
export async function assertStaffingAllows(deps: StaffingGateDeps, principal: Principal,
  command: { projectId: string; roleId: string; staffingException?: string | undefined }, isReplay?: () => Promise<boolean>): Promise<StaffingBypassCode[]> {
  const configuration = await deps.configuration();
  if (!gateEnabled(configuration, command.projectId)) return [];
  if (await isReplay?.()) return [];

  const options = factOptions(configuration, await deps.dynamicSessionIds(command.projectId));
  let check: StaffingCheck;
  try {
    check = await deps.check(principal, command.projectId, options);
  } catch (error) {
    if (error instanceof DomainError && error.code === staffingReadLimitCode && command.staffingException?.trim())
      return [staffingReadLimitCode];
    throw error;
  }

  const refusal = staffingRefusal(check, command.roleId);
  if (!refusal) return [];
  if (command.staffingException?.trim()) return check.blockers.map(blocker => blocker.code);
  throw new DomainError(refusal.code, refusal.message);
}
