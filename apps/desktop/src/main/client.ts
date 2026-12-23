import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Principal, Project } from "@evoloop/contracts";
import type { AppView, Failure, LinkView, Reply, Space as SpaceInfo, Topic } from "../shared/bridge";
import { isLocal, serviceOrigin } from "./address";
import { Api, failureOf, projectPath, ServiceError, UnreachableError, type Fetch } from "./api";
import type { Refused } from "./link";
import { Space, type SpaceDeps } from "./space";
import { deleteStoreFiles, Store, type Permissions } from "./store";
import { writePrivate, type Vault } from "./vault";

/** One person or agent on one service: one token, one or more projects. The token itself is only in the vault. */
interface Identity { id: string; origin: string; actorId: string; permissions: Permissions; projects: Array<{ id: string; title: string }> }
interface Saved {
  version: 1; identities: Identity[]; currentId: string | null;
  /** Copies that hold nothing but words the person did not send, kept after the service took the token or the project away. Only the same identity sees them again. */
  kept?: Array<{ identityId: string; spaceId: string }>;
}
interface Live { info: SpaceInfo; identityId: string; engine: Space; store: Store }

const digest = (...parts: string[]) => createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);
const identityIdOf = (origin: string, actorId: string) => digest("identity", origin, actorId);
const spaceIdOf = (origin: string, projectId: string, actorId: string) => digest("space", origin, projectId, actorId);
const permissionsOf = (principal: Principal): Permissions =>
  ({ permissions: [...principal.permissions].sort(), decisions: principal.decisions === true, sessionIds: principal.sessionIds ? [...principal.sessionIds].sort() : null });
/** Whether something that could be seen before no longer can. */
export function narrower(before: Permissions, after: Permissions): boolean {
  if (before.decisions && !after.decisions || before.permissions.some(item => !after.permissions.includes(item))) return true;
  if (after.sessionIds === null) return false;
  return before.sessionIds === null || before.sessionIds.some(id => !after.sessionIds!.includes(id));
}
const fail = <T>(error: Failure): Reply<T> => ({ ok: false, error });

export interface ClientDeps {
  /** The application's own data directory. */
  dir: string;
  vault: Vault;
  /** `lane`: requests that stay open go apart, so they never take the place of the short ones. */
  fetch(url: string, init: RequestInit, lane?: string): Promise<Response>;
  /** The number of things that wait for the person, all projects together. */
  onWaiting?(total: number): void;
  network?(): boolean;
  tuning?: Partial<Pick<SpaceDeps, "gatherMs" | "spacingMs" | "link" | "frameMs" | "saveMs" | "lookupMs">>;
}

