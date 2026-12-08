import type { ScheduleRevision, ScheduleRule } from "@evoloop/contracts/scheduling";
import { request } from "./api";

export function scheduleRevisions(token: string, projectId: string, scheduleId: string) {
  return request<ScheduleRevision[]>(token, `/api/projects/${encodeURIComponent(projectId)}/schedules/${encodeURIComponent(scheduleId)}/revisions`, 15000);
}

export const utcInstant = (value: string): string => new Date(value).toISOString().replace("T", " ").replace(/\.000Z$/, " UTC").replace(/Z$/, " UTC");
export function scheduleRuleLabel(rule: ScheduleRule, timezone?: string): string {
  if (rule.kind === "once") return `仅一次 · ${utcInstant(rule.atUtc)}`;
  if (rule.kind === "interval") return `从 ${utcInstant(rule.anchorUtc)} 起，每 ${rule.everyMinutes} 分钟`;
  return `每天 ${rule.localTime}（${timezone ?? "定义时区"} 当地时间）`;
}

/** The address of one timed Task on 日程 (`/schedules?timing=<首个 Task>`), which a link back from its task leads to. */
export function timingHref(projectId: string, rootTaskId: string): string {
  return `/p/${projectId}/schedules?${new URLSearchParams({ timing: rootTaskId })}`;
}
