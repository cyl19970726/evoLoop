import type { Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import type { RoleSettingsCommand } from "@evoloop/contracts/role-settings";

function fail(code: string, message: string): never { throw new DomainError(code, message); }

/** role.settings.configure: append the Role's operating settings (skills, can, runtime) or clear them with spec null. */
export async function applyRoleSettings(tx: Transaction, principal: Principal, c: RoleSettingsCommand, at: string) {
  const store = tx.roleSettings ?? fail("CAPABILITY_UNAVAILABLE", "Role settings storage unavailable");
  const role = await tx.getRole(c.roleId);
  if (!role || role.projectId !== c.projectId) fail("NOT_FOUND", "Role not found in this project");
  if (c.spec && ["retired", "rejected", "retirement-pending"].includes(role.state))
    fail("ROLE_NOT_USABLE", `Role is ${role.state}; settings apply to a usable Role`);
  const previous = await store.get(c.roleId);
  if ((previous?.version ?? 0) !== c.expectedVersion) fail("VERSION_CONFLICT", "Role settings changed. Read role settings.");
  if (!c.spec && !previous?.spec) fail("NOT_FOUND", "This Role has no settings to clear");
  const version = c.expectedVersion + 1;
  await store.configure({ projectId: c.projectId, roleId: c.roleId, version, spec: c.spec, actorId: principal.actorId, reason: c.reason, at });
  return {
    result: { status: "applied" as const, operationId: c.operationId, entityId: c.roleId, version },
    effects: [{ kind: c.type, entityId: c.roleId, version }],
  };
}
