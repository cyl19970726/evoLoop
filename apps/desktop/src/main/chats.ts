import type { LiveProjectEvent, ProjectSessionState } from "@evoloop/contracts/project-events";
import type { SessionTimelinePage, WorkspaceEntry, WorkspaceMessage } from "@evoloop/contracts/session-timeline";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { ChatPatch, ChatPush, ChatView, Failure, Freshness, LinkView, OutgoingMessage, Snapshot } from "../shared/bridge";
import { entryPatches } from "../shared/chat";
import { failureOf, projectPath, ServiceError, type Api } from "./api";
import { Again } from "./again";
import { ChatLog, entryKey, figure } from "./chat-log";
import type { Store, StoredEntry } from "./store";

/** The most the timeline gives at once. */
const pageSize = 50;
/** So many entries are added to the screen at a time: the first ones from the local copy, and each further stretch. */
const windowSize = 200;
/** A reading of the end goes this many pages back to meet what is here. Further: what is here is too old to be joined, and is let go. */
const mostCatchUp = 6;
/** When the service has forgotten the place where the older ones begin, it is looked for from the end, at most this far. */
const mostSearch = 400;
const keptEntries = 5000;
/**
 * A conversation that stays open for days grows. With more than `most` entries in memory the older ones are let go, `keep` stay, and scrolling up brings
 * them back from the local copy. Not while somebody was up there within `quietMs`.
 */
const inMemory = { most: 3000, keep: 1000, quietMs: 3_600_000, awayMost: 20_000 };
/** So many frames are held while the conversation is being joined. More: they are let go and it is read once more. */
const mostHeld = 5000;
/** The place is not known any more: there is more above, and it has to be found again. */
const lost = "?";
const historyGone: Failure = { code: "HISTORY_UNAVAILABLE", message: "暂时读不到这段对话的记录。" };
/** The work directory of the Session was removed: its record will not be read again. A service without the field leaves it looking like a passing failure. */
const removed = (page: SessionTimelinePage): boolean => page.recordGone === true;

export interface ChatsDeps {
  api: Api; store: Store; projectId: string;
  link(): LinkView;
  mayRead(): boolean;
  /** The token is not accepted any more. */
  onUnauthenticated(code: string): void;
  sessionState(sessionId: string): ProjectSessionState | null;
  outgoing(target: string): OutgoingMessage[];
  /** The timeline was read: the outbox lets go of what it shows. */
  onRead(target: string, log: ChatLog): void;
  visible(): boolean;
  gatherMs?: number; spacingMs?: number; frameMs?: number; saveMs?: number; againMs?: number; inMemory?: { most: number; keep: number; quietMs: number; awayMost?: number };
}
export const targetKey = (sessionKey: string): string => JSON.stringify({ sessionKey });
export const freshnessOf = (link: LinkView, item: { has: boolean; stale: boolean; reading: boolean; waiting: boolean; error: Failure | null }): Freshness =>
  link.state === "offline" || link.state === "stopped" && !item.reading && !item.waiting && !item.error ? "saved"
    : item.error && !item.reading ? "failed"
    : link.state === "online" && item.has && !item.stale && !item.reading ? "current" : "checking";

/** One conversation somebody is looking at. */
class Room {
  private readonly log = new ChatLog();
  private readonly places = new Map<string, number>();
  private readonly listeners = new Set<(push: ChatPush) => void>();
  private title = "";
  private olderCursor: string | null = null;
  private messagesCursor: string | null = null;
  /** The local copy has older ones that are not in memory. */
  private moreStored = false;
  private readAt: string | null = null;
  private stale = true;
  private reading = false;
  private again = false;
  /**
   * What is here reaches without a hole to what the stream brings now. Not so when it was just opened, after a break, and when a piece turned out to
   * be missing. Until a reading has joined the two, what the stream brings is held apart: put at the end at once, it would look as if it followed.
   */
  private joined = false;
  private held: LiveProjectEvent[] = [];
  /** Counts the breaks: a reading that was under way during one does not join anything. */
  private breaks = 0;
  private readonly retry: Again;
  /** `gone`: what is above was refused or is no longer there. */
  private paging: "no" | "yes" | "failed" | "gone" = "no";
  private recordRemoved = false;
  private error: Failure | null = null;
  private readTimer: ReturnType<typeof setTimeout> | null = null;
  private readDue = 0;
  private olderAt = 0;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReadAt = 0;
  private closed = false;
  private sent: Snapshot<ChatView> | null = null;
  private lastPushAt = 0;

