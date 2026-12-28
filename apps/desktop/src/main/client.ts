import type { PreviewHost } from "./preview-host";
import type { WebdocHost } from "./webdoc-host";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Principal, Project } from "@evoloop/contracts";
import { type AppView, type Failure, type LinkView, type Reply, type SignOut, type Space as SpaceInfo, type Topic } from "../shared/bridge";
import { isLocal } from "../shared/local";
import { serviceOrigin } from "./address";
import { Again } from "./again";
import { Api, failureOf, projectPath, ServiceError, StrangerError, UnreachableError, type Fetch } from "./api";
import type { Refused } from "./link";
import { Space, type SpaceDeps } from "./space";
import { deleteStoreFiles, hasStoreFiles, storageFailure, Store, unsentInCopy, type Permissions } from "./store";
import { writePrivate, type Vault } from "./vault";

/** One person or agent on one service: one token, one or more projects. The token itself is only in the vault. */
interface Identity { id: string; origin: string; actorId: string; permissions: Permissions; projects: Array<{ id: string; title: string }> }
interface Saved {
  version: 1; identities: Identity[]; currentId: string | null;
  /** Copies that hold nothing but words the person did not send, kept after the service took the token or the project away. Only the same identity sees them again. */
  kept?: Array<{ identityId: string; spaceId: string }>;
  /** Operations whose row cannot be read and about which the person has said that they know. */
  acknowledged?: string[];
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
  /** The preview views; none where there is no window (checks). */
  preview?: PreviewHost;
  /** The views of web-format Documents; none where there is no window. */
  webdoc?: WebdocHost;
  /** The application's own data directory. */
  dir: string;
  vault: Vault;
  /** `lane`: requests that stay open go apart, so they never take the place of the short ones. */
  fetch(url: string, init: RequestInit, lane?: string): Promise<Response>;
  /** The number of things that wait for the person, all projects together. */
  onWaiting?(total: number): void;
  network?(): boolean;
  tuning?: Partial<Pick<SpaceDeps, "gatherMs" | "spacingMs" | "link" | "frameMs" | "saveMs" | "lookupMs" | "againMs" | "overAgainMs" | "tallyMs" | "inMemory" | "untoldMs" | "followMs">> & { calmMs?: number; typedMs?: number; mostBytes?: number };
}

/** All local copies together. More than that: the conversations nobody opened for the longest time go, the service has them. */
const mostBytes = 512 * 1024 * 1024, tidyMs = 3_600_000;

