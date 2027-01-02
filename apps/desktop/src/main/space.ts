import type { Terminal, TerminalList, TerminalOpenRequest } from "@evoloop/contracts/terminal";
import { PULL_REQUEST_LIMITS } from "@evoloop/contracts/pull-requests";
import type { TerminalPush, TerminalRunning } from "../shared/terminal";
import type { Duplex } from "node:stream";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { ProjectSessionState, ProjectStreamFrame, StoredProjectEvent } from "@evoloop/contracts/project-events";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { chatDraftKey, type ChatPush, type ChatTarget, type CommandOutcome, type Failure, type LinkView, type OperationStanding, type PendingOperation, type Reply, type RequestValues, type Snapshot, type Space as SpaceInfo, type TaskPictures } from "../shared/bridge";
import type { GoalMap, GoalMapTask } from "../shared/goal-map";
import { refKey, type ResourceName, type ResourceRef, type ResourceTypes } from "../shared/resources";
import { stillWaiting, type TeamView } from "../shared/team";
import { endOf, writtenZone } from "../shared/day";
import { settledTasks, sinceStop, stateOfStop, todayCount } from "../shared/waiting";
import { isLocal } from "../shared/local";
import { failureOf, projectPath, ServiceError, ShapeError, UnreachableError, type Api, type Picture } from "./api";
import { readWebdoc, type WebdocRead } from "./webdoc-source";
import { branchesFit, endingFits, resourceFits, sceneFits, checkLogFits, reviewsFit, reviewStepsFit, reviewStepFits, reviewRoundFits, sessionFits, runningFits, terminalFits, terminalsFit } from "./shapes";
import { scenePath, Scenes } from "./scene";
import { stopCurrent, stopTurn, type Stopped } from "./stop";
import type { OwnSessionReview, OwnSessionReviews, OwnSessionReviewSteps, OwnSessionReviewStepWhole } from "@evoloop/contracts/own-session-review";
import type { OwnSession, OwnSessionBranch, OwnSessionCheckLog, OwnSessionEnding } from "@evoloop/contracts/own-sessions";
import type { SceneChangedFrame } from "@evoloop/contracts/scene";
import type { ScenePush, SceneRead, SceneReads } from "../shared/scene";
import { Again } from "./again";
import { firstUploads, type Attached } from "../shared/attach";
import { withoutTroubles } from "../shared/troubles";
import { inTurn, sessionOfSeat, uploadFirst, uploadToSeat, type Upload } from "./attach";
import { Chats, freshnessOf, targetKey } from "./chats";
import { Link, type Refused } from "./link";
import { Outbox } from "./outbox";
import { documentPictures, taskPictures, type PictureDeps } from "./pictures";
import { findDocuments } from "./docs";
import type { DocFound } from "../shared/docs";
import { SeatChats, seatTargetKey } from "./seat-chat";
import { withdrawFromSeat } from "./seat-send";
import { affectedBy, sources } from "./resources";
import { FILES } from "../shared/preview";
import { duplexOver } from "./tunnel";
import { Terminals } from "./terminals";
import type { Store } from "./store";
import { rereads, teamRule, withSessionState } from "./team";
import { openWorkRule } from "./today";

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
  due: number;
  lastReadAt: number;
  /** Something that is not held back changed while it was being read: it is read again right after. */
  soon?: boolean;
  /** What is held is not the copy on this computer's: nobody was looking when it was read. */
  unsaved?: boolean;
  retry: Again;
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
  /** How many things wait for this person here, as 今天 counts them (shared/waiting.ts). Null: not read whole, or not now. */
  onWaiting(count: number | null): void;
  /** Whether this project is the open one. The others keep only the count and the team up to date. */
  inFront: boolean;
  /** Whether the window can be seen. */
  visible(): boolean;
  /** Whether this computer is on a network at all. */
  network(): boolean;
  /** Several events about one object within this time are read once. */
  gatherMs?: number;
  /** One resource is not read more often than this, however many events come. */
  spacingMs?: number;
  link?: { silenceMs?: number; firstWaitMs?: number };
  frameMs?: number;
  saveMs?: number;
  lookupMs?: number;
  /** The first wait before a reading that failed is tried again. */
  againMs?: number;
  /** How often that is asked for again of which no event says that it changed. */
  untoldMs?: number;
  /** How long after a session was seen to move its Task's pull requests are asked for once more. */
  followMs?: number;
  /** The goal map of a project that is not the open one, looked at by no page, is read no more often than this. */
  tallyMs?: number;
  /** How long until the service is asked again about what is over, or has come, by this computer's clock and not yet by the service's. */
  overAgainMs?: number;
  /** How much of one conversation stays in memory. */
  inMemory?: { most: number; keep: number; quietMs: number; awayMost?: number };
}
/** What the number is made of: a change of one of these is counted again. */
const counts: ReadonlySet<ResourceRef["name"]> = new Set(["decisions", "team", "goalMap", "recovery", "me"]);
/** Kept up to date in every project, open or not. */
const always: ResourceRef[] = [{ name: "decisions" }, { name: "team" }];
/**
 * What can differ without any event saying so: whether one's own sessions may be opened here is the service's set-up, changed while it is down.
 * Read again after every connection, the first one of a run included. What was read stays until an answer is here.
 */
const afresh: ResourceRef[] = [{ name: "ownOptions" }, { name: "ownSessions" }, { name: "zone" }, { name: "health" }, { name: "subscriptions" }, { name: "roleSkills" }, { name: "teamFile" }, { name: "routines" }, { name: "schedules" }];
/** Changes while the service is up, and no event says so: asked for again now and then, and when the window is seen again. */
const untold: ReadonlySet<ResourceRef["name"]> = new Set(["zone", "health", "subscriptions", "roleSkills", "roleStanding", "teamFile", "routines", "schedules", "taskPullRequests", "taskTold", "startable"]);
/** Of these the copy here is not taken for the latest when a page begins to look, whatever it says of itself: the disk fills, a skill is put there or taken away, the team is written anew, what a seat's engine takes is set, and another Session spends the quota, while nobody does. */
const looks: ReadonlySet<ResourceRef["name"]> = new Set(["health", "subscriptions", "roleSkills", "roleStanding", "teamFile", "routines", "schedules", "taskPullRequests", "taskTold", "seat", "startable"]);
/** What is counted by the day of the project's zone: read again when the zone turns out to be another. */
const dated: ResourceRef[] = [{ name: "goalMap" }, { name: "milestones" }, { name: "closings" }, { name: "teamDay" }, { name: "subscriptions" }];
const untoldEveryMs = 300_000;
/** The service answers with what it read of a pull request for so long, and a moment over. */
const serviceHoldsMs = PULL_REQUEST_LIMITS.freshMs + 1_000;
/**
 * Also in every project, as the number is made of it. There is one of it whether a page looks or not, so that opening or leaving a project
 * changes nothing about what is known. Unlooked at, it is read seldom in a project that is not open, and not written to this computer.
 */
