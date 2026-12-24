// The owner's terminals and the preview tunnel over HTTP and WebSocket.
//   GET    /api/projects/:projectId/sessions/:sessionId/terminals          the Session's terminals, and whether the owner may open one
//   POST   /api/projects/:projectId/sessions/:sessionId/terminals          { operationId, cols, rows, command? } once per operation
//   DELETE /api/projects/:projectId/sessions/:sessionId/terminals/:id
//   WS     /api/projects/:projectId/sessions/:sessionId/terminals/:id/io   binary frames are the bytes; text frames are control (contract.ts)
//   WS     /api/projects/:projectId/sessions/:sessionId/scene/ports/:port/tunnel   a TCP stream of that port, both ways
// Every refusal of a WebSocket is made before it is upgraded: an HTTP status and one sentence (gate.ts).
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { WebSocketServer, createWebSocketStream, type WebSocket } from "ws";
import { z } from "zod";
import { DomainError } from "@evoloop/contracts/ports";
import { terminalClientFrame, terminalOpenRequest, type TerminalList } from "./contract.js";
import { checkAccess, checkUpgrade, stillSigned, type GateDeps } from "./gate.js";
import { SWEEP_MS, TerminalRefused, type TerminalManager } from "./manager.js";
import { checkPort, openPort, type PortDeps } from "./tunnel.js";

const uuid = z.uuid();
const BASE = "/api/projects/:projectId/sessions/:sessionId/terminals";
const statusOf: Record<TerminalRefused["code"], number> = { TERMINAL_UNAVAILABLE: 503, TERMINAL_LIMIT: 409, NOT_FOUND: 404, OPERATION_CONFLICT: 409, SESSION_UNAVAILABLE: 409 };

export interface TerminalRouteDeps { gate: GateDeps; manager: TerminalManager; ports: PortDeps; log(event: Record<string, unknown>): void }

/** The REST side: the caller is already authenticated by the server's hook; Hub-signed identities are refused like on the WebSocket. */
export function registerTerminalRoutes(app: FastifyInstance, deps: TerminalRouteDeps): void {
  const allowed = async (request: FastifyRequest, projectId: string, sessionId: string) => {
    const principal = request.principal;
    if (!principal) throw new DomainError("FORBIDDEN", "需要有效的本机访问令牌");
    if (principal.origin === "hub") throw new DomainError("FORBIDDEN", "经 Hub 转来的身份不能用终端");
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

function refuseUpgrade(socket: Duplex, status: number, reason: string): void {
  const body = JSON.stringify({ code: status === 401 ? "UNAUTHENTICATED" : status === 404 ? "NOT_FOUND" : "FORBIDDEN", message: reason });
  const text = { 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 502: "Bad Gateway", 503: "Service Unavailable" }[status] ?? "Forbidden";
  socket.end(`HTTP/1.1 ${status} ${text}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
}

/**
 * The WebSocket side, on the server's `upgrade` event: only the two paths above are taken; any other upgrade is refused (nothing else here
 * speaks WebSocket).
 */
export function attachTerminalUpgrades(server: Server, deps: TerminalRouteDeps): () => void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024, perMessageDeflate: false });
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (request.url ?? "").split("?")[0]!;
    const io = IO.exec(path), tunnel = TUNNEL.exec(path);
    if (!io && !tunnel) { refuseUpgrade(socket, 404, "没有这个接口"); return; }
    const [projectId, sessionId] = [(io ?? tunnel)![1]!.toLowerCase(), (io ?? tunnel)![2]!.toLowerCase()];
    void (async () => {
      const allowed = await checkUpgrade(deps.gate, request.headers, io ? "terminal" : "tunnel", projectId, sessionId);
      if ("status" in allowed) { refuseUpgrade(socket, allowed.status, allowed.reason); return; }
      if (io) {
        const terminalId = io[3]!.toLowerCase();
        const of = deps.manager.terminalOf(projectId, terminalId);
        if (!of || of.sessionId !== sessionId || of.actorId !== allowed.principal.actorId) { refuseUpgrade(socket, 404, "没有这个终端"); return; }
        wss.handleUpgrade(request, socket, head, ws => terminalConnection(ws, deps, projectId, sessionId, terminalId, request.headers.authorization, allowed.principal.actorId));
        return;
      }
      const port = Number(tunnel![3]);
      const owned = await checkPort(deps.ports, allowed.cwd, port);
      if ("status" in owned) { refuseUpgrade(socket, owned.status, owned.reason); return; }
      const target = await openPort(deps.ports, allowed.cwd, port, owned.pids);
      if ("status" in target) { refuseUpgrade(socket, target.status, target.reason); return; }
      deps.log({ event: "tunnel.open", projectId, sessionId, port, actorId: allowed.principal.actorId });
      wss.handleUpgrade(request, socket, head, ws => {
        const stream = createWebSocketStream(ws);
        // Back pressure both ways: a slow side holds the other back instead of filling memory.
        pipeline(stream, target, () => {}); pipeline(target, stream, () => {});
        const recheck = setInterval(() => {
          void (async () => {
            const still = await stillSigned(deps.gate, request.headers.authorization, allowed.principal.actorId)
              && !("status" in await checkUpgradeAccess(deps, projectId, sessionId, allowed.principal.actorId));
            if (!still) { ws.close(4403, "不能再用这个预览了"); target.destroy(); }
          })().catch(() => {});
        }, SWEEP_MS);
        recheck.unref();
        ws.once("close", () => { clearInterval(recheck); target.destroy(); });
      });
    })().catch(error => { deps.log({ event: "terminal.upgrade.error", message: (error as Error).message }); refuseUpgrade(socket, 503, "出错了，没连上"); });
  };
  server.on("upgrade", onUpgrade);
  return () => { server.off("upgrade", onUpgrade); wss.close(); };
}
const checkUpgradeAccess = (deps: TerminalRouteDeps, projectId: string, sessionId: string, actorId: string) => checkAccess(deps.gate, "tunnel", projectId, sessionId, actorId);

/** One terminal connection: bytes both ways, resize, and every 30 seconds its token looked at again (gone: this terminal is ended). */
function terminalConnection(ws: WebSocket, deps: TerminalRouteDeps, projectId: string, sessionId: string, terminalId: string, authorization: string | undefined, actorId: string): void {
  let link: ReturnType<TerminalManager["attach"]>;
  try {
    link = deps.manager.attach(projectId, terminalId, {
      sendBinary: data => { if (ws.readyState === ws.OPEN) ws.send(data, { binary: true }); },
      sendText: frame => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame)); },
      close: (code, reason) => ws.close(code, reason.slice(0, 120)),
    });
  } catch { ws.close(4404, "没有这个终端"); return; }
  ws.on("message", (data, binary) => {
    const bytes = Buffer.isBuffer(data) ? data : Buffer.concat(Array.isArray(data) ? data : [Buffer.from(data as ArrayBuffer)]);
    if (binary) { link.input(bytes); return; }
    try { const frame = terminalClientFrame.parse(JSON.parse(bytes.toString("utf8"))); link.resize(frame.cols, frame.rows); }
    catch { /* a control frame it does not understand is ignored */ }
  });
  const recheck = setInterval(() => {
    void (async () => {
      if (await stillSigned(deps.gate, authorization, actorId)) return;
      deps.log({ event: "terminal.access_lost", projectId, sessionId, terminalId, actorId });
      await deps.manager.close(projectId, terminalId, "access_lost").catch(() => {});
    })().catch(() => {});
  }, SWEEP_MS);
  recheck.unref();
  ws.once("close", () => { clearInterval(recheck); link.detach(); });
}
