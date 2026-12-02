// Reads behind the stage views. Their query keys start with "journey" so a reread of 目标与里程碑 (or any write in the project) refreshes them with the rest.
import type { StatusTone } from "@evoloop/ui";
import { api } from "../../shared/api";
import { stageLabel, statusTone } from "./stagesPresentation";
import { useProjectQuery } from "../../shared/query";

const key = "journey";

/** This browser's time zone, sent with the stage projection so "已到期待回看" counts the day where the reader is. */
export const browserTimeZone = (): string | undefined => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } };

/** The stages with short name, due date, how to tell it is reached, task counts and status: the overview's 里程碑 block, 目标与里程碑 and the new-task stage select all read it. */
export function useStageProjection(projectId: string, enabled = true) {
  return useProjectQuery(projectId, [key, "stage-projection"], async signal => {
    const value = await api().stageProjection(projectId, signal, browserTimeZone());
    // An answer without its list of stages is a failed read, said as such by every view; it is never drawn as "no milestones" and never breaks 今天.
    if (!value || !Array.isArray(value.stages)) throw new Error("里程碑响应不完整");
    return value;
  }, { enabled });
}
/** The verification ladder (M0 …). Its own query, so an unreadable ladder never hides the stages. */
export function useLadder(projectId: string, enabled = true) {
  return useProjectQuery(projectId, [key, "ladder"], signal => api().ladder(projectId, signal), { enabled, retry: false });
}

/**
 * The status word to show for a stage on pages that list stages by their own record (目标与里程碑's side list, the chosen stage's facts): the service's `statusLabel`
 * from the stage projection, so one stage never carries two different words. A stage the projection does not list reads 状态未读到 (never an old lifecycle word).
 */
export function useStageStatusOf(projectId: string): (stage: { id: string; state: "proposed" | "active" | "reviewed" }) => { tone: StatusTone; label: string } {
  const query = useStageProjection(projectId);
  const projection = query.data;
  return stage => {
    const read = projection?.stages.find(item => item.id === stage.id);
    if (read) return { tone: statusTone[read.status], label: read.statusLabel };
    // Still reading says so; a read that failed says it was not read, never "reading" for good.
    return projection ? { tone: "unknown", label: "状态未读到" } : query.isError ? { tone: "unknown", label: "状态没有读到" } : { tone: "unknown", label: "读取中" };
  };
}

/** The left-column label of a stage: "短名 · 到期日", from the stage projection (an old stage without a short name keeps the first line of its text). */
export function useStageLabelOf(projectId: string, active = true): (stage: { id: string; deliverable: string }) => ReturnType<typeof stageLabel> {
  const projection = useStageProjection(projectId, active).data;
  return stage => stageLabel(projection?.stages.find(item => item.id === stage.id), stage);
}
