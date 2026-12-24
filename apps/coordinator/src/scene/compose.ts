import type { Pool } from "pg";
import type { Principal } from "@evoloop/contracts";
import type { RuntimeEvent } from "@evoloop/contracts/runtime";
import type { SceneCommand } from "@evoloop/contracts/scene";
import type { SessionTimelinePage, WorkspaceRuntimeUpdate } from "@evoloop/contracts/session-timeline";
import type { TurnDiffRead } from "@evoloop/contracts/turn-diffs";
import { SceneService, type SceneDeps } from "./service.js";

type Timeline = { page(principal: Principal, projectId: string, key: string, query: { limit: number; source: "native" }): Promise<SessionTimelinePage> };
type Diffs = { read(principal: Principal, projectId: string, sessionId: string, turnId: string): Promise<TurnDiffRead> };
type Rest = Omit<SceneDeps, "session" | "busy" | "shared" | "turnDiff" | "commands">;

/** The commands of the latest part of the record, oldest first. The text is the timeline's: one line, cut, without credentials. */
export function commandsOf(page: Pick<SessionTimelinePage, "entries">): SceneCommand[] {
  return page.entries.flatMap((entry): SceneCommand[] => entry.kind !== "tool" || entry.nativeKind !== "commandExecution" ? [] : [{
    entryId: entry.id, turnId: entry.turnId, nativeItemId: entry.nativeItemId, command: entry.preview ?? entry.summary, exitCode: entry.exitCode,
    state: entry.state === "running" ? "running" : entry.state === "completed" ? "completed" : "failed", startedAt: entry.occurredAt,
    endedAt: entry.occurredAt && entry.durationMs !== null ? new Date(Date.parse(entry.occurredAt) + entry.durationMs).toISOString() : null }]);
}
/** The service with what it reads from the rest of the coordinator. The timeline is made after the runtimes, so it is asked for late. */
export function createScene(pool: Pick<Pool, "query">, timeline: () => Timeline, diffs: () => Diffs, rest: Rest): SceneService {
  const page = (principal: Principal, projectId: string, sessionId: string, limit: number) => timeline().page(principal, projectId, `owned:${sessionId}`, { limit, source: "native" });
  return new SceneService({ ...rest,
    session: async (projectId, sessionId) => (await pool.query<{ cwd: string }>("SELECT cwd FROM runtime_session WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows[0] ?? null,
    // The rule of `project_session_state`, without `blocked`: after a Turn that failed the Session waits for a person, and that is when an undo is wanted.
    busy: async (projectId, sessionId) => (await pool.query<{ busy: "working" | "unknown" | null }>(`SELECT CASE WHEN s.state NOT IN ('ready','closed') OR 'unknown'=ANY(w.open) THEN 'unknown' WHEN cardinality(w.open)>0 THEN 'working' END AS busy
      FROM runtime_session s, LATERAL (SELECT ARRAY(SELECT state FROM runtime_run WHERE project_id=$1 AND session_id=$2 AND state IN ('requested','dispatching','running','unknown')
        UNION ALL SELECT state FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND state IN ('dispatching','running','unknown')) AS open) w
      WHERE s.project_id=$1 AND s.session_id=$2`, [projectId, sessionId])).rows.map(row => row.busy).concat("unknown")[0]!,
    shared: async (projectId, sessionId, cwd) => (await pool.query("SELECT 1 FROM runtime_session WHERE cwd=$3 AND state<>'closed' AND NOT (project_id=$1 AND session_id=$2) LIMIT 1", [projectId, sessionId, cwd])).rows.length > 0,
    commands: async (principal, projectId, sessionId) => commandsOf(await page(principal, projectId, sessionId, 50)),
    turnDiff: async (principal, projectId, sessionId) => {
      const { turns } = await page(principal, projectId, sessionId, 5), turn = turns.reduce<typeof turns[number] | null>((last, t) => !last || (t.startedAt ?? "") >= (last.startedAt ?? "") ? t : last, null);
      if (!turn) return { reason: "还没有跑过一轮，或者现在读不到它的记录" };
      const read = await diffs().read(principal, projectId, sessionId, turn.id);
      return read.available ? { files: read.diff.files, truncated: read.diff.truncated } : { reason: read.reason };
    },
  });
}
/** What the runtimes report, for the scene. */
export function followRuntimes(scene: SceneService, runner: {
  onWorkspaceUpdate(listener: (event: WorkspaceRuntimeUpdate) => void): () => void;
  onWorkspaceDisconnect(listener: (reason: string) => void): () => void;
  onRuntimeEvent(listener: (event: RuntimeEvent) => void): () => void;
}): () => void {
  const off = [
    runner.onWorkspaceUpdate(event => {
      if (event.kind === "turn") scene.onTurn(event.projectId, event.sessionId, event.turn.id, event.turn.state === "running");
      // The owner's own words said into a Turn are not a step of the agent's.
      if (event.kind === "entry" && event.entry.turnId && !(event.entry.kind === "message" && event.entry.role === "input"))
        scene.onStep(event.projectId, event.sessionId, { id: event.entry.id, turnId: event.entry.turnId, kind: event.entry.kind === "tool" ? "tool" : "words",
          running: event.entry.kind === "tool" && event.entry.state === "running", durationMs: event.entry.kind === "tool" ? event.entry.durationMs : null });
    }),
    runner.onWorkspaceDisconnect(() => scene.runtimeLost()),
    // The whole command and its own exit code; the timeline only has the first line of it.
    runner.onRuntimeEvent(event => {
      const params = event.params as { turnId?: unknown; item?: { type?: unknown; command?: unknown; exitCode?: unknown; changes?: unknown } } | null, item = params?.item;
      if (event.method === "item/completed" && event.projectId && event.sessionId && item?.type === "fileChange" && typeof params?.turnId === "string" && Array.isArray(item.changes))
        scene.onFiles(event.projectId, event.sessionId, params.turnId, (item.changes as Array<{ path?: unknown; kind?: { move_path?: unknown } }>).flatMap(change => [change?.path, change?.kind?.move_path]).filter(path => typeof path === "string"));
      if (event.method === "item/completed" && event.projectId && event.sessionId && item?.type === "commandExecution" && typeof item.command === "string")
        scene.onCommand(event.projectId, event.sessionId, item.command, typeof item.exitCode === "number" ? item.exitCode : null);
    }),
  ];
  return () => { for (const stop of off) stop(); };
}
