/** What became of a picture the agent had drawn, in words. */
import type { WorkspaceRecord, WorkspaceState } from "@evoloop/contracts/session-timeline";
import { readTime, type Zone } from "../../../shared/day";

export type Drawn = { words: string; look: "plain" | "running" | "failed" };

const over: ReadonlySet<WorkspaceState> = new Set(["completed", "failed", "interrupted", "declined"]);

/**
 * `turn`: how its Turn stands, null where that has not been read. A drawing begun in one that is over will not be finished; of one not known to go on
 * or to be over, neither is said, and nothing is said to be going on without a connection.
 */
export function drawn(entry: Pick<WorkspaceRecord, "state" | "drawFailure" | "media">, turn: WorkspaceState | null, offline: boolean, zone: Zone, now?: number): Drawn {
  if (entry.state === "failed") {
    const why = entry.drawFailure, until = why?.resetsAt && zone ? `，${readTime(why.resetsAt, zone, now)} 恢复` : "";
    return { words: why?.reason === "usage_limit" ? `没画成：画图的额度用完了${until}` : "没画成：画图的服务没说原因", look: "failed" };
  }
  if (entry.state === "completed" || entry.media?.length) return { words: "画了一张图", look: "plain" };
  if (entry.state === "running" && turn && over.has(turn)) return { words: "没画成：还没画完，这一轮就结束了", look: "failed" };
  if (entry.state === "running" && turn === "running" && !offline) return { words: "正在画图", look: "running" };
  return { words: "画图：不知道画成没有", look: "plain" };
}
