import type { WorkspaceEntry, WorkspaceRuntimeUpdate, WorkspaceTurn } from "@evoloop/contracts/session-timeline";

/** The same limit as a timeline entry's body (session-timeline). */
export const LIVE_TEXT_CHARS = 16_000;
const SESSIONS = 64, ENTRIES = 128;

/** What the runtime reported, before it is cut to a reader. The entry is the raw one: only `publicEntry` may turn it into something to send. */
export type LiveChat = { projectId: string; sessionId: string } & (
  { kind: "delta"; turnId: string; entryId: string; channel: "text" | "reasoning"; offset: number; text: string }
  | { kind: "item"; entry: WorkspaceEntry }
  | { kind: "turn"; turn: WorkspaceTurn }
  | { kind: "reset" });
export interface LiveChatSource {
  onWorkspaceUpdate(listener: (event: WorkspaceRuntimeUpdate) => void): () => void;
  onWorkspaceDisconnect(listener: (reason: string) => void): () => void;
}
interface SessionLive { projectId: string; sessionId: string; entries: Map<string, WorkspaceEntry> }
type Delta = Extract<LiveChat, { kind: "delta" }>;

/**
 * Chat as it is produced, kept in this process only. It remembers the unfinished entries (with their text so far), so a client that connects in
 * the middle of an answer gets the whole of it, and puts the length before each delta on it, so a client can tell a missing piece from a repeat.
 * Text goes out at once; what follows within `coalesceMs` is joined, so a fast model does not become a frame per token.
 */
export class LiveChatFeed {
  private readonly sessions = new Map<string, SessionLive>();
  private readonly listeners = new Set<(event: LiveChat) => void>();
  private readonly waiting = new Map<string, Delta>();
  private timer: NodeJS.Timeout | null = null;
  private readonly detach: Array<() => void> = [];

  constructor(source?: LiveChatSource, private readonly coalesceMs = 30) {
    if (source) this.detach.push(source.onWorkspaceUpdate(event => this.accept(event)), source.onWorkspaceDisconnect(() => this.disconnected()));
  }
  subscribe(listener: (event: LiveChat) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  /** The unfinished entries of a project, oldest first, each with its whole text so far. */
  running(projectId: string): Array<Extract<LiveChat, { kind: "item" }>> {
    this.flush();
    return [...this.sessions.values()].filter(s => s.projectId === projectId)
      .flatMap(s => [...s.entries.values()].map(entry => ({ kind: "item" as const, projectId, sessionId: s.sessionId, entry })));
  }
  close(): void { for (const off of this.detach) off(); if (this.timer) clearTimeout(this.timer); this.timer = null; this.waiting.clear(); this.listeners.clear(); this.sessions.clear(); }

  private emit(event: LiveChat): void { for (const listener of [...this.listeners]) listener(event); }
  private flush(): void { const due = [...this.waiting.values()]; this.waiting.clear(); for (const delta of due) this.emit(delta); }
  private delta(event: Delta): void {
    if (!this.listeners.size) return;
    if (!this.timer) { this.emit(event); this.window(); return; }
    const key = `${event.sessionId}\n${event.entryId}`, held = this.waiting.get(key);
    if (held) held.text += event.text; else this.waiting.set(key, { ...event });
  }
  private window(): void {
    this.timer = setTimeout(() => { this.timer = null; if (this.waiting.size) { this.flush(); this.window(); } }, this.coalesceMs);
    this.timer.unref();
  }
  private session(event: WorkspaceRuntimeUpdate): SessionLive {
    const key = `${event.projectId}\n${event.sessionId}`;
    const found = this.sessions.get(key) ?? { projectId: event.projectId, sessionId: event.sessionId, entries: new Map<string, WorkspaceEntry>() };
    this.sessions.delete(key); this.sessions.set(key, found);
    while (this.sessions.size > SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
    return found;
  }
  private accept(event: WorkspaceRuntimeUpdate): void {
    if (!event.projectId || !event.sessionId) return;
    const session = this.session(event), scope = { projectId: event.projectId, sessionId: event.sessionId };
    if (event.kind === "reset") { this.flush(); session.entries.clear(); this.emit({ ...scope, kind: "reset" }); return; }
    if (event.kind === "turn") {
      this.flush();
      if (event.turn.state !== "running") for (const [id, entry] of session.entries) if (entry.turnId === event.turn.id) session.entries.delete(id);
      this.emit({ ...scope, kind: "turn", turn: event.turn });
      return;
    }
    if (event.kind === "entry") {
      // A person's words come from the saved message or direct input, where their sender is known.
      if (event.entry.kind === "message" && event.entry.role === "input") return;
      this.flush();
      const old = session.entries.get(event.entry.id);
      const entry = withFullText(event.entry, old);
      if (entry.state === "running") {
        session.entries.set(entry.id, entry);
        while (session.entries.size > ENTRIES) session.entries.delete(session.entries.keys().next().value!);
      } else session.entries.delete(entry.id);
      this.emit({ ...scope, kind: "item", entry });
      return;
    }
    if (event.kind === "output-delta") return; // Command output is not pushed; its step's start and end are.
    const old = [...session.entries.values()].find(e => e.turnId === event.turnId && e.nativeItemId === event.itemId);
    if (!old || !event.turnId) return;
    if (event.kind === "reasoning-delta") {
      if (old.kind !== "reasoning" || old.source === "summary" && event.source === "raw") return;
      if (old.source !== event.source || !old.readable) {
        // The first readable text, or a summary taking over from raw text: the entry itself changes, so it is sent whole.
        const kept = old.source === event.source ? old.body : "";
        const entry = { ...old, source: event.source, readable: true, unavailableReason: null, ...cut(kept + event.delta, event.truncated === true), observedAt: event.observedAt };
        this.flush(); session.entries.set(old.id, entry); this.emit({ ...scope, kind: "item", entry });
        return;
      }
    } else if (old.kind !== "message" || old.role !== "assistant") return;
    if (old.truncated) return; // A hole after the cut would make the next offset a lie.
    const next = cut(old.body + event.delta, event.truncated === true);
    const entry = { ...old, ...next, observedAt: event.observedAt };
    session.entries.set(old.id, entry);
    // No more deltas follow a cut, so the entry goes out whole: its `truncated` tells the client why the text stands still and where the rest is.
    if (next.truncated) { this.flush(); this.emit({ ...scope, kind: "item", entry }); return; }
    const text = next.body.slice(old.body.length);
    if (text) this.delta({ ...scope, kind: "delta", turnId: event.turnId, entryId: old.id, channel: event.kind === "text-delta" ? "text" : "reasoning", offset: old.body.length, text });
  }
  private disconnected(): void {
    this.flush();
    for (const { projectId, sessionId } of this.sessions.values()) this.emit({ projectId, sessionId, kind: "reset" });
    this.sessions.clear();
  }
}
const cut = (text: string, truncated: boolean) => ({ body: text.slice(0, LIVE_TEXT_CHARS), truncated: truncated || text.length > LIVE_TEXT_CHARS });
/** The runtime reports a finished answer cut at 4 KB. The text that streamed is the same answer in full, so it must not shrink on the screen. */
function withFullText(entry: WorkspaceEntry, old: WorkspaceEntry | undefined): WorkspaceEntry {
  if (!entry.truncated || !old || entry.kind !== old.kind || !("body" in entry) || !("body" in old) || old.body.length <= entry.body.length || !old.body.startsWith(entry.body)) return entry;
  return { ...entry, body: old.body, truncated: old.truncated };
}
