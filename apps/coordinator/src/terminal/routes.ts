// The owner's terminals and the preview tunnel over HTTP and WebSocket.
//   GET    /api/projects/:projectId/sessions/:sessionId/terminals          the Session's terminals, and whether the owner may open one
//   POST   /api/projects/:projectId/sessions/:sessionId/terminals          { operationId, cols, rows, command? } once per operation
//   DELETE /api/projects/:projectId/sessions/:sessionId/terminals/:id
//   WS     /api/projects/:projectId/sessions/:sessionId/terminals/:id/io   binary frames are the bytes; text frames are control (contract.ts)
//   WS     /api/projects/:projectId/sessions/:sessionId/scene/ports/:port/tunnel   a TCP stream of that port, both ways; also for a team
//          seat's current main Session (its terminals are not)
//   WS     /api/projects/:projectId/sessions/:sessionId/scene/page/tunnel   HTTP inside: the files of the working directory (scene/page-files.ts)
// Every refusal of a WebSocket is made before it is upgraded: an HTTP status and one sentence (gate.ts).
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream";
import { realpath } from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { WebSocketServer, createWebSocketStream, type WebSocket } from "ws";
import { z } from "zod";
import { DomainError } from "@evoloop/contracts/ports";
import { terminalClientFrame, terminalOpenRequest, type TerminalList, type TerminalRunning } from "@evoloop/contracts/terminal";
import { checkAccess, checkUpgrade, sameAccess, stillSigned, type GateDeps, type TerminalUse } from "./gate.js";
import { SWEEP_MS, TerminalRefused, type TerminalManager } from "./manager.js";
import { checkPort, openPort, type PortDeps } from "./tunnel.js";
import { servePageFiles } from "../scene/page-files.js";

const uuid = z.uuid();
/** A connection that has this much output waiting to go is let go (4408): the terminal keeps its last 256 KB for the next one. */
export const BACKLOG_LIMIT = 4 * 1024 * 1024;
/** Preview connections at once, per Session and identity: a page opens a few, a runaway one is stopped. */
export const MAX_TUNNELS = 64;
const BASE = "/api/projects/:projectId/sessions/:sessionId/terminals";
const statusOf: Record<TerminalRefused["code"], number> = { TERMINAL_UNAVAILABLE: 503, TERMINAL_LIMIT: 409, NOT_FOUND: 404, OPERATION_CONFLICT: 409, SESSION_UNAVAILABLE: 409 };
/** For the log: what kind of failure, not its words. An identity file that does not parse is quoted in them, tokens and all. */
const kindOf = (error: unknown) => (error as { code?: string }).code ?? (error as Error).name;

export interface TerminalRouteDeps {
  gate: GateDeps; manager: TerminalManager; ports: PortDeps; log(event: Record<string, unknown>): void;
  /** How often the service pings, and how long a connection may stay silent before it is let go (tests shorten them). */
  heartbeat?: { everyMs: number; silentMs: number };
  /** How often a preview connection's access is asked again (tests shorten it); SWEEP_MS otherwise. */
  recheckMs?: number;
}
export const HEARTBEAT_MS = 15_000, SILENT_MS = 45_000;

/**
 * A connection nothing is heard from (no frame, no pong: the network dropped without a word, the laptop slept) is let go after `silentMs`,
 * so it holds nothing and the client knows to connect again. The service pings every `everyMs`; a client's pings are answered.
 */
function keepAlive(ws: WebSocket, deps: TerminalRouteDeps, onSilent: () => void): () => void {
  const { everyMs, silentMs } = deps.heartbeat ?? { everyMs: HEARTBEAT_MS, silentMs: SILENT_MS };
  const tick = Math.min(everyMs, silentMs / 3);
  let heard = Date.now(), ticked = Date.now();
  const alive = () => { heard = Date.now(); };
  ws.on("message", alive); ws.on("pong", alive); ws.on("ping", alive);
  const timer = setInterval(() => {
    if (ws.readyState !== ws.OPEN) return;
    const now = Date.now(), late = now - ticked > tick * 2;
    ticked = now;
    // The machine the service runs on slept (this tick came far too late): nothing could be heard meanwhile. Ping first, judge later.
    if (late) heard = Math.max(heard, now - silentMs + tick * 2);
    else if (now - heard >= silentMs) { onSilent(); ws.terminate(); return; }
    try { ws.ping(); } catch { /* closing */ }
  }, tick);
  timer.unref();
  return () => clearInterval(timer);
}

