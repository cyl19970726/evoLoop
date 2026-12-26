import type { FastifyInstance } from "fastify";
import { isProjectMember, type AuthConfig, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { projectEventBeatSeconds, projectEventProtocol, type LiveProjectEvent, type ProjectStreamCloseCode, type ProjectStreamFrame } from "@evoloop/contracts/project-events";
import type { ProjectEventRow } from "@evoloop/adapter-postgres/project-events";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { publicEntry } from "../session-timeline/index.js";
import { accessKey, audienceOfOwn, currentAccess, maySee, maySeeChat } from "./access.js";
import type { ProjectEventHub, ProjectEventReads } from "./hub.js";
import type { LiveChat, LiveChatFeed } from "./live.js";
import type { SceneChanged } from "../scene/service.js";

export interface ProjectEventRouteDeps {
  service: { getProject(principal: Principal, projectId: string): Promise<unknown> };
  reads: ProjectEventReads; hub: ProjectEventHub; live: LiveChatFeed;
  /** What changed in the working directory of a Session somebody looks at. */
  scene?: { subscribe(listener: (event: SceneChanged) => void): () => void };
  /** Who opened this own Session, answered from memory; null for every other Session. */
  openerOf?: (projectId: string, sessionId: string) => string | null;
  /** The credential file as it is now; a failed read keeps what each connection has until the next check. */
  readCredentials: () => Promise<AuthConfig>;
  /** Whether this service may write now, and to be told when that changes. Absent: it always may. */
  writer?: { canWrite(): boolean; onChange(listener: () => void): () => void };
  beatMs?: number; recheckMs?: number; maxBufferedBytes?: number;
  /** How long a client that is catching up may leave one page unread before it is cut off. */
  drainMs?: number;
}
interface Connection { beat(): void; recheck(credentials: AuthConfig): void; end(code: ProjectStreamCloseCode, retry: boolean): void }

/** The live frame for this reader, or null when the reader may not have it. */
export function liveFrame(event: LiveChat, principal: Principal, projectId: string, seatId: string | null = null): LiveProjectEvent | null {
  if (event.projectId !== projectId || !maySeeChat(principal, projectId, event.sessionId)) return null;
  const { sessionId } = event, base = { at: new Date().toISOString(), sessionId, sessionKey: `owned:${sessionId}`, seatId };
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
  /** Requests that have not become a stream yet; each ends its own request when the service stops. */
  const starting = new Set<() => void>();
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
  const writable = () => deps.writer?.canWrite() ?? true;
  const stopWriter = deps.writer?.onChange(() => { for (const connection of [...connections]) connection.beat(); });
  app.addHook("onClose", async () => { stopWriter?.(); });
  // Without this the service would wait for the clients to hang up before it can stop.
  app.addHook("preClose", async () => {
    for (const refuse of [...starting]) refuse();
    for (const connection of [...connections]) connection.end("SHUTTING_DOWN", true);
  });

  app.get("/api/projects/:projectId/events/stream", async (request, reply) => {
    const { projectId } = z.object({ projectId: z.uuid() }).parse(request.params);
    // An empty value would coerce to 0 and replay everything.
    const { after } = z.object({ after: z.string().regex(/^\d{1,15}$/).transform(Number).optional() }).parse(request.query);
    const admitted = request.principal;
    if (!admitted || request.workerIdentity) throw new DomainError("FORBIDDEN", "执行中的 worker 凭据不能连项目事件流。");
    // The Hub answers one request with one response and gives up after a minute; it cannot carry a stream.
    if (admitted.origin === "hub") return reply.code(501).send({ code: "STREAM_VIA_HUB_UNSUPPORTED", message: "经 Hub 不能连项目事件流，请直接连这台机器的服务。" });
    const authorization = request.headers.authorization;
    const out = reply.raw;
    let closed = false, ready = false, release = () => {}, stopLive = () => {};
    let beat: NodeJS.Timeout | undefined;
    // Before anything is awaited: a client that hangs up, or a service that stops, during the handshake must leave nothing behind.
    const refuse = () => {
      if (closed) return;
      stop(); reply.hijack();
      out.writeHead(503, { "content-type": "application/json; charset=utf-8", connection: "close" });
      out.end(JSON.stringify({ code: "RESULT_UNCONFIRMED", message: "服务正在停止，请稍后重连。" }));
    };
    const stop = () => { closed = true; clearInterval(beat); stopLive(); release(); starting.delete(refuse); remove(connection); };
    out.once("close", () => { if (!closed) stop(); });
    starting.add(refuse);
    let access: Principal = admitted, position: number | undefined;
    const connection: Connection = {
      beat() { if (!closed && ready) write({ kind: "beat", head: position!, writable: writable(), at: new Date().toISOString() }, position); },
      end(code, retry) { if (closed) return; write({ kind: "closed", code, retry, at: new Date().toISOString() }); stop(); out.end(); setTimeout(() => out.destroy(), 2000).unref(); },
      recheck(credentials) {
        const now = currentAccess(admitted, authorization, credentials);
        if (!now) connection.end("UNAUTHENTICATED", false);
        else if (!isProjectMember(now, projectId)) connection.end("FORBIDDEN", false);
        else if (accessKey(now, projectId) !== accessKey(access, projectId)) connection.end("PERMISSIONS_CHANGED", true);
      },
    };
    /** Something was written while this client was still catching up. The rows are not kept: the client's own reading goes on until it has them. */
    let again = false, attached: Awaited<ReturnType<ProjectEventHub["subscribe"]>>;
    try {
      let principal: Principal | null = admitted;
      try { principal = currentAccess(admitted, authorization, await deps.readCredentials()); } catch { /* Unreadable for now: the rest of the API admitted it too. */ }
      if (closed) return reply.hijack();
      if (!principal) return reply.code(401).send({ code: "UNAUTHENTICATED", message: "这个访问令牌已被收回。" });
      access = principal;
      await deps.service.getProject(access, projectId);
      if (closed) return reply.hijack();
      attached = await deps.hub.subscribe(projectId, {
        onRows: (rows, cursor) => { if (closed) return; if (ready) push(rows, cursor); else again = true; },
        onReset: (reason, head) => { if (closed) return; if (ready) reset(reason, head); else again = true; },
      });
      if (closed || out.destroyed) { attached.release(); return reply.hijack(); }
      release = attached.release;
    } finally { starting.delete(refuse); }
    const header = request.headers["last-event-id"];
    position = typeof header === "string" && /^\d{1,15}$/.test(header) ? Number(header) : after;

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
    /** False: the client left the page unread for too long. */
    const drained = () => new Promise<boolean>(resolve => {
      const done = (ok: boolean) => { clearTimeout(timer); out.off("drain", yes); out.off("close", yes); resolve(ok); };
      const yes = () => done(true), timer = setTimeout(() => done(false), deps.drainMs ?? 30_000);
      out.once("drain", yes); out.once("close", yes);
    });

    reply.hijack();
    out.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "close", "x-accel-buffering": "no", "x-content-type-options": "nosniff" });
    add(connection);
    try {
      if (position === undefined) position = attached.head; else again = true;
      while (again) {
        again = false;
        const page = await deps.reads.read(projectId, position, 200);
        if (closed) return;
        if (page.reset) reset(page.reset, page.head);
        else {
          if (page.more) again = true;
          if (!push(page.rows, page.cursor) && !await drained()) return connection.end("SLOW_CONSUMER", true);
        }
        if (closed) return;
      }
      const chat = maySeeChat(access, projectId);
      // From here to the end nothing awaits, so no change falls between the snapshot of running entries and the live frames.
      write({ kind: "ready", protocol: projectEventProtocol, head: position, instanceId, chat, writable: writable(), at: new Date().toISOString() }, position);
      ready = true;
      if (chat && !closed) {
        const mayHear = (sessionId: string) => audienceOfOwn(access, deps.openerOf?.(projectId, sessionId));
        const send = (event: LiveChat) => { if (closed || !mayHear(event.sessionId)) return; const frame = liveFrame(event, access, projectId, deps.hub.seatOf(projectId, event.sessionId)); if (frame) write(frame); };
        for (const item of deps.live.running(projectId)) send(item);
        if (!closed) {
          const stopChat = deps.live.subscribe(send), stopScene = deps.scene?.subscribe(event => {
            if (!closed && event.projectId === projectId && maySeeChat(access, projectId, event.sessionId) && mayHear(event.sessionId)) write({ kind: "scene.changed", at: new Date().toISOString(), sessionId: event.sessionId,
              sessionKey: `owned:${event.sessionId}`, seatId: deps.hub.seatOf(projectId, event.sessionId), what: event.what });
          });
          stopLive = () => { stopChat(); stopScene?.(); };
        }
      }
      if (!closed) {
        beat = setInterval(() => connection.beat(), deps.beatMs ?? projectEventBeatSeconds * 1000);
        beat.unref();
      }
    } catch { connection.end("STREAM_FAILED", true); }
  });
}
