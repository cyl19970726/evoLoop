import type { Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import { flowProblems, type FlowCommand } from "@evoloop/contracts/flow";

function fail(code: string, message: string): never { throw new DomainError(code, message); }

/**
 * One revision of one named Flow. The member names are checked against the current team revision and recorded with
 * it; a Task pins the Flow revision it was registered under, so a later revision never changes a registered Task.
 */
export async function applyFlow(tx: Transaction, principal: Principal, c: FlowCommand, at: string) {
  const store = tx.flows ?? fail("CAPABILITY_UNAVAILABLE", "Flow storage unavailable");
  const previous = await store.get(c.name);
  if ((previous?.version ?? 0) !== c.expectedVersion) fail("VERSION_CONFLICT", "Flow changed. Read flow show.");
  if (!c.spec && !previous?.spec) fail("FLOW_NOT_FOUND", "There is no current revision of this Flow to retire");
  const team = await tx.team?.current() ?? null;
  if (c.spec) {
    const problems = flowProblems(c.name, c.spec, team?.spec ?? null, await store.current());
    if (problems.length) fail(problems[0]!.code === "KIND_CLAIMED" ? "FLOW_KIND_CLAIMED" : "FLOW_MEMBER_INVALID",
      problems.map(p => `${p.path}: ${p.message}`).join("; "));
  }
  const version = c.expectedVersion + 1;
  await store.configure({ projectId: c.projectId, name: c.name, version, spec: c.spec,
    teamVersion: c.spec ? team?.version ?? null : null, actorId: principal.actorId, reason: c.reason, at });
  return {
    result: { status: "applied" as const, operationId: c.operationId, entityId: c.projectId, version },
    effects: [{ kind: c.type, entityId: c.projectId, version }],
  };
}
