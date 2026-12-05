// The workbench frame (docs/frontend/layout.md): outer rail for the three spaces (今天, 工作, 团队), inner rail for
// project, sections and the object list, and one work panel with the center column and the right column. The frame is built from
// @evoloop/ui inside [data-ui]. Pages render in the center; the window scrolls the center.
import * as React from "react";
import { Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import {
  CountDot, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSegment, DropdownMenuSegmented, DropdownMenuSeparator, DropdownMenuTrigger,
  Button, Icon, IconButton, IconTile, Logo, Notice, PersonAvatar, Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, StatusDot, cn,
  type IconName, type NoticeTone, type StateTone, type Tone,
} from "@evoloop/ui";
import { href, parseRoute, type Route, type Section } from "../../shared/routes";
import { defaultThemePreference, readThemePreference, setThemePreference, subscribeTheme, themeLabels } from "../../shared/theme";
import { currentPath, navigate, onAddressChange } from "../../shared/navigation";
import { ProviderHoldBar } from "./ProviderHoldBar";
import { JumpButton, JumpHost, JumpIconButton } from "./JumpHost";
import { SessionNavigation, emptySessionNavigationState, type SessionNavigationState } from "../../features/sessions/SessionNavigation";
import { TeamNowCard } from "../../features/sessions/TeamNowCard";
import { TodayRail } from "../../features/overview/TodayRail";
import { useBriefParam, useTodayKey } from "../../features/overview/briefReads";
import { TodayDate } from "../../features/overview/TodayDate";
import { reviewDueCount, useDuties } from "../../shared/duties";
import { openTaskCountLabel, openTaskCountText, useOpenTaskCount } from "../../features/workflow/openTaskCount";
import { useVersion, versionAnchor, versionParts } from "../../features/settings/VersionSection";
import { ContextPanelColumn, ContextPanelProvider } from "../../shared/ui/ContextPanel";
import { ContextRailProvider, ContextRailSlot } from "../../shared/ui/ContextRail";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import {
  accountMenuNavigation, entryOf, listedEntries, listsAgents, pageLabel, projectInitial, railWidths, rememberSpace, spaceHref, spaceLabels, spaceNavigation, spaceOf, spaces,
  type NavItem, type Space,
} from "./spaces";
import { serviceErrorCodes } from "../../shared/errorCodes";
import { useProjectQuery } from "../../shared/query";
import { runtimeClient } from "../../shared/runtimeClient";
import { registerErrorCodes } from "../../shared/errorPresentation";

// The service codes in words load with the workspace, not with the sign-in page (shared/errorCodes.ts).
registerErrorCodes(serviceErrorCodes);

export interface AppShellProps {
  route: Route; projectId: string; projectTitle: string; actor: string; permissions: readonly string[];
  receiptCount: number;
  /** What waits for me, or null while it cannot be counted (the dot then shows 待核对 instead of a number). */
  inboxCount: number | null; token: string; logout(): void; children: React.ReactNode;
  /** Notices above every page: unconfirmed operations, storage problems, project read failures. */
  notices?: ShellNoticeItem[];
  /** The provider holds as read ("运行受阻"): the one-line bar above every page, or nothing while none is held. */
  providerHolds?: import("@evoloop/contracts/provider-hold").ProviderHoldListing | undefined;
  /** Optional sections that have records or a configured backend: only these are listed (the page the reader is on stays listed). */
  presentSections?: ReadonlySet<import("../../shared/routes").Section> | undefined;
}

const permissionLabel: Record<string, string> = { task: "任务", document: "文档", session: "Session", management: "项目管理" };
const permissionText = (permissions: readonly string[]) =>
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

function ProjectSwitcher({ title, status, onNavigate }: { title?: string; status?: string; onNavigate?: () => void }) {
  const label = title || status || "正在读取项目…";
  return <a href="/" onClick={onNavigate} data-project-switch="" className="flex items-center gap-2.5 rounded-lg border border-border bg-raised px-3 py-2.5 shadow-card transition-colors duration-150 hover:border-line-strong focus-visible:shadow-[var(--focus-ring)] outline-none">
    <IconTile tone="blue" size={32} data-project-mark="" icon={title ? <span className="font-semibold">{projectInitial(title)}</span> : <Icon name="folder" size={16} />} />
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-figure font-semibold leading-(--leading-tight)" title={title || status}>{label}</span>
      <span className="text-caption text-muted-foreground">切换项目</span>
    </span>
    <Icon name="chevrons-vertical" size={16} className="text-muted-foreground" />
  </a>;
}

const projectEntryMessages = {
  reading: { title: "", switcher: "" },
  missing: { title: "项目尚未建立", switcher: "尚未建立" },
  forbidden: { title: "无权访问项目", switcher: "无访问权限" },
  unavailable: { title: "项目暂不可读取", switcher: "暂不可用" },
};

/** Keep navigation that loads project data out of the tree until the project is available. */
export function ProjectEntryShell({ state, retrying, onRetry }: { state: keyof typeof projectEntryMessages; retrying: boolean; onRetry(): void }) {
  const { title, switcher } = projectEntryMessages[state];
  React.useEffect(() => { document.title = title ? `${title} · evoLoop` : "evoLoop"; }, [title]);
  return <div data-ui="" className="min-h-dvh bg-background text-foreground compact:grid compact:grid-cols-[var(--sidebar-width)_minmax(0,1fr)] compact:bg-sunken">
    <header className="shell-ground border-b border-border p-3 compact:border-b-0 compact:px-3 compact:pt-4">
      <ProjectSwitcher status={switcher} />
    </header>
    <main className="min-w-0 bg-background px-4 py-5 compact:mt-2 compact:rounded-tl-(--radius-sheet) compact:border-l compact:border-t compact:border-border compact:px-8 compact:py-7">
      {state === "reading" ? <p role="status" className="text-small text-muted-foreground">正在打开项目…</p>
        : <Notice tone={state === "unavailable" ? "error" : "info"} title={title}>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {state === "unavailable" && <Button size="compact" variant="secondary" disabled={retrying} onClick={onRetry}>{retrying ? "正在重试…" : "重试读取项目"}</Button>}
            <Button asChild size="compact" variant="secondary"><a href="/">返回项目列表</a></Button>
          </div>
        </Notice>}
    </main>
  </div>;
}

export function AppShell(props: AppShellProps) {
  const { route, projectId, actor } = props;
  // Keep the last space's frame width on account pages. The two standalone pages supply their own inner list.
  const own = spaceOf(route);
  const [stayed, setStayed] = React.useState<Space>(own ?? "today");
  if (own && own !== stayed) setStayed(own);
  const space = own ?? stayed;
  const navigationSpace = own === null && (route.section === "runtime" || route.section === "collaboration") ? null : space;
  const compact = !useMediaQuery("(min-width: 760px)");
  const store = typeof window === "undefined" ? null : window.sessionStorage;
  // The address including quiet rewrites (a list's filter, search or selected row), so each space is remembered as
  // the reader left it and the space links point there.
  const path = React.useSyncExternalStore(onAddressChange, currentPath, currentPath);
  React.useEffect(() => { rememberSpace(store, actor, projectId, parseRoute(path), path); }, [store, actor, projectId, path]);
  const title = pageLabel(route);
  // 今天 itself, not a brief being read on it: the top bar carries the day as the drawing writes it.
  const briefOpen = useBriefParam() !== null;
  const todayPage = route.section === "overview" && !briefOpen;
  React.useEffect(() => { document.title = `${title} · ${props.projectTitle || "evoLoop"}`; }, [title, props.projectTitle]);
  // On a phone the top bar already names the page. A page title that says exactly the same (任务 / 过程文档 / 日程 …) is marked, and shown to screen readers only below 760px
  // (the `max-compact:` class on <main>); a title that says more (a task's name) stays. Wide screens have no top bar and keep every title (task 4f6c948f).
  const mainRef = React.useRef<HTMLElement>(null);
  // The browser tab names the object on the page (a task's or document's title, an agent's name) when the page's own heading says one, else the section.
  React.useEffect(() => {
    const main = mainRef.current; if (!main) return;
    const apply = () => {
      // Pages already visited stay mounted under `[hidden]`: the heading is the first one of the page on screen, not of an earlier page.
      const shown = Array.from(main.querySelectorAll("h1")).find(h => !h.closest("[hidden]"));
      const heading = shown?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      const name = heading && heading !== title ? (heading.length > 60 ? `${heading.slice(0, 60)}…` : heading) : title;
      document.title = `${name} · ${props.projectTitle || "evoLoop"}`;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(main, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["hidden"] });
    return () => observer.disconnect();
  }, [title, props.projectTitle, path]);
  React.useEffect(() => {
    const main = mainRef.current; if (!main) return;
    const mark = () => { for (const heading of main.querySelectorAll("h1")) { if (heading.textContent?.trim() === title) heading.setAttribute("data-echo", ""); else heading.removeAttribute("data-echo"); } };
    mark();
    const observer = new MutationObserver(mark);
    observer.observe(main, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [title]);
  const [sessionStates, setSessionStates] = React.useState<Record<string, SessionNavigationState>>({});
  const scope = `${actor}:${projectId}`;
  const sessionState = sessionStates[scope] ?? emptySessionNavigationState();
  const updateSessionState = (update: (state: SessionNavigationState) => SessionNavigationState) =>
    setSessionStates(previous => ({ ...previous, [scope]: update(previous[scope] ?? emptySessionNavigationState()) }));
  const [drawer, setDrawer] = React.useState(false);
  const navigatedFromDrawer = React.useRef(false);
  const menuButton = React.useRef<HTMLButtonElement>(null);
  // The inner rail follows the width (shown from 1100px) until the reader toggles it; that choice is kept.
  const roomy = useMediaQuery("(min-width: 1100px)");
  const [railChoice, setRailChoice] = React.useState<"shown" | "hidden" | null>(() => {
    try { const saved = localStorage.getItem("evoloop:rail"); return saved === "shown" || saved === "hidden" ? saved : null; } catch { return null; }
  });
  const railHidden = railChoice ? railChoice === "hidden" : !roomy;
  const toggleRail = () => {
    const next = railHidden ? "shown" : "hidden";
    setRailChoice(next);
    try { localStorage.setItem("evoloop:rail", next); } catch { /* memory only */ }
  };
  const afterNavigate = () => { if (drawer) navigatedFromDrawer.current = true; setDrawer(false); };
  // A link in a page's object list (in the drawer through ContextRailContent) closes the drawer like the shell's own links.
  const drawerOpen = React.useRef(drawer);
  drawerOpen.current = drawer;
  React.useEffect(() => { if (drawerOpen.current) { navigatedFromDrawer.current = true; setDrawer(false); } }, [route]);
  // Leaving the drawer by a link hands focus to the content; closing it otherwise returns focus to the menu button.
  // The menu button is not the Sheet's own trigger, so Radix would leave focus on <body>; hand it back explicitly.
  const drawerCloseFocus = (event: Event) => {
    event.preventDefault();
    if (!navigatedFromDrawer.current) { menuButton.current?.focus({ preventScroll: true }); return; }
    navigatedFromDrawer.current = false;
    document.getElementById("workspace-main")?.focus({ preventScroll: true });
  };
  const spaceLink = (target: Space) => spaceHref(store, actor, projectId, target);
  // The count on 今天 (the outer rail and the 今天 entry of its inner rail): what waits for me plus the unconfirmed operations, or 待核对 when the first cannot be counted.
  const inboxDot = props.inboxCount === null ? null : props.inboxCount + props.receiptCount;
  // One object-list slot at a time: the wide rail, or the drawer on narrow screens.
  const railProps = { ...props, space: navigationSpace, sessionState, onSessionState: updateSessionState, onNavigate: afterNavigate, compact };

  return <ContextRailProvider><ContextPanelProvider space={own === "today" ? "overview" : space}>
    {/* On a phone there is no shell to see round the work panel: the page is one ground from the top bar to the tab bar, so a page shorter than
        the screen does not end in a band of the shell colour below its content. */}
    <div className="min-h-dvh bg-sunken text-foreground max-compact:bg-background">
      <div data-ui=""><a href="#workspace-main" onClick={event => { event.preventDefault(); document.getElementById("workspace-main")?.focus(); }}
        className="sr-only z-50 focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:shadow-md">跳到内容</a></div>
      {import.meta.env.DEV && <div data-ui="" role="status" className="fixed bottom-3 right-3 z-40 rounded-md bg-warning-soft px-3 py-1 text-caption text-warning compact:bottom-3 max-compact:bottom-20">
        {window.location.port === "5181" ? "开发测试预览 · 模拟数据 · 尚未发布" : "开发预览 · 连接现有数据 · 尚未发布"}</div>}
      {/* One tree for every width, switched by CSS at 760px: crossing it restyles the frame in the same frame as the
          viewport change and never remounts the pages (their state and drafts stay). */}
      {/* The phone's top bar (the drawing MobileE): 56px on the panel colour with a line under it. On 今天 the title is the drawing's one line,
          今天 11.10 周二; elsewhere the page's name. The menu key (the drawer with the sections), the magnifier (跳到) and the right column's key stay. */}
      <header data-ui="" data-shell="mobile-header" className="sticky top-0 z-30 flex h-[57px] items-center gap-1.5 border-b border-border bg-background/95 pl-1.5 pr-12 backdrop-blur compact:hidden">
        <IconButton ref={menuButton} label="打开项目导航" icon={<Menu size={20} strokeWidth={1.7} />} onClick={() => setDrawer(true)} />
        {todayPage ? <MobileTodayTitle title={props.projectTitle ? `${title} · ${props.projectTitle}` : title} />
          : <span className="min-w-0 flex-1 truncate text-heading font-semibold leading-(--leading-tight)" title={props.projectTitle ? `${title} · ${props.projectTitle}` : title}>{title}</span>}
        <JumpIconButton />
      </header>
      <JumpHost token={props.token} projectId={projectId} />
      <Sheet open={drawer && compact} onOpenChange={setDrawer}>
        {/* `mobile-navigation` marks the drawer as the scroll container the Session list keeps its position in. */}
        <SheetContent side="left" className="mobile-navigation w-[300px] max-w-[85vw] scroll-pb-6 gap-0 bg-sunken p-0" onCloseAutoFocus={drawerCloseFocus}>
          <SheetTitle className="sr-only">项目导航</SheetTitle><SheetDescription className="sr-only">项目、分区与对象列表</SheetDescription>
          <div className="flex justify-end px-2 pt-2"><SheetClose asChild><IconButton label="关闭导航" icon={<Icon name="x" size={18} />} /></SheetClose></div>
          <ContextRail {...railProps} inDrawer />
        </SheetContent>
      </Sheet>
      {/* The inner rail is 284px in 工作 and 264px elsewhere (railWidths), so the frame moves 20px when the space changes, as drawn. */}
      <div data-shell="frame" data-rail={compact ? "drawer" : railHidden ? "hidden" : "shown"}
        data-rail-width={compact || railHidden ? undefined : railWidths[space]}
        className={cn("block compact:grid compact:min-h-dvh", railHidden ? "compact:grid-cols-[68px_minmax(0,1fr)]"
          : space === "work" ? "compact:grid-cols-[68px_var(--sidebar-width-work)_minmax(0,1fr)]" : "compact:grid-cols-[68px_var(--sidebar-width)_minmax(0,1fr)]")}>
        {/* As drawn: 16px down, the 34px logo, the first space at 70px, spaces 6px apart (audit 〇-5). */}
        <nav data-ui="" data-shell="rail" aria-label="空间" className="shell-ground sticky top-0 hidden h-dvh flex-col items-center gap-1.5 pb-3 pt-4 compact:flex">
          <a href="/" aria-label="evoLoop 项目列表" className="mb-3.5 rounded-lg focus-visible:shadow-[var(--focus-ring)]"><Logo size={34} /></a>
          {spaces.map(target => <RailLink key={target} href={spaceLink(target)} label={spaceLabels[target]} selected={navigationSpace === target}
            icon={<Icon name={target} size={22} data-space-icon={target} />} {...target === "today" ? { count: inboxDot, countLabel: waitingLabel(inboxDot) } : {}} />)}
          <div className="mt-auto flex flex-col items-center gap-2">
            <IconButton label={railHidden ? "展开项目导航" : "收起项目导航"} aria-expanded={!railHidden} icon={railHidden ? <PanelLeftOpen size={18} strokeWidth={1.7} /> : <PanelLeftClose size={18} strokeWidth={1.7} />} onClick={toggleRail} />
          </div>
        </nav>
        {!railHidden && <div className="sticky top-0 hidden h-dvh compact:block"><ContextRail {...railProps} /></div>}
        {/* The work panel is a sheet laid on the shell (the drawings' <main>): 8px below the top of the two rails, a 1px line along its top
            and left, an 18px top-left corner; the right column is part of it, with its own top line. The window scrolls the centre, so the
            corner clips without making <main> a scroll container (overflow: clip), and sticky headers inside still stick to the window. */}
        <div data-shell="panel" className="flex min-w-0 bg-background compact:mt-2 compact:min-h-[calc(100dvh-8px)] compact:bg-transparent">
          <main id="workspace-main" ref={mainRef} tabIndex={-1} className="min-w-0 flex-1 outline-none max-compact:pb-20 max-compact:[&_h1[data-echo]]:sr-only compact:overflow-clip compact:rounded-tl-(--radius-sheet) compact:border-l compact:border-t compact:border-border compact:bg-background"><ProviderHoldBar listing={props.providerHolds} projectId={projectId} route={route} />{props.notices?.map(({ key, ...notice }) => <ShellNotice key={key} {...notice} />)}{props.children}</main>
          <ContextPanelColumn />
        </div>
      </div>
      <nav data-ui="" data-shell="tabs" aria-label="空间" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-border bg-sunken pb-[env(safe-area-inset-bottom)] compact:hidden">
        {spaces.map(target => <TabLink key={target} href={spaceLink(target)} label={spaceLabels[target]} selected={navigationSpace === target}
          icon={<Icon name={target} size={22} filled={navigationSpace === target} data-space-icon={target} />} {...target === "today" ? { count: inboxDot, countLabel: waitingLabel(inboxDot) } : {}} />)}
        <AccountMenu {...props} trigger={<Button variant="ghost" size="inline" aria-label="我的：账号与设置" className="h-17 flex-col gap-[3px] rounded-none text-tab font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"><Icon name="person" size={22} />我的</Button>} />
      </nav>
    </div>
  </ContextPanelProvider></ContextRailProvider>;
}

/**
 * The phone's top bar on 今天 (MobileE's header): 今天, then the day as 今天's own page writes it (TodayDate: the date in the narrow blue numerals at
 * the bar's 20px, the weekday in small grey), so the bar and the page's title line cannot disagree about the day.
 */
function MobileTodayTitle({ title }: { title: string }) {
  const key = useTodayKey();
  return <span className="flex min-w-0 flex-1 items-baseline gap-2.5 overflow-hidden whitespace-nowrap" title={title} data-mobile-today={key}>
    <span className="text-heading font-semibold leading-(--leading-tight)">今天</span>
    <TodayDate className="text-heading leading-(--leading-tight)" />
  </span>;
}

/** What the count beside 今天 means, for a screen reader and the tooltip: the number alone would read as part of the name. */
const waitingLabel = (count: number | null) => count === null ? "等你处理的数目待核对" : `${count} 件等你处理`;

interface SpaceLinkProps { href: string; label: string; selected: boolean; icon: React.ReactNode; count?: number | null; countLabel?: string }

/** A count inside a link: the link keeps its own name, and the count is said in words (`label`), not as a bare number after it. */
function SpaceCount({ count, label, className, variant }: { count: number | null; label?: string | undefined; className: string; variant?: "dot" | "badge" }) {
  return <span title={label} className={className}><span aria-hidden="true" className="flex"><CountDot count={count} {...variant ? { variant } : {}} /></span><span className="sr-only">，{label}</span></span>;
}

/** A space on the outer rail. The space the reader is in is the drawings' inverted tile: the text colour as a solid ground, the shell colour on it. */
function RailLink({ href: target, label, selected, icon, count = 0, countLabel }: SpaceLinkProps) {
  return <a href={target} aria-current={selected ? "page" : undefined} data-rail-space=""
    className={cn("relative flex h-14 w-[52px] flex-col items-center justify-center gap-[3px] rounded-lg text-tab outline-none transition-[background-color,color,transform] duration-150 active:scale-95 motion-reduce:active:scale-100 focus-visible:shadow-[var(--focus-ring)]",
      selected ? "bg-ink font-semibold text-on-ink" : "text-muted-foreground hover:bg-selected-on-shell hover:text-foreground")}>
    {icon}{label}
    {count !== 0 && <SpaceCount count={count} label={countLabel} variant="badge" className="absolute -right-0.5 top-0 flex" />}
  </a>;
}

/** A space on the phone's tab bar. The one the reader is in has the drawings' short glowing blue bar at its top and bright, heavier words. */
function TabLink({ href: target, label, selected, icon, count = 0, countLabel }: SpaceLinkProps) {
  return <a href={target} aria-current={selected ? "page" : undefined} data-tab-space=""
    className={cn("relative flex h-17 flex-col items-center justify-center gap-[3px] text-tab outline-none focus-visible:shadow-[var(--focus-ring)]",
      selected ? "font-semibold text-foreground before:absolute before:left-1/2 before:top-0 before:h-[3px] before:w-7 before:-translate-x-1/2 before:rounded-b-(--radius-bar) before:bg-running before:shadow-[0_0_10px_color-mix(in_srgb,var(--running)_70%,transparent)] before:content-['']"
        : "text-muted-foreground hover:text-foreground")}>
    {icon}{label}
    {count !== 0 && <SpaceCount count={count} label={countLabel} variant="badge" className="absolute left-[calc(50%+6px)] top-1 flex" />}
  </a>;
}

function ContextRail(props: AppShellProps & { space: Space | null; sessionState: SessionNavigationState;
  onSessionState(update: (state: SessionNavigationState) => SessionNavigationState): void; onNavigate(): void; inDrawer?: boolean; compact: boolean }) {
  const { route, projectId, space, inDrawer = false, compact } = props;
  // 任务 carries how many open tasks the work index lists (工作's inner rail only): the read the task list makes, "24+" while it is not read to its end,
  // and nothing while it is not read.
  const open = useOpenTaskCount(projectId, space === "work");
  const counts: SectionCounts = open ? { work: { count: open.read, text: openTaskCountText(open), label: openTaskCountLabel(open) } } : {};
  // 职责 carries how many trials are past their review date (团队's inner rail only; read with the duties every team page shares).
  const duties = useDuties(projectId, space === "team");
  const due = space === "team" && duties.roles ? reviewDueCount(duties.roles, Date.now()) : 0;
  const hints: SectionHints = due ? { roles: { text: `${due} 个待回看`, label: `${due} 项职责的试行已过回看日${duties.stale ? "（上次读回，当前待核对）" : ""}` } } : {};
  const sections = space && <SectionList items={spaceNavigation[space]} route={route} projectId={projectId} onNavigate={props.onNavigate} present={props.presentSections} counts={counts} hints={hints} />;
  // 今天 has one page and no sections: its rail lists 今天 and the briefs by day.
  const scrolls = cn("flex-1", !inDrawer && "min-h-0 overflow-y-auto");
  const selectedSession = route.session ? route.session.includes(":") ? route.session : `owned:${route.session}` : undefined;
  // On the wide frame the object list scrolls inside the rail. In the drawer the rail fills the room below the close row
  // and keeps its content height when the whole drawer needs to scroll.
  // As drawn: 16px down, 8px in from the outer rail, 12px from the panel and the foot (audit 〇-7).
  return <aside aria-label="项目导航" className={cn("shell-ground flex flex-col gap-0.5 pl-2 pr-3 pt-4", inDrawer ? "grow shrink-0 pl-3" : "h-full pb-3")}>
    {/* The switcher, then (on 今天) the 跳到 box, 8px apart and 8px above what follows (the drawings' rail gap). */}
    <div data-ui="" className="mb-1.5 flex flex-col gap-2">
      <ProjectSwitcher title={props.projectTitle} onNavigate={props.onNavigate} />
      {/* 跳到 (Task 5eb93990): an id, an id prefix or a PR number opens the object. As drawn it is in 今天's rail only; ⌘K / Ctrl+K and the
          phone header's magnifier open the same box from every space. */}
      {space === "today" && <JumpButton />}
    </div>
    {/* Each space lists its sections, then the objects of the section on screen: under 统筹安排 and in an agent's
        conversation that is the agent directory, elsewhere the list the page itself supplies. */}
    {space === "team" && listsAgents(route)
      ? <div className={scrolls}>
        <nav data-ui="" aria-label={`${spaceLabels[space]}分区`} className="mb-3">{sections}</nav>
        <SessionNavigation key={`${props.actor}:${projectId}`} token={props.token} projectId={projectId} selectedId={selectedSession}
          onNavigate={props.onNavigate} state={props.sessionState} onState={props.onSessionState} />
      </div>
      // 今天's list ends above 团队现在. When it is longer than the rail (目标与里程碑 adds the goal tree) it would be cut flush against the
      // card, a row of text touching its edge: its last 24px fade out instead, with as much room at its end, so scrolled to the bottom the last
      // row is clear of the fade; a row brought in by the keyboard (Tab) stops the same 24px above the foot (scroll-padding), so its focus ring is
      // not faded either. A list that fits ends well above the card and shows no change.
      : <nav data-ui="" aria-label={space === "today" ? "今天与简报" : space ? `${spaceLabels[space]}分区` : "本页导航"} data-rail-list=""
        className={cn(scrolls, space === "today" && !inDrawer && "scroll-pb-6 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-24px),transparent)]")}>
        {/* The 今天 row carries no count (inventory A9): the badge on 今天 in the outer rail says it on every page. */}
        {space === "today" ? <TodayRail projectId={projectId} onToday={spaceOf(route) === "today"} onNavigate={props.onNavigate} /> : sections}
        {(inDrawer || !compact) && <ContextRailSlot className="mt-3 empty:hidden" onNavigate={props.onNavigate} />}
      </nav>}
    {/* 今天's rail ends with 团队现在: who runs and whether anyone waits for the reader, leading to 统筹安排. */}
    {space === "today" && <div data-ui="" className="pt-2"><TeamNowCard projectId={projectId} token={props.token} onNavigate={props.onNavigate} /></div>}
    <div data-ui="" data-account-row="" className="mt-2 flex items-center gap-2.5 border-t border-border pl-2 pt-3" title={`${props.actor}，${permissionText(props.permissions)}`}>
      <PersonAvatar name={props.actor} self size={34} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-semibold leading-(--leading-tight)">{props.actor}</span>
        <span className="truncate text-caption text-muted-foreground" data-account-role="">{roleText(props.permissions)}</span>
      </span>
      <AccountMenu {...props} trigger={<IconButton label="设置与账号" icon={<Icon name="sliders" size={20} />} />} />
    </div>
    {/* In the phone's drawer the whole drawer scrolls, so a long list is cut by the screen's edge: its last 24px fade into the drawer's ground
        instead (a band that stays at the bottom while there is more below), and the same band is the room at the end, so scrolled to the
        bottom nothing is under the fade. A drawer that fits shows the band over empty room only. (Not a mask on the drawer: that would cut
        off the drawer's own shadow.) */}
    {inDrawer && <div aria-hidden="true" data-drawer-fade="" className="pointer-events-none sticky bottom-0 -mx-3 h-6 shrink-0 bg-linear-to-t from-sunken to-transparent" />}
  </aside>;
}

type SectionCounts = Partial<Record<Section, {
  count: number | null; label: string;
  /** A quiet total at the end of the entry (the drawing's `.end`: 任务 24) instead of the red dot of something waiting; `count` is then the number it says. */
  text?: string;
}>>;
/** A few words at the end of an entry, in the waiting colour: something there waits for the reader (职责: 7 个待回看). */
type SectionHints = Partial<Record<Section, { text: string; label: string }>>;

function NavLink({ item, route, projectId, onNavigate, count, hint }: { item: NavItem; route: Route; projectId: string; onNavigate(): void; count?: SectionCounts[Section]; hint?: SectionHints[Section] }) {
  const current = entryOf(route) === item.section;
  // A quiet total is the entry's description, not part of its name: the link stays 任务 for a screen reader and for every test and link that names it.
  const totalId = React.useId();
  const total = count?.text !== undefined ? count : undefined;
  return <a href={href(projectId, item.section)} onClick={onNavigate} aria-current={current ? "page" : undefined} aria-describedby={total ? totalId : undefined}
    className={cn("selected-mark flex h-[38px] items-center gap-2.5 rounded-md px-2.5 text-text-secondary hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)] outline-none",
      current && "bg-accent font-semibold text-foreground hover:bg-accent")}>
    {item.icon && <Icon name={item.icon} size={20} filled={current} className="shrink-0" data-section-icon={item.section} />}
    <span className="min-w-0 flex-1 truncate">{item.label}</span>
    {hint && <span className="shrink-0 text-caption font-normal text-warning" title={hint.label} data-section-hint={item.section}><span aria-hidden="true">{hint.text}</span><span className="sr-only">，{hint.label}</span></span>}
    {/* The drawing's `.end`: 14px at 500 in the narrow numerals (WorkE: 任务 24). */}
    {total && <span className="shrink-0 font-numeric text-small font-medium tabular-nums text-muted-foreground" title={total.label} data-section-count={item.section}>
      <span aria-hidden="true">{total.text}</span><span id={totalId} hidden>{total.label}</span></span>}
    {count && count.text === undefined && count.count !== 0 && <SpaceCount count={count.count} label={count.label} className="flex shrink-0" />}
  </a>;
}

/** One level: a space's sections. */
function SectionList({ items, route, projectId, onNavigate, present, counts, hints }: { items: readonly NavItem[]; route: Route; projectId: string; onNavigate(): void; present?: ReadonlySet<Section> | undefined; counts: SectionCounts; hints: SectionHints }) {
  return <ul className="flex flex-col gap-0.5">
    {listedEntries(items, present, entryOf(route)).map(item => <li key={item.section}>
      <NavLink item={item} route={route} projectId={projectId} onNavigate={onNavigate} count={counts[item.section]} hint={hints[item.section]} /></li>)}
  </ul>;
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
function AccountMenu({ route, projectId, projectTitle, actor, permissions, logout, trigger }: AppShellProps & { trigger: React.ReactElement }) {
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
      {accountMenuNavigation.map(item => { const current = route.section === item.section || item.section === "settings" && route.section === "repository";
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

export interface ShellNoticeItem {
  key: string; tone?: NoticeTone; text: string;
  /** The service's original answer behind `text`, shown folded as 诊断信息. */
  detail?: string | null;
  link?: { href: string; label: string }; button?: { label: string; onClick: () => void; quiet?: boolean };
}

/** A notice above every page in the shell: unconfirmed operations, storage problems, project read failures. */
function ShellNotice({ tone = "info", link, button, text, detail }: Omit<ShellNoticeItem, "key">) {
  const linked = link && <Button asChild size="compact"><a href={link.href}>{link.label}</a></Button>;
  const pressed = button && <Button size="compact" variant={button.quiet ? "ghost" : "secondary"} onClick={button.onClick}>{button.label}</Button>;
  // Both: the way to the object first, then 关闭 (the notice after a confirmed check).
  const action = linked && pressed ? <span className="flex flex-wrap items-center gap-2">{linked}{pressed}</span> : linked || pressed || undefined;
  return <div data-ui="" className="global-alert px-4 pt-3 compact:px-8"><Notice tone={tone} action={action}>{text}
    {detail && <details className="mt-1 text-caption"><summary className="cursor-pointer">诊断信息</summary><code className="break-all font-mono">{detail}</code></details>}</Notice></div>;
}
