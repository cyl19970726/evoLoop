import type { Principal } from "@evoloop/contracts";
import { useInboxCount } from "../../features/workflow/inboxReads";
import { shellInboxCount } from "../../features/workflow/inboxModel";
import { href } from "../../shared/routes";
import { memberName } from "../../shared/actorNames";
import type { ProjectMembersView } from "@evoloop/contracts/project-configuration";
// The workbench frame (docs/frontend/layout.md, canvas boards 外壳): one sidebar for the whole project (app/shell/Sidebar.tsx) and the work panel
// with the centre column and the right column. Below 760px the sidebar is a drawer and the three spaces (今天, 工作, 团队) are the tab bar. The frame
// is built from @evoloop/ui inside [data-ui]. Pages render in the centre; the window scrolls the centre.
import * as React from "react";
import { Menu } from "lucide-react";
import { GIB, type HostDiskSpace } from "@evoloop/contracts/host-disk-space";
import { CountDot, Button, Icon, IconButton, Logo, Notice, Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, cn, type NoticeTone } from "@evoloop/ui";
import { parseRoute, type Route } from "../../shared/routes";
import { currentPath, onAddressChange } from "../../shared/navigation";
import { request } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { ProviderHoldBar } from "./ProviderHoldBar";
import { JumpHost, JumpIconButton } from "./JumpHost";
import { emptySessionNavigationState, type SessionNavigationState } from "../../features/sessions/SessionNavigation";
import { useBriefParam, useTodayKey } from "../../features/overview/briefReads";
import { TodayDate } from "../../features/overview/TodayDate";
import { ContextPanelColumn, ContextPanelProvider } from "../../shared/ui/ContextPanel";
import { SidebarFoldContext } from "../../shared/ui/sidebarFold";
import { ContextRailProvider } from "../../shared/ui/ContextRail";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import { AccountMenu } from "./AccountMenu";
import { Sidebar } from "./Sidebar";
import { pageLabel, rememberEntry, rememberSpace, sidebarWidths, spaceHref, spaceLabels, spaceOf, spaces, type Space } from "./spaces";
import { serviceErrorCodes } from "../../shared/errorCodes";
import { registerErrorCodes } from "../../shared/errorPresentation";

export { roleText, runtimeReading } from "./AccountMenu";

// The service codes in words load with the workspace, not with the sign-in page (shared/errorCodes.ts).
registerErrorCodes(serviceErrorCodes);

export interface AppShellProps {
  route: Route; projectId: string; projectTitle: string; principal: Principal;
  receiptCount: number;
  members: ProjectMembersView | undefined;
  token: string; logout(): void; children: React.ReactNode;
  /** Notices above every page: unconfirmed operations, storage problems, project read failures. */
  notices?: ShellNoticeItem[];
  /** The provider holds as read ("运行受阻"): the one-line bar above every page, or nothing while none is held. */
  providerHolds?: import("@evoloop/contracts/provider-hold").ProviderHoldListing | undefined;
  /** Optional sections that have records or a configured backend: only these are listed (the page the reader is on stays listed). */
  presentSections?: ReadonlySet<import("../../shared/routes").Section> | undefined;
}