const mapRef: ResourceRef = { name: "goalMap" };
/** Nobody looks at a project in the background: a few seconds later is soon enough. */
const backgroundSpacingMs = 5000;

/** Something of it is missing, though it was read: left out then, or kept by a client from before that was read at all. Nothing else would say to read it again. */
const lacks = ({ name }: ResourceRef, body: unknown): boolean => sources[name].partial?.(body as never) === true;

/**
 * One project as one identity: its connection, its local copy, and what the pages are looking at. Every signed-in project has one. In the
 * background it follows the stored events only; text that agents write meanwhile is not looked at, and is read when somebody opens the chat.
 */
export class Space {
  readonly link: Link;
  private readonly open = new Map<string, Open>();
  private closed = false;
  /** Until there is a token the copy is shown and the service is asked nothing. */
  private authorized = false;
  private inFront: boolean;
  private readonly chats: Chats;
  private readonly seats: SeatChats;
  private readonly outbox: Outbox;
  private readonly scenes = new Scenes();
  private readonly terminals = new Terminals({
    socket: (sessionId, id) => this.deps.api.socket(projectPath(this.deps.info.projectId, `/sessions/${sessionId}/terminals/${id}/io`)),
    list: async sessionId => { const reply = await this.listTerminals(sessionId); return reply.ok ? reply.value : null; },
  });
  /** What has been logged once as not put together as agreed. */
  private readonly misshapen = new Set<string>();
  private readonly operationListeners = new Set<(operations: PendingOperation[]) => void>();
  private expiry: ReturnType<typeof setTimeout> | null = null;
  private day: ReturnType<typeof setTimeout> | null = null;
  private resting: ReturnType<typeof setTimeout> | null = null;
  /** Of which member, and for which time the service gave, the list has been asked for again. */
  private readonly retried = new Set<string>();
  private readonly untoldClock: ReturnType<typeof setInterval>;
  /** Readings asked for once more in a moment. */
  private readonly followed = new Set<ReturnType<typeof setTimeout>>();
  private asked: { due: number; at: number; times: number } | null = null;
  private counted: number | null | undefined;
  /** The Tasks counted last (shared/waiting.ts, `settledTasks`). */
  private listed: readonly string[] | undefined;
  /** As the pages' `useTrust`: the last try failed, or there is no connection, and it stays so while it is tried again. So it starts: nothing was read yet. */
  private readonly old = { decisions: true, map: true };
  /** The reasons of the stops the number looks at, by Session, and who the person is. */
  private readonly reasons = new Map<string, () => void>();
  private meWatched = false;
  private telling = false;
  /** Requests that were over by this computer's clock and have been asked about again. */
  private readonly askedOver = new Set<string>();
  /** Turns the event stream says are running now, by Session. The stored state follows a second later. */
  private readonly running = new Map<string, string>();
  private overlaid: { body: unknown; key: string; shown: unknown } | null = null;

  constructor(private readonly deps: SpaceDeps) {
    const { api, store, info } = deps;
    this.inFront = deps.inFront;
    this.link = new Link({
      open: (after, signal) => api.request(projectPath(info.projectId, `/events/stream${after === null ? "" : `?after=${after}`}`), { signal, headers: { Accept: "text/event-stream" } }),
      position: () => store.position(),
      heardAt: () => store.heardAt(),
      wants: kind => this.inFront || !kind.startsWith("chat.") && !kind.startsWith("scene."),
      onFrame: frame => this.frame(frame),
      onView: view => { this.linkChanged(view); },
      onRefused: deps.onRefused,
      longestWaitMs: () => deps.visible() && (isLocal(info.origin) || deps.network()) ? 5000 : 30_000,
      ...deps.link,
    });
    const onUnauthenticated = (code: string) => { if (!this.closed) deps.onRefused("identity", { code, message: "这个令牌不能用了。" }); };
    this.outbox = new Outbox({ api, store, projectId: info.projectId, actorId: info.actorId, mayRead: () => this.mayRead(), onUnauthenticated,
      onChanged: target => { if (target) { this.chats?.changed(target); this.seats?.changed(target); } else this.operationsChanged(); },
      onArrived: target => { this.chats.touchTarget(target); this.seats.arrived(target); }, showInput: (target, message) => this.chats.showInput(target, message), isOpen: target => this.chats.isOpen(target) || this.seats.isOpen(target),
      ...deps.lookupMs === undefined ? {} : { lookupMs: deps.lookupMs } });
    this.chats = new Chats({ api, store, projectId: info.projectId, link: () => this.link.view, mayRead: () => this.mayRead(), onUnauthenticated,
      sessionState: id => this.sessionState(id), outgoing: target => this.outbox.chat(target), onRead: (target, log) => this.outbox.onRead(target, log), visible: deps.visible, ...deps.inMemory ? { inMemory: deps.inMemory } : {},
      ...Object.fromEntries((["gatherMs", "spacingMs", "frameMs", "saveMs", "againMs"] as const).flatMap(name => deps[name] === undefined ? [] : [[name, deps[name]]])) });
    this.seats = new SeatChats({ api, projectId: info.projectId, me: info.actorId, chats: this.chats, watchSeat: (id, listener) => this.watch({ name: "seat", id }, listener as (snapshot: Snapshot<unknown>) => void),
      seatRead: (target, listed) => this.outbox.seatRead(target, listed), opened: sessionKey => this.outbox.opened(sessionKey), refresh: id => this.refresh({ name: "seat", id }), outgoing: target => this.outbox.chat(target), shown: (target, ids) => this.outbox.shown(target, ids) });
    for (const ref of always) this.watch(ref, () => { if (ref.name === "decisions") this.count(); else this.chats.changed(); });
    this.item(mapRef);
    this.untoldClock = setInterval(() => this.readUntold(), deps.untoldMs ?? untoldEveryMs);
  }
  /** The person opened this project, or went to another. The connection stays. */
  setInFront(inFront: boolean): void {
    if (this.inFront === inFront) return;
    this.inFront = inFront;
    this.running.clear(); this.redraw({ name: "team" });
    if (inFront) this.chats.interrupted();
  }
  /** The window can be seen again. */
  now(): void { this.chats.now(); this.readUntold(); }
  private readUntold(): void { for (const { ref } of this.open.values()) if (untold.has(ref.name)) this.refresh(ref); }
  start(token: string): void { if (this.authorized) return; this.deps.api.authorize(token); this.authorized = true; this.link.start(); }
  /** The keychain has not answered yet: said only while there is no token. */
  waitsForKeychain(): void { if (!this.authorized) this.link.waitsForKeychain(); }
  /** No token could be had. */
  halt(error: Failure): void { this.link.halt(error); }
  /** `deleting`: nothing more is written to the copy. */
  close(deleting = false): void {
    this.terminals.stop();
    if (deleting) this.chats.abandon(); else this.chats.close();
    this.outbox.close();
    this.seats.close();
    this.closed = true;
    this.link.stop();
    if (this.expiry) clearTimeout(this.expiry);
    if (this.day) clearTimeout(this.day);
    if (this.resting) clearTimeout(this.resting);
    clearInterval(this.untoldClock);
    for (const after of this.followed) clearTimeout(after);
    for (const item of this.open.values()) if (item.timer) clearTimeout(item.timer);
    this.open.clear();
  }