/** Who is signed in where. Every signed-in project keeps one connection; one of them is open, the others only count what waits. */
export class Client {
  private saved: Saved;
  private notice: AppView["notice"] = null;
  private readonly live = new Map<string, Live>();
  /** By identity: whether the keychain gave the token. */
  private readonly tokens = new Map<string, "asked" | "had" | "refused">();
  private readonly waiting = new Map<string, number>();
  private visible = true;
  private readonly watchers = new Map<symbol, { topic: Topic; send: (message: unknown) => void; leave: (() => void) | null }>();
  /** Opening and closing happen one after the other. */
  private turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ClientDeps) { this.saved = this.readSaved(); }

  private get indexPath(): string { return join(this.deps.dir, "identities.json"); }
  private storePath(spaceId: string): string { return join(this.deps.dir, "spaces", `${spaceId}.sqlite`); }
  private readSaved(): Saved {
    try {
      const value = JSON.parse(readFileSync(this.indexPath, "utf8")) as Saved;
      if (value.version === 1 && Array.isArray(value.identities)) return value;
    } catch { /* first start, or unreadable: sign in again */ }
    return { version: 1, identities: [], currentId: null };
  }
  private writeSaved(): void { writePrivate(this.indexPath, JSON.stringify(this.saved, null, 2)); }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work, work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  private spaces(): SpaceInfo[] {
    return this.saved.identities.flatMap(identity => identity.projects.map(project =>
      ({ id: spaceIdOf(identity.origin, project.id, identity.actorId), origin: identity.origin, projectId: project.id, projectTitle: project.title, actorId: identity.actorId })));
  }
  view(): AppView { return { spaces: this.spaces(), currentId: this.saved.currentId, waiting: Object.fromEntries(this.waiting), notice: this.notice }; }

  // ---- Opening ---------------------------------------------------------------------------------------------------------------

  start(): Promise<void> { return this.inTurn(async () => this.settle()); }
  stop(): void { for (const id of [...this.live.keys()]) this.closeSpace(id); }
  /** The computer woke up: no connection from before is trusted. */
  woke(): void { for (const { engine, identityId } of this.live.values()) if (this.tokens.get(identityId) === "had") engine.link.retry(); }
  /** "Try again" by the person: with a locked keychain that means asking the keychain again. */
  retry(spaceId: string): void {
    const space = this.live.get(spaceId);
    if (!space) return;
    if (this.tokens.get(space.identityId) === "refused") void this.authorize(space.identityId); else if (this.tokens.get(space.identityId) === "had") space.engine.link.retry();
  }
  /** The network is there again. What seems connected may hang on the network from before. */
  networkBack(): void {
    for (const { engine, info, identityId } of this.live.values()) if (this.tokens.get(identityId) === "had" && (engine.link.view.state === "offline" || !isLocal(info.origin))) engine.link.retry();
  }
  /** Somebody is looking: what is offline is tried again now, not at the end of its wait. */
  lookedAt(origin?: string): void {
    for (const { engine, info } of this.live.values()) if (engine.link.view.state === "offline" && (!origin || info.origin === origin)) engine.link.retry();
  }
  /** Whether anybody can see the window. Hidden: growing text goes to the page once a second. */
  setVisible(visible: boolean): void { if (this.visible === visible) return; this.visible = visible; if (visible) { for (const { engine } of this.live.values()) engine.now(); this.lookedAt(); } }

  private closeSpace(spaceId: string, deleting = false): void {
    const space = this.live.get(spaceId);
    if (!space) return;
    this.live.delete(spaceId); this.waiting.delete(spaceId);
    space.engine.close(deleting); space.store.close();
    for (const watcher of this.watchers.values()) if (watcher.topic.kind !== "app" && watcher.topic.spaceId === spaceId) watcher.leave = null;
  }
  /** Makes what is open match who is signed in: opens what is missing, closes what is gone, and puts one project in front. */
  private settle(): void {
    for (const identity of [...this.saved.identities]) if (!this.deps.vault.has(identity.id))
      this.forget(identity, { code: "KEYCHAIN_UNAVAILABLE", message: "这台电脑上没有登录信息了，请重新登录。" });
    const all = this.spaces(), current = all.find(item => item.id === this.saved.currentId) ?? all[0] ?? null;
    if ((current?.id ?? null) !== this.saved.currentId) { this.saved.currentId = current?.id ?? null; this.writeSaved(); }
    for (const id of [...this.live.keys()]) if (!all.some(item => item.id === id)) this.closeSpace(id);
    // The open one first: it is the one on screen.
    for (const info of current ? [current, ...all.filter(item => item !== current)] : all) {
      const space = this.live.get(info.id);
      if (space) { space.info = info; space.engine.setInFront(info === current); } else this.open(info, info === current);
    }
    for (const identity of this.saved.identities) if (!this.tokens.has(identity.id)) void this.authorize(identity.id);
    this.counted();
  }
  private open(info: SpaceInfo, inFront: boolean): void {
    const identity = this.saved.identities.find(item => item.origin === info.origin && item.actorId === info.actorId)!;
    mkdirSync(join(this.deps.dir, "spaces"), { recursive: true, mode: 0o700 });
    const store = new Store(this.storePath(info.id)), before = store.permissions();
    if (before && narrower(before, identity.permissions)) store.deleteContent();
    store.setPermissions(identity.permissions);
    store.deleteUnused();
    const lane = `events:${info.id}`, fetch: Fetch = (url, init) => this.deps.fetch(url, init, url.includes("/events/stream") ? lane : undefined);
    const mine = () => this.live.get(info.id)?.store === store;
    const engine = new Space({ info, store, api: new Api({ fetch, origin: info.origin, token: null }), ...this.deps.tuning, inFront, visible: () => this.visible, network: () => this.deps.network?.() ?? true,
      onLink: view => {
        if (!mine()) return;
        this.publishLink(info.id, view);
        // The service is back: its other projects need not find out by themselves.
        if (view.state === "online") this.lookedAt(info.origin);
      },
      onWaiting: count => { if (count === null) this.waiting.delete(info.id); else this.waiting.set(info.id, count); if (mine()) this.counted(); },
      onRefused: (what, error) => { if (mine()) void this.inTurn(async () => this.refused(identity, info, what, error)); },
      onPermissionsChanged: () => { if (mine()) void this.inTurn(() => this.recheck(identity.id)); } });
    this.live.set(info.id, { info, identityId: identity.id, engine, store });
    for (const watcher of this.watchers.values()) this.join(watcher, info.id);
    // Signed in already, with a new project: its token is at hand.
    if (this.tokens.get(identity.id) === "had") void this.authorize(identity.id);
  }
  private counted(): void {
    this.deps.onWaiting?.([...this.waiting.values()].reduce((sum, count) => sum + count, 0));
    this.publishApp();
  }

  /**
   * The copy is on screen before this: the keychain may be slow, or wait for the person in a dialog of its own. Nothing else waits for it
   * either, so changing project and signing out still work meanwhile. One question for all projects of an identity.
   */
  private async authorize(identityId: string): Promise<void> {
    this.tokens.set(identityId, "asked");
    const found = await this.deps.vault.load(identityId);
    if (this.tokens.get(identityId) !== "asked") return;
    const refused = typeof found === "string";
    this.tokens.set(identityId, refused ? "refused" : "had");
    for (const space of this.live.values()) if (space.identityId === identityId) {
      if (refused) space.engine.halt({ code: "KEYCHAIN_UNAVAILABLE", message: "系统钥匙串没有允许读取登录信息。" });
      else space.engine.start(found.token);
    }
  }

  // ---- Signing in and out ------------------------------------------------------------------------------------------------------

  async login(address: string, token: string): Promise<Reply<{ spaceId: string }>> {
    const parsed = serviceOrigin(address);
    if ("error" in parsed) return fail(parsed.error);
    if (!await this.deps.vault.available()) return fail({ code: "KEYCHAIN_UNAVAILABLE", message: "系统钥匙串不可用，登录信息没有地方安全保存。" });
    const { origin } = parsed;
    let found: { principal: Principal; projects: Identity["projects"] };
    try { found = await this.identify(new Api({ fetch: this.deps.fetch, origin, token })); }
    catch (error) {
      if (error instanceof ServiceError && error.status === 401) return fail({ code: "UNAUTHENTICATED", message: "令牌不对，服务没有接受。" });
      if (error instanceof UnreachableError) return fail({ code: "UNREACHABLE", message: "连不上这个地址。" });
      if (error instanceof ServiceError) return fail({ code: "NOT_EVOLOOP", message: "这个地址不是 evoLoop 服务。" });
      return fail(failureOf(error));
    }
    const { principal, projects } = found;
    if (!projects.length) return fail({ code: "NO_PROJECT", message: "这个令牌看不到任何项目。" });
    return this.inTurn(async () => {
      const id = identityIdOf(origin, principal.actorId);
      const identity: Identity = { id, origin, actorId: principal.actorId, permissions: permissionsOf(principal), projects };
      await this.deps.vault.save(id, token);
      const before = this.saved.identities.find(item => item.id === id);
      if (before) { this.dropProjects(before, projects, true); this.closeIdentity(before); }
      this.saved.kept = this.saved.kept?.filter(item => item.identityId !== id || !projects.some(project => spaceIdOf(origin, project.id, principal.actorId) === item.spaceId));
      this.saved.identities = [...this.saved.identities.filter(item => item.id !== id), identity];
      const spaceId = this.saved.currentId = spaceIdOf(origin, projects[0]!.id, principal.actorId);
      this.notice = null;
      this.writeSaved();
      this.settle();
      return { ok: true as const, value: { spaceId } };
    });
  }
  private async identify(api: Api): Promise<{ principal: Principal; projects: Identity["projects"] }> {
    const { principal } = await api.read<{ principal?: Principal }>("/api/session");
    if (!principal || typeof principal.actorId !== "string" || !Array.isArray(principal.projectIds) || !Array.isArray(principal.permissions))
      throw new ServiceError(200, "NOT_EVOLOOP", "not an evoLoop session");
    const projects = await Promise.all(principal.projectIds.map(async projectId => {
      try { const project = await api.read<Project>(projectPath(projectId)); return { id: project.id, title: project.title }; }
      // Listed in the token but not in this service: not a project to show.
      catch (error) { if (error instanceof ServiceError && (error.status === 403 || error.status === 404)) return null; throw error; }
    }));
    return { principal, projects: projects.filter(project => project !== null) };
  }
  private closeIdentity(identity: Identity): void {
    this.tokens.delete(identity.id);
    for (const [id, space] of [...this.live]) if (space.identityId === identity.id) this.closeSpace(id);
  }
  /**
   * Removes the copies of projects this identity no longer has. `keepWords`: it was not the person who ended it, so what they wrote and did not send
   * stays, out of sight, until the same identity is back.
   */
  private dropProjects(identity: Identity, keep: Identity["projects"], keepWords: boolean): void {
    for (const project of identity.projects) {
      if (keep.some(item => item.id === project.id)) continue;
      const spaceId = spaceIdOf(identity.origin, project.id, identity.actorId), path = this.storePath(spaceId);
      this.closeSpace(spaceId, true);
      if (keepWords && existsSync(path)) {
        const store = new Store(path), some = store.keepOnlyOwnWords();
        store.close();
        if (some) { this.saved.kept = [...(this.saved.kept ?? []).filter(item => item.spaceId !== spaceId), { identityId: identity.id, spaceId }]; continue; }
      }
      deleteStoreFiles(path);
    }
  }

  logout(spaceId: string, discardUnsent: boolean): Promise<Reply<{ signedOut: boolean; unsent: number }>> {
    return this.inTurn(async () => {
      const info = this.spaces().find(item => item.id === spaceId);
      if (!info) return fail<{ signedOut: boolean; unsent: number }>({ code: "SPACE_GONE", message: "这个项目已经退出了。" });
      const identity = this.saved.identities.find(item => item.origin === info.origin && item.actorId === info.actorId)!;
      const unsent = [...this.live.values()].reduce((sum, space) => sum + (space.identityId === identity.id ? space.store.unsent() : 0), 0);
      if (unsent && !discardUnsent) return { ok: true as const, value: { signedOut: false, unsent } };
      this.forget(identity, null);
      for (const item of this.saved.kept ?? []) if (item.identityId === identity.id) deleteStoreFiles(this.storePath(item.spaceId));
      this.saved.kept = this.saved.kept?.filter(item => item.identityId !== identity.id);
      this.writeSaved();
      this.settle();
      return { ok: true as const, value: { signedOut: true, unsent } };
    });
  }
  /** The token first: whatever happens after, nobody can use it from here. `why` null: the person signed out. */
  private forget(identity: Identity, why: Failure | null): void {
    this.deps.vault.remove(identity.id);
    this.dropProjects(identity, [], why !== null);
    this.closeIdentity(identity);
    this.saved.identities = this.saved.identities.filter(item => item.id !== identity.id);
    if (!this.spaces().some(item => item.id === this.saved.currentId)) this.saved.currentId = null;
    this.notice = why && { ...why, origin: identity.origin };
    this.writeSaved();
  }
  private refused(identity: Identity, info: SpaceInfo, what: Refused, error: Failure): void {
    const saved = this.saved.identities.find(item => item.id === identity.id);
    if (!saved || !this.live.has(info.id)) return;
    const projects = saved.projects.filter(project => project.id !== info.projectId);
    if (what === "identity" || !projects.length) this.forget(saved, error);
    else { this.dropProjects(saved, projects, true); saved.projects = projects; this.notice = { ...error, origin: saved.origin }; this.writeSaved(); }
    this.settle();
  }
  /** Asks again what this identity may see. Less than before: what is stored goes. More: all of it is read again. */
  private async recheck(identityId: string): Promise<void> {
    const saved = this.saved.identities.find(item => item.id === identityId), held = saved ? await this.deps.vault.load(identityId) : "none";
    if (!saved || typeof held === "string") return;
    let found: Awaited<ReturnType<Client["identify"]>>;
    try { found = await this.identify(new Api({ fetch: this.deps.fetch, origin: saved.origin, token: held.token })); }
    catch { return; } // the reconnecting stream meets the same answer and deals with it
    const next = permissionsOf(found.principal);
    if (!found.projects.length) { this.forget(saved, { code: "FORBIDDEN", message: "这个身份看不到任何项目了。" }); this.settle(); return; }
    if (JSON.stringify(next) === JSON.stringify(saved.permissions) && JSON.stringify(found.projects) === JSON.stringify(saved.projects)) return;
    this.dropProjects(saved, found.projects, true);
    if (!narrower(saved.permissions, next)) for (const space of this.live.values()) if (space.identityId === identityId) space.store.markAllStale();
    this.closeIdentity(saved);
    saved.permissions = next; saved.projects = found.projects;
    this.writeSaved();
    this.settle();
  }
  dismissNotice(): void { this.notice = null; this.publishApp(); }

  select(spaceId: string): Promise<Reply<null>> {
    return this.inTurn(async () => {
      if (!this.spaces().some(item => item.id === spaceId)) return fail<null>({ code: "SPACE_GONE", message: "这个项目已经退出了。" });
      if (this.saved.currentId !== spaceId) { this.saved.currentId = spaceId; this.writeSaved(); this.settle(); }
      return { ok: true as const, value: null };
    });
  }

  // ---- What the pages ask for ----------------------------------------------------------------------------------------------------

  /** Calls `send` with the present value before it returns, then with every change. */
  watch(topic: Topic, send: (message: unknown) => void): () => void {
    const id = Symbol(topic.kind), watcher = { topic, send, leave: null as (() => void) | null };
    this.watchers.set(id, watcher);
    if (topic.kind === "app") send(this.view());
    else this.join(watcher, topic.spaceId);
    return () => { this.watchers.delete(id); watcher.leave?.(); };
  }
  private join(watcher: { topic: Topic; send: (message: unknown) => void; leave: (() => void) | null }, spaceId: string): void {
    const { topic, send } = watcher, space = this.live.get(spaceId);
    if (topic.kind === "app" || !space || topic.spaceId !== spaceId) return;
    if (topic.kind === "link") send(space.engine.link.view);
    else if (topic.kind === "resource") watcher.leave = space.engine.watch(topic.ref, send);
    else if (topic.kind === "chat") watcher.leave = space.engine.watchChat(topic.target, send);
    else watcher.leave = space.engine.watchOperations(send);
  }
  private publishApp(): void { const view = this.view(); for (const { topic, send } of this.watchers.values()) if (topic.kind === "app") send(view); }
  private publishLink(spaceId: string, view: LinkView): void { for (const { topic, send } of this.watchers.values()) if (topic.kind === "link" && topic.spaceId === spaceId) send(view); }
  /** The space the page means, when it is still signed in. */
  opened(spaceId: string): { engine: Space; store: Store } | null { return this.live.get(spaceId) ?? null; }
  /** For checks: whether anything of a space is left on disk. */
  hasCopy(spaceId: string): boolean { return existsSync(this.storePath(spaceId)); }
}
