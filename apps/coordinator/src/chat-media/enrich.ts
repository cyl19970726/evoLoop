import type { WorkspaceEntry, WorkspaceRecord, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { SessionMediaService } from "./media.js";
import type { TurnDiffService } from "./diffs.js";
import { toRef, type PublishedPagesService } from "./pages.js";

/** All published pages made from `from` until `at` (when the newest slice was read) have been given. */
export interface GivenPages { from: number; at: number }
export interface EnrichInput {
  projectId: string; sessionId: string; title: string; entries: WorkspaceEntry[]; turns: WorkspaceTurn[];
  /**
   * Published pages are woven in: for the newest slice all made since it begins, for an older one those made since that one begins and not given yet.
   * Slices read one after another so have each of them once, also one made between two slices. Null: none (live reads).
   */
  pages: "latest" | "slice" | null;
  /** For an older slice, what the ones read before it have given. Absent: not known, and nothing after the slice's last known time is given. */
  given?: GivenPages | undefined;
  /** Nothing older follows: what was made before the first entry is given too. */
  last?: boolean;
}
/** What the timeline adds from this module's tables: media on entries, a diff summary on Turns, "it drew this" entries. Readers are checked by the caller. */
export class TimelineEnricher {
  constructor(private readonly deps: { media?: SessionMediaService; diffs?: TurnDiffService; pages?: PublishedPagesService }) {}
  async enrich(i: EnrichInput): Promise<{ entries: WorkspaceEntry[]; turns: WorkspaceTurn[]; given?: GivenPages | undefined }> {
    let entries = i.entries, turns = i.turns, given = i.given;
    if (this.deps.media) entries = await this.deps.media.decorate(i.projectId, i.sessionId, entries);
    if (this.deps.diffs && turns.length) {
      const sums = await this.deps.diffs.summaries(i.projectId, i.sessionId, turns.map(t => t.id));
      if (sums.size) turns = turns.map(t => sums.has(t.id) ? { ...t, diffSummary: sums.get(t.id)! } : t);
    }
    if (this.deps.pages && i.pages) {
      const stamps = entries.flatMap(e => e.occurredAt ? [Date.parse(e.occurredAt)] : []).filter(Number.isFinite);
      // Claude gives a time only to the words that began a Turn. A slice that begins further on in it counts from the start of that Turn: what was made in the
      // Turn before this slice comes with it, and not lost, or with an older slice after a newer reading had it.
      const first = entries[0], begun = first && !first.occurredAt ? Date.parse(turns.find(t => t.id === first.turnId)?.startedAt ?? "") : NaN;
      if (Number.isFinite(begun)) stamps.push(begun);
      const latest = i.pages === "latest", now = Date.now(), end = stamps.length ? Math.max(...stamps) : -Infinity;
      // Without any time an older slice cannot say where it begins: it gives none, and leaves them to the next one.
      const lo = i.last ? 0 : stamps.length ? Math.min(...stamps) : latest ? 0 : Infinity;
      const pages = (await this.deps.pages.forSession(i.projectId, i.sessionId)).filter(p => {
        const t = Date.parse(p.createdAt);
        // Said since the newest slice was read, an entry may be in this one by now (Claude counts its slices from the end): so may a page.
        return t >= lo && (latest || !!given && (t < given.from || t >= given.at && t <= end) || !given && t <= end);
      });
      if (latest) given = { from: lo, at: now };
      else if (lo !== Infinity) given = { from: Math.min(lo, given?.from ?? lo), at: given?.at ?? now };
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
    return { entries, turns, given };
  }
}
