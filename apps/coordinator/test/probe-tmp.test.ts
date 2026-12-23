import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, type AddressInfo } from "node:net";
import test from "node:test";
import Fastify from "fastify";
import type { AuthConfig } from "@evoloop/contracts";
import type { ProjectStreamFrame, StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { WorkspaceRuntimeUpdate } from "@evoloop/contracts/session-timeline";
import type { ProjectEventPage, ProjectEventRow } from "@evoloop/adapter-postgres/project-events";
import { authenticate } from "../src/auth.ts";
import { ProjectEventHub } from "../src/project-events/hub.ts";
import { LIVE_TEXT_CHARS, LiveChatFeed } from "../src/project-events/live.ts";
import { registerProjectEventRoutes } from "../src/project-events/routes.ts";

const projectId = randomUUID(), sessionId = randomUUID(), at = "2026-12-23T00:00:00.000Z";
const entry = (actorId: string, over: Record<string, unknown> = {}) => ({ actorId, token: actorId,
  identityKind: "agent", projectIds: [projectId], permissions: ["task", "session"], decisions: false, ...over });
const goal = (seq: number): ProjectEventRow => ({ event: { kind: "object.changed", seq, at, objectType: "goal", objectId: randomUUID(), revision: 1, sessionId: null, seatId: null }, audience: null });
const request = (seq: number, audience: string[]): ProjectEventRow => ({ event: { kind: "decision.changed", seq, at, decisionType: "decision_request", objectId: randomUUID(), revision: 1, state: "open", sessionId: null, seatId: null }, audience });

class Source {
  updates = new Set<(event: WorkspaceRuntimeUpdate) => void>(); breaks = new Set<(reason: string) => void>();
  onWorkspaceUpdate(listener: (event: WorkspaceRuntimeUpdate) => void) { this.updates.add(listener); return () => { this.updates.delete(listener); }; }
  onWorkspaceDisconnect(listener: (reason: string) => void) { this.breaks.add(listener); return () => { this.breaks.delete(listener); }; }
  send(update: Record<string, unknown>) { for (const l of this.updates) l({ projectId, sessionId, threadId: "t", turnId: "turn", observedAt: at, ...update } as never); }
  item(id: string, over: Record<string, unknown> = {}) {
    this.send({ kind: "entry", entry: { id, turnId: "turn", nativeItemId: id, nativeKind: "agentMessage", author: { kind: "session", id: sessionId, label: "Agent" }, origin: null, occurredAt: at, observedAt: at,
      freshness: "live", truncated: false, kind: "message", role: "assistant", phase: "final_answer", body: "", clientId: null, state: "running", ...over } });
  }
  text(id: string, delta: string) { this.send({ kind: "text-delta", itemId: id, delta }); }
}
async function start(over: { rows?: ProjectEventRow[]; floor?: number; maxBufferedBytes?: number; drainMs?: number } = {}) {
  const state = { rows: over.rows ?? [], floor: over.floor ?? 0, heads: 0, reads: 0, admitting: Promise.resolve(), looking: Promise.resolve(), credentials: [entry("full"), entry("plain", { permissions: ["task"] }),
    entry("owner", { identityKind: "human", permissions: ["task"], decisions: true }), entry("scoped", { sessionIds: [randomUUID()] })] as unknown as AuthConfig };
  const headOf = () => Math.max(state.floor, state.rows.at(-1)?.event.seq ?? 0);
  const reads = {
    head: async () => { state.heads++; await state.looking; return headOf(); },
    read: async (_p: string, after: number, limit: number): Promise<ProjectEventPage> => {
      state.reads++;
      const head = headOf(), reset = after < state.floor ? "expired" as const : after > head ? "ahead" as const : null;
      if (reset) return { rows: [], cursor: head, head, reset, more: false };
      const found = state.rows.filter(r => r.event.seq > after), rows = found.slice(0, limit);
      return { rows, cursor: rows.at(-1)?.event.seq ?? after, head, reset: null, more: found.length > limit };
    },
  };
  const startup = structuredClone(state.credentials), source = new Source(), live = new LiveChatFeed(source, 15), hub = new ProjectEventHub(reads, 15);
  const app = Fastify();
  app.decorateRequest("principal", null); app.decorateRequest("workerIdentity", null);
  app.addHook("onRequest", async (req, reply) => {
    const principal = authenticate(req.headers.authorization, startup);
    if (!principal) return reply.code(401).send({ code: "UNAUTHENTICATED" });
    req.principal = req.headers["x-hub"] ? { ...principal, origin: "hub" } as never : principal;
  });
  registerProjectEventRoutes(app, { service: { getProject: async () => { await state.admitting; return {}; } }, reads, hub, live, readCredentials: async () => { if (!state.credentials) throw new Error("half-written file"); return state.credentials; },
    beatMs: 40, recheckMs: 25, ...(over.maxBufferedBytes ? { maxBufferedBytes: over.maxBufferedBytes } : {}), ...(over.drainMs ? { drainMs: over.drainMs } : {}) });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const port = (app.server.address() as AddressInfo).port, path = `/api/projects/${projectId}/events/stream`;
  return { app, state, source, hub, live, port, path, url: `http://127.0.0.1:${port}${path}` };
}
type Service = Awaited<ReturnType<typeof start>>;
/** A client that keeps every frame; `until` waits for one. */
async function open(service: Service, token: string, query = "", headers: Record<string, string> = {}) {
  const abort = new AbortController();
  const response = await fetch(service.url + query, { headers: { authorization: `Bearer ${token}`, ...headers }, signal: abort.signal });
  const frames: Array<ProjectStreamFrame & { id: string | null }> = []; let ended = false;
  void (async () => {
    let text = "";
    try {
      for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
        text += chunk;
        for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
          const block = text.slice(0, end), data = /^data: (.*)$/m.exec(block)![1]!, frame = JSON.parse(data) as ProjectStreamFrame;
          assert.equal(/^event: (.*)$/m.exec(block)![1], frame.kind);
          frames.push({ ...frame, id: /^id: (.*)$/m.exec(block)?.[1] ?? null });
        }
      }
    } catch { /* aborted */ } finally { ended = true; }
  })();
  const until = async (found: () => unknown, what = String(found)) => {
    for (const deadline = Date.now() + 2000; !found(); await new Promise(r => setTimeout(r, 5))) if (Date.now() > deadline) throw new Error(`waited 2 s for ${what}; got ${JSON.stringify(frames).slice(0, 1500)}`);
  };
  const of = <K extends ProjectStreamFrame["kind"]>(kind: K) => frames.filter(f => f.kind === kind) as Array<Extract<ProjectStreamFrame, { kind: K }> & { id: string | null }>;
  const kinds = () => frames.filter(f => f.kind !== "beat").map(f => f.kind);
  if (response.status === 200) await until(() => of("ready").length || ended, "ready");
  return { status: response.status, response, frames, of, kinds, until, seqs: () => frames.flatMap(f => "seq" in f ? [(f as StoredProjectEvent).seq] : []), close: () => abort.abort(), ended: () => ended };
}

/** Sends the request and returns the socket without waiting for an answer. */
const knock = async (s: Service, query = "") => {
  const socket = connect(s.port, "127.0.0.1"); await once(socket, "connect");
  socket.write(`GET ${s.path}${query} HTTP/1.1\r\nhost: x\r\nauthorization: Bearer full\r\n\r\n`);
  return socket;
};
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));


for (const n of [500, 1000, 2000, 4000, 12_000]) test("paused client, rows " + n, async () => {
  const s = await start({ rows: Array.from({ length: n }, (_, i) => goal(i + 1)), drainMs: 400 });
  try {
    const stuck = await knock(s, "?after=0"); stuck.pause(); await pause(700); const active = s.hub.activeProjects();
    let rest = ""; stuck.on("data", c => { rest += c; }); stuck.resume(); await pause(300);
    console.log("PROBE", process.platform, "rows", n, "activeProjects", active, "ready", rest.includes("event: ready"), "SLOW_CONSUMER", rest.includes("SLOW_CONSUMER"), "bytes", rest.length); stuck.destroy(); await pause(50); console.log("PROBE after hang-up activeProjects", s.hub.activeProjects());
  } finally { await s.app.close(); }
});
