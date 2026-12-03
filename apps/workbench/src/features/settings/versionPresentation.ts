// What 线上版本 says (项目设置 and the settings menu, VersionSection.tsx; it was a line on 总览 until step 5). Missing data is said as missing ("未登记", "版本未读到"); nothing is guessed or kept
// from an earlier read. Links point at public pages only.
import type { VersionInfo } from "@evoloop/contracts/milestones";

export const repoBase = "https://github.com/cyl19970726/evoLoop";
export const NOT_REGISTERED = "未登记";
export const VERSION_UNREAD = "版本未读到";

/**
 * A time to the minute in the reader's own time with its zone written out, the same in the settings menu and in 项目设置 (a phone has no hover to
 * tell the zone): "11-09 11:00 UTC+8", with the year only when it is not this year's ("2025-12-31 23:50 UTC+8"). Null when the answer carries no
 * readable time there (the entry is on every page: a malformed answer must not throw).
 */
export function localMinute(value: unknown, now: number = Date.now()): string | null {
  const at = typeof value === "string" ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  const year = at.getFullYear() === new Date(now).getFullYear() ? "" : `${at.getFullYear()}-`;
  return `${year}${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())} ${zoneOf(at)}`;
}
/**
 * The same time where a line has no room for a year and a clock (the settings menu): this year's to the minute, as localMinute writes it; another
 * year's as its day with the zone ("2025-12-31 UTC+8"), the minute left to the full line.
 */
export function shortLocalTime(value: unknown, now: number = Date.now()): string | null {
  const full = localMinute(value, now);
  return full && /^\d{4}-/.test(full) ? full.replace(/ \d{2}:\d{2} /, " ") : full;
}
/** The zone a local time is in, as UTC and its offset: UTC+8, UTC-5, UTC+5:30; UTC itself for none. */
function zoneOf(at: Date): string {
  const east = -at.getTimezoneOffset();
  if (!east) return "UTC";
  const hours = Math.floor(Math.abs(east) / 60), minutes = Math.abs(east) % 60;
  return `UTC${east > 0 ? "+" : "-"}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
}

export interface VersionView {
  readable: boolean;
  commit: string; builtAt: string; startedAt: string;
  links: Array<{ label: string; href: string }>;
}
/** The version block. No commit means the version was not read: both the commit and the build time say so, never an old value. */
export function versionView(info: VersionInfo | null, now: number = Date.now()): VersionView {
  const minute = (value: unknown) => localMinute(value, now);
  const roadmap = { label: "路线图“当前基线”", href: `${repoBase}/blob/main/docs/roadmap.md#当前基线` };
  const deploy = { label: "部署文档", href: `${repoBase}/blob/main/docs/development/local-run.md` };
  const commit = info && typeof info.commit === "string" ? info.commit : "";
  if (!info || !commit) return { readable: false, commit: VERSION_UNREAD, builtAt: VERSION_UNREAD, startedAt: (info ? minute(info.startedAt) : null) ?? VERSION_UNREAD, links: [roadmap, deploy] };
  return { readable: true, commit: commit.slice(0, 8), builtAt: (info.builtAt ? minute(info.builtAt) : null) ?? NOT_REGISTERED, startedAt: minute(info.startedAt) ?? VERSION_UNREAD,
    links: [{ label: "这个提交（公开仓库）", href: `${repoBase}/commit/${commit}` }, roadmap, deploy] };
}
