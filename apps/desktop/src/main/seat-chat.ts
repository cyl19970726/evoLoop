/**
 * The chat with a seat: one conversation while the agent's main Session changes (docs/architecture/agent-seats.md, 读聊天). Nothing is
 * read twice for it: each stretch is that Session's own chat (`Chats`), cut to the time the Session held the seat, and a line stands
 * where the next one took over.
 */
import type { SeatDetail, SeatMessage, SeatSegment } from "@evoloop/contracts/seats";
import { inSeatSegment, seatEntryTime } from "@evoloop/contracts/seats";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { ChatPatch, ChatPush, ChatSegment, ChatView, OutgoingMessage, Snapshot } from "../shared/bridge";
import { applyChat } from "../shared/chat";
import type { ResourceTypes } from "../shared/resources";
import { projectPath, type Api } from "./api";
import type { Chats } from "./chats";
import { inputIdOf } from "./chat-log";
import { seatOutcome } from "./seat-send";

/** With fewer entries than this on screen, the stretch before is read as well: a change of Session must not look like a new chat. */
const enough = 30;

export const seatTargetKey = (seatId: string): string => JSON.stringify({ seatId });

export interface SeatChatsDeps {
  api: Api; projectId: string;
  chats: Pick<Chats, "watch" | "older">;
  /** The seat as this computer has it, and every later reading. */
  watchSeat(seatId: string, listener: (snapshot: Snapshot<ResourceTypes["seat"]>) => void): () => void;
  /** What is on its way from this computer to this target. */
  outgoing(target: string): OutgoingMessage[];
  /** The seat was read; it lists these as kept or unconfirmed. */
  seatRead(target: string, listed: ReadonlySet<string>): void;
  /** The chat of this Session is being read for a seat's chat. */
  opened(sessionKey: string): void;
  /** Read the seat again. */
  refresh(seatId: string): void;
  /** The conversation shows these: their rows here are done. */
  shown(target: string, messageIds: ReadonlySet<string>): void;
}

interface Part { snapshot: Snapshot<ChatView> | undefined; leave: () => void }

/** The words an entry is, by their ID: a saved message, or what was typed into a Turn. */
const idOfMessage = (entry: WorkspaceEntry): string | null => inputIdOf(entry) ?? (entry.id.startsWith("message:") ? entry.id.slice("message:".length) : null);

/** When an entry counts as said, for the stretch it belongs to (docs/architecture/agent-seats.md, 读聊天): the service's rule, not one of this page's. */
const saidAt = (turns: ChatSegment["turns"], entry: WorkspaceEntry): string | null => seatEntryTime(entry, turns.find(turn => turn.id === entry.turnId));
/**
 * What the Session that holds the seat now (`live`) is writing in a running Turn carries no sending time yet: it is shown where it comes,
 * and the next reading places it. Only that: the service also sends long finished work as live.
 */
const pushed = (segment: SeatSegment, live: string | null, turns: ChatSegment["turns"], entry: WorkspaceEntry): boolean =>
  segment.sessionKey === live && entry.freshness === "live" && !entry.sentAt && turns.find(turn => turn.id === entry.turnId)?.state === "running";
/** Whether the stretch shows the entry. */
function belongs(segment: SeatSegment, live: string | null, moved: ReadonlySet<string>, turns: ChatSegment["turns"], entry: WorkspaceEntry): boolean {
  const message = idOfMessage(entry);
  if (message !== null && moved.has(message)) return false;
  return pushed(segment, live, turns, entry) ? segment.to === null : inSeatSegment(segment, saidAt(turns, entry));
}
const turnBelongs = (segment: SeatSegment, live: string | null, turn: ChatSegment["turns"][number]): boolean =>
  turn.state === "running" && segment.sessionKey === live ? segment.to === null : inSeatSegment(segment, seatEntryTime({ occurredAt: turn.startedAt }, turn));

class SeatRoom {
  private readonly listeners = new Set<(push: ChatPush) => void>();
  private source: Snapshot<ResourceTypes["seat"]> | null = null;
  /** Stretches older than the reading of the seat holds. */
  private earlier: SeatSegment[] = [];
  private earlierSeq: number | null | undefined;
  private readonly parts = new Map<string, Part>();
  /** How many stretches are on screen, newest first. */
  private revealed = 1;
  private readingEarlier = false;
  /** The last reading of older stretches did not come: it is said, and asked again when the person wants. */
  private earlierFailed = false;
  /** The first entry on screen when the person asked for older ones; asked on until another stands above it. Null: nothing is asked for. */
  private wanted: { first: string | undefined } | null = null;
  private arranging = false;
  private closed = false;
  private readonly leaveSeat: () => void;

