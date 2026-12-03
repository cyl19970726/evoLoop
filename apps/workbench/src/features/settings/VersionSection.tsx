// 线上版本 (docs/frontend/core-layout-design.md: what the platform maintains takes no place in a space): a section of 项目设置, opened from the settings
// menu, which shows the commit and build time on its entry. It was a folded line on 总览 until step 5. The version comes from GET /api/version.
import { api, errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { Facts, SettingsSection } from "../../shared/ui/SettingsParts";
import { ThirdPartyLicences } from "./ThirdPartyLicences";
import { NOT_REGISTERED, shortLocalTime, versionView } from "./versionPresentation";

/** The anchor of the section in 项目设置. */
export const versionAnchor = "settings-version";

/** One read shared by the menu entry and the section. */
export function useVersion(projectId: string, enabled = true) {
  return useProjectQuery(projectId, ["settings", "version"], signal => api().version(signal, projectId), { enabled, retry: false });
}

/**
 * What the menu entry says under 线上版本: the first eight characters of the commit and the build time. The service gives the build time, not a
 * release time, so the line says 构建. Unread is said as unread; an old version is never shown.
 */
export function versionLine(read: { isPending: boolean; isError?: boolean; data?: import("@evoloop/contracts/milestones").VersionInfo | undefined }): string {
  if (read.isPending) return "正在读取";
  const view = versionView(read.isError ? null : read.data ?? null);
  return view.readable ? `${view.commit} · 构建 ${view.builtAt}` : view.commit;
}

/**
 * The menu entry's line in its parts: the commit and the build time, or the whole line when there is no build time to show (正在读取, unread,
 * 未登记). The menu draws the word 构建 for screen readers only, and a build from another year as its day alone, so the line with its zone fits the
 * 300px menu in one line; `full` is the whole line (构建, the year and the minute), the entry's hint.
 */
export function versionParts(read: Parameters<typeof versionLine>[0], now: number = Date.now()): ({ commit: string; built: string } | { line: string }) & { full: string } {
  const full = versionLine(read);
  const view = read.isPending ? null : versionView(read.isError ? null : read.data ?? null, now);
  const built = view?.readable && view.builtAt !== NOT_REGISTERED ? shortLocalTime(read.data?.builtAt, now) : null;
  return view && built ? { commit: view.commit, built, full } : { line: full, full };
}

export function VersionSection({ projectId }: { projectId: string }) {
  const version = useVersion(projectId);
  // A reread that failed shows nothing of the answer before it: the version on screen is the one just read, or 未读到.
  const v = versionView(version.isError ? null : version.data ?? null);
  return <div id={versionAnchor} className="scroll-mt-4"><SettingsSection title="线上版本">
    <div data-settings-version="" className="flex flex-col gap-2">
      {version.isPending ? <p className="text-caption text-muted-foreground" role="status">正在读取版本…</p> : <Facts rows={[
        ["源码提交", v.readable ? <code key="c" className="rounded-sm bg-field px-1.5 font-mono text-caption">{v.commit}</code> : v.commit],
        ["构建时间", v.builtAt],
        ["启动时间", v.startedAt],
      ]} />}
      {version.isError && <p className="text-caption text-muted-foreground" role="status">版本接口这次没有读到（{errorText(version.error)}）；不显示旧版本。</p>}
      <p className="m-0 flex flex-wrap gap-x-3 text-caption">{v.links.map(link => <a key={link.href} className="text-primary hover:underline" href={link.href} target="_blank" rel="noreferrer">{link.label}</a>)}</p>
      <p className="text-caption text-muted-foreground">服务给的是构建时间，不是发布时间。</p>
      {/* The fonts' licence travels with them: a quiet link at the section's foot, not a place of its own. */}
      <p className="m-0 text-caption"><ThirdPartyLicences /></p>
    </div>
  </SettingsSection></div>;
}
