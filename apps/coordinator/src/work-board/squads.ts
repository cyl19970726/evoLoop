import type { Pool } from "pg";
import type { PostgresUnitOfWork } from "@evoloop/adapter-postgres";
import { taskPlaces } from "@evoloop/adapter-postgres/squad-notices";
import { readWorkBoard } from "@evoloop/adapter-postgres/work-board";
import { squadDecides } from "@evoloop/contracts/team-spec";
import type { WorkBoardSnapshot } from "@evoloop/contracts/work-board";
import { squadOfPlace, teamNow } from "@evoloop/core/squads";

/** The board, with what waits for a squad's leader named as that: what the leader was sent, and the ready Tasks the leader may hand out. Without such a squad it is the board as it is read. */
export async function boardWithSquads(pool: Pool, uow: PostgresUnitOfWork, projectId: string): Promise<WorkBoardSnapshot> {
  const team = await uow.read(projectId, teamNow);
  const board = await readWorkBoard(pool, projectId, (team?.squads ?? []).flatMap(s => {
    const lead = team!.members.find(m => m.name === s.lead);
    return lead?.sessionId ? [{ name: s.name, title: s.title ?? null, lead: lead.name, sessionId: lead.sessionId }] : [];
  }));
  if (!team || !board.squads) return board;
  const places = await taskPlaces(pool, projectId, board.readyNotQueued.map(item => item.taskId));
  return { ...board, readyNotQueued: board.readyNotQueued.map(item => {
    const place = places.get(item.taskId), of = place && squadOfPlace(team, place);
    return of && !of.own && squadDecides(of.squad).includes("assign") ? { ...item, squad: of.squad.name } : item;
  }) };
}