  constructor(readonly key: SessionKey, private readonly deps: ChatsDeps) { this.retry = new Again(deps.againMs); this.load(); }

  private get target(): string { return targetKey(this.key); }
  private path(rest: string): string { return projectPath(this.deps.projectId, `/session-work/${encodeURIComponent(this.key)}/timeline${rest}`); }

  // ---- The local copy ---------------------------------------------------------------------------------------------------------------

  private load(): void {
    const { store } = this.deps, chat = store.chat(this.key);
    if (!chat) return;
    this.title = chat.title; this.olderCursor = chat.olderCursor; this.messagesCursor = chat.messagesCursor; this.readAt = chat.readAt; this.stale = chat.stale;
    this.restore(store.entriesBefore(this.key, null, windowSize));
  }
  private restore(entries: StoredEntry[]): void {
    const { store } = this.deps, first = entries[0];
    for (const { key, place } of entries) this.places.set(key, place!);
    this.moreStored = first !== undefined && store.hasEntriesBefore(this.key, first.place!);
    const turns = store.turns(this.key, [...new Set(entries.flatMap(({ entry }) => entry.turnId ? [entry.turnId] : []))]);
    const since = this.moreStored ? turns[0]?.startedAt ?? entries.find(item => item.at)?.at ?? null : null;
    this.log.restore(entries.map(item => item.entry), store.savedMessages(this.key, since, 2000).map(item => item.entry), turns);
  }
  /** Numbers in the order of the record; new ones get a number between their neighbours. */
  private number(): void {
    const { native } = this.log;
    for (let from = 0; from < native.length; from += 1) {
      if (this.places.has(entryKey(native[from]!))) continue;
      let to = from;
      while (to < native.length && !this.places.has(entryKey(native[to]!))) to += 1;
      const low = from ? this.places.get(entryKey(native[from - 1]!)) : undefined, high = to < native.length ? this.places.get(entryKey(native[to]!)) : undefined;
      const start = low ?? (high ?? 1) - (to - from) - 1, step = low === undefined || high === undefined ? 1 : (high - low) / (to - from + 1);
      if (step < 1e-6) {
        // No room left between two numbers: all of them anew, below what the copy has above this stretch.
        native.forEach((entry, index) => { const key = entryKey(entry), base = this.places.get(entryKey(native[0]!)) ?? 0; this.places.set(key, base + index); this.log.dirty.add(key); });
        return;
      }
      for (let index = from; index < to; index += 1) this.places.set(entryKey(native[index]!), start + step * (index - from + 1));
      from = to;
    }
  }
  private save(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (this.readAt === null) return;
    const { store } = this.deps, { log } = this;
    this.number();
    const entries: StoredEntry[] = [], kept = new Set<string>();
    for (const key of log.dirty) {
      const entry = log.entry(key) ?? log.saved.get(key);
      if (!entry) continue;
      // Half an answer is not worth a place on disk each time it grows: it is written when it is done, or when the chat is left.
      if ("state" in entry && entry.state === "running" && !this.closed) { kept.add(key); continue; }
      entries.push({ key, place: this.places.get(key) ?? null, at: entry.occurredAt, entry });
    }
    // What cannot be written stays marked and goes with the next time.
    const written = store.keep(() => {
      store.putChat(this.key, { title: this.title, olderCursor: this.olderCursor, messagesCursor: this.messagesCursor, readAt: this.readAt!, stale: this.stale });
      store.putEntries(this.key, entries, [...log.dirtyTurns].map(id => log.turns.get(id)!).filter(Boolean), [...log.removed]);
      return true;
    }, false);
    if (!written) return;
    log.dirty.clear(); log.dirtyTurns.clear(); log.removed.clear();
    for (const key of kept) log.dirty.add(key);
    this.letGo();
  }
  /** Those looking who are not at the end: what they read is further up, and stays, up to a most. */
  private readonly away = new Set<string>();
  hold(who: string, away: boolean): void { if (away) this.away.add(who); else this.away.delete(who); }
  private letGo(): void {
    const { most, keep, quietMs, awayMost = inMemory.awayMost } = this.deps.inMemory ?? inMemory, { log } = this;
    if (this.closed || this.away.size && log.native.length <= awayMost || this.reading || this.paging === "yes" || log.native.length <= most || Date.now() - this.olderAt < quietMs) return;
    // Not on disk yet: another time.
    if (log.native.slice(0, -keep).some(entry => log.dirty.has(entryKey(entry)))) return;
    for (const key of log.letGo(keep)) this.places.delete(key);
    this.moreStored = true;
    if (this.deps.store.trimChat(this.key, keptEntries)) this.olderCursor = lost;
    this.changed();
  }
  private saveSoon(): void { this.saveTimer ??= setTimeout(() => this.save(), this.deps.saveMs ?? 1000); }