  // ---- The event stream -------------------------------------------------------------------------------------------------------

  private frame(frame: ProjectStreamFrame | SceneChangedFrame): void {
    const { store } = this.deps;
    switch (frame.kind) {
      case "scene.changed":
        this.scenes.changed(frame);
        // What a session of one's own has uncommitted is said in the list of them too.
        this.touched({ name: "ownSessions" });
        return;
      case "object.changed": case "decision.changed": case "session.state": {
        // What the event changes here and the position go into one transaction: after a crash the event comes again, or was handled.
        // A copy that cannot be written does not stop the event: it is worked out once more, for what is on screen.
        const touched = store.keep<ResourceRef[] | null>(() => { const refs = this.apply(frame); store.setPosition(frame.seq, frame.at); return refs; }, null) 
          ?? [...affectedBy(frame).map(item => item.ref),
            ...frame.kind === "session.state" || rereads(this.held<TeamView>("team") ?? undefined, frame, !!this.open.get("team:")?.reading) ? [{ name: "team" } as const] : []];
        for (const ref of touched) this.touched(ref);
        if (frame.kind === "object.changed" && frame.sessionId && ["message", "direct_input", "run"].includes(frame.objectType)) this.chats.touched(frame.sessionId);
        return;
      }
      case "chat.delta": case "chat.item": case "chat.turn": case "chat.reset":
        if (!this.inFront) return;
        // What was told of this Session is void (the engine was lost or changed, or the service is stopping): the end of the Turn may never be told,
        // so it is no longer taken to be running on the word of the frames. Where it does go on, the stored state says so.
        if (frame.kind === "chat.reset" && this.running.delete(frame.sessionId)) { const team = this.open.get("team:"); if (team) this.emit(team); }
        if (frame.kind === "chat.turn" && (frame.turn.state === "running" ? this.running.get(frame.sessionId) !== frame.turn.id : this.running.get(frame.sessionId) === frame.turn.id)) {
          if (frame.turn.state === "running") this.running.set(frame.sessionId, frame.turn.id); else this.running.delete(frame.sessionId);
          const team = this.open.get("team:"); if (team) this.emit(team);
        }
        this.chats.frame(frame);
        return;
      case "ready":
        if (!frame.chat) store.deleteNativeChats();
        store.setPosition(frame.head, frame.at);
        // Text is not sent again after a break, nor is the end of a Turn.
        this.running.clear();
        this.chats.interrupted();
        this.outbox.resumed();
        this.scenes.missed();
        // Troubles live in the memory of the service: one that was cut off had no time to say they are gone. Those held here are from before the
        // break, so they are let go at once; the reading brings back what still holds.
        const team = this.held<TeamView>("team"), own = this.held<OwnSession[]>("ownSessions"), troubled = !!team?.members.some(member => member.troubles);
        if (troubled) this.patch({ name: "team" }, { ...team, members: withoutTroubles(team!.members) });
        if (own?.some(session => session.troubles)) this.patch({ name: "ownSessions" }, withoutTroubles(own));
        for (const ref of [...afresh, ...[...this.open.values()].flatMap(({ ref }) => ref.name === "roleStanding" || ref.name === "taskPullRequests" || ref.name === "taskTold" || ref.name === "seat" || ref.name === "startable" ? [ref] : []), ...troubled ? [{ name: "team" } as const] : []]) {
          store.keep(() => store.markStale(ref.name, refKey(ref), null), false); this.touched(ref, 0);
        }
        this.heardWrites(frame.writable);
        return;
      case "beat":
        store.setPosition(frame.head, frame.at);
        this.heardWrites(frame.writable);
        return;
      case "reset":
        store.keep(() => { store.markAllStale(); store.setPosition(frame.head, frame.at); }, undefined);
        for (const item of this.open.values()) this.touched(item.ref);
        this.scenes.missed();
        return;
      case "closed":
        if (frame.code === "PERMISSIONS_CHANGED") this.deps.onPermissionsChanged();
        return;
      default: // kinds this client does not know
    }
  }
  /** Writes what one event changes and returns what it made stale. */
  private apply(event: StoredProjectEvent): ResourceRef[] {
    const { store } = this.deps, touched: ResourceRef[] = [];
    for (const { ref, version } of affectedBy(event)) {
      if (store.markStale(ref.name, refKey(ref), version) || this.open.has(keyOf(ref))) touched.push(ref);
    }
    const item = this.open.get("team:"), team = item?.held?.data as TeamView | undefined, again = rereads(team, event, !!item?.reading);
    if (event.kind === "session.state") {
      const next = team && withSessionState(team, event.sessionId, event.state);
      // With troubles it is read again as well: a reading under way when the Turn ended may have brought them from before.
      const behind = item?.reading || team?.members.some(member => member.sessionId === event.sessionId && member.troubles);
      // Kept as out of date until it is read: a client closed before that reads it when it is back.
      if (next) { this.patch({ name: "team" }, next); if (behind || again) { store.markStale("team", "", null); touched.push({ name: "team" }); } }
      else if (item?.held) { store.markStale("team", "", null); touched.push({ name: "team" }); }
    } else if (again) { store.markStale("team", "", null); touched.push({ name: "team" }); }
    return touched;
  }

  /**
   * Whether the service could write when it was last heard. False in the beginning: what is kept from the run before may have been read while it
   * could not. A service from before it said so is taken to be able to.
   */
  private writes = false;
  /** An older service, while it cannot write, leaves a question out of what waits for the person. No event says when it is there again. */
  private heardWrites(writable: boolean | undefined): void {
    const before = this.writes; this.writes = writable !== false;
    if (before || !this.writes) return;
    this.deps.store.keep(() => this.deps.store.markStale("decisions", "", null), false);
    this.touched({ name: "decisions" }, 0);
  }
  private wasOffline = false;
  private linkChanged(view: LinkView): void {
    if (this.closed) return;
    if (view.state !== "online") this.running.clear();
    // Once, as it goes: what is typed must not wait in a connection for a network that is not there.
    if (view.state === "offline" && !this.wasOffline) this.terminals.drop();
    this.wasOffline = view.state === "offline";
    this.deps.onLink(view);
    this.chats.linkChanged();
    for (const item of this.open.values()) {
      this.emit(item);
      item.retry.reset();
      if (this.mayRead() && (!item.held || item.held.stale || lacks(item.ref, item.held.data))) this.schedule(item, 0);
    }
  }
  /** Reading before the stream is ready could miss a change made in between, so reads wait for it. A service without a stream can still be read. */
  private mayRead(): boolean { return this.authorized && (this.link.view.state === "online" || this.link.view.state === "stopped"); }

