/** Whether the page in the preview is older than what a Turn changed (session/edited.ts), and what to do about it. */
import { stuckPage } from "../../../shared/preview-state";
import type { Edited } from "../session/edited";

/** What was done for the latest change seen: the page read again, or only the button marked. */
export interface Done { reloaded: number | null; marked: number | null }

export const latestOf = (edits: readonly Edited[]): number => edits.reduce((best, edit) => Math.max(best, edit.at), 0);

/**
 * `reload`: read it again, which keeps the place. `mark`: somebody is at it (picking in it, something picked and not yet sent, clicked in since
 * a Turn it has not seen began) or has typed in the page that stands there, or it does not answer, so only the button says so. `maybe`: the button says it may be behind, nobody
 * being able to tell whether files changed. `held` is picking, or picked and not sent.
 */
export function stale(edits: readonly Edited[], page: { state: "loading" | "ready" | "failed"; loadedAt: number | null; usedAt: number | null; typedAt: number | null; message: string | null } | null,
  held: boolean, done: Done): "reload" | "mark" | "maybe" | null {
  if (!page || page.state !== "ready" || page.loadedAt === null) return null;
  const loaded = page.loadedAt, unseen = edits.filter(edit => edit.at > loaded);
  if (!unseen.length) return null;
  if (unseen.every(edit => edit.unsure)) return "maybe";
  const at = latestOf(unseen), used = page.usedAt ?? 0;
  if (held || page.typedAt || page.message === stuckPage || done.marked === at || used >= Math.min(...unseen.map(edit => edit.since))) return "mark";
  // Marked for an earlier change and not read again since: what they did in it is still there to lose.
  if (done.marked !== null && loaded < done.marked && used > loaded) return "mark";
  return done.reloaded === at ? null : "reload";
}