  // ---- Reading ------------------------------------------------------------------------------------------------------------------------

  /** The end of the conversation is read again soon. */
  touched(): void {
    this.stale = true;
    if (this.reading) this.again = true; else this.schedule(this.deps.gatherMs ?? 100);
    this.changed();
  }
  /** Something may be missing between what is here and what comes next. */
  interrupted(): void { this.joined = false; this.breaks += 1; this.touched(); }
  linkChanged(): void { this.retry.reset(); if (this.deps.mayRead() && (this.stale || this.readAt === null)) this.schedule(0); this.changed(); }
  /** `retry`: the next try after one that failed, which keeps its own time. */
  private schedule(wait: number, retry = false): void {
    if (this.reading || this.closed || !this.deps.mayRead()) return;
    // After one that failed it may take a minute until the next try. Something new makes that a few seconds, not less.
    const now = Date.now(), due = wait === 0 || retry ? now + wait : Math.max(now + wait, this.lastReadAt + (this.error ? this.retry.soon : this.deps.spacingMs ?? 1000));
    if (this.readTimer) { if (this.readDue <= due) return; clearTimeout(this.readTimer); }
    this.readDue = due;
    // Without a connection it waits for the next one: `linkChanged` reads what is out of date.
    this.readTimer = setTimeout(() => { this.readTimer = null; if (this.deps.mayRead()) void this.read(); }, due - now);
  }
  private page(query: Record<string, string>): Promise<SessionTimelinePage> {
    return this.deps.api.read<SessionTimelinePage>(this.path(`?${new URLSearchParams({ limit: String(pageSize), ...query })}`));
  }

