/** A stand-in service for tests and screenshots: made-up data, the few routes the shell reads, and an event stream that can be steered and broken. */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProjectStreamFrame, StoredProjectEvent } from "@evoloop/contracts/project-events";

export const projectId = "11111111-1111-4111-8111-111111111111";
export const uuid = (n: number) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const at = "2026-12-23T06:00:00.000Z";
const agents = [["统筹", "working"], ["开发", "working"], ["独立体验", "idle"], ["复盘", "idle"], ["群助手", "blocked"]] as const;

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
  head: number;
  /** Positions below this one get a reset. */
  floor: number;
  emit(event: Omitted<StoredProjectEvent>): number;
  send(frame: ProjectStreamFrame): void;
  /** Breaks every open stream without a word, as a lost network does. */
  drop(): void;
  connections(): number;
  close(): Promise<void>;
}

export async function fakeService(port = 0): Promise<FakeService> {
  const events: StoredProjectEvent[] = [], streams = new Set<ServerResponse>();
  const now = () => new Date().toISOString();
  const write = (res: ServerResponse, frame: ProjectStreamFrame) => {
    const id = "seq" in frame ? frame.seq : frame.kind === "beat" ? frame.head : null;
    res.write(`${id === null ? "" : `id: ${id}\n`}event: ${frame.kind}\ndata: ${JSON.stringify(frame)}\n\n`);
  };
  const sessions = agents.map(([name, state], index) => ({ name, state, roleId: uuid(100 + index), sessionId: uuid(200 + index) }));
  const reads: Record<string, () => unknown> = {
    "": () => ({ id: projectId, title: service.title, createdAt: at }),
    "/roles": () => ({ nextCursor: null, items: sessions.map(({ name, roleId }) => ({ projectId, id: roleId, version: 1, state: "active", proposal: { title: name } })) }),
    "/session-work": () => ({ nextCursor: null, items: sessions.map(({ name, roleId, sessionId }) => ({ key: `owned:${sessionId}`, title: name, kind: "owned", target: { kind: "owned", sessionId },
      roles: [{ id: roleId, title: name }], runtimeState: "ready", busy: false, lastProgressAt: at })) }),
    "/work-board": () => ({ projectId, sessions: sessions.map(({ roleId, sessionId, state }) => ({ sessionId, roleId, state: "ready", current: state === "working" ? { kind: "run", id: uuid(1) } : null,
      health: { recoveryGate: state === "blocked" ? "blocked" : "open" } })) }),
    "/decisions-for-me": () => ({ observedAt: now(), items: service.decisions }),
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://fixture"), answer = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    service.requests.push(url.pathname + url.search);
    const who = service.tokens.get(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
    if (!who) return answer(401, { code: "UNAUTHENTICATED", message: "需要有效的本机访问令牌。" });
    if (url.pathname === "/api/session") return answer(200, { principal: who, capabilities: {} });
    const [, id, path = ""] = /^\/api\/projects\/([^/]+)(\/.*)?$/.exec(url.pathname) ?? [];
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
        else for (const event of events) if (event.seq > Number(after)) write(res, event);
      }
      write(res, { kind: "ready", protocol: 1, head: service.head, instanceId: uuid(9), chat: who.permissions.includes("session"), at: now() });
      streams.add(res); req.on("close", () => streams.delete(res));
      return;
    }
    const read = reads[path];
    return read ? answer(200, read()) : answer(404, { message: `Route GET:${url.pathname} not found`, error: "Not Found", statusCode: 404 });
  });
  const service: FakeService = {
    origin: "", title: "示例项目", requests: [], broken: new Map(), hold: new Map(), head: 40, floor: 0,
    tokens: new Map([["fixture-owner-token", { actorId: "项目所有者", permissions: ["document", "management", "session", "task"], projectIds: [projectId] }]]),
    decisions: [
      { kind: "decision_request", id: uuid(301), title: "导出里要不要包含被拒绝的申请", detail: "", proposedBy: "开发", at, taskId: null, options: ["包含", "不包含"], version: 1, sessionId: uuid(201) },
      { kind: "stage_proposal", id: uuid(302), title: "第二阶段的完成条件", detail: "", proposedBy: "统筹", at, stageId: uuid(303), version: 1 },
    ],
    emit(event) { const frame = { ...event, seq: service.head += 1, at: now() } as StoredProjectEvent; events.push(frame); service.send(frame); return frame.seq; },
    send(frame) { for (const res of streams) write(res, frame); },
    drop() { for (const res of streams) res.destroy(); streams.clear(); },
    connections: () => streams.size,
    close: () => new Promise(done => { server.closeAllConnections(); server.close(() => done()); }),
  };
  await new Promise<void>(done => server.listen(port, "127.0.0.1", done));
  service.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return service;
}
