/** What became of a picture the agent had drawn, in words. */
import type { WorkspaceEntry, WorkspaceRecord, WorkspaceState } from "@evoloop/contracts/session-timeline";
import { readTime, type Zone } from "../../../shared/day";

/** A picture the agent draws. */
export const isDrawing = (entry: WorkspaceEntry): entry is WorkspaceRecord & { label: "Image generation" } => entry.kind === "notice" && entry.label === "Image generation";

export type Drawn = { words: string; look: "plain" | "running" | "failed" };

const stopped: ReadonlySet<WorkspaceState> = new Set(["failed", "interrupted", "declined"]);

/**
 * `turn`: how its Turn stands, null where that has not been read. A drawing begun in one that stopped will not be finished. One that got done waited
 * for its picture, so how that came out was missed, and neither is said; nor is it of a Turn not known to go on or to have stopped. Nothing is said to be
 * going on without a connection.
 */
export function drawn(entry: Pick<WorkspaceRecord, "state" | "drawFailure" | "media">, turn: WorkspaceState | null, offline: boolean, zone: Zone, now?: number): Drawn {
  if (entry.state === "failed") {
    const why = entry.drawFailure, until = why?.resetsAt && zone ? `，${readTime(why.resetsAt, zone, now)} 恢复` : "";
    return { words: why?.reason === "usage_limit" ? `没画成：画图的额度用完了${until}` : "没画成：画图的服务没说原因", look: "failed" };
  }
  if (entry.state === "completed" || entry.media?.length) return { words: "画了一张图", look: "plain" };
  if (entry.state === "running" && turn && stopped.has(turn)) return { words: "没画成：还没画完，这一轮就停了", look: "failed" };
  if (entry.state === "running" && turn === "running" && !offline) return { words: "正在画图", look: "running" };
  return { words: "画图：不知道画成没有", look: "plain" };
}