  private async read(): Promise<void> {
    this.reading = true; this.again = false; this.lastReadAt = Date.now();
    this.changed();
    let failure: Failure | null = null, final = false;
    // Held before this reading was asked for: the answer has it. Everything after may be missing in it.
    const { breaks, joined: whole } = this, covered = this.held.length, halves = this.log.halves();
    try {
      const page = await this.page({});
      const pages = [page];
      const native = page.capabilities.history || page.entries.some(entry => entry.nativeItemId);
      if (native) while (this.log.native.length && page.entries.length && !this.log.touches(pages.at(-1)!.entries) && pages.at(-1)!.nextCursor && pages.length < mostCatchUp)
        pages.push(await this.page({ source: "native", cursor: pages.at(-1)!.nextCursor! }));
      if (this.closed) return;
      this.recordRemoved = removed(page);
      // Without the record nobody knows what is missing: nothing is put after what is here until it can be read.
      if (!native && page.capabilities.reason && this.log.native.some(entry => entry.nativeItemId)) {
        this.log.mergeSaved(page.pending);
        if (!this.recordRemoved) failure = historyGone; else if (!whole) this.join(covered, breaks, false);
      }
      else {
        if (this.takeEnd(page, pages, native) && whole) this.again = true;
        if (native) this.log.dropGivenUp(halves, pages.flatMap(item => item.entries), page.live, pages.at(-1)!.nextCursor === null);
        if (!whole) this.join(covered, breaks, native);
      }
      this.stale = this.again || failure !== null;
      this.readAt = new Date().toISOString();
    } catch (error) {
      if (this.closed) return;
      failure = failureOf(error); this.stale = true;
      if (error instanceof ServiceError) {
        final = [401, 403, 404].includes(error.status);
        if (error.status === 401) { this.reading = false; this.deps.onUnauthenticated(error.code); return; }
        if (error.status === 403 || error.status === 404) { this.joined = false; this.held = []; this.deps.store.deleteChat(this.key); this.log.clear(); this.log.removed.clear(); this.places.clear(); this.readAt = null; }
      }
    }
    this.reading = false; this.error = failure;
    if (!failure) this.deps.onRead(this.target, this.log);
    if (!failure) { this.retry.reset(); if (this.again) this.schedule(this.deps.gatherMs ?? 100); }
    // The runtime that keeps the record may be starting: nothing will announce that it can be read again.
    else if (failure === historyGone) this.schedule(5000, true);
    else if (!final) this.schedule(this.retry.next(), true);
    this.changed(); this.saveSoon();
  }
  /** After a reading: what the stream brought meanwhile goes in, in its order. `covered`: so many of them the reading knew already. */
  private join(covered: number, breaks: number, native: boolean): void {
    if (this.breaks !== breaks) { this.again = true; return; }
    const { held } = this;
    this.held = []; this.joined = true;
    for (const [index, frame] of held.entries()) {
      // The reading knew it and did not bring it: it belongs further up than this stretch goes.
      if (native && index < covered && (frame.kind === "chat.item" ? !this.log.entry(entryKey(frame.entry)) : frame.kind === "chat.turn" && !this.log.turns.has(frame.turn.id))) continue;
      if (this.apply(frame) || index < covered) continue;
      this.joined = false; this.held = held.slice(index); this.again = true;
      return;
    }
  }
  /** True: what was here could not be joined and was let go. */
  private takeEnd(page: SessionTimelinePage, pages: SessionTimelinePage[], native: boolean): boolean {
    const { log } = this, last = pages.at(-1)!, wasEmpty = !log.native.length;
    let cut = false;
    this.title = page.sessionTitle;
    // Words were read and none of them are here. A page of nothing but figures says neither.
    if (native && !wasEmpty && pages.some(item => item.entries.some(entry => !figure(entry))) && !log.touches(last.entries)) {
      // More was said meanwhile than is read at once: what is here would leave a hole. It can be read again from above.
      cut = true;
      // Said into a running Turn from here: the service keeps no message of it that could be read again.
      const said = [...log.saved.values()].filter(message => message.clientId !== null && message.id === `message:${message.clientId}`);
      log.clear(); this.places.clear(); this.moreStored = false;
      this.deps.store.deleteChat(this.key); log.removed.clear();
      log.mergeSaved(said);
    }
    const fresh = !log.native.length;
    if (fresh) this.olderCursor = native ? last.nextCursor : page.messagesCursor;
    if (fresh || this.messagesCursor === null && this.readAt === null) this.messagesCursor = page.messagesCursor;
    // Turns first: a step of an ended Turn is then known not to run.
    for (const item of [...pages].reverse()) log.merge(item.entries, "end");
    for (const item of [...pages].reverse()) log.mergeTurns(item.turns);
    log.mergeSaved(page.pending);
    log.mergeLive(page.live);
    return cut;
  }

