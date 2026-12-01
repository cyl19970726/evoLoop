// The workbench frame (docs/frontend/layout.md): outer rail for the three spaces (今天, 工作, 团队), inner rail for
// project, sections and the object list, and one work panel with the center column and the right column. The frame is built from
// @evoloop/ui inside [data-ui]. Pages render in the center; the window scrolls the center.
import * as React from "react";
import { Check, ChevronsUpDown, Monitor, Moon, Sun, LogOut, Menu, MessagesSquare, PanelLeftClose, PanelLeftOpen, Plug, ReceiptText, Settings, Tag, X } from "lucide-react";
import {
  CountDot, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
  Button, Icon, IconButton, Logo, Notice, PersonAvatar, Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, cn, type NoticeTone,
} from "@evoloop/ui";
import { href, parseRoute, type Route, type Section } from "../../shared/routes";
import { defaultThemePreference, readThemePreference, setThemePreference, subscribeTheme, themeLabels } from "../../shared/theme";
import { currentPath, navigate, onAddressChange } from "../../shared/navigation";
import { ProviderHoldBar } from "./ProviderHoldBar";
import { JumpButton, JumpHost, JumpIconButton } from "./JumpHost";
import { SessionNavigation, emptySessionNavigationState, type SessionNavigationState } from "../../features/sessions/SessionNavigation";
import { TeamNowCard } from "../../features/sessions/TeamNowCard";
import { TodayRail } from "../../features/overview/TodayRail";
import { reviewDueCount, useDuties } from "../../shared/duties";
import { openTaskCountLabel, openTaskCountText, useOpenTaskCount } from "../../features/workflow/openTaskCount";
import { useVersion, versionAnchor, versionLine } from "../../features/settings/VersionSection";
import { ContextPanelColumn, ContextPanelProvider } from "../../shared/ui/ContextPanel";
import { ContextRailProvider, ContextRailSlot } from "../../shared/ui/ContextRail";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import {
  accountMenuNavigation, entryOf, listedEntries, listsAgents, pageLabel, projectInitial, rememberSpace, spaceHref, spaceLabels, spaceNavigation, spaceOf, spaces,
  type NavItem, type Space,
} from "./spaces";
import { serviceErrorCodes } from "../../shared/errorCodes";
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

