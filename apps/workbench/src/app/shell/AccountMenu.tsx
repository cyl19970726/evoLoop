// 设置菜单 (the drawing SettingsE) and the words about what the person may write. It opens from the sidebar's account row, from the avatar of the
// collapsed sidebar and from 我的 on the phone's tab bar.
import * as React from "react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSegment, DropdownMenuSegmented, DropdownMenuSeparator, DropdownMenuTrigger,
  Icon, IconTile, PersonAvatar, StatusDot, cn, type IconName, type StateTone, type Tone,
} from "@evoloop/ui";
import { href, type Route, type Section } from "../../shared/routes";
import { defaultThemePreference, readThemePreference, setThemePreference, subscribeTheme, themeLabels } from "../../shared/theme";
import { navigate } from "../../shared/navigation";
import { useVersion, versionAnchor, versionParts } from "../../features/settings/VersionSection";
import { useProjectQuery } from "../../shared/query";
import { runtimeClient } from "../../shared/runtimeClient";
import { useCollaborationSwitch } from "../../shared/collaborationSwitch";
import { accountMenuNavigation, listedEntries } from "./spaces";

export interface AccountMenuProps { route: Route; projectId: string; projectTitle: string; actor: string; permissions: readonly string[]; logout(): void; trigger: React.ReactElement }

const permissionLabel: Record<string, string> = { task: "任务", document: "文档", session: "Session", management: "项目管理" };
export const permissionText = (permissions: readonly string[]) =>
  permissions.length ? `可写：${permissions.map(permission => permissionLabel[permission] ?? permission).join("、")}` : "只读";
/**
 * The one short line under the person's name (the drawings write the role there): 项目管理 when the person may manage the project, else a
 * short form of what they may write. The full list stays in the row's title and in the settings menu's head.
 */
export function roleText(permissions: readonly string[]): string {
  if (permissions.includes("management")) return permissionLabel.management!;
  if (!permissions.length) return "只读";
  const labels = permissions.map(permission => permissionLabel[permission] ?? permission);
  const joined = labels.join("、");
  return joined.length <= 6 ? `可写${joined}` : `可写${labels[0]}等 ${labels.length} 项`;
}

/** 外观: 跟随系统 / 浅色 / 深色, this browser's own preference (shared/theme.ts); in the settings menu, so it is on every page. One three-part segmented control. */
function ThemeChoice() {
  const preference = React.useSyncExternalStore(subscribeTheme, readThemePreference, () => defaultThemePreference);
  return <div className="flex flex-col gap-2 px-2 pb-1.5 pt-1.5" data-theme-choice="">
    <span className="flex items-center gap-2 text-label text-text-secondary" aria-hidden="true"><Icon name="palette" size={18} />外观</span>
    <DropdownMenuSegmented aria-label="外观" value={preference} onValueChange={value => setThemePreference(value as ThemePreferenceValue)}>
      {(["system", "light", "dark"] as const).map(value => <DropdownMenuSegment key={value} value={value}>{themeLabels[value]}</DropdownMenuSegment>)}
    </DropdownMenuSegmented>
  </div>;
}
type ThemePreferenceValue = Parameters<typeof setThemePreference>[0];

/** Each entry of the settings menu is a coloured icon tile, as the drawings give each its own form. */
const accountMenuTiles: Partial<Record<Section, { icon: IconName; tone: Tone }>> = {
  settings: { icon: "sliders", tone: "blue" }, runtime: { icon: "plug", tone: "teal" },
  connectors: { icon: "chats", tone: "green" }, collaboration: { icon: "receipt", tone: "violet" },
};
// The menu's tiles tint towards the menu's own surface (the drawing mixes with --card), and 切换项目 is the muted grey, not the idle one.
const menuTile = (icon: IconName, tone: Tone, color?: string) => <IconTile tone={tone} size={28} icon={<Icon name={icon} size={18} />}
  style={{ ...color ? { "--tone": color } : {}, backgroundColor: "color-mix(in srgb, var(--tone) 18%, var(--surface-raised))" } as React.CSSProperties} />;
/** A row of the settings menu: about 44px, the tile, the name, and what the data says at the end of the row. */
const menuRow = "min-h-11 gap-2.5 px-2 py-1 text-small [&_svg]:size-[18px]";
const menuEnd = "ml-auto min-w-0 pl-2 text-right text-caption text-muted-foreground";

/**
 * What 运行与接入 says at the end of its row: the runtime's state as read when the menu opens (the same read as the page header and the team
 * pages). Unread and a failed read are said as such; nothing says 运行正常 unless the service answered that it is available and holds neither
 * a fault nor a notice: reachable is not the same as healthy (the page's own line, `serviceLine`, says 已接通，但有提示 for the same answer).
 */
export function runtimeReading(read: { isPending: boolean; isError: boolean; data?: { available: boolean; error?: string | null | undefined; faults?: readonly unknown[] | undefined } | undefined }): { state: "reading" | "failed" | "ok" | "faults" | "notice" | "down"; text: string; tone: StateTone | null } {
  if (read.isError) return { state: "failed", text: "状态读取失败", tone: null };
  if (read.isPending || !read.data) return { state: "reading", text: "正在读取", tone: null };
  if (!read.data.available) return { state: "down", text: "未接通", tone: "blocked" };
  const faults = read.data.faults?.length ?? 0;
  if (faults) return { state: "faults", text: `${faults} 条故障`, tone: "waiting" };
  return read.data.error ? { state: "notice", text: "已接通，有提示", tone: "waiting" } : { state: "ok", text: "运行正常", tone: "running" };
}