  // ---- What the pages look at ---------------------------------------------------------------------------------------------------

  /** Calls `listener` with the present value before it returns, then with every change. */
  watch(ref: ResourceRef, listener: (snapshot: Snapshot<unknown>) => void): () => void {
    const key = keyOf(ref), found = this.item(ref);
    // Looked at now: what is held goes to this computer as well.
    if (found.unsaved && found.held) {
      this.deps.store.putResource(ref.name, refKey(ref), { body: found.held.data, version: null, stale: found.held.stale, readAt: found.held.readAt });
      found.unsaved = false;
    }
    found.listeners.add(listener);
    const begins = looks.has(ref.name) && found.listeners.size === 1;
    if (this.mayRead() && (!found.held || found.held.stale || begins || this.link.view.state === "stopped")) this.schedule(found, 0);
    listener(this.snapshot(found));
    return () => {
      found.listeners.delete(listener);
      if (found.listeners.size || this.open.get(key) !== found || ref.name === mapRef.name) return;
      if (found.timer) clearTimeout(found.timer);
      this.open.delete(key);
    };
  }
  private item(ref: ResourceRef): Open {
    const key = keyOf(ref);
    let item = this.open.get(key);
    if (!item) {
      item = { ref, listeners: new Set(), held: null, reading: false, again: false, error: null, timer: null, due: 0, lastReadAt: 0, retry: new Again(this.deps.againMs) };
      this.open.set(key, item);
      this.load(item);
      this.deps.store.touchResource(ref.name, refKey(ref));
    }
    return item;
  }
  refresh(ref: ResourceRef): void { const item = this.open.get(keyOf(ref)); if (item && this.mayRead()) this.schedule(item, 0); }

  private load(item: Open): void {
    const row = this.deps.store.resource(item.ref.name, refKey(item.ref));
    // Who is listed in the team, and where the open work stands, is decided here: a list saved by another rule than this version's is read again. So is what was read with something missing.
    const old = item.ref.name === "team" && row?.version !== teamRule || item.ref.name === "openWork" && row?.version !== openWorkRule;
    item.held = row && resourceFits(item.ref.name, row.body) ? { data: row.body, readAt: row.readAt, stale: row.stale || old || lacks(item.ref, row.body) } : null;
  }
  private redraw(ref: ResourceRef): void { const item = this.open.get(keyOf(ref)); if (item) this.emit(item); }
  /** Changed by what is known here, without reading it again. */
  private patch(ref: ResourceRef, data: unknown): void {
    this.deps.store.patchResource(ref.name, refKey(ref), data);
    const item = this.open.get(keyOf(ref));
    if (item?.held) { item.held = { ...item.held, data }; this.emit(item); }
  }

  private snapshot(item: Open): Snapshot<unknown> {
    const { held, error } = item;
    const freshness = freshnessOf(this.link.view, { has: held !== null, stale: held?.stale === true, reading: item.reading, waiting: item.timer !== null, error });
    return { data: item.ref.name === "team" ? this.team() : held?.data ?? null, readAt: held?.readAt ?? null, freshness, error: freshness === "failed" ? error : null };
  }
  /** Each is told how it is then: one that changes it in answer must not leave those after it with what it was before. */
  private emit(item: Open): void { for (const listener of item.listeners) listener(this.snapshot(item)); if (counts.has(item.ref.name)) this.tell(); if (item.ref.name === "ownSessions") this.chats.changed(); }

  /** Its local copy is out of date. On screen: read it soon. Not on screen: it is read when it is opened. */
  private touched(ref: ResourceRef, wait = this.deps.gatherMs ?? 100): void {
    const item = this.open.get(keyOf(ref));
    if (!item) return;
    if (item.held) item.held.stale = true;
    if (item.reading) { item.again = true; if (!wait) item.soon = true; }
    else if (this.mayRead()) this.schedule(item, wait);
    this.emit(item);
  }
  /** `retry`: the next try after one that failed, which keeps its own time. */
  private schedule(item: Open, wait: number, retry = false): void {
    if (item.reading) return;
    // After one that failed it may take a minute until the next try. Something new makes that a few seconds, not less.
    const unlooked = !item.listeners.size && !this.inFront;
    const spacing = unlooked ? this.deps.tallyMs ?? 60_000 : this.deps.spacingMs ?? (this.inFront ? 1000 : backgroundSpacingMs), now = Date.now(), due = wait === 0 || retry ? now + wait : Math.max(now + wait, item.lastReadAt + (item.error ? Math.max(spacing, item.retry.soon) : spacing));
    if (item.timer) { if (item.due <= due) return; clearTimeout(item.timer); }
    item.due = due;
    // Without a connection it waits for the next one: `linkChanged` reads what is out of date.
    item.timer = setTimeout(() => { item.timer = null; if (this.mayRead()) void this.read(item); }, due - now);
  }

  private async read(item: Open): Promise<void> {
    const { store, api, info } = this.deps, { ref } = item, id = refKey(ref), source = sources[ref.name as ResourceName];
    const live = () => !this.closed && this.open.get(keyOf(ref)) === item;
    item.reading = true; item.again = false; item.soon = false; item.lastReadAt = Date.now();
    this.emit(item);
    let failure: Failure | null = null, final = false;
    try {
      const body = await source.read(api, info.projectId, id, item.held?.data);
      if (this.closed) return;
      if (!resourceFits(ref.name, body)) throw this.unfit(ref.name);
      // Also kept when the page has moved on: the read is done. An event that came meanwhile leaves it stale.
      const version = source.version?.(body as never) ?? null, stale = item.again || !live();
      if (ref.name === "zone" && item.held && (item.held.data as ResourceTypes["zone"]).timeZone !== (body as ResourceTypes["zone"]).timeZone) {
        for (const other of dated) { store.keep(() => store.markStale(other.name, refKey(other), null), false); this.touched(other, 0); }
      }
      if (ref.name === "ownSessions" && item.held) this.follow(item.held.data as OwnSession[], body as OwnSession[]);
      item.unsaved = ref.name === mapRef.name && !item.listeners.size;
      const readAt = item.unsaved ? new Date().toISOString() : store.putResource(ref.name, id, { body, version, stale });
      item.held = { data: body, readAt, stale };
    } catch (error) {
      if (this.closed) return;
      failure = failureOf(error);
      if (item.held) item.held.stale = true;
      if (error instanceof ServiceError) {
        final = [401, 403, 404].includes(error.status);
        if (error.status === 401) { this.deps.onRefused("identity", { code: error.code, message: "这个令牌不能用了。" }); return; }
        // Gone, or no longer for this identity: the copy goes too.
        if (error.status === 403 || error.status === 404) { store.deleteResource(ref.name, id); item.held = null; }
      }
    }
    item.reading = false; item.error = failure;
    if (!live()) return;
    const partial = !failure && lacks(ref, item.held!.data);
    if (partial || failure && !final) this.schedule(item, item.retry.next(), true);
    else if (!failure) item.retry.reset();
    // Something came while it was read: sooner than the next try, which may be a minute away.
    if (!failure && item.again) this.schedule(item, item.soon ? 0 : this.deps.gatherMs ?? 100);
    this.emit(item);
  }

