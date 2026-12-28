/** What became of a picture the agent had drawn, in words. */
import type { WorkspaceRecord } from "@evoloop/contracts/session-timeline";
import { readTime, type Zone } from "../../../shared/day";

export type Drawn = { words: string; look: "plain" | "running" | "failed" };

/** `live`: nothing says that its Turn is over. A drawing begun in one that is over will not be finished. */
export function drawn(entry: Pick<WorkspaceRecord, "state" | "drawFailure" | "media">, live: boolean, zone: Zone, now?: number): Drawn {
  if (entry.state === "failed") {
    const why = entry.drawFailure, until = why?.resetsAt && zone ? `，${readTime(why.resetsAt, zone, now)} 恢复` : "";
    return { words: why?.reason === "usage_limit" ? `没画成：画图的额度用完了${until}` : "没画成：画图的服务没说原因", look: "failed" };
  }
  if (entry.state === "running") return live ? { words: "正在画图", look: "running" } : { words: "没画成：还没画完，这一轮就停了", look: "failed" };
  return { words: entry.state === "completed" || entry.media?.length ? "画了一张图" : "画图，没说画成没有", look: "plain" };
}
