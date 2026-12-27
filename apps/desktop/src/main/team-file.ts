import type { TeamRevision } from "@evoloop/contracts/team";
import { squadDecides, squadUp, teamChannels } from "@evoloop/contracts/team-spec";
import type { TeamFile } from "../shared/heard";

/** Of what the service has written; null: nothing was ever written of the team, or it was cleared. What a file leaves out is filled in by the contract's own rules, so a page says what holds. */
export const teamFileOf = (written: Pick<TeamRevision, "spec"> | null): TeamFile => {
  const spec = written?.spec;
  return {
    members: (spec?.members ?? []).map(({ name, roleId, actorId, sessionId }) => ({ name, roleId, actorId, sessionId: sessionId ?? null })), sender: spec?.notices?.sender ?? null,
    squads: (spec?.squads ?? []).map(squad => ({ name: squad.name, title: squad.title ?? squad.name, lead: squad.lead ?? null, members: squad.members, decides: [...squadDecides(squad)], up: squadUp(squad) })),
    lines: spec?.channels ? teamChannels(spec).map(line => "between" in line ? { between: line.between, always: line.within === "project" } : { from: line.from, to: line.to }) : null,
  };
};
