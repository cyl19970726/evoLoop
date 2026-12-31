import type { ChatDeltaEvent } from "@evoloop/contracts/project-events";
import type { SessionTimelinePage, WorkspaceEntry, WorkspaceMessage, WorkspaceState, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { ChatTurn } from "../shared/bridge";
import { did } from "../shared/did";

/** The identity of a record. A native item keeps its own when the service later finds out who sent it, although `id` changes then. */
export const entryKey = (entry: WorkspaceEntry): string => entry.nativeItemId && entry.turnId ? `${entry.turnId}\n${entry.nativeItemId}` : entry.id;
const ended = (state: WorkspaceState): boolean => state === "completed" || state === "failed" || state === "interrupted" || state === "declined";
/** An input of the native record whose sender the service has not established. */
const unresolved = (entry: WorkspaceEntry): boolean => entry.kind === "notice" && entry.nativeKind === "userMessage" && !entry.inputBindingIssue;
/**
 * A figure the service drew goes with whatever time it was drawn at, and can come long before the words around it: that it is here says nothing of
 * where a page goes.
 */
export const figure = (entry: WorkspaceEntry): boolean => entry.kind === "notice" && entry.nativeKind === "publishedPage";
/** The saved message or direct input an entry shows, if any. */
export const inputIdOf = (entry: WorkspaceEntry): string | null =>
  entry.kind !== "message" || entry.role !== "input" ? null : entry.clientId ?? (entry.origin?.kind === "message" ? entry.origin.id : null);

/** Which of two readings of one record to keep, and in which form. Returns `before` itself when nothing changed. */
export function newer(before: WorkspaceEntry, after: WorkspaceEntry): WorkspaceEntry {
  if (before.kind === "message" && before.role === "input" && unresolved(after)) return before;
  // A list of steps is written whole each time: with a step added it runs again, and it may lose its last ones. The later written one stands.
  if (before.kind === "plan" && after.kind === "plan" && after.observedAt < before.observedAt) return before;
  if (before.kind !== "plan" && "state" in before && ended(before.state) && after.state === "running") return before;
  let next = after;
  // Read after the service was started again, a Turn of Claude that did not get done no longer says how any of its steps ended: what was seen of one stays.
  if (before.kind === "tool" && after.kind === "tool" && ended(before.state) && after.state === "unknown") next = { ...after, state: before.state };
  // The service cuts a finished answer shorter than what it had streamed: the same text must not shrink on screen.
  if ("body" in before && "body" in after && before.kind === after.kind && before.kind !== "plan" && before.body.length > after.body.length && (after.truncated || after.state === "running") && before.body.startsWith(after.body))
    next = { ...after, body: before.body, truncated: before.truncated } as WorkspaceEntry;
  if (next.origin === null && before.origin !== null) next = { ...next, origin: before.origin };
  // The service goes on sending finished work as live, without its sending time: what the record said of it stays.
  if (before.sentAt && !next.sentAt) next = { ...next, sentAt: before.sentAt };
  if (before.freshness === "persisted" && next.freshness === "live" && !("state" in next && next.state === "running")) next = { ...next, freshness: "persisted" };
  const plain = (entry: WorkspaceEntry) => JSON.stringify({ ...entry, observedAt: "", freshness: "", order: null });
  // Read back from the record, it is no longer "being written now": whose stretch of a seat's chat it is goes by that.
  return plain(before) === plain(next) && !(before.freshness === "live" && next.freshness !== "live") ? before : next;
}
function newerTurn(before: WorkspaceTurn, after: WorkspaceTurn): WorkspaceTurn {
  const next: WorkspaceTurn = { ...before, ...after, startedAt: after.startedAt ?? before.startedAt, completedAt: after.completedAt ?? before.completedAt,
    origin: after.origin ?? before.origin, state: ended(before.state) && !ended(after.state) ? before.state : after.state };
  if (before.usage && !after.usage) next.usage = before.usage;
  const plain = (turn: WorkspaceTurn) => JSON.stringify({ ...turn, order: null });
  return plain(before) === plain(next) ? before : next;
}

/**
 * A Turn's entries stand together, where the Turn began. The engine writes a command down when it ends, so one that ran on after a stop comes in the
 * record after what was said since; it is of the Turn that was stopped, and is shown there. What is of no Turn, and a figure, stays with what it follows.
 */
function byTurn(entries: readonly WorkspaceEntry[]): WorkspaceEntry[] {
  const groups: WorkspaceEntry[][] = [], turns = new Map<string, WorkspaceEntry[]>();
  for (const entry of entries) {
    const turnId = figure(entry) ? null : entry.turnId, group = turnId ? turns.get(turnId) : groups.at(-1);
    if (group) { group.push(entry); continue; }
    const begun = [entry];
    groups.push(begun);
    if (turnId) turns.set(turnId, begun);
  }
  return groups.flat();
}

/**
 * One Session's conversation in memory: the native record in its own order, what the event stream adds to it, and the saved messages that belong
 * to no native item. It holds one unbroken stretch that ends now; `older` says whether there is more above it.
 */
export class ChatLog {
  native: WorkspaceEntry[] = [];
  readonly saved = new Map<string, WorkspaceMessage>();
  readonly turns = new Map<string, WorkspaceTurn>();
  private readonly byKey = new Map<string, WorkspaceEntry>();
  /** What the local copy does not have yet. */
  readonly dirty = new Set<string>();
  readonly dirtyTurns = new Set<string>();
  readonly removed = new Set<string>();
  /** Counts up with every change. */
  version = 0;
  /** The change each Turn gave up last, and the entry of the Turn it stood after. */
  private gave = new Map<string, { entry: WorkspaceTool; /** Undefined: gone on from. */ after: string | null | undefined }>();
  private passed = new Set<string>();

  entry(key: string): WorkspaceEntry | undefined { return this.byKey.get(key); }
  clear(): void {
    for (const key of [...this.byKey.keys(), ...this.saved.keys()]) this.removed.add(key);
    this.native = []; this.gave.clear(); this.passed.clear(); this.byKey.clear(); this.saved.clear(); this.turns.clear(); this.dirty.clear(); this.dirtyTurns.clear(); this.version += 1;
  }
  /** Puts in what the local copy had, without marking it as new. `above`: older than everything here. */
  restore(entries: WorkspaceEntry[], saved: WorkspaceEntry[], turns: WorkspaceTurn[]): void {
    for (const turn of turns) if (!this.turns.has(turn.id)) this.turns.set(turn.id, turn);
    const unknown = entries.filter(entry => !this.byKey.has(entryKey(entry)) && !this.givenUp(entry));
    for (const entry of unknown) this.byKey.set(entryKey(entry), entry);
    this.native = [...unknown, ...this.native];
    for (const entry of saved) if (entry.kind === "message" && !this.saved.has(entry.id)) this.saved.set(entry.id, entry);
    this.version += 1;
  }

  private indexOf(entry: WorkspaceEntry): number { return this.native.lastIndexOf(entry); }
  /** The record often never says how a step ended when its Turn was cut off: that is not known, but it is not running. */
  private honest(entry: WorkspaceEntry): WorkspaceEntry {
    const turn = entry.kind === "tool" && entry.state === "running" && entry.turnId ? this.turns.get(entry.turnId) : undefined;
    return turn && ended(turn.state) ? { ...entry, state: "unknown" } as WorkspaceEntry : entry;
  }
  /** A change the model wrote at and gave up: nothing of it was done. */
  private givenUp(entry: WorkspaceEntry): boolean { return entry.kind === "tool" && !!entry.onlyWritten && this.honest(entry).state !== "running"; }
  private replace(at: number, entry: WorkspaceEntry): void {
    const key = entryKey(entry);
    if (this.native[at] === entry) return;
    this.native[at] = entry; this.byKey.set(key, entry); this.dirty.add(key); this.version += 1;
  }
  private insert(at: number, entries: WorkspaceEntry[]): void {
    entries = entries.filter(entry => !this.givenUp(entry)).map(entry => this.honest(entry));
    if (!entries.length) return;
    // What comes in while a change is still being written was read after it, wherever it is placed: it went on. What goes on top is older.
    if (at > 0) for (const held of this.native) if (held.kind === "tool" && held.onlyWritten && entries.some(entry => entry.turnId === held.turnId && did(entry) && entryKey(entry) !== entryKey(held))) this.passed.add(entryKey(held));
    this.native.splice(at, 0, ...entries);
    for (const entry of entries) { const key = entryKey(entry); this.byKey.set(key, entry); this.dirty.add(key); this.removed.delete(key); }
    this.version += 1;
    // Read after the stop, more of the Turn can show that it went on after what it gave up.
    for (const id of new Set(entries.map(entry => entry.turnId))) if (id) this.cutShort(id);
  }
  private drop(which: (entry: WorkspaceEntry) => boolean): void {
    if (!this.native.some(which)) return;
    const gone = this.native.filter((entry): entry is WorkspaceTool => which(entry) && entry.kind === "tool" && !!entry.onlyWritten);
    this.native = this.native.filter(entry => { if (!which(entry)) return true; const key = entryKey(entry); this.byKey.delete(key); this.dirty.delete(key); this.removed.add(key); return false; });
    this.version += 1;
    for (const entry of gone) { const passed = this.passed.delete(entryKey(entry)); if (entry.turnId) { this.gave.set(entry.turnId, { entry, after: passed ? undefined : this.lastOf(entry.turnId) }); this.cutShort(entry.turnId); } }
  }
  private lastOf(turnId: string): string | null {
    const last = this.native.findLast(entry => entry.turnId === turnId && did(entry));
    return last ? entryKey(last) : null;
  }
  /** A change given up is not among the steps. Where the person stopped the Turn on it, with nothing since, it is kept with the Turn: that is where it stopped. */
  private cutShort(turnId: string): void {
    const turn: ChatTurn | undefined = this.turns.get(turnId), given = this.gave.get(turnId);
    if (!turn || !given) return;
    const cutAt = turn.state === "interrupted" && given.after === this.lastOf(turnId) ? given.entry : undefined;
    if (turn.cutAt === cutAt) return;
    const { cutAt: _, ...rest } = turn;
    this.turns.set(turnId, (cutAt ? { ...rest, cutAt } : rest) as ChatTurn); this.dirtyTurns.add(turnId); this.version += 1;
  }

  /**
   * After the end of the record was read: text, or a change to files, the model began and gave up is not in it, and goes. A connection that breaks makes the model write the
   * answer anew under another name; the half from before is only shown until then. What the person stopped stays in the record, and so here.
   * `asked`: what was being written, or cut off, when the reading was asked for; anything newer may be missing in it. `whole`: it reaches the beginning.
   */
  dropGivenUp(asked: ReadonlySet<string>, record: WorkspaceEntry[], live: SessionTimelinePage["live"], whole: boolean): void {
    if (!asked.size) return;
    const read = new Set(record.filter(entry => !figure(entry)).map(entryKey)), known = new Set(live.entries.map(entryKey)), at = this.native.flatMap((entry, index) => read.has(entryKey(entry)) ? [index] : []);
    const first = whole ? 0 : at[0] ?? this.native.length, last = at.at(-1) ?? -1, gone = new Set<WorkspaceEntry>();
    for (let index = first; index < this.native.length; index += 1) {
      const entry = this.native[index]!, key = entryKey(entry);
      if (!asked.has(key) || read.has(key) || !this.half(entry)) continue;
      const over = index < last || entry.turnId !== null && ended(this.turns.get(entry.turnId)?.state ?? "unknown");
      if (entry.state === "interrupted" ? over : !known.has(key) && (over || live.freshness === "live")) gone.add(entry);
    }
    if (gone.size) this.drop(entry => gone.has(entry));
  }
  private unfinished(entry: WorkspaceEntry): entry is Extract<WorkspaceEntry, { kind: "message" | "reasoning" }> {
    return (entry.kind === "message" && entry.role === "assistant" || entry.kind === "reasoning") && (entry.state === "running" || entry.state === "interrupted");
  }
  private half(entry: WorkspaceEntry): entry is Extract<WorkspaceEntry, { kind: "message" | "reasoning" | "tool" }> { return this.unfinished(entry) || entry.kind === "tool" && !!entry.onlyWritten; }
  /** Text that is being written or was cut off, and changes to files that are only being written. */
  halves(): Set<string> { return new Set(this.native.filter(entry => this.half(entry)).map(entryKey)); }
  /** Lets go of all but the newest `keep` native entries, in memory only: the local copy has them. Returns the keys that went. */
  letGo(keep: number): string[] {
    const left = this.native.slice(0, -keep).map(entryKey);
    if (!left.length) return [];
    this.native = this.native.slice(-keep);
    for (const key of left) this.byKey.delete(key);
    const turns = new Set(this.native.map(entry => entry.turnId)), since = this.oldestAt();
    for (const id of [...this.turns.keys()]) if (!turns.has(id) && !this.dirtyTurns.has(id)) this.turns.delete(id);
    // Saved messages from before are shown again together with what they stand beside.
    for (const [id, message] of [...this.saved]) if (since && message.occurredAt && message.occurredAt < since && message.state !== "pending" && !this.dirty.has(id)) this.saved.delete(id);
    this.version += 1;
    return left;
  }

  /** Whether a page touches what is here, so there is no hole between them. */
  touches(entries: WorkspaceEntry[]): boolean { return entries.some(entry => !figure(entry) && this.byKey.has(entryKey(entry))); }
  /** Merges a page, oldest first. What is not known goes where the page has it: beside the known ones, or above everything, or at the end. */
  merge(entries: WorkspaceEntry[], place: "above" | "end"): void {
    const isResponse = (entry: WorkspaceEntry) => entry.id.startsWith("message-response:");
    // Saved answers stand in while the native record cannot be read; the native record has the same answers.
    if (entries.some(entry => entry.nativeItemId)) this.drop(isResponse);
    else if (this.native.some(entry => entry.nativeItemId)) entries = entries.filter(entry => !isResponse(entry));
    let at = -1, waiting: WorkspaceEntry[] = [];
    for (const entry of entries) {
      const known = this.byKey.get(entryKey(entry));
      if (!known) { if (at < 0) waiting.push(entry); else { this.insert(at, [entry]); at += 1; } continue; }
      let index = this.indexOf(known);
      // Read again where it stands; what else the page holds goes by the words. One that stands just where the reading has got to, with at most
      // other figures between, is passed, or what the page says after it would go before it.
      if (figure(entry)) { this.replace(index, newer(known, entry)); if (at >= 0 && index >= at && this.native.slice(at, index).every(figure)) at = index + 1; continue; }
      if (waiting.length) { this.insert(index, waiting); index += waiting.length; waiting = []; }
      this.replace(index, newer(known, this.honest(entry)));
      at = Math.max(at, index + 1);
    }
    this.insert(place === "above" ? 0 : this.native.length, waiting);
    this.settleInputs();
  }
  /** What the service process still remembers of the running Turn: the record may not have it yet. */
  mergeLive(live: SessionTimelinePage["live"]): void {
    const last = live.entries.findLastIndex(entry => this.byKey.has(entryKey(entry)));
    live.entries.forEach((entry, index) => {
      if (this.byKey.has(entryKey(entry))) this.take(entry);
      // Older ones that are not here belong above the window.
      else if (!(entry.state === "interrupted" && this.unfinished(entry)) && index > last && (last >= 0 || !this.native.length || entry.state === "running" || entry.turnId !== null && entry.turnId === live.activeTurnId)) this.insert(this.native.length, [entry]);
    });
    this.mergeTurns(live.turns.filter(turn => this.turns.has(turn.id) || this.native.some(entry => entry.turnId === turn.id)));
  }
  mergeTurns(turns: WorkspaceTurn[]): void {
    for (const turn of turns) {
      const known = this.turns.get(turn.id), next = known ? newerTurn(known, turn) : turn;
      if (next !== known) { this.turns.set(turn.id, next); this.dirtyTurns.add(turn.id); this.version += 1; }
      if (!ended(next.state) || known && ended(known.state)) continue;
      this.drop(entry => entry.turnId === turn.id && this.givenUp(entry));
      this.cutShort(turn.id);
      for (let index = this.native.length - 1; index >= 0; index -= 1) {
        const entry = this.native[index]!;
        if (entry.turnId === turn.id && entry.kind === "tool" && entry.state === "running") this.replace(index, this.honest(entry));
      }
    }
  }
  mergeSaved(messages: WorkspaceMessage[]): void {
    for (const message of messages) {
      const known = this.saved.get(message.id), next = known ? newer(known, message) as WorkspaceMessage : message;
      if (next !== known) { this.saved.set(message.id, next); this.dirty.add(message.id); this.removed.delete(message.id); this.version += 1; }
    }
    this.settleInputs();
  }
  /** A saved message whose native item is here is shown there. */
  private settleInputs(): void {
    if (!this.saved.size) return;
    for (const entry of this.native) {
      const id = inputIdOf(entry), key = `message:${id}`;
      if (id && this.saved.delete(key)) { this.dirty.delete(key); this.removed.add(key); this.version += 1; }
    }
  }
  /** Whether a message or direct input of this ID is here, and no longer waiting to be read. */
  shows(id: string): boolean {
    const saved = this.saved.get(`message:${id}`);
    return saved ? saved.state !== "pending" : this.native.some(entry => inputIdOf(entry) === id);
  }

  // ---- The event stream -----------------------------------------------------------------------------------------------------------

  /** One entry as it is now. */
  take(entry: WorkspaceEntry): void {
    const known = this.byKey.get(entryKey(entry));
    // One that was begun with meanwhile is not given up any more.
    if (this.givenUp(entry)) return this.drop(other => other === known && other.kind === "tool" && !!other.onlyWritten);
    if (known) this.replace(this.indexOf(known), newer(known, this.honest(entry))); else this.insert(this.native.length, [entry]);
  }
  /** False: a piece is missing, the timeline has to be read. Of what is partly here already only the rest is added. */
  append(frame: ChatDeltaEvent): boolean {
    const at = this.native.findLastIndex(entry => entry.id === frame.entryId), entry = this.native[at];
    if (!entry || !("body" in entry)) return false;
    // Cut by the service: reading it again brings no more, and the end of it comes whole.
    if (entry.truncated) return true;
    if (entry.body.length < frame.offset) return false;
    const rest = frame.text.slice(entry.body.length - frame.offset);
    if (rest) this.replace(at, { ...entry, body: entry.body + rest });
    return true;
  }

  // ---- In the order of the screen ---------------------------------------------------------------------------------------------------

  /**
   * Native entries Turn by Turn; each saved message where its Turn begins, or by its time. What no agent has read yet is last. `more`: there is
   * more above, so a message from before this stretch is left out until its place is here. `own`: shown apart, as sent and not read yet.
   */
  arranged(more: boolean, own: ReadonlySet<string>): WorkspaceEntry[] {
    const native = byTurn(this.native);
    if (!this.saved.size) return native;
    const first = new Map<string, number>(), times: string[] = [];
    let latest = "";
    native.forEach((entry, index) => {
      if (entry.turnId && !first.has(entry.turnId)) first.set(entry.turnId, index);
      const turn = entry.turnId ? this.turns.get(entry.turnId) : undefined, own = entry.occurredAt ?? turn?.startedAt ?? "";
      // What ran on after its Turn ended is timed when it ended; for placing what was said, it is no later than the Turn.
      const at = turn?.completedAt && own > turn.completedAt ? turn.completedAt : own;
      if (at > latest) latest = at;
      times.push(latest);
    });
    const start = native.findIndex((_, index) => times[index] !== ""), windowStart = start < 0 ? "" : times[start]!;
    /** The first native entry later than `at`. */
    const after = (at: string): number => { let low = 0, high = times.length; while (low < high) { const middle = (low + high) >> 1; if (times[middle]! > at) high = middle; else low = middle + 1; } return low; };
    const before = new Map<number, WorkspaceEntry[]>(), last: WorkspaceEntry[] = [], instead = new Map<number, WorkspaceEntry>();
    const messages = [...this.saved.values()].sort((a, b) => (a.occurredAt ?? "").localeCompare(b.occurredAt ?? "") || a.id.localeCompare(b.id));
    for (const message of messages) {
      const id = message.id.slice("message:".length);
      if (message.state === "pending") { if (!own.has(id)) last.push(message); continue; }
      const turnAt = message.turnId ? first.get(message.turnId) : undefined, at = message.occurredAt ?? "";
      if (more && (message.turnId ? turnAt === undefined && at < windowStart : at < windowStart)) continue;
      // Said into a running Turn by this person: the record has it as an input it cannot name yet.
      if (turnAt !== undefined && message.clientId === id) {
        const index = native.findIndex((entry, position) => position >= turnAt && entry.turnId === message.turnId && unresolved(entry) && !instead.has(position));
        if (index >= 0) { instead.set(index, message); continue; }
      }
      const index = turnAt !== undefined && message.clientId !== id ? turnAt : after(at), list = before.get(index);
      if (list) list.push(message); else before.set(index, [message]);
    }
    const result: WorkspaceEntry[] = [];
    native.forEach((entry, index) => { const list = before.get(index); if (list) result.push(...list); result.push(instead.get(index) ?? entry); });
    return [...result, ...before.get(native.length) ?? [], ...last];
  }
  /** The time of the oldest native entry here that has one. */
  oldestAt(): string | null {
    for (const entry of this.native) { const at = entry.occurredAt ?? (entry.turnId ? this.turns.get(entry.turnId)?.startedAt : null); if (at) return at; }
    return null;
  }
}