function RuntimeReading({ projectId }: { projectId: string }) {
  // Mounted with the menu's content, so it reads when the menu opens.
  const status = useProjectQuery(projectId, ["runtime", "status"], () => runtimeClient("", projectId).status(), { retry: false });
  const reading = runtimeReading(status);
  return <span className={cn(menuEnd, "inline-flex items-center justify-end gap-1.5", reading.tone && "text-text-secondary")} data-runtime-reading={reading.state}>
    {reading.tone && <StatusDot tone={reading.tone} />}{reading.text}</span>;
}

/** 线上版本 in the settings menu: the commit and build time at the end of the row; it opens the section of 项目设置 with the rest. Read when the menu opens. */
function VersionItem({ projectId }: { projectId: string }) {
  const version = useVersion(projectId);
  const parts = versionParts(version);
  return <DropdownMenuItem data-menu-version="" className={menuRow} onSelect={() => navigate(`${href(projectId, "settings")}#${versionAnchor}`)}>
    {menuTile("tag", "amber")}<span className="shrink-0" data-menu-label="">线上版本</span>
    {/* One line as drawn (audit 五-5): the commit and the build day and time in the reader's own time with its zone, as 项目设置 › 线上版本
        writes it (the year only when it is not this year's; another year's build is its day alone). 构建 is said to screen readers only, so the
        line fits the 300px menu; the whole line, with 构建, the year and the minute, is the hint. */}
    <span className={cn(menuEnd, "truncate whitespace-nowrap font-numeric tabular-nums")} title={parts.full} data-menu-version-line="">
      {"line" in parts ? parts.line : <>{parts.commit} · <span className="sr-only">构建 </span><span data-menu-version-built="">{parts.built}</span></>}</span>
  </DropdownMenuItem>;
}

/**
 * 设置菜单 (the drawing SettingsE): a head with the person, the pages about how the project is connected and run (they take no place in a
 * space), 线上版本, then 外观, 切换项目 and 退出. The page the reader is on is marked (`aria-current`), since no space entry is lit while it is open.
 */
export function AccountMenu({ route, projectId, projectTitle, actor, permissions, logout, trigger }: AccountMenuProps) {
  // 协作回执 takes a row only where the deployment has the external sync switched on, even while the reader is on its address.
  const collaborationOn = useCollaborationSwitch(projectId, true).state === "on";
  const listed: ReadonlySet<Section> = new Set<Section>(collaborationOn ? ["collaboration"] : []);
  const go = (section: Section) => navigate(href(projectId, section));
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
    {/* As drawn (SettingsE): 16px corners, a 1px strong line around it and the faint top light (audit 五-3). */}
    <DropdownMenuContent align="end" side="top" className="w-[300px] max-w-[calc(100vw-16px)] rounded-xl shadow-menu" data-settings-menu="">
      {/* Two lines as drawn: the name, then the role with the project in small grey. The full list of what the person may write is the
          head's hover hint and is said to a screen reader (audit 五-1); 项目设置 shows it in full as well. */}
      <DropdownMenuLabel className="flex min-h-16 items-center gap-2.5 px-2 py-2 font-normal" data-menu-head="" title={permissionText(permissions)}>
        <PersonAvatar name={actor} self size={36} />
        <span className="flex min-w-0 flex-col leading-(--leading-tight)">
          <span className="truncate text-small font-semibold text-foreground">{actor}</span>
          <span className="truncate text-caption text-muted-foreground" data-menu-role="">{roleText(permissions)}{projectTitle ? `，${projectTitle}` : ""}</span>
          <span className="sr-only" data-menu-permissions="">{permissionText(permissions)}</span>
        </span>
      </DropdownMenuLabel>
      {listedEntries(accountMenuNavigation, listed, null).map(item => { const current = route.section === item.section || item.section === "settings" && route.section === "repository";
        const tile = accountMenuTiles[item.section];
        return <DropdownMenuItem key={item.section} aria-current={current ? "page" : undefined} className={cn("selected-mark", menuRow)} onSelect={() => go(item.section)}>
          {tile && menuTile(tile.icon, tile.tone)}<span className="shrink-0" data-menu-label="">{item.label}</span>
          {item.section === "settings" && <span className={menuEnd}>含仓库规范</span>}
          {item.section === "runtime" && <RuntimeReading projectId={projectId} />}
        </DropdownMenuItem>; })}
      <VersionItem projectId={projectId} />
      <DropdownMenuSeparator className="mx-2" />
      <ThemeChoice />
      <DropdownMenuSeparator className="mx-2" />
      <DropdownMenuItem className={menuRow} onSelect={() => navigate("/")}>{menuTile("swap", "idle", "var(--text-muted)")}切换项目</DropdownMenuItem>
      <DropdownMenuItem className={menuRow} onSelect={logout}>{menuTile("sign-out", "rose")}退出</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
