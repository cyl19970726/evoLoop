// A principal taken again from the identity file by its actor, for a background loop that acts as that actor (the group harness, group
// notices). Exactly what the identity says, through the same reading as a request's token: its Session list (sessionIds) included, so a loop
// acting as an identity limited to some Sessions never reaches others.
import { principalFromAuthEntry, type AuthConfig, type Principal } from "@evoloop/contracts";

export function principalOf(identities: AuthConfig, projectId: string, actorId: string): Principal | null {
  const entry = identities.find(value => value.actorId === actorId && value.projectIds.includes(projectId));
  return entry ? principalFromAuthEntry(entry) : null;
}
