// What 线上版本 says (项目设置 and the settings menu, VersionSection.tsx; it was a line on 总览 until step 5). Missing data is said as missing ("未登记", "版本未读到"); nothing is guessed or kept
// from an earlier read. Links point at public pages only.
import type { VersionInfo } from "@evoloop/contracts/milestones";

export const repoBase = "https://github.com/cyl19970726/evoLoop";
export const NOT_REGISTERED = "未登记";
export const VERSION_UNREAD = "版本未读到";

/** A time to the minute in UTC, or null when the answer carries no readable time there (the entry is on every page: a malformed answer must not throw). */
const minute = (value: unknown): string | null => {
  const at = typeof value === "string" ? new Date(value) : null;
  return at && !Number.isNaN(at.getTime()) ? `${at.toISOString().slice(0, 16).replace("T", " ")} UTC` : null;
};

export interface VersionView {
  readable: boolean;
  commit: string; builtAt: string; startedAt: string;
  links: Array<{ label: string; href: string }>;
}
/** The version block. No commit means the version was not read: both the commit and the build time say so, never an old value. */
export function versionView(info: VersionInfo | null): VersionView {
  const roadmap = { label: "路线图“当前基线”", href: `${repoBase}/blob/main/docs/roadmap.md#当前基线` };
  const deploy = { label: "部署文档", href: `${repoBase}/blob/main/docs/development/local-run.md` };
  const commit = info && typeof info.commit === "string" ? info.commit : "";
  if (!info || !commit) return { readable: false, commit: VERSION_UNREAD, builtAt: VERSION_UNREAD, startedAt: (info ? minute(info.startedAt) : null) ?? VERSION_UNREAD, links: [roadmap, deploy] };
  return { readable: true, commit: commit.slice(0, 7), builtAt: (info.builtAt ? minute(info.builtAt) : null) ?? NOT_REGISTERED, startedAt: minute(info.startedAt) ?? VERSION_UNREAD,
    links: [{ label: "这个提交（公开仓库）", href: `${repoBase}/commit/${commit}` }, roadmap, deploy] };
}