/** A keychain that answers takes far less. Longer, and it is likely waiting for the person: what is on screen says so. */
const slowKeychainMs = 2_000;
const keychainRefused: Failure = { code: "KEYCHAIN_UNAVAILABLE", message: "系统钥匙串没有允许读取登录信息。" };
/** Who is signed in where. Every signed-in project keeps one connection; one of them is open, the others only count what waits. */
export class Client {
  private saved: Saved;
  private notice: AppView["notice"] = null;
  private readonly live = new Map<string, Live>();
  /** By identity: whether the keychain gave the token. */
  private readonly tokens = new Map<string, "asked" | "had" | "refused">();
  private readonly waiting = new Map<string, number>();
  /** Spaces whose copy could not be opened. */
  private readonly unopened = new Set<string>();
  /** By identity: asking the service again what it may see. */
  private readonly checks = new Map<string, { timer: ReturnType<typeof setTimeout> | null; running: boolean; again: boolean; retry: Again }>();
  private indexTrouble: Failure | null = null;
  private visible = true;
  private readonly watchers = new Map<symbol, { topic: Topic; send: (message: unknown) => void; leave: (() => void) | null }>();
  private tidying: ReturnType<typeof setInterval> | null = null;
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
  /** When it cannot be written the client goes on with what it has in memory, and says so. */
  private writeSaved(): void {
    try { writePrivate(this.indexPath, JSON.stringify(this.saved, null, 2)); this.indexTrouble = null; }
    catch (error) { this.indexTrouble = storageFailure(error); }
  }
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const next = this.turn.then(work, work);
    this.turn = next.catch(() => undefined);
    return next;
  }

  private spaces(): SpaceInfo[] {
    return this.saved.identities.flatMap(identity => identity.projects.map(project =>
      ({ id: spaceIdOf(identity.origin, project.id, identity.actorId), origin: identity.origin, projectId: project.id, projectTitle: project.title, actorId: identity.actorId })));
  }
  view(): AppView {
    const unreadable = this.unreadable();
    return { spaces: this.spaces(), currentId: this.saved.currentId, waiting: Object.fromEntries(this.waiting), notice: this.notice, storage: this.storage(), ...unreadable ? { unreadable } : {}, ...this.unopened.size ? { unopened: [...this.unopened] } : {} };
  }
  /** Rows of what the person sent that cannot be read and that they have not been told of, or have not said they know of. */
  private untold(): string[] { return [...this.live.values()].flatMap(space => [...space.store.spoilt]).filter(id => !this.saved.acknowledged?.includes(id)); }
  private unreadable(): Failure | null {
    if ([...this.live.values()].some(space => space.store.carrying)) return { code: "STORAGE_UNWRITTEN", message: "有一条读不出来的记录没能写回本机，现在退出应用它就没有了。" };
    return this.untold().length ? { code: "STORAGE_UNREAD", message: "有一条你发过的话或做过的操作读不出来，先跳过了，原样还留在这台电脑上。" } : null;
  }
  /** "I know": not said again for the same rows. */
  acknowledgeUnreadable(): void {
    const ids = this.untold();
    if (!ids.length) return;
    this.saved.acknowledged = [...this.saved.acknowledged ?? [], ...ids];
    this.writeSaved();
    this.publishApp();
  }
  private storage(): Failure | null { return this.indexTrouble ?? [...this.live.values()].find(space => space.store.trouble)?.store.trouble ?? null; }

  // ---- Opening ---------------------------------------------------------------------------------------------------------------

  start(): Promise<void> {
    this.tidying ??= setInterval(() => { void this.tidy(); }, tidyMs);
    return this.inTurn(async () => { this.settle(); this.cleanKept(); void this.tidy(); });
  }
  /** What is kept after the token or the project was taken away holds the person's words and nothing else. Where that could not be done then, it is done now. */
  private cleanKept(): void {
    const before = this.saved.kept ?? [], kept = before.filter(({ spaceId }) => {
      // In use: never touched from here.
      if (this.live.has(spaceId)) return false;
      const path = this.storePath(spaceId);
      if (!hasStoreFiles(path)) return false;
      const some = this.onlyOwnWords(path);
      if (!some) deleteStoreFiles(path);
      return some;
    });
    if (kept.length !== before.length) { this.saved.kept = kept; this.writeSaved(); }
  }
  /** Takes what came from the service out of a copy nobody has open. False: nothing of the person's own is left in it, and it can go. */
  private onlyOwnWords(path: string): boolean {
    // One copy that cannot be dealt with stops neither a sign-out nor a start: it is left as it is, and seen to at the next one.
    try { const store = new Store(path), some = store.keepOnlyOwnWords(); store.close(); return some; }
    catch (error) { console.error("整理一个本机副本失败：", error instanceof Error ? error.name : typeof error); return true; }
  }
  /** Lets go of what was not used for long, and of the oldest when there is too much. One at a time, so nothing waits for it. */
  async tidy(): Promise<void> {
    for (const { store, engine } of this.live.values()) store.deleteUnused(engine.openChats());
    for (;;) {
      const all = [...this.live.values()];
      if (all.reduce((sum, { store }) => sum + store.bytes(), 0) <= (this.deps.tuning?.mostBytes ?? mostBytes)) return;
      const oldest = all.flatMap(({ store, engine }) => { const chat = store.oldestChat(engine.openChats()); return chat ? [{ store, ...chat }] : []; }).sort((a, b) => a.usedAt.localeCompare(b.usedAt))[0];
      if (!oldest?.store.dropChat(oldest.key)) return;
      await new Promise(done => setImmediate(done));
    }
  }
  stop(): void { if (this.tidying) clearInterval(this.tidying); this.tidying = null; for (const id of [...this.checks.keys()]) this.uncheck(id); for (const id of [...this.live.keys()]) this.closeSpace(id); }
  /** The computer woke up: no connection from before is trusted. */
  woke(): void { for (const { engine, identityId } of this.live.values()) if (this.tokens.get(identityId) === "had") { engine.dropTerminals(); engine.link.retry(); } }
  /**
   * "Try again" by the person: with a locked keychain that means asking the keychain again, with a project that could not be opened, opening it
   * again. False: there is no such project here.
   */
  async retry(spaceId: string): Promise<boolean> {
    const space = this.live.get(spaceId);
    if (!space) {
      if (!this.unopened.has(spaceId)) return false;
      await this.inTurn(async () => this.settle());
    } else if (this.tokens.get(space.identityId) === "refused") void this.authorize(space.identityId); else if (this.tokens.get(space.identityId) === "had") space.engine.link.retry();
    return true;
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
    this.unopened.delete(spaceId);
    const space = this.live.get(spaceId);
    if (!space) return;
    this.live.delete(spaceId); this.waiting.delete(spaceId);
    this.deps.preview?.drop(spaceId);
    this.deps.webdoc?.drop(spaceId);
    space.engine.close(deleting); space.store.close();
    for (const watcher of this.watchers.values()) if (watcher.topic.kind !== "app" && watcher.topic.spaceId === spaceId) watcher.leave = null;
  }
  /** Makes what is open match who is signed in: opens what is missing, closes what is gone, and puts one project in front. */
  private settle(): void {
    for (const identity of [...this.saved.identities]) if (!this.deps.vault.has(identity.id))
      this.forget(identity, { code: "KEYCHAIN_UNAVAILABLE", message: "这台电脑上没有登录信息了，请重新登录。" });
    const all = this.spaces();
    // Theirs again, with the words that were kept: from now on this is a copy in use.
    if (this.saved.kept?.some(item => all.some(({ id }) => id === item.spaceId))) { this.saved.kept = this.saved.kept.filter(item => !all.some(({ id }) => id === item.spaceId)); this.writeSaved(); }
    const current = all.find(item => item.id === this.saved.currentId) ?? all[0] ?? null;
    if ((current?.id ?? null) !== this.saved.currentId) { this.saved.currentId = current?.id ?? null; this.writeSaved(); }
    for (const id of [...this.live.keys(), ...this.unopened]) if (!all.some(item => item.id === id)) this.closeSpace(id);
    // The open one first: it is the one on screen.
    for (const info of current ? [current, ...all.filter(item => item !== current)] : all) {
      const space = this.live.get(info.id);
      if (space) { space.info = info; space.engine.setInFront(info === current); } else this.open(info, info === current);
    }
    for (const identity of this.saved.identities) if (!this.tokens.has(identity.id)) void this.authorize(identity.id);
    this.counted();
  }
  /** A project that cannot be opened is said so and does not keep the others shut. Every `settle` tries it again. */
  private open(info: SpaceInfo, inFront: boolean): void {
    this.unopened.delete(info.id);
    try { this.build(info, inFront); }
    catch (error) { console.error("打不开一个项目的本机副本：", error instanceof Error ? error.name : typeof error); if (!this.live.has(info.id)) this.unopened.add(info.id); }
  }
  private build(info: SpaceInfo, inFront: boolean): void {
    const identity = this.saved.identities.find(item => item.origin === info.origin && item.actorId === info.actorId)!;
    // Without the directory the copy cannot be opened either, and says so.
    try { mkdirSync(join(this.deps.dir, "spaces"), { recursive: true, mode: 0o700 }); } catch { /* see above */ }
    const store = new Store(this.storePath(info.id), { onTrouble: () => { const held = this.live.get(info.id); if (held && held.store === store) this.publishApp(); }, calmMs: this.deps.tuning?.calmMs, typedMs: this.deps.tuning?.typedMs }), before = store.permissions();
    // Less than before: what is stored goes. More: all of it is read again.
    let engine: Space;
    try {
      if (before && narrower(before, identity.permissions)) store.deleteContent();
      else if (before && JSON.stringify(before) !== JSON.stringify(identity.permissions)) store.markAllStale();
      store.setPermissions(identity.permissions);
      const lane = `events:${info.id}`, fetch: Fetch = (url, init) => this.deps.fetch(url, init, url.includes("/events/stream") ? lane : undefined);
      const mine = () => this.live.get(info.id)?.store === store;
      engine = new Space({ info, store, api: new Api({ fetch, origin: info.origin, token: null }), ...this.deps.tuning, inFront, visible: () => this.visible, network: () => this.deps.network?.() ?? true,
        onLink: view => {
          if (!mine()) return;
          this.publishLink(info.id, view);
          // The service is back: its other projects need not find out by themselves.
          if (view.state !== "online") return;
          this.lookedAt(info.origin);
          // What this identity may see may have changed while nobody was connected, and nothing tells it now.
          this.check(identity.id);
        },
        onWaiting: count => { if (count === null) this.waiting.delete(info.id); else this.waiting.set(info.id, count); if (mine()) this.counted(); },
        onRefused: (what, error) => { if (mine()) void this.inTurn(async () => this.refused(identity, info, what, error)); },
        onPermissionsChanged: () => { if (mine()) this.check(identity.id); } });
    } catch (error) { store.close(); throw error; }
    this.live.set(info.id, { info, identityId: identity.id, engine, store });
    for (const watcher of this.watchers.values()) this.join(watcher, info.id);
    // Signed in already, with a new project: its token is at hand. Or the keychain said no already, and this one has to be told too.
    if (this.tokens.get(identity.id) === "had") void this.authorize(identity.id);
    else if (this.tokens.get(identity.id) === "refused") engine.halt(keychainRefused);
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
    const slow = setTimeout(() => {
      if (this.tokens.get(identityId) !== "asked") return;
      for (const space of this.live.values()) if (space.identityId === identityId) space.engine.waitsForKeychain();
    }, slowKeychainMs);
    const found = await this.deps.vault.load(identityId);
    clearTimeout(slow);
    if (this.tokens.get(identityId) !== "asked") return;
    const refused = typeof found === "string";
    this.tokens.set(identityId, refused ? "refused" : "had");
    for (const space of this.live.values()) if (space.identityId === identityId) {
      if (refused) space.engine.halt(keychainRefused);
      else space.engine.start(found.token);
    }
  }

  // ---- Signing in and out ------------------------------------------------------------------------------------------------------

  async login(address: string, token: string): Promise<Reply<{ spaceId: string }>> {
    const parsed = serviceOrigin(address);
    if ("error" in parsed) return fail(parsed.error);
    // A header cannot carry these, and the request would read as a connection that failed.
    token = token.trim();
    if (!/^[\x20-\x7e]+$/.test(token)) return fail({ code: "TOKEN_UNREADABLE", message: "令牌里有中文、换行或别的认不了的字符，请重新复制。" });
    if (!await this.deps.vault.available()) return fail({ code: "KEYCHAIN_UNAVAILABLE", message: "系统钥匙串不可用，登录信息没有地方安全保存。" });
    const { origin } = parsed;
    let found: { principal: Principal; projects: Identity["projects"] };
    try { found = await this.identify(new Api({ fetch: this.deps.fetch, origin, token })); }
    catch (error) {
      if (error instanceof ServiceError && error.status === 401) return fail({ code: "UNAUTHENTICATED", message: "令牌不对，服务没有接受。" });
      if (error instanceof StrangerError && error.status < 500) return fail({ code: "NOT_EVOLOOP", message: "这个地址不是 evoLoop 服务。" });
      if (error instanceof UnreachableError) return fail(/^\s*[a-z][a-z0-9+.-]*:\/\//i.test(address) ? { code: "UNREACHABLE", message: "连不上这个地址。" }
        : { code: "ADDRESS_SCHEME", message: `地址前面没写 http:// 或 https://，按 https:// 试了，没通。请写全${isLocal(origin) ? "，本机的服务一般是 http://" : ""}。` });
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
    this.tokens.delete(identity.id); this.uncheck(identity.id);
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
      if (keepWords && hasStoreFiles(path) && this.onlyOwnWords(path)) { this.saved.kept = [...(this.saved.kept ?? []).filter(item => item.spaceId !== spaceId), { identityId: identity.id, spaceId }]; continue; }
      deleteStoreFiles(path);
    }
  }

  /** `confirmed`: the person was told what goes with it, and said yes. */
  logout(spaceId: string, confirmed: boolean): Promise<Reply<SignOut>> {
    return this.inTurn(async () => {
      const info = this.spaces().find(item => item.id === spaceId);
      if (!info) return fail<SignOut>({ code: "SPACE_GONE", message: "这个项目已经退出了。" });
      const identity = this.saved.identities.find(item => item.origin === info.origin && item.actorId === info.actorId)!;
      const elsewhere = [
        // Copies that could not be opened.
        ...[...this.unopened].filter(id => this.spaces().some(item => item.id === id && item.origin === identity.origin && item.actorId === identity.actorId)),
        // Projects that were taken away, with words that are out of sight.
        ...(this.saved.kept ?? []).filter(item => item.identityId === identity.id && !this.live.has(item.spaceId)).map(item => item.spaceId),
      ].map(id => unsentInCopy(this.storePath(id)));
      const words = [...[...this.live.values()].filter(space => space.identityId === identity.id).map(space => ({ ...space.store.unsent(), ...space.store.addressees() })), ...elsewhere];
      const unsent = words.reduce((sum, item) => sum + item.unsent, 0), unreadable = words.some(item => item.unreadable);
      // One sign-in serves several projects: all of them go, and that is said first.
      const others = identity.projects.filter(project => project.id !== info.projectId).map(project => project.title);
      if ((unsent || unreadable || others.length) && !confirmed) {
        // Named only when nobody is left out: one of the words that is to nobody known makes them all a number.
        const names = words.some(item => item.unnamed) ? [] : [...new Set(words.flatMap(item => item.with))];
        return { ok: true as const, value: { signedOut: false, unsent, unreadable, ...names.length ? { with: names } : {}, ...others.length ? { others } : {} } };
      }
      this.forget(identity, null);
      for (const item of this.saved.kept ?? []) if (item.identityId === identity.id) deleteStoreFiles(this.storePath(item.spaceId));
      this.saved.kept = this.saved.kept?.filter(item => item.identityId !== identity.id);
      this.writeSaved();
      this.settle();
      return { ok: true as const, value: { signedOut: true, unsent, unreadable } };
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
  private uncheck(identityId: string): void { const item = this.checks.get(identityId); if (item?.timer) clearTimeout(item.timer); this.checks.delete(identityId); }
  /** Asks again, a moment later, what this identity may see: its projects connect at about the same time. */
  private check(identityId: string, wait = this.deps.tuning?.gatherMs ?? 100): void {
    let item = this.checks.get(identityId);
    if (!item) this.checks.set(identityId, item = { timer: null, running: false, again: false, retry: new Again(this.deps.tuning?.againMs) });
    if (item.running) { item.again = true; return; }
    if (item.timer) clearTimeout(item.timer);
    item.timer = setTimeout(() => { item.timer = null; void this.recheck(identityId); }, wait);
  }
  private async recheck(identityId: string): Promise<void> {
    const item = this.checks.get(identityId)!, saved = this.saved.identities.find(one => one.id === identityId), mine = () => this.checks.get(identityId) === item;
    if (!saved) return;
    item.running = true; item.again = false;
    const held = await this.deps.vault.load(identityId);
    if (!mine()) return;
    // The question is asked outside the turn: changing project and signing out do not wait for it.
    const found = typeof held === "string" ? null : await this.identify(new Api({ fetch: this.deps.fetch, origin: saved.origin, token: held.token })).catch((error: unknown) => error as Error);
    if (!mine()) return;
    item.running = false;
    if (found === null) return;
    if (found instanceof Error) {
      if (found instanceof ServiceError && found.status === 401) void this.inTurn(async () => { if (mine()) { this.forget(saved, { code: found.code, message: "这个令牌不能用了。" }); this.settle(); } });
      // Without a connection the next one asks.
      else if ([...this.live.values()].some(space => space.identityId === identityId && space.engine.link.view.state === "online")) this.check(identityId, item.retry.next());
      return;
    }
    item.retry.reset();
    if (item.again) this.check(identityId);
    await this.inTurn(async () => { if (mine()) this.allowed(saved, permissionsOf(found.principal), found.projects); });
  }
  private allowed(saved: Identity, next: Permissions, projects: Identity["projects"]): void {
    if (!projects.length) { this.forget(saved, { code: "FORBIDDEN", message: "这个身份看不到任何项目了。" }); this.settle(); return; }
    const same = JSON.stringify(next) === JSON.stringify(saved.permissions);
    if (same && JSON.stringify(projects) === JSON.stringify(saved.projects)) return;
    this.dropProjects(saved, projects, true);
    // What is open was read under the old permission. A project more, or another title, does not touch the others.
    if (!same) this.closeIdentity(saved);
    saved.permissions = next; saved.projects = projects;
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
    else if (topic.kind === "scene") watcher.leave = space.engine.watchScene(topic.sessionId, send);
    else if (topic.kind === "preview") watcher.leave = this.deps.preview?.watch(spaceId, topic.sessionId, send) ?? null;
    else if (topic.kind === "webdoc") watcher.leave = this.deps.webdoc?.watch({ spaceId, documentId: topic.documentId, revisionId: topic.revisionId }, send) ?? null;
    else if (topic.kind === "terminal") watcher.leave = space.engine.watchTerminal(topic.sessionId, topic.id, send);
    else watcher.leave = space.engine.watchOperations(send);
  }
  private publishApp(): void { const view = this.view(); for (const { topic, send } of this.watchers.values()) if (topic.kind === "app") send(view); }
  private publishLink(spaceId: string, view: LinkView): void { for (const { topic, send } of this.watchers.values()) if (topic.kind === "link" && topic.spaceId === spaceId) send(view); }
  get preview(): PreviewHost | undefined { return this.deps.preview; }
  get webdoc(): WebdocHost | undefined { return this.deps.webdoc; }
  /** The space the page means, when it is still signed in. */
  opened(spaceId: string): { info: SpaceInfo; engine: Space; store: Store } | null { return this.live.get(spaceId) ?? null; }
  /** For checks: whether anything of a space is left on disk. */
  hasCopy(spaceId: string): boolean { return existsSync(this.storePath(spaceId)); }
}