  /** One more stretch above: from the local copy, then from the service. */
  async older(): Promise<void> {
    this.olderAt = Date.now();
    if (this.paging === "yes" || this.paging === "gone" || this.closed || !this.hasMore()) return;
    const first = this.log.native[0], place = first && this.places.get(entryKey(first));
    if (this.moreStored && place !== undefined) { this.restore(this.deps.store.entriesBefore(this.key, place, windowSize)); this.changed(); return; }
    if (this.cut() || !this.deps.mayRead()) return;
    this.paging = "yes";
    this.changed();
    try {
      const before = this.log.native.length;
      if (this.isMessagesOnly()) await this.olderMessages();
      else {
        if (this.olderCursor === lost) await this.findPlace();
        while (this.olderCursor && this.olderCursor !== lost && !this.recordRemoved && this.log.native.length - before < windowSize) {
          let page: SessionTimelinePage;
          try { page = await this.page({ source: "native", cursor: this.olderCursor }); }
          catch (error) {
            if (!(error instanceof ServiceError && error.code === "INVALID_CURSOR")) throw error;
            await this.findPlace(); continue;
          }
          if (this.closed) return;
          if (removed(page)) { this.recordRemoved = true; break; }
          // A service that was restarted does not know the places it gave out before.
          if (!page.capabilities.history) { await this.findPlace(); continue; }
          this.takeOlder(page);
        }
        await this.olderMessages();
      }
      this.paging = "no";
    } catch (error) { this.paging = error instanceof ServiceError && (error.status === 403 || error.status === 404) ? "gone" : "failed"; }
    if (this.closed) return;
    this.changed(); this.saveSoon();
  }
  private takeOlder(page: SessionTimelinePage): void {
    this.log.merge(page.entries, "above"); this.log.mergeTurns(page.turns); this.log.mergeSaved(page.pending);
    this.olderCursor = page.nextCursor;
    this.changed();
  }
  /** Reads from the end until the oldest entry here comes by: what follows it is where the older ones begin. */
  private async findPlace(): Promise<void> {
    this.olderCursor = lost;
    const oldest = this.log.native.find(entry => entry.nativeItemId);
    let cursor: string | null = null;
    for (let count = 0; count < mostSearch; count += 1) {
      const page: SessionTimelinePage = await this.page({ source: "native", ...cursor ? { cursor } : {} });
      if (this.closed) return;
      if (removed(page)) { this.recordRemoved = true; return; }
      if (!page.capabilities.history) throw new Error("the record cannot be read now");
      if (!oldest || page.entries.some(entry => entryKey(entry) === entryKey(oldest))) { this.takeOlder(page); return; }
      if (!page.nextCursor) { this.olderCursor = null; return; }
      cursor = page.nextCursor;
    }
    throw new Error("the place was not found");
  }
  /** Saved messages advance on their own: read them as far back as the native record goes here. */
  private async olderMessages(): Promise<void> {
    const alone = this.isMessagesOnly(), reaches = this.olderCursor ? this.log.oldestAt() : null;
    for (let count = 0; this.messagesCursor && (alone ? count < 1 : count < 100); count += 1) {
      let page: SessionTimelinePage;
      try { page = await this.page({ source: "messages", ...this.messagesCursor === lost ? {} : { messagesCursor: this.messagesCursor } }); }
      catch (error) { if (error instanceof ServiceError && error.code === "INVALID_CURSOR" && this.messagesCursor !== lost) { this.messagesCursor = lost; continue; } throw error; }
      if (this.closed) return;
      const known = new Set(this.log.native.flatMap(entry => entry.origin?.kind === "message" ? [entry.origin.id] : []));
      if (alone) { this.log.merge(page.entries, "above"); this.olderCursor = page.messagesCursor; }
      this.log.mergeSaved(page.pending.filter(message => !known.has(message.origin?.id ?? "")));
      this.messagesCursor = page.messagesCursor;
      const oldest = page.pending.reduce<string | null>((least, message) => message.occurredAt && (!least || message.occurredAt < least) ? message.occurredAt : least, null);
      if (reaches && oldest && oldest < reaches) return;
    }
  }
  /** This identity, or this Session, has no native record to read: the conversation is the saved messages and their answers. */
  private isMessagesOnly(): boolean { return !this.log.native.some(entry => entry.nativeItemId); }
  private hasMore(): boolean { return this.moreStored || this.olderCursor !== null && !this.cut(); }
  /** Nothing further up can be had from the service: saved messages alone are still paged. */
  private cut(): boolean { return this.paging === "gone" || this.recordRemoved && !this.isMessagesOnly(); }

  // ---- The event stream ----------------------------------------------------------------------------------------------------------------

  frame(frame: LiveProjectEvent): void {
    if (frame.kind === "chat.reset") { this.interrupted(); return; }
    if (!this.joined) {
      this.held.push(frame);
      if (this.held.length > mostHeld) { this.held = []; this.interrupted(); }
      // The last reading failed, and the next one may be a minute away.
      else if (this.error && !this.reading) this.schedule(this.deps.gatherMs ?? 100);
      return;
    }
    if (!this.apply(frame)) { this.held = [frame]; this.interrupted(); return; }
    if (!this.stale && this.deps.link().state === "online") this.readAt = new Date().toISOString();
    this.changed(); this.saveSoon();
  }
  /** False: a piece before it is missing. */
  private apply(frame: LiveProjectEvent): boolean {
    const { log } = this;
    if (frame.kind === "chat.item") log.take(frame.entry);
    else if (frame.kind === "chat.turn") {
      log.mergeTurns([frame.turn]);
      // Who said what is settled when a Turn has ended.
      if (frame.turn.state !== "running") this.touched();
    } else if (frame.kind === "chat.delta") return log.append(frame);
    return true;
  }
  /** The whole text of an entry the list had cut. */
  whole(entry: WorkspaceEntry): void { if (this.log.entry(entryKey(entry))) { this.log.take(entry); this.changed(); this.saveSoon(); } }
  /** A direct input the runtime took: it is in the conversation now, before the record can say whose it is. */
  showInput(message: WorkspaceMessage): void { this.log.mergeSaved([message]); this.changed(); this.saveSoon(); }

