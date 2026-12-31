import type { Pool } from "pg";
import { commandText, patchesOf } from "@evoloop/adapter-codex-app-server";
import { seatMainSession } from "@evoloop/adapter-postgres";
import type { Principal } from "@evoloop/contracts";
import type { RuntimeEvent } from "@evoloop/contracts/runtime";
import type { SceneCommand } from "@evoloop/contracts/scene";
import type { SessionTimelinePage, WorkspaceRuntimeUpdate, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import type { TurnDiffRead } from "@evoloop/contracts/turn-diffs";
import { checkOf, innerCommand, readOf } from "./checks.js";
import { SceneService, type SceneDeps } from "./service.js";

type Timeline = { page(principal: Principal, projectId: string, key: string, query: { limit: number; source: "native"; commandTexts?: true }): Promise<SessionTimelinePage> };
type Diffs = { read(principal: Principal, projectId: string, sessionId: string, turnId: string): Promise<TurnDiffRead> };
type Rest = Omit<SceneDeps, "session" | "busy" | "others" | "turnDiff" | "commands" | "latestTurn">;

/** What the engine kept of an earlier time may hold a credential in a shape nobody knew then: it is looked for again, before the text is cut. */
function toRead(entry: Pick<WorkspaceTool, "commandText" | "commandTextCut">): Pick<SceneCommand, "text" | "textCut"> {
  const { text, cut } = commandText(entry.commandText ?? "");
  return text ? { text, ...cut || entry.commandTextCut ? { textCut: true as const } : {} } : {};
}
/**
 * The commands of the latest part of the record, oldest first. The text is the timeline's: cut, without credentials. Where it leaves out a text given to the command,
 * the command's own start stands here, a tab for each new line: the client makes one line of a new line and would no longer know the command it was given, and takes a
 * tab for nothing that can be run again. `text` is the command as it was written, for reading.
 */
export function commandsOf(page: Pick<SessionTimelinePage, "entries">): SceneCommand[] {
  return page.entries.flatMap((entry): SceneCommand[] => entry.kind !== "tool" || entry.nativeKind !== "commandExecution" ? [] : [{
    entryId: entry.id, turnId: entry.turnId, nativeItemId: entry.nativeItemId, command: entry.commandStart?.replaceAll("\n", "\t") ?? entry.preview ?? entry.summary, exitCode: entry.exitCode,
    ...toRead(entry),
    state: entry.state === "running" ? "running" : entry.state === "completed" ? "completed" : "failed", startedAt: entry.occurredAt,
    endedAt: entry.occurredAt && entry.durationMs !== null ? new Date(Date.parse(entry.occurredAt) + entry.durationMs).toISOString() : null,
    // Of a check the exit code may be another command's (`npm test | tail`) or not reported: the run's own tally at the end of its output is read then.
    // Which shell the entry ran on is not known here, so no `set -e` is assumed: what an earlier line of several came to is not said by the last line's code.
    ...(checkOf(innerCommand(entry.commandStart ?? entry.preview ?? entry.summary), 0) ? { check: readOf(entry.commandStart ?? entry.preview ?? entry.summary, entry.exitCode,
      typeof entry.detail?.output === "string" ? entry.detail.output : typeof entry.outputTail === "string" ? entry.outputTail : null, false) } : {}),
    ...(entry.state === "unknown" || entry.state === "interrupted" ? { unsure: true } : {}) }]);
}
/** The service with what it reads from the rest of the coordinator. The timeline is made after the runtimes, so it is asked for late. */
export function createScene(pool: Pick<Pool, "query">, timeline: () => Timeline, diffs: () => Diffs, rest: Rest): SceneService {
  const page = (principal: Principal, projectId: string, sessionId: string, limit: number, commandTexts?: true) => timeline().page(principal, projectId, `owned:${sessionId}`, { limit, source: "native", ...commandTexts ? { commandTexts } : {} });
  // The commands the page tells of are overlaid with what the end of the command said as it ran: a finished entry keeps no output, and the page's verdict
  // is then nothing (`npm test | tail`). The service remembers the latest of them while it lives. The reference is set below, before the service is given
  // to anybody; this runs only once it is.
  let scene!: SceneService;
  const commands = async (principal: Principal, projectId: string, sessionId: string) => {
    const listed = commandsOf(await page(principal, projectId, sessionId, 50, true));
    return listed.map(one => one.check === null ? { ...one, check: scene.lineDone(projectId, sessionId, one.nativeItemId) } : one);
  };
  scene = new SceneService({ ...rest,
    commands,
    session: async (projectId, sessionId) => (await pool.query<{ cwd: string }>("SELECT cwd FROM runtime_session WHERE project_id=$1 AND session_id=$2", [projectId, sessionId])).rows[0] ?? null,
    // The rule of `project_session_state`, without `blocked`: after a Turn that failed the Session waits for a person, and that is when an undo is wanted.
    busy: async (projectId, sessionId) => (await pool.query<{ busy: "working" | "unknown" | null }>(`SELECT CASE WHEN s.state NOT IN ('ready','closed') OR 'unknown'=ANY(w.open) THEN 'unknown' WHEN cardinality(w.open)>0 THEN 'working' END AS busy
      FROM runtime_session s, LATERAL (SELECT ARRAY(SELECT state FROM runtime_run WHERE project_id=$1 AND session_id=$2 AND state IN ('requested','dispatching','running','unknown')
        UNION ALL SELECT state FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND state IN ('dispatching','running','unknown')) AS open) w
      WHERE s.project_id=$1 AND s.session_id=$2`, [projectId, sessionId])).rows.map(row => row.busy).concat("unknown")[0]!,
    others: async (projectId, sessionId, dirs, sessionIds) => (await pool.query<{ projectId: string; sessionId: string; cwd: string }>(`SELECT project_id AS "projectId",session_id AS "sessionId",cwd FROM runtime_session
      WHERE (cwd=ANY($3::text[]) OR session_id::text=ANY($4::text[])) AND state<>'closed' AND NOT (project_id=$1 AND session_id=$2)`, [projectId, sessionId, dirs, sessionIds])).rows,
    latestTurn: async (projectId, sessionId, before) => (await pool.query<{ started_at: Date; updated_at: Date; over: boolean }>(`SELECT started_at,updated_at,state IN ('completed','failed') AS over
      FROM session_message_processing WHERE project_id=$1 AND session_id=$2 AND started_at<$3 ORDER BY started_at DESC,processing_id LIMIT 1`, [projectId, sessionId, new Date(before)])).rows.map(row => ({ from: row.started_at.getTime(), to: row.over ? row.updated_at.getTime() : null }))[0] ?? null,
    turnDiff: async (principal, projectId, sessionId) => {
      const { turns } = await page(principal, projectId, sessionId, 5), turn = turns.reduce<typeof turns[number] | null>((last, t) => !last || (t.startedAt ?? "") >= (last.startedAt ?? "") ? t : last, null);
      if (!turn) return { reason: "还没有跑过一轮，或者现在读不到它的记录" };
      const read = await diffs().read(principal, projectId, sessionId, turn.id);
      return read.available ? { files: read.diff.files, truncated: read.diff.truncated } : { reason: read.reason };
    },
  });
  return scene;
}
/** For the preview's gate: a seat's main Session with the directory it is at work in, the one its ports are listed from. */
export const seatSessionIn = (pool: Parameters<typeof seatMainSession>[0], scene: SceneService) => async (projectId: string, sessionId: string): ReturnType<typeof seatMainSession> => {
  const seat = await seatMainSession(pool, projectId, sessionId);
  return seat && { ...seat, cwd: await scene.directory(projectId, sessionId, seat.cwd) };
};
/** What the runtimes report, for the scene. */
export function followRuntimes(scene: SceneService, runner: {
  onWorkspaceUpdate(listener: (event: WorkspaceRuntimeUpdate) => void): () => void;
  onWorkspaceDisconnect(listener: (reason: string) => void): () => void;
  onRuntimeEvent(listener: (event: RuntimeEvent) => void): () => void;
}): () => void {
  const off = [
    runner.onWorkspaceUpdate(event => {
      if (event.kind === "turn") scene.onTurn(event.projectId, event.sessionId, event.turn.id, event.turn.state === "running");
      // The owner's own words said into a Turn are not a step of the agent's. Nor is a change the model only writes yet: what changes meanwhile is somebody else's.
      if (event.kind === "entry" && event.entry.turnId && !(event.entry.kind === "tool" && event.entry.onlyWritten) && !(event.entry.kind === "message" && event.entry.role === "input"))
        scene.onStep(event.projectId, event.sessionId, { id: event.entry.id, turnId: event.entry.turnId, kind: event.entry.kind === "tool" ? "tool" : "words",
          running: event.entry.kind === "tool" && event.entry.state === "running", durationMs: event.entry.kind === "tool" ? event.entry.durationMs : null,
          helpers: event.entry.kind === "tool" && event.entry.nativeKind === "collabAgentToolCall" });
    }),
    runner.onWorkspaceDisconnect(() => scene.runtimeLost()),
    // As the engine said it: the timeline has only the first line of a command, and no path outside the directory the Session was given.
    runner.onRuntimeEvent(({ method, projectId, sessionId, turnId: turn, params: raw }) => {
      if (!projectId || !sessionId) return;
      if (method === "turn/started" && turn) scene.onTurnBegun(projectId, sessionId, turn);
      const params = raw as { turnId?: unknown; item?: { type?: unknown; id?: unknown; status?: unknown; command?: unknown; cwd?: unknown; errexit?: unknown; exitCode?: unknown; aggregatedOutput?: unknown; changes?: unknown } } | null, item = params?.item, turnId = params?.turnId, done = method === "item/completed";
      if (!item || !done && method !== "item/started") return;
      // Told as it begins too: one that serves a page does not end.
      if (item.type === "commandExecution" && typeof turnId === "string" && typeof item.id === "string" && typeof item.cwd === "string") scene.onCommandAt(projectId, sessionId, turnId, item.id, item.cwd);
      if (item.type === "commandExecution" && typeof item.command === "string" && typeof item.id === "string") {
        const ran = { cwd: typeof item.cwd === "string" ? item.cwd : null, errexit: item.errexit !== false };
        if (!done) scene.onCommandBegun(projectId, sessionId, typeof turnId === "string" ? turnId : "", item.id, item.command, ran);
        // One that was not allowed did not run.
        else if (item.status === "declined") scene.onCommandEnded(projectId, sessionId, item.id);
        else scene.onCommand(projectId, sessionId, item.command, typeof item.exitCode === "number" ? item.exitCode : null, item.id, ran, typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : null);
      }
      // A patch with another command on its line: the engine tells the command only. When it changed the files is not known, only that it was before the
      // command ended: whose they are is told by the time of the step, or what the owner wrote while the command ran on would be taken for the agent's.
      if (done && item.type === "commandExecution" && item.status !== "declined" && typeof item.command === "string" && typeof item.cwd === "string" && typeof turnId === "string") {
        const paths = (patchesOf(item.command, typeof item.aggregatedOutput === "string" ? item.aggregatedOutput : null, item.cwd)?.changes ?? []).flatMap(change => [change.path, change.kind.move_path]).filter(path => !!path) as string[];
        if (paths.length) scene.onFilesAt(projectId, sessionId, turnId, paths, typeof item.id === "string" ? item.id : undefined);
      }
      if (done && item.type === "fileChange" && typeof turnId === "string" && Array.isArray(item.changes)) {
        const paths = (item.changes as Array<{ path?: unknown; kind?: { move_path?: unknown } }>).flatMap(change => [change?.path, change?.kind?.move_path]).filter(path => typeof path === "string");
        scene.onFiles(projectId, sessionId, turnId, paths);
        if (item.status !== "failed" && item.status !== "declined") scene.onFilesAt(projectId, sessionId, turnId, paths);
      }
    }),
  ];
  return () => { for (const stop of off) stop(); };
}