  constructor(private readonly seatId: string, private readonly deps: SeatChatsDeps) {
    let readAt: string | null = null;
    this.leaveSeat = deps.watchSeat(seatId, snapshot => {
      this.source = snapshot;
      const data = snapshot.freshness === "current" ? snapshot.data : null;
      if (data && snapshot.readAt !== readAt) { readAt = snapshot.readAt; deps.seatRead(seatTargetKey(seatId), new Set([...data.held, ...data.unconfirmed].map(message => message.messageId))); }
      this.arrange();
    });
  }

  /** Newest first. */
  private segments(): SeatSegment[] {
    const newest = this.source?.data?.detail.segments ?? [], known = new Set(newest.map(segment => segment.seq));
    return [...newest, ...this.earlier.filter(segment => !known.has(segment.seq))];
  }
  /** The Session that holds the seat now. */
  private live(): string | null {
    const head = this.segments()[0];
    return head && head.to === null ? head.sessionKey : null;
  }
  private olderSeq(): number | null {
    return this.earlierSeq !== undefined ? this.earlierSeq : this.source?.data?.detail.olderSeq ?? null;
  }
  /** Which messages each stretch leaves to a later one. */
  private moved(segments: SeatSegment[]): Set<string>[] {
    const later = new Set<string>();
    return segments.map(segment => {
      const mine = new Set(later);
      for (const transfer of segment.handover?.transfers ?? []) if (transfer.toMessageId) later.add(transfer.fromMessageId);
      return mine;
    });
  }

  /** Follow the Sessions of the stretches on screen, then say what the chat is. */
  private arrange(): void {
    if (this.closed) return;
    this.arranging = true;
    for (;;) {
      const shown = this.segments().slice(0, this.revealed), keys = new Set<string>(shown.map(segment => segment.sessionKey));
      for (const [key, part] of this.parts) if (!keys.has(key)) { part.leave(); this.parts.delete(key); }
      for (const segment of shown) {
        const key = segment.sessionKey;
        if (this.parts.has(key)) continue;
        const part: Part = { snapshot: undefined, leave: () => undefined };
        this.parts.set(key, part);
        part.leave = this.deps.chats.watch(key as `owned:${string}`, push => this.heard(key, part, push));
        this.deps.opened(key);
      }
      if (!this.short()) break;
      this.revealed += 1;
    }
    this.arranging = false;
    this.say();
    this.readOn();
  }

  /** What was read for an older stretch may all be of another time: then more is read, until something shows or there is no more. */
  private readOn(): void {
    if (!this.wanted) return;
    const view = this.view();
    if (!view || view.older === "end" || view.older === "failed" || this.first(view) !== this.wanted.first) this.wanted = null;
    else if (view.older === "more") queueMicrotask(() => { if (!this.closed && this.wanted) this.step(); });
  }
  private first(view: ChatView): string | undefined { return view.segments.find(segment => segment.entries.length)?.entries[0]!.id; }

  /** Too little to show, and the stretch before can be added without paging the ones on screen. */
  private short(): boolean {
    const segments = this.segments();
    if (this.revealed >= segments.length || this.frontier(segments) >= 0) return false;
    const view = this.view();
    if (!view || this.parts.get(segments[this.revealed - 1]!.sessionKey)?.snapshot?.readAt === null) return false;
    return view.segments.reduce((count, segment) => count + segment.entries.length, 0) < enough;
  }

  /**
   * Of the stretches on screen, newest first, the first that has not been read or goes further up than what was read: nothing older than
   * it is drawn, so that nothing in between is left out. -1: each of them is whole.
   */
  private frontier(segments: SeatSegment[]): number {
    return segments.slice(0, this.revealed).findIndex(segment => { const data = this.parts.get(segment.sessionKey)?.snapshot?.data; return !data || this.hasMore(segment, data); });
  }

  /** The Session has older entries that still belong to this stretch. */
  private hasMore(segment: SeatSegment, view: ChatView): boolean {
    if (view.older === "end") return false;
    const from = segment.from, { entries, turns } = view.segments[0]!;
    // Words still waiting say nothing of how far up was read; a time cut to the second stands for the whole second.
    return from === null || !entries.some(entry => !("state" in entry && entry.state === "pending") && !pushed(segment, this.live(), turns, entry) && !inSeatSegment({ from, to: null, againFrom: null }, saidAt(turns, entry)));
  }