  /**
   * The list of one's own sessions, which the session page speaks from, hears of a merge by itself; the Task's page reads it apart, and no event
   * tells it. So when a session is seen to have moved, the reading of its Task is asked for again: at once, and once more after the service has
   * let go of what it last answered, which it gives again for a while.
   */
  private follow(was: OwnSession[], now: OwnSession[]): void {
    // By session: several may be on one Task, each at a step of its own.
    const before = new Map(was.map(session => [session.id, session.work?.step]));
    for (const { id, work } of now) {
      if (!work?.taskId || !before.has(id) || before.get(id) === work.step) continue;
      const ref = { name: "taskPullRequests", id: work.taskId } as const;
      this.touched(ref, 0);
      const after = setTimeout(() => { this.followed.delete(after); this.refresh(ref); }, this.deps.followMs ?? serviceHoldsMs);
      this.followed.add(after);
    }
  }

  /** By name only: what came is not written anywhere. */
  private unfit(name: string): ShapeError {
    if (!this.misshapen.has(name)) console.warn(`服务回的内容和合同对不上：${name}`);
    this.misshapen.add(name);
    return new ShapeError();
  }

  // ---- What waits, and who works -------------------------------------------------------------------------------------------------

  private held<T>(name: "decisions" | "team" | "goalMap" | "ownSessions"): T | null { return (this.open.get(`${name}:`)?.held?.data ?? null) as T | null; }
  /** The team, with those working whose Turn just began. The same object while nothing changed. */
  private team(): TeamView | null {
    const body = this.held<TeamView>("team"), key = [...this.running.keys()].join();
    if (!body || !key) return body;
    if (this.overlaid?.body !== body || this.overlaid.key !== key) {
      const members = body.members.map(member => member.sessionId && this.running.has(member.sessionId) && (member.state === "idle" || member.state === "starting") ? { ...member, state: "working" as const } : member);
      this.overlaid = { body, key, shown: { ...body, members } };
    }
    return this.overlaid.shown as TeamView;
  }
  private sessionState(sessionId: string): ProjectSessionState | null {
    const member = this.team()?.members.find(item => item.sessionId === sessionId);
    if (member) return member.state;
    // A session of one's own is nobody of the team: its state is in the list of them, which the sidebar keeps read.
    const own = (this.open.get("ownSessions:")?.held?.data as OwnSession[] | undefined)?.find(item => item.sessionId === sessionId);
    if (!own) return null;
    return this.running.has(sessionId) && (own.activity === "idle" || own.activity === "starting") ? "working" : own.activity;
  }
  /** A request with a time limit is over at that time, whatever the connection does. */
  private count(): void {
    const decisions = this.held<DecisionsForMe>("decisions");
    if (this.expiry) clearTimeout(this.expiry);
    this.expiry = null;
    if (decisions) {
      const now = new Date(), left = stillWaiting(decisions, now);
      if (left.items.length < decisions.items.length) {
        const stay = new Set(left.items.map(item => item.id)), over = decisions.items.filter(item => !stay.has(item.id)).map(item => item.id);
        // Until the service says so itself it may still have it as waiting, above all when its clock is behind this one: the map and the decisions are
        // out of date until they are read again, no Task of it comes up as waiting, and no number is given. One that comes back after it was asked
        // about is asked about again in a while, not without end.
        const wait = over.every(id => this.askedOver.has(id)) ? this.deps.overAgainMs ?? 15_000 : undefined;
        for (const id of over) this.askedOver.add(id);
        this.deps.store.markStale("goalMap", "", null);
        this.touched(mapRef, wait);
        // Taken off and marked as being read again in one step: no page is told in between that this is the newest.
        const shown = { ...left, unconfirmed: true }, item = this.open.get("decisions:");
        this.deps.store.patchResource("decisions", "", shown);
        // The copy too: closed now and opened again, it is asked for before anything is made of it.
        this.deps.store.markStale("decisions", "", null);
        if (item?.held) item.held = { ...item.held, data: shown };
        this.touched({ name: "decisions" }, wait); return;
      }
      const next = Math.min(...left.items.flatMap(item => item.kind === "decision_request" && item.expiresAt ? [Date.parse(item.expiresAt)] : []));
      if (Number.isFinite(next)) this.expiry = setTimeout(() => this.count(), Math.min(Math.max(next - now.getTime(), 0) + 50, 2 ** 31 - 1));
    }
    this.tell();
  }
  /**
   * The day agreed for real use comes with nothing said of it, and so does the next day, by which the map counts how late a thing is: the map is
   * asked for again. Looked at whenever what is counted changes, the map among it, and at the time itself.
   */
  private comes(): void {
    if (this.day) clearTimeout(this.day);
    this.day = null;
    const map = this.held<GoalMap>("goalMap"), zone = map && Date.parse(map.today) ? writtenZone(map.timeZone) : null;
    // Those the map could not have counted yet: its own time was before their day. And the end of the day it was counted for.
    const due = Math.min(...(map?.tasks ?? []).flatMap(task => task.useDueAt && !task.forYou && Date.parse(task.useDueAt) > Date.parse(map!.asOf) ? [Date.parse(task.useDueAt)] : []),
      ...zone ? [endOf(map!.today, zone).getTime()] : []);
    if (!Number.isFinite(due)) return;
    // At the day; and where the service's clock is behind this one and its map still from before it, again after longer each time, up to a
    // quarter of an hour or so.
    const before = this.asked?.due === due ? this.asked : null;
    const at = before ? before.at + (this.deps.overAgainMs ?? 15_000) * 2 ** Math.min(before.times - 1, 6) : due + 50, wait = at - Date.now();
    if (wait > 0) { this.day = setTimeout(() => this.comes(), Math.min(wait, 2 ** 31 - 1)); return; }
    this.asked = { due, at: Date.now(), times: (before?.times ?? 0) + 1 };
    this.touched(mapRef);
  }
  /**
   * The time a model is tried again goes by with nothing said of it where something else holds it back, as a pause for quota does: the list is
   * asked for a while after, once for each time the service gave.
   */
  private retries(): void {
    if (this.resting) clearTimeout(this.resting);
    this.resting = null;
    const now = Date.now(), waits = (this.held<TeamView>("team")?.members ?? []).flatMap(({ id, retryAt }) => {
      const key = `${id} ${retryAt}`, at = Date.parse(retryAt ?? "") + (this.deps.overAgainMs ?? 15_000);
      return Number.isFinite(at) && !this.retried.has(key) ? [{ key, at }] : [];
    });
    const gone = waits.filter(one => one.at <= now);
    for (const { key } of gone) this.retried.add(key);
    // Those still to come are looked at again once this reading has changed what is held.
    if (gone.length) this.touched({ name: "team" });
    else if (waits.length) this.resting = setTimeout(() => this.retries(), Math.min(Math.min(...waits.map(one => one.at)) - now, 2 ** 31 - 1));
  }
  /** Counted once for all that changed together, after it has. */
  private tell(): void {
    if (this.telling) return;
    this.telling = true;
    queueMicrotask(() => { this.telling = false; if (!this.closed) this.number(); });
  }
  private reading<T>(ref: ResourceRef): Snapshot<T> | null { const item = this.open.get(keyOf(ref)); return item ? this.snapshot(item) as Snapshot<T> : null; }
  /** What waits for the person here: the decisions and questions, the Tasks, and the stops to end — the same as the number beside 今天. */
  private number(): void {
    this.comes(); this.retries();
    const decisions = this.reading<DecisionsForMe>({ name: "decisions" });
    if (!decisions) return;
    const map = this.reading<GoalMap>(mapRef);
    if (!map) return;
    for (const [name, read] of [["decisions", decisions], ["map", map]] as const) if (read.freshness !== "checking") this.old[name] = read.freshness !== "current";
    const asked = settledTasks<GoalMapTask>(this.listed, decisions, map);
    if (asked) this.listed = asked.map(task => task.id);
    // The reason of a stop, and who the person is, are read only while somebody is stopped whom the person could set going.
    const stopped = (this.team()?.members ?? []).filter(member => member.state === "blocked" && member.sessionId && member.chat);
    for (const [id, leave] of this.reasons) if (!stopped.some(member => member.sessionId === id)) { this.reasons.delete(id); leave(); }
    for (const member of stopped) if (!this.reasons.has(member.sessionId!)) this.reasons.set(member.sessionId!, this.watch({ name: "recovery", id: member.sessionId! }, () => undefined));
    if (stopped.length && !this.meWatched) { this.meWatched = true; this.watch({ name: "me" }, () => undefined); }
    const mayRelease = this.reading<{ mayRelease: boolean }>({ name: "me" })?.data?.mayRelease;
    const ready = stopped.filter(member => {
      const known = sinceStop(this.reading<ResourceTypes["recovery"]>({ name: "recovery", id: member.sessionId! }) ?? undefined);
      return (!known?.gate || known.gate.phase === "blocked") && stateOfStop(known, mayRelease) === "ready";
    }).length;
    const count = todayCount(decisions.data, asked, map, this.old, ready);
    if (count !== this.counted) { this.counted = count; this.deps.onWaiting(count); }
  }