/** The project's place at the top of the sidebar while no project is open: the mark and what the read says. */
function ProjectSwitcher({ status }: { status?: string }) {
  return <a href="/" data-project-switch="" className="flex h-9 items-center gap-2.5 rounded-md pl-1.5 outline-none focus-visible:shadow-[var(--focus-ring)]">
    <Logo size={28} />
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-figure font-semibold leading-(--leading-tight)" title={status}>{status || "正在读取项目…"}</span>
      <span className="text-caption text-muted-foreground">切换项目</span>
    </span>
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
    <header className="shell-ground border-b border-border p-3 compact:border-b-0 compact:border-r compact:px-3 compact:pt-3.5">
      <ProjectSwitcher status={switcher} />
    </header>
    <main className="min-w-0 bg-background px-4 py-5 compact:px-8 compact:py-7">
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
  const { route, projectId, principal } = props;
  const actor = principal.actorId;
  const inbox = useInboxCount(projectId, principal);
  const inboxCount = shellInboxCount(inbox);
  const inboxNotice = route.section !== "overview" && inbox.state === "unknown"
    ? <ShellNotice tone="waiting" text={inbox.text} link={{ href: `${href(projectId, "overview")}#waiting`, label: "去今天核对" }} /> : null;
  const members = props.members;
  const member = members?.status === "available" && members.items.find(item => item.actorId === actor);
  const actorLabel = member ? memberName(member) : "项目成员（未登记名字）";
  // Keep the last space's frame width on account pages. The two standalone pages supply their own inner list.
  const own = spaceOf(route);
  const [stayed, setStayed] = React.useState<Space>(own ?? "today");
  if (own && own !== stayed) setStayed(own);
  const space = own ?? stayed;
  const navigationSpace = own === null && (route.section === "runtime" || route.section === "collaboration") ? null : space;
  const compact = !useMediaQuery("(min-width: 760px)");
  // A conversation scrolls inside its timeline and keeps its header and composer in the window.
  const conversation = route.section === "sessions" ? !!route.session : route.section === "runtime" && !!route.session?.includes(":");
  const store = typeof window === "undefined" ? null : window.sessionStorage;
  // The address including quiet rewrites (a list's filter, search or selected row), so each space is remembered as
  // the reader left it and the space links point there.
  const path = React.useSyncExternalStore(onAddressChange, currentPath, currentPath);
  React.useEffect(() => { const here = parseRoute(path); rememberSpace(store, actor, projectId, here, path); rememberEntry(store, actor, projectId, here, path); }, [store, actor, projectId, path]);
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
  // The sidebar follows the width (names from 1100px, icons below) until the reader toggles it; that choice is kept.
  const roomy = useMediaQuery("(min-width: 1100px)");
  const [railChoice, setRailChoice] = React.useState<"shown" | "hidden" | null>(() => {
    try { const saved = localStorage.getItem("evoloop:rail"); return saved === "shown" || saved === "hidden" ? saved : null; } catch { return null; }
  });
  // A page reading beside its conversation folds the sidebar for as long as it reads (shared/ui/sidebarFold.ts), unless the sidebar was
  // once expanded by hand during such a fold: that is kept on this device and the sidebar then stays as chosen.
  const [readingFolds, setReadingFolds] = React.useState(0);
  const [keptWhileReading, setKeptWhileReading] = React.useState(() => { try { return localStorage.getItem("evoloop:rail-reading") === "kept"; } catch { return false; } });
  const sidebarFold = React.useMemo(() => ({ claim: () => { setReadingFolds(count => count + 1); return () => setReadingFolds(count => count - 1); } }), []);
  const foldedForReading = readingFolds > 0 && !keptWhileReading && roomy;
  const railHidden = foldedForReading || (railChoice ? railChoice === "hidden" : !roomy);
  const toggleRail = () => {
    if (foldedForReading) {
      setKeptWhileReading(true);
      try { localStorage.setItem("evoloop:rail-reading", "kept"); } catch { /* memory only */ }
      if (railChoice === "hidden" || (!railChoice && !roomy)) { setRailChoice("shown"); try { localStorage.setItem("evoloop:rail", "shown"); } catch { /* memory only */ } }
      return;
    }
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
  const inboxDot = inboxCount === null ? null : inboxCount + props.receiptCount;
  // One object-list slot at a time: the wide sidebar, or the drawer on narrow screens.
  const railProps = { route, projectId, projectTitle: props.projectTitle, actor, actorLabel, permissions: principal.permissions, token: props.token, logout: props.logout, waiting: inboxDot,
    providerHolds: props.providerHolds, presentSections: props.presentSections, space: own, sessionState, onSessionState: updateSessionState, onNavigate: afterNavigate, compact };

  return <SidebarFoldContext.Provider value={sidebarFold}><ContextRailProvider><ContextPanelProvider space={own === "today" ? "overview" : space}>
    {/* On a phone there is no shell to see round the work panel: the page is one ground from the top bar to the tab bar, so a page shorter than
        the screen does not end in a band of the shell colour below its content. */}
    <div className={cn("bg-sunken text-foreground max-compact:bg-background", conversation ? "fixed inset-0 flex flex-col overflow-clip" : "min-h-dvh")}>
      <div data-ui=""><a href="#workspace-main" onClick={event => { event.preventDefault(); document.getElementById("workspace-main")?.focus(); }}
        className="sr-only z-50 focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:shadow-md">跳到内容</a></div>
      {import.meta.env.DEV && <div data-ui="" role="status" className="fixed bottom-3 right-3 z-40 rounded-md bg-warning-soft px-3 py-1 text-caption text-warning compact:bottom-3 max-compact:bottom-20">
        {window.location.port === "5181" ? "开发测试预览 · 模拟数据 · 尚未发布" : "开发预览 · 连接现有数据 · 尚未发布"}</div>}
      {/* One tree for every width, switched by CSS at 760px: crossing it restyles the frame in the same frame as the
          viewport change and never remounts the pages (their state and drafts stay). */}
      {/* The phone's top bar (the drawing MobileE): 56px on the panel colour with a line under it. On 今天 the title is the drawing's one line,
          今天 11.10 周二; elsewhere the page's name. The menu key (the drawer with the sections), the magnifier (跳到) and the right column's key stay. */}
      <header data-ui="" data-shell="mobile-header" className="sticky top-0 z-30 flex h-[57px] shrink-0 items-center gap-1.5 border-b border-border bg-background/95 pl-1.5 pr-12 backdrop-blur compact:hidden">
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
          <Sidebar {...railProps} inDrawer />
        </SheetContent>
      </Sheet>
      {/* The sidebar is 248px with the names and 64px with the icons alone (sidebarWidths), on the shell's ground with a line to its right; the work
          panel starts at that line, flush with the top of the window. The window scrolls the centre, and sticky headers inside stick to the window. */}
      <div data-shell="frame" data-rail={compact ? "drawer" : railHidden ? "hidden" : "shown"}
        data-rail-width={compact ? undefined : sidebarWidths[railHidden ? "hidden" : "shown"]}
        className={cn("compact:grid", conversation ? "flex min-h-0 flex-1 compact:grid-rows-[minmax(0,1fr)]" : "block compact:min-h-dvh", railHidden ? "compact:grid-cols-[var(--sidebar-width-collapsed)_minmax(0,1fr)]" : "compact:grid-cols-[var(--sidebar-width)_minmax(0,1fr)]")}>
        {/* Below 760px the sidebar is the drawer alone: the column is not mounted, so nothing of it is in the page twice. */}
        {!compact && <div data-shell="sidebar" className={cn("sticky top-0", conversation ? "h-full min-h-0" : "h-dvh")}><Sidebar {...railProps} collapsed={railHidden} onToggle={toggleRail} /></div>}
        {/* Reserve the center track even in the first frame after resizing, before React mounts the desktop sidebar. */}
        <div data-shell="panel" className={cn("flex min-w-0 bg-background", conversation && "min-h-0 flex-1 overflow-clip compact:col-start-2")}>
          <main id="workspace-main" ref={mainRef} tabIndex={-1}
            className={cn("min-w-0 flex-1 outline-none max-compact:[&_h1[data-echo]]:sr-only",
              conversation
                ? "flex min-h-0 flex-col max-compact:pb-3 [&>[data-page-key]:not([hidden])]:flex [&>[data-page-key]:not([hidden])]:min-h-0 [&>[data-page-key]:not([hidden])]:flex-1 [&>[data-page-key]:not([hidden])]:flex-col"
                : "max-compact:pb-20")}><ProviderHoldBar listing={props.providerHolds} projectId={projectId} route={route} /><HostDiskSpaceNotice projectId={projectId} token={props.token} />{props.notices?.map(({ key, ...notice }) => <ShellNotice key={key} {...notice} />)}{inboxNotice}{props.children}</main>
          <ContextPanelColumn />
        </div>
      </div>
      <nav data-ui="" data-shell="tabs" aria-label="空间"
        className={cn("z-30 grid grid-cols-4 border-t border-border bg-sunken pb-[env(safe-area-inset-bottom)] compact:hidden",
          conversation ? "shrink-0" : "fixed inset-x-0 bottom-0")}>
        {spaces.map(target => <TabLink key={target} href={spaceLink(target)} label={spaceLabels[target]} selected={navigationSpace === target}
          icon={<Icon name={target} size={22} filled={navigationSpace === target} data-space-icon={target} />} {...target === "today" ? { count: inboxDot, countLabel: waitingLabel(inboxDot) } : {}} />)}
        <AccountMenu route={route} projectId={projectId} projectTitle={props.projectTitle} actor={actorLabel} permissions={principal.permissions} logout={props.logout} trigger={<Button variant="ghost" size="inline" aria-label="我的：账号与设置" className="h-17 flex-col gap-[3px] rounded-none text-tab font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"><Icon name="person" size={22} />我的</Button>} />
      </nav>
    </div>
  </ContextPanelProvider></ContextRailProvider></SidebarFoldContext.Provider>;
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

export interface ShellNoticeItem {
  key: string; tone?: NoticeTone; text: string;
  /** The service's original answer behind `text`, shown folded as 诊断信息. */
  detail?: string | null;
  link?: { href: string; label: string }; button?: { label: string; onClick: () => void; quiet?: boolean };
}

function HostDiskSpaceNotice({ projectId, token }: { projectId: string; token: string }) {
  const { data } = useProjectQuery(projectId, ["host-disk-space"], signal =>
    request<HostDiskSpace>(token, `/api/projects/${encodeURIComponent(projectId)}/runtime/disk-space`, 15_000, { signal }),
    { refetchInterval: 30_000, retry: false });
  if (!data || data.availableBytes === null || !Number.isSafeInteger(data.availableBytes) || data.availableBytes < 0
    || !Number.isSafeInteger(data.minimumBytes) || data.minimumBytes <= 0 || data.availableBytes >= data.minimumBytes) return null;
  const free = (data.availableBytes / GIB).toFixed(2);
  return <ShellNotice tone="error" text={`磁盘空间不足，剩余 ${free} GiB。请清理已合并的干净工作树，或请发布维护者清理过期发布目录。`} />;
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
