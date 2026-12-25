/** What the right half of a Session's page shows when it is first looked at. */
import type { OwnSession, OwnSessionMode } from "@evoloop/contracts/own-sessions";
import type { SceneRange } from "@evoloop/contracts/scene";
import type { SceneTab } from "../session/slot";

/** The span that is listed and counted: what is not committed, and once there is none, all of the branch. What the person chose stays. */
export const shownRange = (chosen: SceneRange | null, uncommitted: number | undefined): SceneRange => chosen ?? (uncommitted === 0 ? "branch" : "uncommitted");

/** The first changed file that is still there. */
export const openFirst = (changed: ReadonlyArray<{ path: string; change: string | null }> | null): string | null =>
  changed?.find(file => file.change !== "deleted")?.path ?? null;

export const foldersOf = (path: string): string[] => path.split("/").slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join("/"));

/** One that only looks has nothing changed to show: it opens on the code. */
export const firstTab = (mode: OwnSessionMode, chosen: SceneTab | null): SceneTab => chosen ?? (mode === "look" ? "files" : "changes");

/** A team agent's Session is looked at, never written to here. One of one's own that only talks has nothing to change, and one that only looks commits nothing. */
export function tabsOf(own: Pick<OwnSession, "mode"> | null): SceneTab[] {
  if (!own) return ["preview", "changes", "files"];
  if (own.mode === "talk") return ["preview", "terminal", "files"];
  return own.mode === "look" ? ["preview", "changes", "terminal", "files"] : ["preview", "changes", "terminal", "files", "pr"];
}