  // ---- What the page sees ------------------------------------------------------------------------------------------------------------------

  watch(listener: (push: ChatPush) => void): () => void {
    this.push();
    this.listeners.add(listener);
    listener({ kind: "snapshot", snapshot: this.sent! });
    // Not joined, also when the copy is up to date: what the stream brings is held until a reading has joined the two.
    if (!this.joined || this.stale || this.readAt === null || this.deps.link().state === "stopped") this.schedule(0);
    return () => { this.listeners.delete(listener); };
  }
  get watched(): boolean { return this.listeners.size > 0; }

  /** Several changes go to the page together: once per frame, or once a second while nobody can see it. */
  changed(): void {
    if (this.closed || this.pushTimer || !this.listeners.size) return;
    const wait = this.deps.visible() ? this.deps.frameMs ?? 16 : 1000;
    this.pushTimer = setTimeout(() => this.push(), Math.max(0, this.lastPushAt + wait - Date.now()));
  }
  /** The window can be seen again. */
  now(): void { if (this.pushTimer) this.push(); }
  private push(): void {
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = null; this.lastPushAt = Date.now();
    const next = this.snapshot(), before = this.sent;
    this.sent = next;
    if (!before || !this.listeners.size) return;
    const patches = difference(before, next);
    if (patches && !patches.length) return;
    const push: ChatPush = patches ? { kind: "patches", patches } : { kind: "snapshot", snapshot: next };
    for (const listener of this.listeners) listener(push);
  }
  private order: { version: number; more: boolean; own: string; entries: WorkspaceEntry[] } | null = null;
  private snapshot(): Snapshot<ChatView> {
    const { deps, log } = this, outgoing = deps.outgoing(this.target), more = this.hasMore(), own = outgoing.map(item => item.messageId).join();
    if (!this.order || this.order.version !== log.version || this.order.more !== more || this.order.own !== own)
      this.order = { version: log.version, more, own, entries: log.arranged(more, new Set(outgoing.map(item => item.messageId))) };
    const { entries } = this.order, shown = this.readAt !== null;
    const freshness = freshnessOf(deps.link(), { has: shown, stale: this.stale, reading: this.reading, waiting: this.readTimer !== null, error: this.error });
    const sessionId = this.key.startsWith("owned:") ? this.key.slice("owned:".length) : null;
    return {
      data: shown || outgoing.length ? {
        title: this.title, segments: [{ sessionKey: this.key, ...this.paging === "gone" || this.recordRemoved && !this.moreStored && (this.olderCursor !== null || this.isMessagesOnly()) ? { unreadable: true as const } : {}, handover: null, entries, turns: [...log.turns.values()] }],
        older: this.paging === "yes" ? "loading" : this.paging === "failed" ? "failed" : more ? "more" : "end",
        // Why it waits is in the saved message.
        outgoing: outgoing.map(item => { const saved = log.saved.get(`message:${item.messageId}`); return item.state === "waiting" && saved?.blockedReason ? { ...item, error: { code: saved.blockedCode ?? "WAITING", message: saved.blockedReason } } : item; }),
        session: sessionId === null ? null : deps.sessionState(sessionId),
      } : null,
      readAt: this.readAt, freshness, error: freshness === "failed" ? this.error : null };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const timer of [this.readTimer, this.pushTimer, this.saveTimer]) if (timer) clearTimeout(timer);
    this.save();
    this.deps.store.trimChat(this.key, keptEntries);
  }
  /** Without writing anything: the copy is being deleted. */
  abandon(): void { this.closed = true; for (const timer of [this.readTimer, this.pushTimer, this.saveTimer]) if (timer) clearTimeout(timer); }
}