  private view(): ChatView | null {
    const data = this.source?.data;
    if (!data) return null;
    const segments = this.segments(), frontier = this.frontier(segments), shown = segments.slice(0, frontier < 0 ? this.revealed : frontier + 1), moved = this.moved(shown);
    const current = data.detail.seat.current;
    const head = current ? this.parts.get(shown[0]?.sessionKey ?? "")?.snapshot : undefined;
    // The newest Session has not been read yet: a chat of older stretches alone would look like the whole.
    if (current && !head?.data) return null;

    const stretches: ChatSegment[] = shown.map((segment, index) => {
      const read = this.parts.get(segment.sessionKey)?.snapshot?.data?.segments[0];
      const turns = read?.turns ?? [];
      // The line says where this stretch began: not before what comes right after it has been read.
      return { sessionKey: segment.sessionKey,
        handover: index !== frontier && segment.handover && segment.handover.fromSessionKey ? { at: segment.handover.at, by: segment.handover.by, reason: segment.handover.reason } : null,
        // A Session that held the seat twice is two stretches: each has only its own Turns.
        entries: (read?.entries ?? []).filter(entry => belongs(segment, this.live(), moved[index]!, turns, entry)), turns: turns.filter(turn => turnBelongs(segment, this.live(), turn)) };
    }).reverse();

    const last = frontier < 0 ? null : this.parts.get(shown[frontier]!.sessionKey)?.snapshot;
    const older: ChatView["older"] = this.readingEarlier || last?.data?.older === "loading" ? "loading" : this.earlierFailed || last?.data?.older === "failed" || last?.freshness === "failed" && !last.data ? "failed"
      : last && !last.data ? "loading" : last || this.revealed < segments.length || this.olderSeq() !== null ? "more" : "end";
    return { title: data.detail.seat.name, segments: stretches, older, outgoing: this.outgoing(stretches), session: head?.data?.session ?? null };
  }

  /** What is on its way, what the service keeps for the seat, and what nobody can confirm: each once, and not what is already shown. */
  private outgoing(segments: ChatSegment[]): OutgoingMessage[] {
    const data = this.source!.data!, target = seatTargetKey(this.seatId);
    const there = new Set(segments.flatMap(segment => segment.entries.flatMap(entry => idOfMessage(entry) ?? [])));
    // Sent again to the next Session under another ID: it is shown when that one is.
    for (const segment of this.segments()) for (const transfer of segment.handover?.transfers ?? []) if (transfer.toMessageId && there.has(transfer.toMessageId)) there.add(transfer.fromMessageId);
    const here = this.deps.outgoing(target);
    const done = new Set(here.filter(item => there.has(item.messageId)).map(item => item.messageId));
    if (done.size) this.deps.shown(target, done);
    const kept = new Map<string, SeatMessage>([...data.held, ...data.unconfirmed].map(message => [message.messageId, message]));
    const mine = here.filter(item => !done.has(item.messageId)).map(item => {
      const saved = kept.get(item.messageId);
      return saved && item.state === "waiting" ? { ...item, error: seatOutcome(saved).error } : item;
    });
    const listed = new Set(mine.map(item => item.messageId));
    // Said from somewhere else, or long ago: shown as waiting, with the service's reason. Saying them again is not offered from here.
    const others = [...kept.values()].filter(message => !listed.has(message.messageId) && !there.has(message.messageId)).map((message): OutgoingMessage => {
      const { state, error } = seatOutcome(message);
      return { operationId: message.messageId, messageId: message.messageId, content: message.content, createdAt: message.createdAt, state: state === "sending" ? "sending" : "waiting", error };
    });
    return [...others, ...mine];
  }

  private snapshot(): Snapshot<ChatView> {
    const source = this.source, head = this.parts.get(this.segments()[0]?.sessionKey ?? "")?.snapshot, data = this.view();
    // The Session's chat says how fresh the words are; without one, the reading of the seat does.
    const from = source?.data && source.data.detail.seat.current && head ? head : source;
    return { data, readAt: from?.readAt ?? null, freshness: from?.freshness ?? "checking", error: from?.error ?? null };
  }
  private say(): void { this.tell({ kind: "snapshot", snapshot: this.snapshot() }); }
  private tell(push: ChatPush): void { for (const listener of this.listeners) listener(push); }