  // ---- Conversations and operations -----------------------------------------------------------------------------------------------

  watchChat(target: ChatTarget, listener: (push: ChatPush) => void): () => void {
    if ("sessionKey" in target) return this.chats.watch(target.sessionKey as `owned:${string}`, listener);
    return this.seats.watch(target.seatId, listener);
  }
  older(target: ChatTarget): void { if ("sessionKey" in target) this.chats.older(target.sessionKey); else this.seats.older(target.seatId); }
  /** The page is not at the end of this chat, or is back at it. */
  away(target: ChatTarget, away: boolean): void { if ("sessionKey" in target) this.chats.away(target.sessionKey, "page", away); else this.seats.away(target.seatId, away); }
  async media(sessionKey: string, mediaId: string, variant: "thumb" | "original"): Promise<Reply<Picture>> {
    if (sessionKey !== firstUploads && !sessionKey.startsWith("owned:")) return { ok: false, error: { code: "MEDIA_UNAVAILABLE", message: "这段对话的图片不在服务里。" } };
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，图片没有存在这台电脑上。" } };
    const where = sessionKey === firstUploads ? "/own-sessions/attachments" : `/sessions/${encodeURIComponent(sessionKey.slice("owned:".length))}/media`;
    const path = `${where}/${encodeURIComponent(mediaId)}?variant=${variant}`;
    try { return { ok: true, value: await this.deps.api.picture(projectPath(this.deps.info.projectId, path)) }; }
    catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  async entry(sessionKey: string, turnId: string, itemId: string): Promise<Reply<WorkspaceEntry>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，全文没有存在这台电脑上。" } };
    try {
      const entry = await this.deps.api.read<WorkspaceEntry>(projectPath(this.deps.info.projectId, `/session-work/${encodeURIComponent(sessionKey)}/timeline/items/${encodeURIComponent(itemId)}?${new URLSearchParams({ turnId })}`));
      if (entry.kind === "message") this.chats.whole(sessionKey, entry);
      return { ok: true, value: entry };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  watchScene(sessionId: string, listener: (push: ScenePush) => void): () => void { return this.scenes.watch(sessionId, listener); }

  // ---- Terminals of one's own sessions -------------------------------------------------------------------------------------------

  watchTerminal(sessionId: string, id: string, listener: (push: TerminalPush) => void): () => void { return this.terminals.watch(sessionId, id, listener); }
  typeInTerminal(sessionId: string, id: string, data: string): Promise<boolean> { return this.terminals.input(sessionId, id, data); }
  dropTerminals(): void { this.terminals.drop(); }
  resizeTerminal(sessionId: string, id: string, cols: number, rows: number): void { this.terminals.resize(sessionId, id, { cols, rows }); }
  listTerminals(sessionId: string): Promise<Reply<TerminalList>> { return this.ask("terminals", `/sessions/${sessionId}/terminals`, terminalsFit); }
  async openTerminal(sessionId: string, request: TerminalOpenRequest): Promise<Reply<Terminal>> {
    const reply = await this.act<Terminal>(`/sessions/${sessionId}/terminals`, request);
    return !reply.ok || terminalFits(reply.value) ? reply : { ok: false, error: this.unfit("terminal").failure };
  }
  runningInTerminal(sessionId: string, id: string): Promise<Reply<TerminalRunning>> { return this.ask("terminalRunning", `/sessions/${sessionId}/terminals/${id}/running`, runningFits); }
  async closeTerminal(sessionId: string, id: string): Promise<Reply<null>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有关。" } };
    try { await this.deps.api.remove(projectPath(this.deps.info.projectId, `/sessions/${sessionId}/terminals/${id}`)); return { ok: true, value: null }; }
    catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** One press of "停下" (main/stop.ts). */
  async stop(sessionId: string, what: { runId?: string | undefined; seen?: string | undefined; current?: { since: string } | undefined }): Promise<Reply<Stopped>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有停。" } };
    try {
      const { api, info: { projectId } } = this.deps;
      return { ok: true, value: await (what.current ? stopCurrent(api, projectId, sessionId, what.current.since) : stopTurn(api, projectId, sessionId, what.runId, what.seen)) };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  async readScene<N extends keyof SceneReads>(sessionId: string, read: SceneRead & { name: N }): Promise<Reply<SceneReads[N]>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，这些没有存在这台电脑上。" } };
    try {
      const value = await this.deps.api.read<SceneReads[N]>(projectPath(this.deps.info.projectId, scenePath(sessionId, read)));
      if (!sceneFits(read.name, value)) throw this.unfit(`scene.${read.name}`);
      return { ok: true, value };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** One press on a session of one's own. The page gives the operation ID, so pressing again after no answer does it once. */
  async act<T>(path: string, body: unknown): Promise<Reply<T>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有做。" } };
    try {
      // Undoing writes files, and a pull request is asked of the agent: longer than a reading may take.
      const value = await this.deps.api.write<T>(projectPath(this.deps.info.projectId, path), body, 60_000);
      this.touched({ name: "ownSessions" }, 0);
      return { ok: true, value };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** Making, retrying or taking up again a session of one's own: the answer is that session. */
  async actOnSession(path: string, body: unknown): Promise<Reply<OwnSession>> {
    const reply = await this.act<OwnSession>(path, body);
    return !reply.ok || sessionFits(reply.value) ? reply : { ok: false, error: this.unfit("ownSession").failure };
  }
  checkLog(id: string, url: string): Promise<Reply<OwnSessionCheckLog>> { return this.ask("ownCheckLog", `/own-sessions/${id}/checks/log?${new URLSearchParams({ url })}`, checkLogFits, 30_000); }
  /** What another AI made of its changes; every press on that is answered by how it stands then. */
  reviews(id: string): Promise<Reply<OwnSessionReviews>> { return this.ask("ownReviews", `/own-sessions/${id}/review`, reviewsFit); }
  reviewSteps(id: string, reviewId: string, after: string | undefined): Promise<Reply<OwnSessionReviewSteps>> {
    return this.ask("ownReviewSteps", `/own-sessions/${id}/review/${reviewId}/steps${after === undefined ? "" : `?${new URLSearchParams({ after })}`}`, reviewStepsFit);
  }
  reviewStep(id: string, reviewId: string, n: number): Promise<Reply<OwnSessionReviewStepWhole>> { return this.ask("ownReviewStep", `/own-sessions/${id}/review/${reviewId}/steps/${n}`, reviewStepFits); }
  reviewRound(id: string, reviewId: string): Promise<Reply<OwnSessionReview>> { return this.ask("ownReviewRound", `/own-sessions/${id}/review/${reviewId}`, reviewRoundFits); }
  async actOnReview(path: string, body: unknown): Promise<Reply<OwnSessionReviews>> {
    const reply = await this.act<OwnSessionReviews>(path, body);
    return !reply.ok || reviewsFit(reply.value) ? reply : { ok: false, error: this.unfit("ownReviews").failure };
  }
  /** Asked of the service each time: which of them are in use changes without a word. */
  branches(repository: string, query: string): Promise<Reply<OwnSessionBranch[]>> {
    return this.ask("ownBranches", `/own-sessions/branches?${new URLSearchParams({ repository, q: query })}`, branchesFit);
  }
  /** Whether one was made after all, when the answer to making it never came. Null: the service has none under this ID. */
  async findOwn(id: string): Promise<Reply<OwnSession | null>> {
    const reply = await this.ask<OwnSession>("ownSession", `/own-sessions/${id}`, sessionFits);
    return !reply.ok && reply.error.code === "NOT_FOUND" ? { ok: true, value: null } : reply;
  }
  /** What there is to deal with before one is ended, as it is at this moment. */
  ending(id: string): Promise<Reply<OwnSessionEnding>> { return this.ask("ownEnding", `/own-sessions/${id}/ending`, endingFits); }
  private async ask<T>(name: string, path: string, fits: (body: unknown) => boolean, timeoutMs?: number): Promise<Reply<T>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务。" } };
    try {
      const value = await this.deps.api.read<T>(projectPath(this.deps.info.projectId, path), timeoutMs);
      if (!fits(value)) throw this.unfit(name);
      return { ok: true, value };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** A connection to a port a session's own development server listens on, on the service's machine; FILES: to what hands out its working directory's files. */
  openTunnel(sessionId: string, port: number): Promise<Duplex> {
    if (!this.mayRead()) return Promise.reject(new Error("offline"));
    // A seat may have taken another main Session: the team says which, and the page looks at that one.
    const way = port === FILES ? "page" : `ports/${port}`;
    return duplexOver(this.deps.api.socket(projectPath(this.deps.info.projectId, `/sessions/${sessionId}/scene/${way}/tunnel`)), () => this.refresh({ name: "team" }));
  }
  async documentWords(documentId: string, revisionId: string): Promise<Reply<{ words: string; html: boolean; whole: boolean }>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，这份文档没有存在这台电脑上。" } };
    const path = `/documents/${documentId}/revisions/${revisionId}/body?limit=8192`;
    try {
      // The service hands a body out in pieces of up to 8 KiB: read on, up to what a person will read in a side column.
      let words = "", cursor: string | null = null, html = false;
      for (let page = 0; page < 24; page++) {
        const part: { body: string; format: string; nextCursor: string | null } =
          await this.deps.api.read(projectPath(this.deps.info.projectId, cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path));
        words += part.body; cursor = part.nextCursor; html = part.format === "html";
        if (cursor === null || html) break;
      }
      return { ok: true, value: { words: html ? "" : words, html, whole: !html && cursor === null } };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** The whole of a skill, without what stands above it for the engine: its name and what it is for are said elsewhere. */
  async skillWords({ roleId, name, commit, hash }: { roleId: string; name: string; commit: string; hash: string }): Promise<Reply<{ words: string }>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，这份 Skill 没有存在这台电脑上。" } };
    // The service would hand out any that a version of it had, for handoffs from before. A page asks only for what the role has by the list it shows.
    const list = this.open.get(keyOf({ name: "roleSkills" }))?.held?.data as ResourceTypes["roleSkills"] | undefined;
    if (list?.commit !== commit || !list.items.find(item => item.roleId === roleId)?.skills.some(skill => skill.name === name && skill.contentHash === hash))
      return { ok: false, error: { code: "SKILL_NOT_GIVEN", message: "这个职责现在没有带着这一版 Skill。" } };
    try {
      const { body } = await this.deps.api.read<{ body: string }>(projectPath(this.deps.info.projectId, `/roles/${roleId}/skills/${name}?commit=${commit}&hash=${hash}`));
      return { ok: true, value: { words: body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim() } };
    } catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** 文档's search and 看全部: asked of the service each time (main/docs.ts). */
  findDocuments(asked: { search?: string; kind?: "report"; cursor?: string }): Promise<Reply<DocFound>> {
    if (!this.mayRead()) return Promise.resolve({ ok: false, error: { code: "OFFLINE", message: "现在连不上服务。" } });
    return findDocuments(this.deps.api, this.deps.info.projectId, asked).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error: failureOf(error) }));
  }
  /** A web-format Document, read for a view of its own (main/webdoc.ts). */
  webdoc(documentId: string, revisionId: string): Promise<WebdocRead> {
    const online = () => !this.closed && this.mayRead();
    return readWebdoc(async <T>(path: string) => {
      // A project that was left is read no further.
      if (!online()) throw new UnreachableError("offline");
      // Up to 16 MiB in one answer, 22 as it travels: two minutes, not the quarter of one other reads have.
      return this.deps.api.read<T>(path, 120_000);
    }, this.deps.info.projectId, documentId, revisionId, online).catch(error => {
      if (error instanceof ServiceError && error.status === 401 && !this.closed) this.deps.onRefused("identity", { code: error.code, message: "这个令牌不能用了。" });
      return { problem: failureOf(error).message, offline: false };
    });
  }
  pictures(taskId: string): Promise<Reply<TaskPictures>> { return taskPictures(this.pictureDeps(), taskId); }
  documentPictures(documentId: string, revisionId: string): Promise<Reply<TaskPictures>> { return documentPictures(this.pictureDeps(), documentId, revisionId); }
  private pictureDeps(): PictureDeps {
    return { api: this.deps.api, store: this.deps.store, projectId: this.deps.info.projectId, mayRead: () => this.mayRead(), closed: () => this.closed,
      onUnauthenticated: code => { if (!this.closed) this.deps.onRefused("identity", { code, message: "这个令牌不能用了。" }); } };
  }
  private readonly uploading = inTurn();
  attach(seatId: string, file: Upload): Promise<Reply<Attached>> {
    return this.uploading(seatId, async () => {
      if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有传上去。" } };
      try { return { ok: true, value: await uploadToSeat(this.deps.api, this.deps.info.projectId, seatId, file) }; }
      catch (error) { return { ok: false, error: failureOf(error) }; }
    });
  }
  attachFirst(file: Upload): Promise<Reply<Attached>> {
    return this.uploading(firstUploads, async () => {
      if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有传上去。" } };
      try { return { ok: true, value: await uploadFirst(this.deps.api, this.deps.info.projectId, file) }; }
      catch (error) { return { ok: false, error: failureOf(error) }; }
    });
  }
  async uploadsTo(seatId: string): Promise<Reply<RequestValues["chat.uploadsTo"]>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有发送，草稿还在。" } };
    try { return { ok: true, value: { sessionId: await sessionOfSeat(this.deps.api, this.deps.info.projectId, seatId) } }; }
    catch (error) { return { ok: false, error: failureOf(error) }; }
  }
  /** `wait`: answer only once the service has, with how the message stands then. */
  async send(target: ChatTarget, content: string, whenBusy: "interject" | "queue", fromBox: boolean, wait: boolean, operationId?: string, attachments?: Attached[]): Promise<Reply<RequestValues["chat.send"]>> {
    if ("sessionKey" in target && !target.sessionKey.startsWith("owned:")) return { ok: false, error: { code: "INVALID_REQUEST", message: "这里不能发消息。" } };
    if ("sessionKey" in target && attachments?.length) return { ok: false, error: { code: "INVALID_REQUEST", message: "这里带不了图和文件。" } };
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有发送，草稿还在。" } };
    const { done, ...ids } = this.outbox.send("seatId" in target ? seatTargetKey(target.seatId) : targetKey(target.sessionKey), content, whenBusy === "interject", fromBox ? chatDraftKey(target) : null, operationId, attachments);
    if (!wait) return { ok: true, value: ids };
    await done;
    return { ok: true, value: { ...ids, ...this.outbox.standing(ids.operationId) } };
  }
  retry(operationId: string): Reply<null> { return this.outbox.retry(operationId); }
  edit(operationId: string, into?: ChatTarget): Reply<RequestValues["chat.edit"]> {
    const row = this.deps.store.outgoing("chat").find(item => item.operationId === operationId);
    return this.outbox.edit(operationId, into ? chatDraftKey(into) : row?.target ? chatDraftKey(JSON.parse(row.target) as ChatTarget) : "");
  }
  async withdraw(seatId: string, messageId: string): Promise<Reply<null>> {
    if (!this.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有撤回。" } };
    try {
      this.outbox.heardSeat(seatTargetKey(seatId), await withdrawFromSeat(this.deps.api, this.deps.info.projectId, seatId, messageId));
      return { ok: true, value: null };
    } catch (error) {
      const failure = failureOf(error);
      return { ok: false, error: failure.code === "VERSION_CONFLICT" ? { ...failure, message: "情况一直在变，再试一次。" } : failure };
    } finally { this.refresh({ name: "seat", id: seatId }); }
  }
  async run(command: { type: string; operationId?: string | undefined }): Promise<Reply<CommandOutcome>> {
    const reply = await this.outbox.run(command);
    // The person's own doing: what the number is made of is read at once, also when they have gone to another project meanwhile.
    this.touched({ name: "decisions" }, 0);
    this.touched(mapRef, 0);
    return reply;
  }
  look(operationId: string, kind: "chat" | "command"): Promise<Reply<OperationStanding>> { return this.outbox.fate(operationId, kind); }
  watchOperations(listener: (operations: PendingOperation[]) => void): () => void {
    this.operationListeners.add(listener);
    listener(this.outbox.operations());
    return () => { this.operationListeners.delete(listener); };
  }
  dismiss(operationId: string): void { this.outbox.dismiss(operationId); }
  /** The conversations on screen. */
  openChats(): Set<string> { return this.chats.open(); }
  private operationsChanged(): void { const operations = this.outbox.operations(); for (const listener of this.operationListeners) listener(operations); }
}
const keyOf = (ref: ResourceRef): string => `${ref.name}:${refKey(ref)}`;