/** The REST side: the caller is already authenticated by the server's hook; Hub-signed identities are refused like on the WebSocket. */
export function registerTerminalRoutes(app: FastifyInstance, deps: TerminalRouteDeps): void {
  const allowed = async (request: FastifyRequest, projectId: string, sessionId: string) => {
    const principal = request.principal;
    // As on the WebSocket: never from a web page, and the token as the identity file has it now (one taken away stops working at once).
    if (request.headers.origin !== undefined) throw new DomainError("FORBIDDEN", "网页不能用终端，只有客户端能用");
    if (!principal) throw new DomainError("FORBIDDEN", "需要有效的本机访问令牌");
    if (principal.origin === "hub") throw new DomainError("FORBIDDEN", "经 Hub 转来的身份不能用终端");
    if (!await stillSigned(deps.gate, request.headers.authorization, principal.actorId)) throw new DomainError("FORBIDDEN", "这个令牌已经不能用了");
    return { principal, access: await checkAccess(deps.gate, "terminal", projectId, sessionId, principal.actorId) };
  };
  const refused = (error: unknown): never => {
    if (error instanceof TerminalRefused) throw new DomainError(statusOf[error.code] === 404 ? "NOT_FOUND" : statusOf[error.code] === 503 ? "UNAVAILABLE" : "CONFLICT", error.message);
    throw error;
  };
  app.get(BASE, async request => {
    const p = z.strictObject({ projectId: uuid, sessionId: uuid }).parse(request.params);
    const { access } = await allowed(request, p.projectId, p.sessionId);
    if ("status" in access) return { items: [], allowed: false, reason: access.reason } satisfies TerminalList;
    const unavailable = deps.manager.unavailable();
    return { items: await deps.manager.list(p.projectId, p.sessionId), allowed: !unavailable, reason: unavailable } satisfies TerminalList;
  });
  app.post(BASE, async request => {
    const p = z.strictObject({ projectId: uuid, sessionId: uuid }).parse(request.params);
    const body = terminalOpenRequest.parse(request.body);
    const { principal, access } = await allowed(request, p.projectId, p.sessionId);
    if ("status" in access) throw new DomainError(access.status === 404 ? "NOT_FOUND" : "FORBIDDEN", access.reason);
    const terminal = await deps.manager.open(p.projectId, p.sessionId, principal.actorId, access.cwd, body).catch(refused);
    deps.log({ event: "terminal.open", projectId: p.projectId, sessionId: p.sessionId, terminalId: terminal.id, actorId: principal.actorId, withCommand: !!body.command });
    return terminal;
  });
  // What closing it will end too (background programs included), for the page to say before the owner closes it.
  app.get(`${BASE}/:id/running`, async request => {
    const p = z.strictObject({ projectId: uuid, sessionId: uuid, id: uuid }).parse(request.params);
    const { principal } = await allowed(request, p.projectId, p.sessionId);
    const of = deps.manager.terminalOf(p.projectId, p.id);
    if (!of || of.sessionId !== p.sessionId || of.actorId !== principal.actorId) throw new DomainError("NOT_FOUND", "没有这个终端");
    const items = await deps.manager.running(p.projectId, p.id).catch(refused);
    return { items } satisfies TerminalRunning;
  });

  app.delete(`${BASE}/:id`, async request => {
    const p = z.strictObject({ projectId: uuid, sessionId: uuid, id: uuid }).parse(request.params);
    const { principal, access } = await allowed(request, p.projectId, p.sessionId);
    // A terminal can always be closed by its owner, even once terminals were turned off.
    if ("status" in access && access.status !== 403) throw new DomainError(access.status === 404 ? "NOT_FOUND" : "CONFLICT", access.reason);
    const of = deps.manager.terminalOf(p.projectId, p.id);
    if (!of || of.sessionId !== p.sessionId || of.actorId !== principal.actorId) throw new DomainError("NOT_FOUND", "没有这个终端");
    await deps.manager.close(p.projectId, p.id, "closed").catch(refused);
    deps.log({ event: "terminal.close", projectId: p.projectId, sessionId: p.sessionId, terminalId: p.id, actorId: principal.actorId });
    return { closed: true };
  });
}