  /** Text being written goes on as it came; anything that changes what the chat is made of is put together again. */
  private heard(key: string, part: Part, push: ChatPush): void {
    part.snapshot = applyChat(part.snapshot, push);
    if (this.closed || this.arranging) return;
    if (push.kind === "snapshot" || push.patches.some(patch => patch.op === "view" || patch.op === "snapshot" || patch.op === "older")) { this.arrange(); return; }
    // A patch names a Session, not a stretch: with two stretches of one it would be written into both.
    if (this.segments().slice(0, this.revealed).filter(item => item.sessionKey === key).length > 1) { this.arrange(); return; }
    const segments = this.segments().slice(0, this.revealed), index = segments.findIndex(segment => segment.sessionKey === key), segment = segments[index];
    const read = part.snapshot?.data?.segments[0];
    if (!segment || !read) return;
    const moved = this.moved(segments)[index]!;
    const shown = (entry: WorkspaceEntry | undefined) => !!entry && belongs(segment, this.live(), moved, read.turns, entry);
    const patches = push.patches.filter((patch: ChatPatch) => patch.op === "entry" ? shown(patch.entry) : patch.op === "text" ? shown(read.entries.find(entry => entry.id === patch.entryId)) : patch.op !== "turn" || turnBelongs(segment, this.live(), patch.turn));
    // A new message of this computer's in the record: its row below has to go.
    const target = seatTargetKey(this.seatId), waiting = new Set(this.deps.outgoing(target).map(item => item.messageId));
    if (patches.some(patch => patch.op === "entry" && waiting.has(idOfMessage(patch.entry) ?? ""))) { this.arrange(); return; }
    if (patches.length) this.tell({ kind: "patches", patches });
  }

  watch(listener: (push: ChatPush) => void): () => void {
    this.listeners.add(listener);
    listener({ kind: "snapshot", snapshot: this.snapshot() });
    return () => { this.listeners.delete(listener); };
  }
  get watched(): boolean { return this.listeners.size > 0; }
  changed(): void { if (!this.closed && !this.arranging) this.arrange(); }

  older(): void {
    this.earlierFailed = false;
    const view = this.view();
    this.wanted = view ? { first: this.first(view) } : null;
    this.step();
  }
  /** One step further up: the newest stretch that is not whole first, then the one before the oldest on screen. */
  private step(): void {
    const segments = this.segments(), frontier = this.frontier(segments);
    if (frontier >= 0) {
      const key = segments[frontier]!.sessionKey;
      // Not read yet: it is waited for.
      if (this.parts.get(key)?.snapshot?.data) this.deps.chats.older(key);
      return;
    }
    if (this.revealed < segments.length) { this.revealed += 1; this.arrange(); return; }
    void this.readEarlier();
  }
  private async readEarlier(): Promise<void> {
    const before = this.olderSeq();
    if (before === null || this.readingEarlier) return;
    this.readingEarlier = true; this.say();
    try {
      const page = await this.deps.api.read<SeatDetail>(projectPath(this.deps.projectId, `/seats/${this.seatId}?beforeSeq=${before}&limit=20`));
      if (this.closed) return;
      this.earlier = [...this.earlier, ...page.segments];
      this.earlierSeq = page.olderSeq;
      this.revealed += 1;
    } catch { this.earlierFailed = true; }
    finally { this.readingEarlier = false; this.arrange(); }
  }

  close(): void {
    this.closed = true;
    this.leaveSeat();
    for (const part of this.parts.values()) part.leave();
    this.parts.clear();
  }
}

/** The seat chats somebody is looking at. */
export class SeatChats {
  private readonly rooms = new Map<string, SeatRoom>();
  constructor(private readonly deps: SeatChatsDeps) {}

  watch(seatId: string, listener: (push: ChatPush) => void): () => void {
    let room = this.rooms.get(seatId);
    if (!room) this.rooms.set(seatId, room = new SeatRoom(seatId, this.deps));
    const mine = room, leave = mine.watch(listener);
    return () => { leave(); if (!mine.watched && this.rooms.get(seatId) === mine) { this.rooms.delete(seatId); mine.close(); } };
  }
  older(seatId: string): void { this.rooms.get(seatId)?.older(); }
  /** The service has words of this computer's: it may be keeping them at the seat. */
  arrived(target: string): void { for (const seatId of this.rooms.keys()) if (target === seatTargetKey(seatId)) this.deps.refresh(seatId); }
  isOpen(target: string): boolean { return [...this.rooms.keys()].some(seatId => target === seatTargetKey(seatId)); }
  /** What this computer is sending changed; `target` as the outbox writes it. */
  changed(target?: string): void { for (const [seatId, room] of this.rooms) if (!target || target === seatTargetKey(seatId)) room.changed(); }
  close(): void { for (const room of this.rooms.values()) room.close(); this.rooms.clear(); }
}
