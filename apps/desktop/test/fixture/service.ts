/** A stand-in service for tests and screenshots: made-up data, the few routes the shell reads, and an event stream that can be steered and broken. */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { AddressInfo } from "node:net";
import type { ProjectStreamFrame, StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { SessionTimelinePage, WorkspaceEntry, WorkspaceMessage, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { GoalMap } from "../../src/shared/goal-map";

export const projectId = "11111111-1111-4111-8111-111111111111", otherProjectId = "11111111-1111-4111-8111-222222222222";
export const uuid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const at = "2026-12-23T06:00:00.000Z";
const agents = [["统筹", "working"], ["开发", "working"], ["独立体验", "idle"], ["复盘", "idle"], ["群助手", "blocked"]] as const;

/** One Session's conversation: the native record in order, and saved messages that no agent has read. */
export interface FakeChat { native: WorkspaceEntry[]; pending: WorkspaceMessage[]; turns: WorkspaceTurn[] }
export const minute = (n: number) => new Date(Date.UTC(2026, 11, 22) + n * 60_000).toISOString();
const base = (id: string, turnId: string, nativeKind: string, occurredAt: string | null) =>
  ({ id: `native:thread:${turnId}:${id}`, turnId, nativeItemId: id, nativeKind, origin: null, occurredAt, observedAt: at, freshness: "persisted" as const, truncated: false });
export const answer = (id: string, turnId: string, body: string, more: object = {}): WorkspaceEntry =>
  ({ ...base(id, turnId, "agentMessage", null), kind: "message", role: "assistant", phase: "final_answer", body, clientId: null, state: "completed", author: { kind: "session", id: null, label: "Agent" }, ...more });
export const step = (id: string, turnId: string, more: object = {}): WorkspaceEntry =>
  ({ ...base(id, turnId, "commandExecution", null), kind: "tool", name: "Command", summary: "Command", preview: "npm test", state: "completed", durationMs: 900, exitCode: 0, detailAvailable: true, detailReason: null, author: { kind: "session", id: null, label: "Agent" }, ...more });
export const said = (id: string, body: string, occurredAt: string, more: object = {}): WorkspaceMessage =>
  ({ id: `message:${id}`, turnId: null, nativeItemId: null, nativeKind: null, origin: { kind: "message", id, taskId: null, taskRevisionId: null, initiatingActorId: "项目所有者" }, occurredAt, observedAt: at, freshness: "persisted",
    truncated: false, kind: "message", role: "input", phase: "unknown", body, clientId: null, state: "pending", author: { kind: "actor", id: "项目所有者", label: "项目所有者" }, ...more });
export const turn = (id: string, state: WorkspaceTurn["state"], startedAt: string): WorkspaceTurn => ({ id, state, startedAt, completedAt: state === "running" ? null : startedAt, origin: null });

type Omitted<T> = T extends unknown ? Omit<T, "seq" | "at"> : never;
export interface FakeService {
  origin: string;
  /** Token → what it may do. Delete one to have it refused. */
  tokens: Map<string, { actorId: string; permissions: string[]; sessionIds?: string[]; projectIds: string[] }>;
  title: string;
  decisions: Array<Record<string, unknown>>;
  /** Paths asked for, in order. */
  requests: string[];
  /** Answers these paths (after the project part) with this status and code. */
  broken: Map<string, { status: number; code: string }>;
  /** Holds an answer back until the promise is done. */
  hold: Map<string, Promise<void>>;
  /** Holds an answer back that is ready: it says how things were when it was asked for. */
  late: Map<string, Promise<void>>;
  /** Another program, or a proxy, answers everything instead of the service. */
  stranger: { status: number; body: string } | null;
  /** Streams stay open and say nothing more, as after a network change that nobody was told about. */
  mute: boolean;
  /** An entry grows: in the record, and in the stream. */
  grow(sessionKey: string, nativeItemId: string, text: string): void;
  /** Instead of `decisions`, for one project. */
  decisionsOf: Map<string, Array<Record<string, unknown>>>;
  chats: Map<string, FakeChat>;
  /** Media by ID: what the service says it is, and its bytes. `null` bytes: more than anybody wants, without an end. */
  media: Map<string, { type: string; bytes: Uint8Array | null; sent?: number }>;
  /** Entries as they are read one by one, by native item. */
  whole: Map<string, WorkspaceEntry>;
  /** A restart: places in a conversation that were given out before are not known any more. */
  epoch: number;
  /** Direct inputs are written down, and whether the agent got them is not known. Their receipts, to settle one later. */
  doubt: boolean;
  inputs: Map<string, any>;
  /** What a direct input would do now; null: only the queue. */
  direct: { mode: "steer" | "start"; expectedTurnId: string | null } | null;
  /** Everything written, in order. */
  written: Array<{ path: string; body: Record<string, unknown> }>;
  /** Takes the next write, then breaks the connection instead of answering. */
  loseAnswer: boolean;
  /** Does not even take the next write. */
  loseRequest: boolean;
  /** What was lost on the way, and its arrival after all. */
  lost: Array<{ path: string; body: Record<string, unknown> }>;
  arrive(): { status: number; body: unknown };
  /** Refuses the next write with this. */
  refuse: { status: number; code: string; currentVersion?: number } | null;
  /** Routes a test adds, by the path after the project. Null: not one of them. */
  routes: ((method: string, path: string, body: Record<string, any> | null, query?: URLSearchParams) => { status: number; body: unknown } | null) | null;
  /** A WebSocket asked for; null: there is none to be had. */
  upgrade: ((request: IncomingMessage, socket: Duplex) => void) | null;
  /** Null: a service from before there was one. */
  goalMap: GoalMap | null;
  /** What /health says beside `status`: open to everyone, and with no event when it changes. */
  health: Record<string, unknown>;
  head: number;
  /** Positions below this one get a reset. */
  floor: number;
  emit(event: Omitted<StoredProjectEvent>, project?: string): number;
  send(frame: ProjectStreamFrame, project?: string): void;
  /** Breaks every open stream without a word, as a lost network does. */
  drop(): void;
  connections(): number;
  /** The last operation had this result, whatever was answered. */
  settle(result: Record<string, unknown>): void;
  close(): Promise<void>;
}

export async function fakeService(port = 0): Promise<FakeService> {
  const events: Array<{ project: string; event: StoredProjectEvent }> = [], streams = new Map<ServerResponse, string>();
  const operations = new Map<string, unknown>(), bodies = new Map<string, string>(), inputs = new Map<string, Record<string, unknown>>();
  const now = () => new Date().toISOString();
  const write = (res: ServerResponse, frame: ProjectStreamFrame) => {
    const id = "seq" in frame ? frame.seq : frame.kind === "beat" ? frame.head : null;
    res.write(`${id === null ? "" : `id: ${id}\n`}event: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
  };
  const sessions = agents.map(([name, state], index) => ({ name, state, roleId: uuid(100 + index), sessionId: uuid(200 + index) }));
  const reads: Record<string, () => unknown> = {
    "/roles": () => ({ nextCursor: null, items: sessions.map(({ name, roleId }) => ({ projectId, id: roleId, version: 1, state: "active", proposal: { title: name } })) }),
    "/session-work": () => ({ nextCursor: null, items: sessions.map(({ name, roleId, sessionId }) => ({ key: `owned:${sessionId}`, title: name, kind: "owned", target: { kind: "owned", sessionId },
      roles: [{ id: roleId, title: name }], runtimeState: "ready", busy: false, lastProgressAt: at })) }),
    "/work-board": () => ({ projectId, sessions: sessions.map(({ roleId, sessionId, state }) => ({ sessionId, roleId, state: "ready", current: state === "working" ? { kind: "run", id: uuid(1) } : null,
      health: { recoveryGate: state === "blocked" ? "blocked" : "open" } })) }),
  };
  /** As the coordinator pages it: native records and saved messages apart, each from the newest backwards. */
  const timeline = (key: string, query: URLSearchParams): SessionTimelinePage => {
    const chat = service.chats.get(key) ?? { native: [], pending: [], turns: [] }, limit = Number(query.get("limit") ?? 25), source = query.get("source") ?? "both";
    const place = (value: string | null, length: number) => { const [epoch, index] = (value ?? `${service.epoch}:${length}`).split(":").map(Number); return { known: epoch === service.epoch, end: index! }; };
    const native = place(query.get("cursor"), chat.native.length), saved = place(query.get("messagesCursor"), chat.pending.length);
    const readNative = source !== "messages" && native.known, readSaved = source !== "native", from = Math.max(0, native.end - limit), savedFrom = Math.max(0, saved.end - limit);
    const entries = readNative ? chat.native.slice(from, native.end) : [];
    return { sessionKey: key as never, sessionTitle: "对话", entries, pending: readSaved ? chat.pending.slice(savedFrom, saved.end).reverse() : [], turns: chat.turns.filter(item => entries.some(entry => entry.turnId === item.id)),
      nextCursor: readNative && from ? `${service.epoch}:${from}` : null, messagesCursor: readSaved && savedFrom ? `${service.epoch}:${savedFrom}` : null, observedAt: now(), partial: false, limitations: [], unsupportedKinds: [],
      // As the coordinator: its cache of the last entries goes along with every reading, ended Turns too, all marked live, and only
      // there does a command carry the end of its output.
      live: { cursor: "", resetRequired: true, entries: chat.native.slice(-128).map(entry => ({ ...entry, freshness: "live" as const, ...entry.kind === "tool" && entry.nativeKind === "commandExecution" ? { outputTail: "最后几行\n" } : {} })), turns: chat.turns.slice(-64), freshness: "live", limitations: [],
        activeTurnId: chat.turns.find(item => item.state === "running")?.id ?? null },
      capabilities: { history: readNative, live: true, originalToolDetail: true, reason: readNative ? null : "Native history unavailable" } };
  };
  const chatOf = (sessionId: string): FakeChat => { const key = `owned:${sessionId}`, found = service.chats.get(key) ?? { native: [], pending: [], turns: [] }; service.chats.set(key, found); return found; };
  /** The two ways to say something, and any other command. Returns the answer; the same ID again gives the same answer. */
  const written = (path: string, body: Record<string, any>): { status: number; body: unknown } => {
    if (path === "/api/commands") {
      const known = operations.get(body.operationId);
      // As the service does: the same ID with the very same command gives the first answer, with another one it is refused.
      if (known) return bodies.get(body.operationId) === JSON.stringify(body) ? { status: 200, body: known } : { status: 409, body: { code: "OPERATION_REUSED", message: "Operation ID was used for a different command" } };
      bodies.set(body.operationId, JSON.stringify(body));
      if (body.type === "session.message.post") chatOf(body.target.sessionId).pending.push(said(body.messageId, body.content, now()));
      const result = { status: "applied", operationId: body.operationId, entityId: body.messageId ?? body.requestId ?? body.operationId };
      operations.set(body.operationId, result);
      return { status: 200, body: result };
    }
    const [, sessionId] = /sessions\/([^/]+)\/direct-inputs$/.exec(path)!, known = inputs.get(body.inputId);
    if (known) return { status: 200, body: known };
    const steer = body.expectedTurnId !== null, receipt = { projectId, sessionId, inputId: body.inputId, operationId: body.operationId, actorId: "项目所有者", mode: steer ? "steer" : "start", source: { kind: "message", id: body.inputId, processingId: null },
      expectedTurnId: body.expectedTurnId, actualTurnId: body.expectedTurnId ?? "turn-new", nativeItemId: null, state: "accepted", reason: null, version: 2, createdAt: now(), updatedAt: now() };
    inputs.set(body.inputId, receipt);
    if (service.doubt) { Object.assign(receipt, { state: "unknown", reason: "运行时没有回答" }); return { status: 200, body: receipt }; }
    const chat = chatOf(sessionId!);
    if (steer) chat.native.push({ ...base(`steer-${body.inputId}`, body.expectedTurnId, "userMessage", now()), kind: "notice", label: "未核对的原生输入", body: "", state: "completed", author: { kind: "native", id: null, label: "原生输入" } });
    else { chat.turns.push(turn("turn-new", "running", now())); chat.native.push({ ...said(body.inputId, body.content, now(), { state: "running", turnId: "turn-new" }), nativeItemId: "input-new", nativeKind: "userMessage" }); }
    return { status: 200, body: receipt };
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://fixture"), answer = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    service.requests.push(url.pathname + url.search);
    if (service.stranger) { res.writeHead(service.stranger.status, { "content-type": "application/json" }); res.end(service.stranger.body); return; }
    if (url.pathname === "/health") {
      const failing = service.broken.get("/health");
      // As the coordinator does: the same answer with another status and word, and no code.
      return answer(failing?.status ?? 200, { status: failing ? "unavailable" : "ok", capabilities: {}, ...service.health });
    }
    const who = service.tokens.get(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
    if (!who) return answer(401, { code: "UNAUTHENTICATED", message: "需要有效的本机访问令牌。" });
    if (url.pathname === "/api/session") {
      await service.hold.get("/api/session");
      const failing = service.broken.get("/api/session");
      return failing ? answer(failing.status, { code: failing.code, message: "测试里让它失败。" }) : answer(200, { principal: who, capabilities: {} });
    }
    const [, id, path = ""] = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(url.pathname) ?? [];
    if (req.method === "DELETE") {
      const reply = service.routes?.("DELETE", path, null) ?? { status: 404, body: { statusCode: 404, message: `Route DELETE:${url.pathname} not found` } };
      return void res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.body));
    }
    if (req.method === "POST") {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part as Buffer);
      const body = JSON.parse(Buffer.concat(parts).toString()) as Record<string, unknown>;
      if (service.loseRequest) { service.loseRequest = false; service.lost.push({ path: url.pathname, body }); res.destroy(); return; }
      const { refuse } = service;
      if (refuse) { service.refuse = null; return answer(refuse.status, { ...refuse, message: "测试里拒绝它。" }); }
      service.written.push({ path: url.pathname, body });
      const reply = service.routes?.("POST", path, body) ?? written(url.pathname, body);
      await service.late.get(path);
      if (service.loseAnswer) { service.loseAnswer = false; res.destroy(); return; }
      return answer(reply.status, reply.body);
    }
    if (!id || !who.projectIds.includes(id)) return answer(403, { code: "FORBIDDEN", message: "没有这个项目的权限。" });
    await service.hold.get(path);
    const broken = service.broken.get(path);
    if (broken) return answer(broken.status, { code: broken.code, message: "测试里让它失败。" });
    if (path === "/events/stream") {
      const after = url.searchParams.get("after");
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      if (after !== null) {
        if (Number(after) < service.floor) write(res, { kind: "reset", reason: "expired", head: service.head, at: now() });
        else if (Number(after) > service.head) write(res, { kind: "reset", reason: "ahead", head: service.head, at: now() });
        else for (const { project, event } of events) if (project === id && event.seq > Number(after)) write(res, event);
      }
      write(res, { kind: "ready", protocol: 1, head: service.head, instanceId: uuid(9), chat: who.permissions.includes("session"), at: now() });
      // As the coordinator does it: what is being written now comes at once, whole, and only after that what follows.
      if (who.permissions.includes("session") && id === projectId) for (const [sessionKey, chat] of service.chats) for (const entry of chat.native)
        if ("state" in entry && entry.state === "running" && !(entry.kind === "message" && entry.role === "input"))
          write(res, { kind: "chat.item", at: now(), sessionId: sessionKey.slice("owned:".length), sessionKey: sessionKey as never, seatId: null, turnId: entry.turnId, entry: entry as never });
      streams.set(res, id); req.on("close", () => streams.delete(res));
      return;
    }
    if (path === "/goal-map" && service.goalMap) { const map = service.goalMap; await service.late.get(path); return answer(200, map); }
    const added = service.routes?.("GET", path, null, url.searchParams);
    if (added) { await service.late.get(path); return answer(added.status, added.body); }
    if (path === "") return answer(200, { id, title: id === projectId ? service.title : "另一个项目", createdAt: at });
    if (path === "/decisions-for-me") return answer(200, { observedAt: now(), items: service.decisionsOf.get(id) ?? service.decisions });
    const [, key] = /^\/session-work\/([^/]+)\/timeline$/.exec(path) ?? [], [, operation] = /^\/operations\/(.+)$/.exec(path) ?? [], [, input] = /\/direct-inputs\/(.+)$/.exec(path) ?? [];
    const [, talk, item] = /^\/session-work\/([^/]+)\/timeline\/items\/([^/]+)$/.exec(path) ?? [], whole = talk && service.whole.get(item!);
    if (whole) return answer(200, whole);
    const [, mediaId] = /^\/sessions\/[^/]+\/media\/([^/]+)$/.exec(path) ?? [], medium = mediaId ? service.media.get(mediaId) : undefined;
    if (mediaId && !medium) return answer(404, { code: "NOT_FOUND", message: "没有这个附件。" });
    if (medium?.type === "forbidden") return answer(403, { code: "FORBIDDEN", message: "不能读这个会话。" });
    if (medium) {
      res.writeHead(200, { "content-type": medium.type });
      if (medium.bytes) { res.end(medium.bytes); return; }
      const more = () => { while (!res.destroyed) { medium.sent = (medium.sent ?? 0) + 65_536; if (!res.write(new Uint8Array(65_536))) { res.once("drain", more); return; } } };
      more(); return;
    }
    if (key) { const page = JSON.stringify(timeline(decodeURIComponent(key), url.searchParams)); await service.late.get("/timeline"); return answer(200, JSON.parse(page)); }
    if (operation) return operations.has(operation) ? answer(200, { id: operation, result: operations.get(operation) }) : answer(404, { code: "OPERATION_NOT_FOUND", message: "尚无记录。" });
    if (input) return inputs.has(input) ? answer(200, inputs.get(input)) : answer(404, { code: "NOT_FOUND", message: "没有这条输入。" });
    if (path.endsWith("/direct-input-capability")) return answer(200, { available: service.direct !== null, mode: service.direct?.mode ?? null, expectedTurnId: service.direct?.expectedTurnId ?? null, reasonCode: service.direct ? "READY" : "DIRECT_GRANT_MISSING", observedAt: now() });
    const read = reads[path];
    return read ? answer(200, read()) : answer(404, { message: `Route GET:${url.pathname} not found`, error: "Not Found", statusCode: 404 });
  });
  const service: FakeService = {
    origin: "", title: "示例项目", requests: [], broken: new Map(), hold: new Map(), late: new Map(), stranger: null, mute: false, head: 40, floor: 0,
    decisionsOf: new Map(), chats: new Map(), whole: new Map(), media: new Map(), epoch: 1, direct: null, doubt: false, inputs, written: [], loseAnswer: false, loseRequest: false, lost: [],
    arrive() { const { path, body } = service.lost.shift()!; return written(path, body); }, refuse: null, routes: null, upgrade: null, goalMap: null, health: {},
    tokens: new Map([["fixture-owner-token", { actorId: "项目所有者", permissions: ["document", "management", "session", "task"], projectIds: [projectId] }]]),
    decisions: [
      { kind: "decision_request", id: uuid(301), title: "导出里要不要包含被拒绝的申请", detail: "", proposedBy: "开发", at, taskId: null, options: ["包含", "不包含"], version: 1, sessionId: uuid(201) },
      { kind: "stage_proposal", id: uuid(302), title: "第二阶段的完成条件", detail: "", proposedBy: "统筹", at, stageId: uuid(303), version: 1 },
    ],
    emit(event, project = projectId) { const frame = { ...event, seq: service.head += 1, at: now() } as StoredProjectEvent; events.push({ project, event: frame }); service.send(frame, project); return frame.seq; },
    grow(sessionKey, nativeItemId, text) {
      const { native } = service.chats.get(sessionKey)!, at = native.findIndex(entry => entry.nativeItemId === nativeItemId), entry = native[at] as WorkspaceMessage;
      native[at] = { ...entry, body: entry.body + text };
      service.send({ kind: "chat.delta", at: now(), sessionId: sessionKey.slice("owned:".length), sessionKey: sessionKey as never, seatId: null, turnId: entry.turnId!, entryId: entry.id, channel: "text", offset: entry.body.length, text });
    },
    send(frame, project = projectId) { if (!service.mute) for (const [res, id] of streams) if (id === project) write(res, frame); },
    settle(result) { const [last] = [...operations.keys()].slice(-1); operations.set(last!, { operationId: last, ...result }); },
    drop() { for (const res of streams.keys()) res.destroy(); streams.clear(); },
    connections: () => streams.size,
    close: () => new Promise(done => { for (const socket of upgraded) socket.destroy(); server.closeAllConnections(); server.close(() => done()); }),
  };
  // Node does not count them among its connections once upgraded: closing would wait for them for ever.
  const upgraded = new Set<Duplex>();
  server.on("upgrade", (request, socket) => {
    upgraded.add(socket);
    socket.on("close", () => upgraded.delete(socket));
    if (service.upgrade) service.upgrade(request, socket); else socket.destroy();
  });
  await new Promise<void>(done => server.listen(port, "127.0.0.1", done));
  service.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return service;
}