const IO = /^\/api\/projects\/([0-9a-f-]{36})\/sessions\/([0-9a-f-]{36})\/terminals\/([0-9a-f-]{36})\/io$/i;
const TUNNEL = /^\/api\/projects\/([0-9a-f-]{36})\/sessions\/([0-9a-f-]{36})\/scene\/ports\/(\d{1,5})\/tunnel$/i;
const PAGE = /^\/api\/projects\/([0-9a-f-]{36})\/sessions\/([0-9a-f-]{36})\/scene\/page\/tunnel$/i;

function refuseUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.destroyed) return;
  const body = JSON.stringify({ code: status === 401 ? "UNAUTHENTICATED" : status === 404 ? "NOT_FOUND" : "FORBIDDEN", message: reason });
  const text = { 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 502: "Bad Gateway", 503: "Service Unavailable" }[status] ?? "Forbidden";
  socket.end(`HTTP/1.1 ${status} ${text}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
    () => socket.destroy());
}

/**
 * The WebSocket side, on the server's `upgrade` event: only the three paths above are taken; any other upgrade is refused (nothing else here
 * speaks WebSocket).
 */
export function attachTerminalUpgrades(server: Server, deps: TerminalRouteDeps): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  const tunnels = new Map<string, number>();
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    // First, before anything waits: the other side may reset the connection while it is being checked, and an error nobody listens to would
    // end the service.
    socket.on("error", () => socket.destroy());
    const path = (request.url ?? "").split("?")[0]!;
    const io = IO.exec(path), tunnel = TUNNEL.exec(path), of = io ?? tunnel ?? PAGE.exec(path);
    if (!of) { refuseUpgrade(socket, 404, "没有这个接口"); return; }
    const [projectId, sessionId] = [of[1]!.toLowerCase(), of[2]!.toLowerCase()], use: TerminalUse = io ? "terminal" : tunnel ? "tunnel" : "page";
    void (async () => {
      const allowed = await checkUpgrade(deps.gate, request.headers, use, projectId, sessionId);
      if (socket.destroyed) return;   // the client left while it was being checked
      if ("status" in allowed) { refuseUpgrade(socket, allowed.status, allowed.reason); return; }
      if (io) {
        const terminalId = io[3]!.toLowerCase();
        const of = deps.manager.terminalOf(projectId, terminalId);
        if (!of || of.sessionId !== sessionId || of.actorId !== allowed.principal.actorId) { refuseUpgrade(socket, 404, "没有这个终端"); return; }
        wss.handleUpgrade(request, socket, head, ws => terminalConnection(ws, deps, projectId, sessionId, terminalId, request.headers.authorization, allowed.principal.actorId));
        return;
      }
      // `port` null: no port, the files themselves.
      const port = tunnel ? Number(tunnel[3]) : null;
      const key = `${projectId}:${sessionId}:${allowed.principal.actorId}`;
      // Already gone (reset while it was being checked): its close has fired, and a slot taken now would never be given back.
      if (socket.destroyed) return;
      if ((tunnels.get(key) ?? 0) >= MAX_TUNNELS) { refuseUpgrade(socket, 409, `这个会话的预览连接已经有 ${MAX_TUNNELS} 条，先关掉一些`); return; }
      // The slot is taken now and given back when the client's socket closes, whatever happens in between (it gives up while the port is
      // being looked at, the upgrade never completes): a client that leaves never keeps it. The port's side closes with it.
      tunnels.set(key, (tunnels.get(key) ?? 0) + 1);
      let target: import("node:net").Socket | null = null;
      socket.once("close", () => { tunnels.set(key, Math.max(0, (tunnels.get(key) ?? 1) - 1)); target?.destroy(); });
      if (port === null) {
        if (!await realpath(allowed.cwd).catch(() => null)) { refuseUpgrade(socket, 404, "这个会话的工作目录不在了"); return; }
      } else {
        const owned = await checkPort(deps.ports, allowed.cwd, port, Date.now() - 1000);
        if ("status" in owned) { refuseUpgrade(socket, owned.status, owned.reason); return; }
        const opened = await openPort(deps.ports, allowed.cwd, port, owned.pids);
        if ("status" in opened) { refuseUpgrade(socket, opened.status, opened.reason); return; }
        target = opened;
      }
      if (socket.destroyed) { target?.destroy(); return; }
      const what = port === null ? "page" : "tunnel", about = { projectId, sessionId, ...port === null ? {} : { port }, actorId: allowed.principal.actorId };
      deps.log({ event: `${what}.open`, ...about });
      const upstream = target;
      wss.handleUpgrade(request, socket, head, ws => {
        const target = upstream;
        ws.on("error", () => { target?.destroy(); });
        const stream = createWebSocketStream(ws);
        stream.on("error", () => {});
        if (target) {
          target.on("error", () => ws.close(1011, "端口那边断了"));
          // Back pressure both ways: a slow side holds the other back instead of filling memory.
          pipeline(stream, target, () => {}); pipeline(target, stream, () => {});
        } else servePageFiles(stream, allowed.cwd, error => deps.log({ event: "page.failed", ...about, error: kindOf(error) }));
        let failed = 0, looking = false;
        const recheck = setInterval(() => {
          // The one before is not back yet: two under way at once would be counted as two in a row.
          if (looking) return;
          looking = true;
          void (async () => {
            // Still allowed, and as the same: a seat's Session another took over as main, or that moved to another seat, is let go.
            const still = await stillSigned(deps.gate, request.headers.authorization, allowed.principal.actorId)
              && sameAccess(allowed, await checkAccess(deps.gate, use, projectId, sessionId, allowed.principal.actorId));
            failed = 0;
            if (!still) { ws.close(4403, "不能再用这个预览了"); target?.destroy(); }
          })().catch(error => {
            // One look that could not be made is made up for by the next; after two in a row nobody knows whether it is still allowed.
            failed += 1;
            if (failed !== 2 || ws.readyState !== ws.OPEN) return;
            deps.log({ event: `${what}.recheck.failed`, ...about, error: kindOf(error) });
            ws.close(1011, "两次没查成还能不能用，先断开"); target?.destroy();
          }).finally(() => { looking = false; });
        }, deps.recheckMs ?? SWEEP_MS);
        recheck.unref();
        const stopBeat = keepAlive(ws, deps, () => deps.log({ event: `${what}.silent`, ...about }));
        ws.once("close", () => { clearInterval(recheck); stopBeat(); target?.destroy(); });
      });
    })().catch(error => { deps.log({ event: "terminal.upgrade.error", error: kindOf(error) }); refuseUpgrade(socket, 503, "出错了，没连上"); });
  };
  server.on("upgrade", onUpgrade);
  return () => { server.off("upgrade", onUpgrade); wss.close(); };
}

/** One terminal connection: bytes both ways, resize, and every 30 seconds its token looked at again (gone: this terminal is ended). */
function terminalConnection(ws: WebSocket, deps: TerminalRouteDeps, projectId: string, sessionId: string, terminalId: string, authorization: string | undefined, actorId: string): void {
  // A frame over the limit (a paste not split into frames), or a broken connection: that connection ends, never the service.
  // (ws closes the connection itself, with the right code, 1009 for a frame too large; listening is what keeps the service up.)
  ws.on("error", () => {});
  let link: ReturnType<TerminalManager["attach"]>;
  let overflowed = false;
  try {
    link = deps.manager.attach(projectId, terminalId, {
      sendBinary: data => {
        if (ws.readyState !== ws.OPEN || overflowed) return;
        // A slow network or a sleeping laptop: output piles up here. Past the limit the connection is let go; whoever connects again gets the
        // last 256 KB the terminal keeps.
        if (ws.bufferedAmount > BACKLOG_LIMIT) { overflowed = true; ws.close(4408, "连接跟不上输出，重连会补回最近的输出"); return; }
        ws.send(data, { binary: true });
      },
      sendText: frame => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame)); },
      close: (code, reason) => ws.close(code, reason.slice(0, 120)),
    });
  } catch { ws.close(4404, "没有这个终端"); return; }
  ws.on("message", (data, binary) => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data as ArrayBuffer)]);
    if (binary) { link.input(bytes); return; }
    try {
      const frame = terminalClientFrame.parse(JSON.parse(bytes.toString("utf8")));
      if (frame.type === "ping") { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "pong", id: frame.id })); }
      else link.resize(frame.cols, frame.rows);
    } catch { /* a control frame it does not understand is ignored */ }
  });
  const stopBeat = keepAlive(ws, deps, () => deps.log({ event: "terminal.silent", projectId, sessionId, terminalId, actorId }));
  const recheck = setInterval(() => {
    void (async () => {
      if (await stillSigned(deps.gate, authorization, actorId)) return;
      deps.log({ event: "terminal.access_lost", projectId, sessionId, terminalId, actorId });
      await deps.manager.close(projectId, terminalId, "access_lost").catch(() => {});
    })().catch(() => {});
  }, SWEEP_MS);
  recheck.unref();
  ws.once("close", () => { clearInterval(recheck); stopBeat(); link.detach(); });
}