/** Null: send the whole. */
function difference(before: Snapshot<ChatView>, after: Snapshot<ChatView>): ChatPatch[] | null {
  if (!before.data || !after.data) return !before.data && !after.data ? settings(before, after) : null;
  const patches = settings(before, after), old = before.data.segments[0]!, now = after.data.segments[0]!, { sessionKey } = now;
  // A patch cannot say that a part is out of reach.
  if (old.unreadable !== now.unreadable) return null;
  if (old.entries !== now.entries) { const some = entryPatches(sessionKey, old.entries, now.entries); if (!some) return null; patches.push(...some); }
  const turns = new Map(old.turns.map(turn => [turn.id, turn]));
  if (now.turns.length < old.turns.length) return null;
  for (const turn of now.turns) if (turns.get(turn.id) !== turn) patches.push({ op: "turn", sessionKey, turn });
  const { segments: _old, ...was } = before.data, { segments: _now, ...is } = after.data, set: Record<string, unknown> = {};
  for (const name of Object.keys(is) as Array<keyof typeof is>) if (JSON.stringify(was[name]) !== JSON.stringify(is[name])) set[name] = is[name];
  if (Object.keys(set).length) patches.push({ op: "view", set });
  return patches;
}
function settings(before: Snapshot<unknown>, after: Snapshot<unknown>): ChatPatch[] {
  const { readAt, freshness, error } = after;
  // The time alone is not worth a message for each piece of text: the page shows it only when it is offline.
  return before.freshness !== freshness || JSON.stringify(before.error) !== JSON.stringify(error) || (freshness !== "current" && before.readAt !== readAt)
    ? [{ op: "snapshot", set: { readAt, freshness, error } }] : [];
}

/** The conversations of one project. Those somebody looks at are kept up to date; the others are marked and read when they are opened. */
export class Chats {
  private readonly rooms = new Map<string, Room>();
  /** Already marked as out of date in the local copy: a stream of text does not write there for every piece. */
  private readonly marked = new Set<string>();

  constructor(private readonly deps: ChatsDeps) {}

  watch(sessionKey: SessionKey, listener: (push: ChatPush) => void): () => void {
    let room = this.rooms.get(sessionKey);
    if (!room) { this.marked.delete(sessionKey); this.rooms.set(sessionKey, room = new Room(sessionKey, this.deps)); }
    const mine = room, leave = mine.watch(listener);
    return () => { leave(); if (!mine.watched && this.rooms.get(sessionKey) === mine) { this.rooms.delete(sessionKey); mine.close(); } };
  }
  older(sessionKey: string): void { void this.rooms.get(sessionKey)?.older(); }
  /** `who`: the chat that shows this Session, its own or a seat's. */
  away(sessionKey: string, who: string, away: boolean): void { this.rooms.get(sessionKey)?.hold(who, away); }
  frame(frame: LiveProjectEvent): void { const room = this.rooms.get(frame.sessionKey); if (room) room.frame(frame); else this.mark(frame.sessionKey); }
  private mark(key: string): void { if (!this.marked.has(key)) { this.marked.add(key); this.deps.store.markChatStale(key); } }
  /** A message, direct input or Run of this Session changed. */
  touched(sessionId: string): void { const key = `owned:${sessionId}`, room = this.rooms.get(key); if (room) room.touched(); else this.mark(key); }
  /** Text is not sent again after a break: every conversation has to be compared. */
  interrupted(): void { this.deps.store.markChatsStale(); this.marked.clear(); for (const room of this.rooms.values()) room.interrupted(); }
  linkChanged(): void { for (const room of this.rooms.values()) room.linkChanged(); }
  /** What is sent, or what an agent is doing, changed. */
  changed(target?: string): void { for (const room of this.rooms.values()) if (!target || target === targetKey(room.key)) room.changed(); }
  touchTarget(target: string): void { for (const room of this.rooms.values()) if (target === targetKey(room.key)) room.touched(); }
  showInput(target: string, message: WorkspaceMessage): void { for (const room of this.rooms.values()) if (target === targetKey(room.key)) room.showInput(message); }
  whole(sessionKey: string, entry: WorkspaceEntry): void { this.rooms.get(sessionKey)?.whole(entry); }
  /** On screen now: the local copy of these is not touched from outside. */
  open(): Set<string> { return new Set(this.rooms.keys()); }
  isOpen(target: string): boolean { return [...this.rooms.keys()].some(key => targetKey(key) === target); }
  now(): void { for (const room of this.rooms.values()) room.now(); }
  close(): void { for (const room of this.rooms.values()) room.close(); this.rooms.clear(); }
  abandon(): void { for (const room of this.rooms.values()) room.abandon(); this.rooms.clear(); }
}
