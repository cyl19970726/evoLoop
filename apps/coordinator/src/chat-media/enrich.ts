import type { WorkspaceEntry, WorkspaceRecord, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { SessionMediaService } from "./media.js";
import type { TurnDiffService } from "./diffs.js";
import { toRef, type PublishedPagesService } from "./pages.js";

export interface EnrichInput {
  projectId: string; sessionId: string; title: string; entries: WorkspaceEntry[]; turns: WorkspaceTurn[];
  /**
   * Published pages are woven in: for the newest slice all made since its first entry, for an older one those made since its own first entry
   * and before the newer slices began. Slices read one after another so have each of them once, also one made between two slices.
   * Null: none (live reads).
   */
  pages: "latest" | "slice" | null;
  /** For an older slice, where the newer ones began: the `from` of the one read before it. Absent: not known, and nothing after the slice's last entry is given. */
  before?: number | undefined;
  /** Nothing older follows: what was made before the first entry is given too. */
  last?: boolean;
}
/** What the timeline adds from this module's tables: media on entries, a diff summary on Turns, "it drew this" entries. Readers are checked by the caller. */
export class TimelineEnricher {
  constructor(private readonly deps: { media?: SessionMediaService; diffs?: TurnDiffService; pages?: PublishedPagesService }) {}
  /** `from`: every published page made since then has been given, by this slice or a newer one. */
  async enrich(i: EnrichInput): Promise<{ entries: WorkspaceEntry[]; turns: WorkspaceTurn[]; from?: number }> {
    let entries = i.entries, turns = i.turns, from = i.before;
    if (this.deps.media) entries = await this.deps.media.decorate(i.projectId, i.sessionId, entries);
    if (this.deps.diffs && turns.length) {
      const sums = await this.deps.diffs.summaries(i.projectId, i.sessionId, turns.map(t => t.id));
      if (sums.size) turns = turns.map(t => sums.has(t.id) ? { ...t, diffSummary: sums.get(t.id)! } : t);
    }
    if (this.deps.pages && i.pages) {
      const stamps = entries.flatMap(e => e.occurredAt ? [Date.parse(e.occurredAt)] : []).filter(Number.isFinite);
      const before = i.pages === "latest" ? Infinity : i.before ?? (stamps.length ? Math.max(...stamps) + 1 : Infinity);
      // An older slice without any time cannot say where it begins: it gives none, and leaves them to the next one.
      const lo = i.last ? 0 : stamps.length ? Math.min(...stamps) : i.pages === "latest" ? 0 : Infinity;
      const pages = (await this.deps.pages.forSession(i.projectId, i.sessionId)).filter(p => { const t = Date.parse(p.createdAt); return t >= lo && t < before; });
      const reached = Math.min(lo, before);
      from = Number.isFinite(reached) ? reached : undefined;
      if (pages.length) {
        const made: WorkspaceRecord[] = pages.map(p => ({
          id: `page:${p.id}`, turnId: p.turnId, nativeItemId: null, nativeKind: "publishedPage",
          author: { kind: "session", id: i.sessionId, label: i.title }, origin: null, occurredAt: p.createdAt, observedAt: p.createdAt,
          freshness: "persisted", truncated: false, order: { kind: "saved-message", key: `page:${p.id}`, position: null, generation: null },
          kind: "notice", label: "Page", body: "", state: "completed", page: toRef(p) }));
        // The slice is chronological when its first and last timestamps say so; each page goes before the first entry that is later than it.
        const asc = stamps.length < 2 || Date.parse(entries.find(e => e.occurredAt)?.occurredAt ?? "") <= Date.parse([...entries].reverse().find(e => e.occurredAt)?.occurredAt ?? "");
        const out = [...entries];
        for (const page of made) {
          const t = Date.parse(page.occurredAt!);
          const at = asc ? out.findIndex(e => e.occurredAt && Date.parse(e.occurredAt) > t) : out.findIndex(e => e.occurredAt && Date.parse(e.occurredAt) < t);
          if (at < 0) { if (asc) out.push(page); else out.unshift(page); } else out.splice(at, 0, page);
        }
        entries = out;
      }
    }
    return { entries, turns, ...from === undefined ? {} : { from } };
  }
}
