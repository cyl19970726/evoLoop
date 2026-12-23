import type { ProjectStreamFrame, StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { Failure, LinkView, Snapshot, Space as SpaceInfo } from "../shared/bridge";
import { refKey, type ResourceName, type ResourceRef } from "../shared/resources";
import type { TeamView } from "../shared/team";
import { failureOf, projectPath, ServiceError, type Api } from "./api";
import { Link, type Refused } from "./link";
import { affectedBy, sources } from "./resources";
import type { Store } from "./store";
import { withSessionState } from "./team";

/** A resource at least one page is looking at. */
interface Open {
  ref: ResourceRef;
  listeners: Set<(snapshot: Snapshot<unknown>) => void>;
  /** Kept parsed while it is on screen. */
  held: { data: unknown; readAt: string; stale: boolean } | null;
  reading: boolean;
  /** Something changed while it was being read: the answer may be from before. */
  again: boolean;
  error: Failure | null;
  timer: ReturnType<typeof setTimeout> | null;
  lastReadAt: number;
}
export interface SpaceDeps {
  info: SpaceInfo;
  api: Api;
  store: Store;
  onLink(view: LinkView): void;
  /** The credential is no longer good for this project, or for anything. */
  onRefused(what: Refused, error: Failure): void;
  /** The service says what this identity may see has changed. */
  onPermissionsChanged(): void;
  /** Several events about one object within this time are read once. */
  gatherMs?: number;
  /** One resource is not read more often than this, however many events come. */
  spacingMs?: number;
  link?: { silenceMs?: number; firstWaitMs?: number };
}

/** One project as one identity, while it is on screen: its connection, its local copy, and what the pages are looking at. */
export class Space {
  readonly link: Link;
  private readonly open = new Map<string, Open>();
  private closed = false;
  /** Until there is a token the copy is shown and the service is asked nothing. */
  private authorized = false;

  constructor(private readonly deps: SpaceDeps) {
    const { api, store, info } = deps;
    this.link = new Link({
      open: (after, signal) => api.request(projectPath(info.projectId, `/events/stream${after === null ? "" : `?after=${after}`}`), { signal, headers: { Accept: "text/event-stream" } }),
      position: () => store.position(),
      heardAt: () => store.heardAt(),
      onFrame: frame => this.frame(frame),
      onView: view => { this.linkChanged(view); },
      onRefused: deps.onRefused,
      ...deps.link,
    });
  }
  start(token: string): void { this.deps.api.authorize(token); this.authorized = true; this.link.start(); }
  /** No token could be had. */
  halt(error: Failure): void { this.link.halt(error); }
  close(): void {
    this.closed = true;
    this.link.stop();
    for (const item of this.open.values()) if (item.timer) clearTimeout(item.timer);
    this.open.clear();
  }

  // ---- The event stream -------------------------------------------------------------------------------------------------------

  private frame(frame: ProjectStreamFrame): void {
    const { store } = this.deps;
    switch (frame.kind) {
      case "object.changed": case "decision.changed": case "session.state": {
        // What the event changes here and the position go into one transaction: after a crash the event comes again, or was handled.
        const touched = store.transaction(() => { const refs = this.apply(frame); store.setPosition(frame.seq, frame.at); return refs; });
        for (const ref of touched) this.touched(ref);
        return;
      }
      case "ready":
        store.transaction(() => { if (!frame.chat) store.deleteChats(); store.setPosition(frame.head, frame.at); });
        return;
      case "beat":
        store.setPosition(frame.head, frame.at);
        return;
      case "reset":
        store.transaction(() => { store.markAllStale(); store.setPosition(frame.head, frame.at); });
        for (const item of this.open.values()) this.touched(item.ref);
        return;
      case "closed":
        if (frame.code === "PERMISSIONS_CHANGED") this.deps.onPermissionsChanged();
        return;
      default: // chat.* and kinds this client does not know
    }
  }
  /** Writes what one event changes and returns what it made stale. */
  private apply(event: StoredProjectEvent): ResourceRef[] {
    const { store } = this.deps, touched: ResourceRef[] = [];
    for (const { ref, version } of affectedBy(event)) if (store.markStale(ref.name, refKey(ref), version) || this.open.has(keyOf(ref))) touched.push(ref);
    if (event.kind === "session.state") {
      const stored = store.resource("team", "");
      const next = stored && withSessionState(stored.body as TeamView, event.sessionId, event.state);
      if (next) { store.patchResource("team", "", next); if (this.open.get("team:")?.reading) touched.push({ name: "team" }); else this.reload({ name: "team" }); }
      else if (stored) { store.markStale("team", "", null); touched.push({ name: "team" }); }
    }
    return touched;
  }

  private linkChanged(view: LinkView): void {
    if (this.closed) return;
    this.deps.onLink(view);
    for (const item of this.open.values()) {
      this.emit(item);
      if (this.mayRead() && (!item.held || item.held.stale)) this.schedule(item, 0);
    }
  }
  /** Reading before the stream is ready could miss a change made in between, so reads wait for it. A service without a stream can still be read. */
  private mayRead(): boolean { return this.authorized && (this.link.view.state === "online" || this.link.view.state === "stopped"); }

  // ---- What the pages look at ---------------------------------------------------------------------------------------------------

  /** Calls `listener` with the present value before it returns, then with every change. */
  watch(ref: ResourceRef, listener: (snapshot: Snapshot<unknown>) => void): () => void {
    const key = keyOf(ref);
    let item = this.open.get(key);
    if (!item) {
      item = { ref, listeners: new Set(), held: null, reading: false, again: false, error: null, timer: null, lastReadAt: 0 };
      this.open.set(key, item);
      this.load(item);
      this.deps.store.touchResource(ref.name, refKey(ref));
    }
    const found = item;
    found.listeners.add(listener);
    if (this.mayRead() && (!found.held || found.held.stale || this.link.view.state === "stopped")) this.schedule(found, 0);
    listener(this.snapshot(found));
    return () => {
      found.listeners.delete(listener);
      if (found.listeners.size || this.open.get(key) !== found) return;
      if (found.timer) clearTimeout(found.timer);
      this.open.delete(key);
    };
  }
  refresh(ref: ResourceRef): void { const item = this.open.get(keyOf(ref)); if (item && this.mayRead()) this.schedule(item, 0); }

  private load(item: Open): void {
    const row = this.deps.store.resource(item.ref.name, refKey(item.ref));
    item.held = row && { data: row.body, readAt: row.readAt, stale: row.stale };
  }
  private reload(ref: ResourceRef): void { const item = this.open.get(keyOf(ref)); if (item) { this.load(item); this.emit(item); } }

  private snapshot(item: Open): Snapshot<unknown> {
    const { state } = this.link.view, { held, error } = item;
    const freshness = state === "offline" || state === "stopped" && !item.reading && !item.timer && !error ? "saved"
      : error && !item.reading ? "failed"
      : state === "online" && held && !held.stale && !item.reading ? "current" : "checking";
    return { data: held?.data ?? null, readAt: held?.readAt ?? null, freshness, error: freshness === "failed" ? error : null };
  }
  private emit(item: Open): void { const snapshot = this.snapshot(item); for (const listener of item.listeners) listener(snapshot); }

  /** Its local copy is out of date. On screen: read it soon. Not on screen: it is read when it is opened. */
  private touched(ref: ResourceRef): void {
    const item = this.open.get(keyOf(ref));
    if (!item) return;
    if (item.held) item.held.stale = true;
    if (item.reading) item.again = true;
    else if (this.mayRead()) this.schedule(item, this.deps.gatherMs ?? 100);
    this.emit(item);
  }
  private schedule(item: Open, wait: number): void {
    if (item.reading || item.timer) return;
    const spaced = item.lastReadAt + (this.deps.spacingMs ?? 1000) - Date.now();
    item.timer = setTimeout(() => { item.timer = null; void this.read(item); }, wait === 0 ? 0 : Math.max(wait, spaced));
  }

  private async read(item: Open): Promise<void> {
    const { store, api, info } = this.deps, { ref } = item, id = refKey(ref), source = sources[ref.name as ResourceName];
    const live = () => !this.closed && this.open.get(keyOf(ref)) === item;
    item.reading = true; item.again = false; item.lastReadAt = Date.now();
    this.emit(item);
    let failure: Failure | null = null;
    try {
      const body = await source.read(api, info.projectId, id);
      if (this.closed) return;
      // Also kept when the page has moved on: the read is done. An event that came meanwhile leaves it stale.
      const version = source.version?.(body as never) ?? null, stale = item.again || !live();
      const readAt = store.putResource(ref.name, id, { body, version, stale });
      item.held = { data: body, readAt, stale };
    } catch (error) {
      if (this.closed) return;
      failure = failureOf(error);
      if (error instanceof ServiceError) {
        if (error.status === 401) { this.deps.onRefused("identity", { code: error.code, message: "这个令牌不能用了。" }); return; }
        // Gone, or no longer for this identity: the copy goes too.
        if (error.status === 403 || error.status === 404) { store.deleteResource(ref.name, id); item.held = null; }
      }
    }
    item.reading = false; item.error = failure;
    if (!live()) return;
    if (item.again && !failure) this.schedule(item, this.deps.gatherMs ?? 100);
    this.emit(item);
  }
}
const keyOf = (ref: ResourceRef): string => `${ref.name}:${refKey(ref)}`;
