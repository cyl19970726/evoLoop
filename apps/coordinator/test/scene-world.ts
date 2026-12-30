import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { TestContext } from "node:test";
import Fastify from "fastify";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { RuntimeBinding, RuntimeEvent } from "@evoloop/contracts/runtime";
import type { WorkspaceRuntimeUpdate } from "@evoloop/contracts/session-timeline";
import { SessionSteerLock } from "../src/runtime/session-steer-lock.js";
import { followRuntimes } from "../src/scene/compose.js";
import { registerSceneRoutes } from "../src/scene/routes.js";
import { withTurnCopies } from "../src/scene/runtime.js";
import { SceneService, type SceneDeps } from "../src/scene/service.js";
import { sceneWorld } from "./scene-fixture.js";

export const projectId = randomUUID(), own = randomUUID(), team = randomUUID();
export const who = (actorId: string, over: Partial<Principal> = {}): Principal => ({ actorId, identityKind: "human", projectIds: [projectId], permissions: ["session"], ...over } as Principal);
export const owner = who("owner");
export type Work = (turnId: string) => void | Promise<void>;
/** An engine as the adapters are: a class with private fields whose methods call each other. */
export class FakeEngine {
  #turns = 0; calls: unknown[][] = []; work: Work = () => {}; fail: Error | null = null;
  async startConversationTurn(...args: unknown[]) { this.calls.push(args); if (this.fail) throw this.fail; const id = `turn-${++this.#turns}`; await this.work(id); return { id }; }
  async startTurn(...args: unknown[]) { return this.startConversationTurn(...args); }
  async startConnectorTurn(...args: unknown[]) { return this.startConversationTurn(...args); }
  async steerTurn(...args: unknown[]) { this.calls.push(args); return { id: `turn-${this.#turns}` }; }
}
export async function world(t: TestContext, files?: Record<string, string>, over: Partial<SceneDeps> = {}) {
  const repo = sceneWorld(t, files), root = join(repo.root, "copies"); let lock = new SessionSteerLock(); const busy = { now: null as "working" | "unknown" | null }, notes: string[] = [];
  const deps: SceneDeps = { root, session: async (_p, id) => id === own || id === team ? { cwd: repo.wt } : null, own: (p, id) => p === projectId && id === own ? { worktree: repo.wt, base: "main" } : null,
    isOwner: async (_p, actor) => actor === "owner", canWrite: () => true, lock: (p, s) => lock.tryAcquire(p, s), busy: async () => busy.now, others: async () => [], ownDirectories: () => [], turnDiff: async () => ({ reason: "没有记录到改动" }),
    commands: async () => [], redact: text => text.replace(/TOKEN=\S+/, "[redacted]"), now: () => new Date().toISOString(), note: words => { notes.push(words); }, ...over };
  const make = () => { const scene = new SceneService(deps); t.after(() => scene.close()); return scene; };
  const state = { scene: make(), engine: new FakeEngine() }, runtime = () => withTurnCopies(state.engine as never, state.scene) as unknown as FakeEngine;
  let engine = runtime();
  const app = Fastify(); let principal: Principal | null = owner;
  app.decorateRequest("principal", null); app.addHook("onRequest", async req => { req.principal = principal; });
  app.setErrorHandler((error, _r, reply) => reply.code(error instanceof DomainError ? error.code === "FORBIDDEN" ? 403 : error.code === "NOT_FOUND" ? 404 : 409 : 400).send({ code: (error as { code?: string }).code, message: (error as Error).message }));
  registerSceneRoutes(app, new Proxy({} as SceneService, { get: (_t, key) => (state.scene as never as Record<string | symbol, (...a: unknown[]) => unknown>)[key]!.bind(state.scene) })); await app.ready(); t.after(() => app.close());
  // What the runtimes report arrives as it does in the service.
  const on = { update: [] as Array<(event: WorkspaceRuntimeUpdate) => void>, event: [] as Array<(event: RuntimeEvent) => void> };
  t.after(followRuntimes(new Proxy({} as SceneService, { get: (_t, key) => (state.scene as never as Record<string | symbol, (...a: unknown[]) => unknown>)[key]!.bind(state.scene) }),
    { onWorkspaceUpdate: l => { on.update.push(l); return () => {}; }, onRuntimeEvent: l => { on.event.push(l); return () => {}; }, onWorkspaceDisconnect: () => () => {} }));
  /** One thing the agent does, reported as it begins (`running`) and ends. */
  const report = (turnId: string, id: string, kind: "tool" | "message", stateNow: "running" | "completed", durationMs: number | null = null, nativeKind = "commandExecution", more: object = {}) => { for (const l of on.update) l({ projectId, sessionId: own, threadId: "thread", turnId, observedAt: new Date().toISOString(), kind: "entry",
    entry: { id, turnId, nativeItemId: id, kind, state: stateNow, ...(kind === "message" ? { role: "assistant", body: "words" } : { durationMs, nativeKind }), ...more } as never }); };
  const command = async (turnId: string, work: () => unknown) => { const id = randomUUID(); report(turnId, id, "tool", "running"); await work(); report(turnId, id, "tool", "completed"); };
  /** Files the engine says it changed itself. */
  const patched = (turnId: string, paths: string[]) => { for (const l of on.event) l({ method: "item/completed", projectId, sessionId: own, params: { turnId, item: { id: randomUUID(), type: "fileChange", status: "completed", changes: paths.map(path => ({ path: join(repo.wt, path), kind: { type: "update" }, diff: "" })) } } } as never); };
  /** Anything the engine says of itself, as the adapter passes it on: for the team's Session unless another is named. */
  const said = (method: string, turnId: string, item?: object, sessionId = team) => { for (const l of on.event) l({ method, projectId, sessionId, turnId, params: item ? { turnId, item } : { turn: { id: turnId } } } as never); };
  const base = `/api/projects/${projectId}/sessions`;
  return { ...repo, root, /** A service that died holds nothing. */ freed: () => { lock = new SessionSteerLock(); }, get lock() { return lock; }, report, command, patched, said, busy, notes, state, app, as: (p: Principal | null) => { principal = p; },
    get: async <T>(path: string, id = own) => { const r = await app.inject({ url: `${base}/${id}/scene/${path}` }); return { status: r.statusCode, body: r.json() as T & { code?: string; message?: string } }; },
    post: async <T>(path: string, payload: object, id = own) => { const r = await app.inject({ method: "POST", url: `${base}/${id}/scene/${path}`, payload }); return { status: r.statusCode, body: r.json() as T & { code?: string; message?: string } }; },
    /** The coordinator dies and comes back; the engine it had is gone with it. */
    restart: () => { state.scene.close(); state.scene = make(); state.engine = new FakeEngine(); engine = runtime(); },
    engine: () => engine, binding: (sessionId = own) => ({ projectId, sessionId }) as RuntimeBinding,
    /** One whole Turn: what it does happens inside one command, or with `bare` outside of any. */
    turn: async (work: Work, method: "startTurn" | "startConversationTurn" | "startConnectorTurn" = "startConversationTurn", operationId = randomUUID(), bare = false) => {
      state.engine.work = bare ? work : id => command(id, () => work(id)); const { id } = await engine[method]({ projectId, sessionId: own }, "words", operationId);
      state.scene.onTurn(projectId, own, id, false); await state.scene.uncommitted(repo.wt); return id;
    } };
}
