import type { FastifyInstance } from "fastify";
import { isProjectMember, type AuthConfig, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { projectEventBeatSeconds, projectEventProtocol, type LiveProjectEvent, type ProjectStreamCloseCode, type ProjectStreamFrame } from "@evoloop/contracts/project-events";
import type { ProjectEventRow } from "@evoloop/adapter-postgres/project-events";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { z } from "zod";
import { publicEntry } from "../session-timeline/index.js";
import { accessKey, currentAccess, maySee, maySeeChat } from "./access.js";
import type { ProjectEventHub, ProjectEventReads } from "./hub.js";
import type { LiveChat, LiveChatFeed } from "./live.js";

export interface ProjectEventRouteDeps {
  service: { getProject(principal: Principal, projectId: string): Promise<unknown> };
  reads: ProjectEventReads; hub: ProjectEventHub; live: LiveChatFeed;
  /** The credential file as it is now; a failed read keeps what each connection has until the next check. */
  readCredentials: () => Promise<AuthConfig>;
  beatMs?: number; recheckMs?: number; maxBufferedBytes?: number;
}
interface Connection { recheck(credentials: AuthConfig): void; end(code: ProjectStreamCloseCode, retry: boolean): void }

/** The live frame for this reader, or null when the reader may not have it. */
export function liveFrame(event: LiveChat, principal: Principal, projectId: string): LiveProjectEvent | null {
  if (event.projectId !== projectId || !maySeeChat(principal, projectId, event.sessionId)) return null;
  const { sessionId } = event, base = { at: new Date().toISOString(), sessionId, sessionKey: `owned:${sessionId}`, seatId: null };
  if (event.kind === "delta") return { ...base, kind: "chat.delta", turnId: event.turnId, entryId: event.entryId, channel: event.channel, offset: event.offset, text: event.text };
  if (event.kind === "turn") return { ...base, kind: "chat.turn", turn: event.turn };
  if (event.kind === "reset") return { ...base, kind: "chat.reset" };
  const entry = publicEntry(event.entry, principal, projectId, sessionId);
  if (entry.kind === "message" && entry.role === "input") return null;
  return { ...base, kind: "chat.item", turnId: entry.turnId, entry: entry as Extract<LiveProjectEvent, { kind: "chat.item" }>["entry"] };
}

/** GET /api/projects/:projectId/events/stream. Client rules: docs/architecture/project-events.md. */
export function registerProjectEventRoutes(app: FastifyInstance, deps: ProjectEventRouteDeps): void {
  const connections = new Set<Connection>();
  const instanceId = randomUUID(), limit = deps.maxBufferedBytes ?? 1024 * 1024;
  let recheckTimer: NodeJS.Timeout | null = null;
  const recheckAll = async () => {
    let credentials: AuthConfig;
    try { credentials = await deps.readCredentials(); } catch { return; }
    for (const connection of [...connections]) connection.recheck(credentials);
  };
  const add = (connection: Connection) => {
    connections.add(connection);
    if (!recheckTimer) { recheckTimer = setInterval(() => void recheckAll(), deps.recheckMs ?? 30_000); recheckTimer.unref(); }
  };
  const remove = (connection: Connection) => {
    connections.delete(connection);
    if (!connections.size && recheckTimer) { clearInterval(recheckTimer); recheckTimer = null; }
  };
  // Without this the service would wait for the clients to hang up before it can stop.
  app.addHook("preClose", async () => { for (const connection of [...connections]) connection.end("SHUTTING_DOWN", true); });

  app.get("/api/projects/:projectId/events/stream", async (request, reply) => {
    const { projectId } = z.object({ projectId: z.uuid() }).parse(request.params);
    const { after } = z.object({ after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() }).parse(request.query);
    const admitted = request.principal;
    if (!admitted || request.workerIdentity) throw new DomainError("FORBIDDEN", "执行中的 worker 凭据不能连项目事件流。");
    // The Hub answers one request with one response and gives up after a minute; it cannot carry a stream.
    if (admitted.origin === "hub") return reply.code(501).send({ code: "STREAM_VIA_HUB_UNSUPPORTED", message: "经 Hub 不能连项目事件流，请直接连这台机器的服务。" });
    const authorization = request.headers.authorization;
    let principal: Principal | null = admitted;
    try { principal = currentAccess(admitted, authorization, await deps.readCredentials()); } catch { /* Unreadable for now: the rest of the API admitted it too. */ }
    if (!principal) return reply.code(401).send({ code: "UNAUTHENTICATED", message: "这个访问令牌已被收回。" });
    let access: Principal = principal;
    await deps.service.getProject(access, projectId);
    const header = request.headers["last-event-id"];
    let position = typeof header === "string" && /^\d{1,15}$/.test(header) ? Number(header) : after;

    const out = reply.raw;
    let closed = false, ready = false, release = () => {}, stopLive = () => {};
    let beat: NodeJS.Timeout | undefined;
    const pending: Array<{ rows: ProjectEventRow[]; cursor: number }> = [];
    const connection: Connection = {
      end(code, retry) { if (closed) return; if (out.headersSent) write({ kind: "closed", code, retry, at: new Date().toISOString() }); stop(); out.end(); setTimeout(() => out.destroy(), 5000).unref(); },
      recheck(credentials) {
        const now = currentAccess(admitted, authorization, credentials);
        if (!now) connection.end("UNAUTHENTICATED", false);
        else if (!isProjectMember(now, projectId)) connection.end("FORBIDDEN", false);
        else if (accessKey(now, projectId) !== accessKey(access, projectId)) connection.end("PERMISSIONS_CHANGED", true);
      },
    };
    const stop = () => { closed = true; clearInterval(beat); stopLive(); release(); remove(connection); };
    const write = (frame: ProjectStreamFrame, id?: number) => {
      const ok = out.write(`${id === undefined ? "" : `id: ${id}\n`}event: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
      // While it catches up the loop below waits for the client; afterwards a client this far behind is cut off and resumes by itself.
      if (ready && !closed && frame.kind !== "closed" && out.writableLength > limit) connection.end("SLOW_CONSUMER", true);
      return ok;
    };
    const push = (rows: ProjectEventRow[], cursor: number) => {
      let ok = true;
      for (const row of rows) if (!closed && row.event.seq > position! && maySee(access, projectId, row)) ok = write(row.event, row.event.seq);
      position = Math.max(position!, cursor);
      return ok;
    };
    const reset = (reason: "expired" | "ahead", head: number) => { position = head; write({ kind: "reset", reason, head, at: new Date().toISOString() }, head); };
    request.raw.once("close", stop); out.once("close", () => { if (!closed) stop(); });

    const attached = await deps.hub.subscribe(projectId, {
      onRows: (rows, cursor) => { if (closed) return; if (ready) push(rows, cursor); else pending.push({ rows, cursor }); },
      onReset: (reason, head) => { if (closed) return; pending.length = 0; if (ready) reset(reason, head); },
    });
    if (closed) { attached.release(); return reply.hijack(); }
    release = attached.release;
    reply.hijack();
    out.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "close", "x-accel-buffering": "no", "x-content-type-options": "nosniff" });
    add(connection);
    try {
      if (position === undefined) position = attached.head;
      else for (;;) {
        const page = await deps.reads.read(projectId, position, 200);
        if (closed) return;
        if (page.reset) reset(page.reset, page.head);
        else if (!push(page.rows, page.cursor)) await Promise.race([once(out, "drain"), once(out, "close")]);
        if (closed) return;
        if (page.reset || !page.more) break;
      }
      for (const { rows, cursor } of pending.splice(0)) push(rows, cursor);
      const chat = maySeeChat(access, projectId);
      // From here to the end nothing awaits, so no change falls between the snapshot of running entries and the live frames.
      write({ kind: "ready", protocol: projectEventProtocol, head: position, instanceId, chat, at: new Date().toISOString() }, position);
      ready = true;
      if (chat && !closed) {
        const send = (event: LiveChat) => { if (closed) return; const frame = liveFrame(event, access, projectId); if (frame) write(frame); };
        for (const item of deps.live.running(projectId)) send(item);
        if (!closed) stopLive = deps.live.subscribe(send);
      }
      if (!closed) {
        beat = setInterval(() => write({ kind: "beat", head: position!, at: new Date().toISOString() }, position), deps.beatMs ?? projectEventBeatSeconds * 1000);
        beat.unref();
      }
    } catch { connection.end("STREAM_FAILED", true); }
  });
}