export function AppShell(props: AppShellProps) {
  const { route, projectId, actor } = props;
  // A page of the account menu belongs to no space: the frame stays in the space the reader was in (今天 on a fresh load).
  const own = spaceOf(route);
  const [stayed, setStayed] = React.useState<Space>(own ?? "today");
  if (own && own !== stayed) setStayed(own);
  const space = own ?? stayed;
  const compact = !useMediaQuery("(min-width: 760px)");
  const store = typeof window === "undefined" ? null : window.sessionStorage;
  // The address including quiet rewrites (a list's filter, search or selected row), so each space is remembered as
  // the reader left it and the space links point there.
  const path = React.useSyncExternalStore(onAddressChange, currentPath, currentPath);
  React.useEffect(() => { rememberSpace(store, actor, projectId, parseRoute(path), path); }, [store, actor, projectId, path]);
  const title = pageLabel(route);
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
  const railProps = { ...props, space, sessionState, onSessionState: updateSessionState, onNavigate: afterNavigate, compact };

  return <ContextRailProvider><ContextPanelProvider space={own === "today" ? "overview" : space}>
    <div className="min-h-dvh bg-sunken text-foreground">
      <div data-ui=""><a href="#workspace-main" onClick={event => { event.preventDefault(); document.getElementById("workspace-main")?.focus(); }}
        className="sr-only z-50 focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:shadow-md">跳到内容</a></div>
      {import.meta.env.DEV && <div data-ui="" role="status" className="fixed bottom-3 right-3 z-40 rounded-md bg-warning-soft px-3 py-1 text-caption text-warning compact:bottom-3 max-compact:bottom-20">
        {window.location.port === "5181" ? "开发测试预览 · 模拟数据 · 尚未发布" : "开发预览 · 连接现有数据 · 尚未发布"}</div>}
      {/* One tree for every width, switched by CSS at 760px: crossing it restyles the frame in the same frame as the
          viewport change and never remounts the pages (their state and drafts stay). */}
      <header data-ui="" data-shell="mobile-header" className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-border bg-sunken/95 pl-2 pr-12 backdrop-blur compact:hidden">
        <IconButton ref={menuButton} label="打开项目导航" icon={<Menu size={19} />} onClick={() => setDrawer(true)} />
        <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
        <span className="max-w-[40%] truncate text-small text-muted-foreground">{props.projectTitle}</span>
        <JumpIconButton />
      </header>
      <JumpHost token={props.token} projectId={projectId} />
      <Sheet open={drawer && compact} onOpenChange={setDrawer}>
        {/* `mobile-navigation` marks the drawer as the scroll container the Session list keeps its position in. */}
        <SheetContent side="left" className="mobile-navigation w-[300px] max-w-[85vw] gap-0 bg-sunken p-0" onCloseAutoFocus={drawerCloseFocus}>
          <SheetTitle className="sr-only">项目导航</SheetTitle><SheetDescription className="sr-only">项目、分区与对象列表</SheetDescription>
          <div className="flex justify-end px-2 pt-2"><SheetClose asChild><IconButton label="关闭导航" icon={<X size={18} />} /></SheetClose></div>
          <ContextRail {...railProps} inDrawer />
        </SheetContent>
      </Sheet>
      <div data-shell="frame" data-rail={compact ? "drawer" : railHidden ? "hidden" : "shown"}
        className={cn("block compact:grid compact:min-h-dvh", railHidden ? "compact:grid-cols-[68px_minmax(0,1fr)]" : "compact:grid-cols-[68px_264px_minmax(0,1fr)]")}>
        <nav data-ui="" data-shell="rail" aria-label="空间" className="shell-ground sticky top-0 hidden h-dvh flex-col items-center gap-2 py-4 compact:flex">
          <a href="/" aria-label="evoLoop 项目列表" className="mb-4 rounded-lg focus-visible:shadow-[var(--focus-ring)]"><Logo size={36} /></a>
          {spaces.map(target => <RailLink key={target} href={spaceLink(target)} label={spaceLabels[target]} selected={space === target}
            icon={<Icon name={target} size={22} data-space-icon={target} />} {...target === "today" ? { count: inboxDot, countLabel: waitingLabel(inboxDot) } : {}} />)}
          <div className="mt-auto flex flex-col items-center gap-2">
            <IconButton label={railHidden ? "展开项目导航" : "收起项目导航"} aria-expanded={!railHidden} icon={railHidden ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />} onClick={toggleRail} />
          </div>
        </nav>
        {!railHidden && <div className="sticky top-0 hidden h-dvh compact:block"><ContextRail {...railProps} /></div>}
        <div className="flex min-w-0 bg-background compact:min-h-dvh compact:border-l compact:border-border">
          <main id="workspace-main" ref={mainRef} tabIndex={-1} className="min-w-0 flex-1 outline-none max-compact:pb-20 max-compact:[&_h1[data-echo]]:sr-only"><ProviderHoldBar listing={props.providerHolds} projectId={projectId} route={route} />{props.notices?.map(({ key, ...notice }) => <ShellNotice key={key} {...notice} />)}{props.children}</main>
          <ContextPanelColumn />
        </div>
      </div>
      <nav data-ui="" data-shell="tabs" aria-label="空间" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-border bg-raised pb-[env(safe-area-inset-bottom)] compact:hidden">
        {spaces.map(target => <TabLink key={target} href={spaceLink(target)} label={spaceLabels[target]} selected={space === target}
          icon={<Icon name={target} size={22} filled={space === target} data-space-icon={target} />} {...target === "today" ? { count: inboxDot, countLabel: waitingLabel(inboxDot) } : {}} />)}
        <AccountMenu {...props} trigger={<Button variant="ghost" size="inline" aria-label="我的：账号与设置" className="flex-col gap-0.5 rounded-none py-2 text-caption font-normal text-muted-foreground hover:bg-transparent"><PersonAvatar name={actor} size={22} />我的</Button>} />
      </nav>
    </div>
  </ContextPanelProvider></ContextRailProvider>;
}

/** What the count beside 今天 means, for a screen reader and the tooltip: the number alone would read as part of the name. */
const waitingLabel = (count: number | null) => count === null ? "等你处理的数目待核对" : `${count} 件等你处理`;

interface SpaceLinkProps { href: string; label: string; selected: boolean; icon: React.ReactNode; count?: number | null; countLabel?: string }

/** A count inside a link: the link keeps its own name, and the count is said in words (`label`), not as a bare number after it. */
function SpaceCount({ count, label, className }: { count: number | null; label?: string | undefined; className: string }) {
  return <span title={label} className={className}><span aria-hidden="true"><CountDot count={count} /></span><span className="sr-only">，{label}</span></span>;
}

