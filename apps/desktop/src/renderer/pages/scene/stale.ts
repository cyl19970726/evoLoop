/** Whether the page in the preview is older than what a Turn last changed (session/edited.ts), and what to do about it. */
import type { Edited } from "../session/edited";

/** What has been done for a change, by its time: read again once; or marked, and then it stays the person's to read again. */
export interface Done { reloaded: number | null; marked: number | null }

/**
 * `reload`: read it again, which keeps the place. `mark`: somebody is at it (picking in it, something picked and not yet sent, or clicked or typed
 * in since the Turn began), so only the button says so. `held` is the first two.
 */
export function stale(edited: Edited | null, page: { state: "loading" | "ready" | "failed"; loadedAt: number | null; usedAt: number | null } | null, held: boolean, done: Done): "reload" | "mark" | null {
  if (!edited || !page || page.state !== "ready" || page.loadedAt === null || page.loadedAt >= edited.at) return null;
  if (held || done.marked === edited.at || (page.usedAt ?? 0) >= edited.since) return "mark";
  // Marked for an earlier change and not read again since: what they did in it is still there to lose.
  if (done.marked !== null && page.loadedAt < done.marked && (page.usedAt ?? 0) > page.loadedAt) return "mark";
  return done.reloaded === edited.at ? null : "reload";
}
