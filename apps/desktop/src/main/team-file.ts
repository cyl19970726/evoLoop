import type { TeamRevision } from "@evoloop/contracts/team";
import { ledSquads, squadDecides, squadUp, teamChannels } from "@evoloop/contracts/team-spec";
import type { TeamFile } from "../shared/heard";
import { projectPath, type Api } from "./api";

/** Of what the service has written; null: nothing was ever written of the team, or it was cleared. What a file leaves out is filled in by the contract's own rules, so a page says what holds. */
export const teamFileOf = (written: Pick<TeamRevision, "spec"> | null, packets: boolean | null): TeamFile => {
  const spec = written?.spec;
  return {
    members: (spec?.members ?? []).map(({ name, roleId, actorId, sessionId, primary }) => ({ name, roleId, actorId, sessionId: sessionId ?? null, ...primary && { primary: true as const } })), sender: spec?.notices?.sender ?? null,
    squads: (spec?.squads ?? []).map(squad => ({ name: squad.name, title: squad.title ?? squad.name, lead: squad.lead ?? null, members: squad.members, decides: [...squadDecides(squad)], up: squadUp(squad) })),
    lines: spec?.channels ? teamChannels(spec).map(line => "between" in line ? { between: line.between, always: line.within === "project" } : { from: line.from, to: line.to }) : null,
    leadersHear: ledSquads(spec).length ? packets : null,
  };
};

/** Whether notices travel in packets is no word of the file: asked only where a squad has a leader, and not known when it does not come. */
export async function readTeamFile(api: Pick<Api, "read">, projectId: string): Promise<TeamFile> {
  const written = await api.read<TeamRevision | null>(projectPath(projectId, "/team")); if (!ledSquads(written?.spec).length) return teamFileOf(written, null);
  const notices = await api.read<{ packets?: unknown }>(projectPath(projectId, "/work-management/notices?limit=1")).catch(() => null); return teamFileOf(written, typeof notices?.packets === "boolean" ? notices.packets : null);
}