function RailLink({ href: target, label, selected, icon, count = 0, countLabel }: SpaceLinkProps) {
  return <a href={target} aria-current={selected ? "page" : undefined}
    className={cn("selected-mark relative flex w-[52px] flex-col items-center gap-1 rounded-lg py-2 text-caption text-muted-foreground hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)] outline-none",
      selected && "bg-accent font-semibold text-foreground hover:bg-accent")}>
    {icon}{label}
    {count !== 0 && <SpaceCount count={count} label={countLabel} className="absolute right-0.5 top-0.5 flex" />}
  </a>;
}

function TabLink({ href: target, label, selected, icon, count = 0, countLabel }: SpaceLinkProps) {
  return <a href={target} aria-current={selected ? "page" : undefined}
    className={cn("selected-mark relative flex flex-col items-center gap-0.5 py-2 text-caption text-muted-foreground", selected && "font-medium text-foreground")}>
    {icon}{label}
    {count !== 0 && <SpaceCount count={count} label={countLabel} className="absolute right-[22%] top-1 flex" />}
  </a>;
}

function ContextRail(props: AppShellProps & { space: Space; sessionState: SessionNavigationState;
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
  const sections = <SectionList items={spaceNavigation[space]} route={route} projectId={projectId} onNavigate={props.onNavigate} present={props.presentSections} counts={counts} hints={hints} />;
  // 今天 has one page and no sections: its rail lists 今天 (with the count it carries) and the briefs by day.
  const waiting = props.inboxCount === null ? null : props.inboxCount + props.receiptCount;
  const scrolls = cn("flex-1", !inDrawer && "min-h-0 overflow-y-auto");
  const selectedSession = route.session ? route.session.includes(":") ? route.session : `owned:${route.session}` : undefined;
  // On the wide frame the object list scrolls inside the rail; in the drawer the whole drawer scrolls.
  return <aside aria-label="项目导航" className={cn("shell-ground flex flex-col gap-0.5 pb-3 pl-1 pr-3 pt-3.5", inDrawer ? "min-h-full pl-3" : "h-full")}>
    <div data-ui="">
      <a href="/" onClick={props.onNavigate} className="mb-3 flex items-center gap-2.5 rounded-lg bg-raised px-3 py-2.5 border border-border hover:bg-selected focus-visible:shadow-[var(--focus-ring)] outline-none">
        <span aria-hidden="true" className="flex size-[30px] shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-accent-foreground">{projectInitial(props.projectTitle)}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-semibold" title={props.projectTitle}>{props.projectTitle || "正在读取项目…"}</span>
          <span className="text-caption text-muted-foreground">切换项目</span>
        </span>
        <ChevronsUpDown size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
      </a>
      {/* 跳到 (Task 5eb93990): an id, an id prefix or a PR number opens the object; ⌘K / Ctrl+K opens the same box anywhere. */}
      <JumpButton className="mb-2" />
    </div>
    {/* Each space lists its sections, then the objects of the section on screen: under 统筹安排 and in an agent's
        conversation that is the agent directory, elsewhere the list the page itself supplies. */}
    {space === "team" && listsAgents(route)
      ? <div className={scrolls}>
        <nav data-ui="" aria-label={`${spaceLabels[space]}分区`} className="mb-3">{sections}</nav>
        <SessionNavigation key={`${props.actor}:${projectId}`} token={props.token} projectId={projectId} selectedId={selectedSession}
          onNavigate={props.onNavigate} state={props.sessionState} onState={props.onSessionState} />
      </div>
      : <nav data-ui="" aria-label={space === "today" ? "今天与简报" : `${spaceLabels[space]}分区`} className={scrolls}>
        {space === "today" ? <TodayRail projectId={projectId} onToday={spaceOf(route) === "today"} onNavigate={props.onNavigate}
          count={waiting !== 0 ? <SpaceCount count={waiting} label={waitingLabel(waiting)} className="flex shrink-0" /> : undefined} /> : sections}
        {(inDrawer || !compact) && <ContextRailSlot className="mt-3 empty:hidden" onNavigate={props.onNavigate} />}
      </nav>}
    {/* 今天's rail ends with 团队现在: who runs and whether anyone waits for the reader, leading to 统筹安排. */}
    {space === "today" && <div data-ui="" className="pl-2 pt-2"><TeamNowCard projectId={projectId} token={props.token} onNavigate={props.onNavigate} /></div>}
    <div data-ui="" className="mt-2 flex items-center gap-2.5 border-t border-border px-2 pt-2.5">
      <PersonAvatar name={props.actor} size={30} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-medium" title={props.actor}>{props.actor}</span>
        <span className="text-caption text-muted-foreground">{permissionText(props.permissions)}</span>
      </span>
      <AccountMenu {...props} trigger={<IconButton label="设置与账号" icon={<Settings size={18} />} />} />
    </div>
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
    className={cn("selected-mark flex items-center gap-2.5 rounded-md px-3 py-2 text-text-secondary hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)] outline-none",
      current && "bg-accent font-semibold text-foreground hover:bg-accent")}>
    {item.icon && <Icon name={item.icon} size={18} filled={current} className="shrink-0" data-section-icon={item.section} />}
    <span className="min-w-0 flex-1 truncate">{item.label}</span>
    {hint && <span className="shrink-0 text-caption font-normal text-warning" title={hint.label} data-section-hint={item.section}><span aria-hidden="true">{hint.text}</span><span className="sr-only">，{hint.label}</span></span>}
    {total && <span className="shrink-0 font-numeric text-label font-medium tabular-nums text-muted-foreground" title={total.label} data-section-count={item.section}>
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

/** 外观: 跟随系统 / 浅色 / 深色, this browser's own preference (shared/theme.ts); in the account menu, so it is on every page. */
function ThemeChoice() {
  const preference = React.useSyncExternalStore(subscribeTheme, readThemePreference, () => defaultThemePreference);
  return <div role="group" aria-label="外观">
    <DropdownMenuLabel className="text-caption">外观</DropdownMenuLabel>
    {(["system", "light", "dark"] as const).map(value => {
      const ThemeIcon = value === "system" ? Monitor : value === "light" ? Sun : Moon;
      return <DropdownMenuItem key={value} role="menuitemradio" aria-checked={preference === value} onSelect={() => setThemePreference(value)}>
        <ThemeIcon size={16} aria-hidden="true" />{themeLabels[value]}{preference === value && <Check size={14} aria-hidden="true" className="ml-auto" />}
      </DropdownMenuItem>;
    })}
  </div>;
}

const accountMenuIcons: Partial<Record<Section, React.ReactNode>> = {
  settings: <Settings size={16} aria-hidden="true" />, runtime: <Plug size={16} aria-hidden="true" />,
  connectors: <MessagesSquare size={16} aria-hidden="true" />, collaboration: <ReceiptText size={16} aria-hidden="true" />,
};

/** 线上版本 in the settings menu: the commit and build time on the entry itself; it opens the section of 项目设置 with the rest. Read when the menu opens. */
function VersionItem({ projectId }: { projectId: string }) {
  const version = useVersion(projectId);
  return <DropdownMenuItem data-menu-version="" onSelect={() => navigate(`${href(projectId, "settings")}#${versionAnchor}`)}>
    <Tag size={16} aria-hidden="true" />
    <span className="flex min-w-0 flex-col"><span>线上版本</span><span className="font-numeric text-caption leading-(--leading-tight) tabular-nums text-muted-foreground [overflow-wrap:anywhere]">{versionLine(version)}</span></span>
  </DropdownMenuItem>;
}

/**
 * 设置菜单: the pages about how the project is connected and run (they take no place in a space), 线上版本, then 外观, 切换项目 and 退出. The page the
 * reader is on is marked (`aria-current`), since no space entry is lit while it is open.
 */
function AccountMenu({ route, projectId, actor, permissions, logout, trigger }: AppShellProps & { trigger: React.ReactElement }) {
  const go = (section: Section) => navigate(href(projectId, section));
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
    <DropdownMenuContent align="end" side="top" className="w-56">
      <DropdownMenuLabel><span className="block truncate text-foreground">{actor}</span><span className="text-caption">{permissionText(permissions)}</span></DropdownMenuLabel>
      <DropdownMenuSeparator />
      {accountMenuNavigation.map(item => { const current = route.section === item.section || item.section === "settings" && route.section === "repository";
        return <DropdownMenuItem key={item.section} aria-current={current ? "page" : undefined} className={current ? "font-semibold text-foreground" : undefined} onSelect={() => go(item.section)}>
          {accountMenuIcons[item.section]}{item.label}{current && <Check size={14} aria-hidden="true" className="ml-auto" />}</DropdownMenuItem>; })}
      <VersionItem projectId={projectId} />
      <DropdownMenuSeparator />
      <ThemeChoice />
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => navigate("/")}><ChevronsUpDown size={16} aria-hidden="true" />切换项目</DropdownMenuItem>
      <DropdownMenuItem onSelect={logout}><LogOut size={16} aria-hidden="true" />退出</DropdownMenuItem>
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
