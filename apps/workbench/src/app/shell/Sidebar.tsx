// The sidebar (canvas boards 外壳 · 今天, 外壳 · 任务页, 外壳 · 收起的侧栏): one column for the whole project. The project and 跳到 at the top; every
// entry of the three spaces listed at once (今天 and 目标与里程碑, then 工作, then 团队), each with what is true of it now (how many things wait for
// the reader, how many tasks are open, whether the team is stopped); under them the objects the page on screen lists (the earlier reports on 今天,
// the tasks beside a task, the agents beside a conversation); the person at the foot. Collapsed (the reader's choice, or below 1100px) it is the same
// entries as icons, 64px wide. The phone's drawer shows the full form.
import * as React from "react";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Button, Icon, IconButton, Logo, PersonAvatar, StatusDot, cn } from "@evoloop/ui";
import type { ProviderHoldListing } from "@evoloop/contracts/provider-hold";
import { href, type Route, type Section } from "../../shared/routes";
import { reviewDueCount, useDuties } from "../../shared/duties";
import { holdLine, holdSummary } from "../../shared/providerHoldPresentation";
import { ContextRailSlot } from "../../shared/ui/ContextRail";
import { SessionNavigation, type SessionNavigationState } from "../../features/sessions/SessionNavigation";
import { TeamNowCard } from "../../features/sessions/TeamNowCard";
import { TeamRail, useTeamEntryWord } from "../../features/team/TeamRail";
import { TodayRail } from "../../features/overview/TodayRail";
import { useBriefParam } from "../../features/overview/briefReads";
import { useGoalDaysLeft } from "../../features/overview/goalDaysLeft";
import { openTaskCountLabel, openTaskCountText, useOpenTaskCount } from "../../features/workflow/openTaskCount";
import { AccountMenu, permissionText, roleText } from "./AccountMenu";
import { JumpButton, JumpRailButton } from "./JumpHost";
import { entryHref, entryOf, listedEntries, listsAgents, navigationGroups, spaceLabels, waitingMeta, type EntryMeta, type NavItem, type Space } from "./spaces";

export interface SidebarProps {
  route: Route; projectId: string; projectTitle: string; actor: string; actorLabel: string; permissions: readonly string[]; token: string; logout(): void;
  /** What waits for the reader plus the operations whose result is unknown; null while the first cannot be counted. */
  waiting: number | null;
  providerHolds?: ProviderHoldListing | undefined;
  presentSections?: ReadonlySet<Section> | undefined;
  /** The space whose objects are listed under the entries; null on a page that belongs to none and lists its own. */
  space: Space | null;
  sessionState: SessionNavigationState;
  onSessionState(update: (state: SessionNavigationState) => SessionNavigationState): void;
  onNavigate(): void;
  /** Icons alone. Never in the drawer. */
  collapsed?: boolean;
  /** The reader's switch between the two forms; absent in the drawer. */
  onToggle?: (() => void) | undefined;
  inDrawer?: boolean;
  /** Below 760px the wide column is not on screen: only the drawer holds the page's object list. */
  compact: boolean;
}

const row = "selected-mark flex h-9 items-center gap-2.5 rounded-md px-2.5 text-text-secondary outline-none hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]";
const iconRow = "selected-mark relative flex size-10 items-center justify-center rounded-md text-text-secondary outline-none hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]";
const groupTitle = "m-0 flex h-6 items-center px-2.5 text-caption font-medium tracking-[0.04em] text-muted-foreground";

function Meta({ meta, section, describedBy }: { meta: EntryMeta; section: Section; describedBy: string }) {
  // A quiet figure is the entry's description, not part of its name: the link stays 任务 for a screen reader and for every link that names it.
  if (meta.kind === "total" || meta.kind === "quiet") return <span title={meta.label} data-section-count={meta.kind === "total" ? section : undefined} data-section-quiet={meta.kind === "quiet" ? section : undefined}
    className={cn("shrink-0 font-normal text-muted-foreground", meta.kind === "total" ? "font-numeric text-small font-medium tabular-nums" : "text-caption")}>
    <span aria-hidden="true">{meta.text}</span><span id={describedBy} hidden>{meta.label}</span></span>;
  const said = <><span aria-hidden="true">{meta.text}</span><span className="sr-only">，{meta.label}</span></>;
  if (meta.kind === "wait") return <span title={meta.label} data-section-wait={section}
    className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-warning-soft px-1.5 font-numeric text-caption font-semibold tabular-nums text-warning">{said}</span>;
  if (meta.kind === "stop") return <span title={meta.label} data-section-stop={section} className="inline-flex shrink-0 items-center gap-1.5 text-caption font-normal text-destructive"><StatusDot tone="blocked" />{said}</span>;
  return <span title={meta.label} data-section-hint={section} className="shrink-0 text-caption font-normal text-warning">{said}</span>;
}

function Entry({ item, current, to, onNavigate, meta, collapsed }: { item: NavItem; current: boolean; to: string; onNavigate(): void; meta: EntryMeta | null; collapsed: boolean }) {
  const describedBy = React.useId();
  const icon = item.icon && <Icon name={item.icon} size={collapsed ? 20 : 18} filled={current} className={cn("shrink-0", current && "text-running")} data-section-icon={item.section} />;
  if (collapsed) {
    const said = meta ? `${item.label}，${meta.label}` : item.label;
    return <a href={to} onClick={onNavigate} aria-current={current ? "page" : undefined} aria-label={said} title={said} className={iconRow} data-entry={item.section}>
      {icon}
      {meta?.kind === "wait" && <span aria-hidden="true" className="absolute -right-0.5 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 font-numeric text-caption font-semibold leading-(--leading-tight) tabular-nums text-background">{meta.text}</span>}
      {meta?.kind === "stop" && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-2 rounded-full bg-destructive shadow-[0_0_0_2px_var(--surface-sunken)]" />}
    </a>;
  }
  const described = meta && (meta.kind === "total" || meta.kind === "quiet");
  return <a href={to} onClick={onNavigate} aria-current={current ? "page" : undefined} aria-describedby={described ? describedBy : undefined} className={row} data-entry={item.section}>
    {icon}<span className="min-w-0 flex-1 truncate">{item.label}</span>
    {meta && <Meta meta={meta} section={item.section} describedBy={describedBy} />}
  </a>;
}

export function Sidebar(props: SidebarProps) {
  const { route, projectId, space, collapsed = false, inDrawer = false, compact, onNavigate } = props;
  const entry = entryOf(route);
  // A list entry leads back to its list as the reader left it; the entry of the page on screen is the page's plain address (a second click clears the view).
  const store = typeof window === "undefined" ? null : window.sessionStorage;
  const onToday = space === "today" && entry === "overview";
  // An earlier report being read is the marked row (in 往日日报): 今天 is then the way back, not the page on screen.
  const brief = useBriefParam();
  // What each entry says after its name. Each is a read the entry's own page makes under the same key, so the two cannot disagree.
  const open = useOpenTaskCount(projectId, true);
  const duties = useDuties(projectId);
  const due = duties.roles ? reviewDueCount(duties.roles, Date.now()) : 0;
  const goal = useGoalDaysLeft(projectId);
  const teamWord = useTeamEntryWord(projectId, props.token);
  const held = holdSummary(props.providerHolds);
  const metas: Partial<Record<Section, EntryMeta | null>> = {
    overview: waitingMeta(props.waiting),
    journey: goal ? { kind: goal.late ? "hint" : "quiet", text: goal.text, label: goal.label } : null,
    work: open ? { kind: "total", text: openTaskCountText(open), label: openTaskCountLabel(open) } : null,
    team: held ? { kind: "stop", text: "停着", label: holdLine(held) } : teamWord ? { kind: "quiet", text: teamWord, label: `团队：${teamWord}` }
      : due ? { kind: "hint", text: `${due} 项该回看`, label: `${due} 项职责的试行已过回看日${duties.stale ? "（上次读回，当前待核对）" : ""}` } : null,
  };
  const groups = navigationGroups.map((group, index) => <nav key={group.space} data-ui="" aria-label={`${spaceLabels[group.space]}分区`} data-nav-group={group.space} className={cn("flex flex-col gap-0.5", collapsed && "items-center")}>
    {group.heading ? (collapsed ? <span aria-hidden="true" className="my-1.5 h-px w-6 bg-border" /> : <p className={groupTitle}>{group.heading}</p>)
      : index > 0 && <span aria-hidden="true" className={cn("my-1.5 h-px bg-border", collapsed ? "w-6" : "mx-2.5")} />}
    <ul className={cn("m-0 flex list-none flex-col gap-0.5 p-0", collapsed && "items-center")}>
      {listedEntries(group.items, props.presentSections, entry).map(item => <li key={item.section}>
        <Entry item={item} current={entry === item.section && !(item.section === "overview" && onToday && !!brief)} onNavigate={onNavigate} meta={metas[item.section] ?? null} collapsed={collapsed}
          to={entry === item.section ? href(projectId, item.section) : entryHref(store, props.actor, projectId, item.section)} /></li>)}
    </ul>
  </nav>);
  const account = <AccountMenu route={route} projectId={projectId} projectTitle={props.projectTitle} actor={props.actorLabel} permissions={props.permissions} logout={props.logout}
    trigger={collapsed ? <Button variant="ghost" size="inline" aria-label="设置与账号" title={`${props.actorLabel}，${permissionText(props.permissions)}`} className="mt-1.5 size-8 rounded-full p-0 hover:bg-transparent"><PersonAvatar name={props.actorLabel} self size={32} /></Button>
      : <IconButton label="设置与账号" icon={<Icon name="sliders" size={20} />} />} />;

  if (collapsed) return <aside aria-label="项目导航" data-sidebar="icons" className="shell-ground flex h-full flex-col items-center gap-0.5 border-r border-border pb-3 pt-3.5">
    <div data-ui="" className="flex flex-col items-center gap-2.5 pb-1.5">
      <a href="/" aria-label="evoLoop 项目列表" title={props.projectTitle ? `${props.projectTitle}，切换项目` : "切换项目"} data-project-switch="" className="rounded-lg outline-none focus-visible:shadow-[var(--focus-ring)]"><Logo size={28} /></a>
      <JumpRailButton />
    </div>
    <span aria-hidden="true" className="mb-1.5 h-px w-6 bg-border" />
    {groups}
    <span className="flex-1" />
    <div data-ui="" data-account-row="" className="flex flex-col items-center">
      {props.onToggle && <IconButton label="展开项目导航" aria-expanded={false} icon={<PanelLeftOpen size={18} strokeWidth={1.7} />} onClick={props.onToggle} />}
      {account}
    </div>
  </aside>;

  // The entries stay where they are; what scrolls is the page's own list under them (on a very short window the whole sidebar scrolls as
  // well, so the list keeps a usable height). In the drawer the whole drawer scrolls.
  // A list longer than its room would be cut flush against what follows (团队现在, the account row): its last 24px fade out instead, with as
  // much room at its end, and a row brought in by the keyboard stops the same 24px above the foot (scroll-padding), clear of the fade.
  const scrolls = cn("flex flex-1 flex-col gap-3.5", !inDrawer && "min-h-40 overflow-y-auto scroll-pb-6 pb-6 [mask-image:linear-gradient(to_bottom,#000_calc(100%-24px),transparent)]");
  const selectedSession = route.session ? route.session.includes(":") ? route.session : `owned:${route.session}` : undefined;
  return <aside aria-label="项目导航" data-sidebar="full" className={cn("shell-ground flex flex-col gap-3.5 px-2", inDrawer ? "grow shrink-0 pt-1" : "h-full overflow-y-auto border-r border-border pb-3 pt-3.5")}>
    <div data-ui="" className="flex flex-col gap-3">
      <div className="flex h-9 items-center gap-1 pl-1.5">
        <a href="/" onClick={onNavigate} data-project-switch="" title={props.projectTitle ? `${props.projectTitle}，切换项目` : "切换项目"}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md outline-none focus-visible:shadow-[var(--focus-ring)]">
          <Logo size={28} />
          <span className="truncate text-figure font-semibold leading-(--leading-tight)">{props.projectTitle || "正在读取项目…"}</span>
          <Icon name="chevrons-vertical" size={16} className="shrink-0 text-muted-foreground" /><span className="sr-only">切换项目</span>
        </a>
        {props.onToggle && <IconButton label="收起项目导航" aria-expanded icon={<PanelLeftClose size={18} strokeWidth={1.7} />} onClick={props.onToggle} />}
      </div>
      <JumpButton />
    </div>
    <div data-ui="" className="flex shrink-0 flex-col gap-3.5">{groups}</div>
    <div className={scrolls} data-rail-list="">
      {route.section === "team" ? <TeamRail projectId={projectId} token={props.token} onNavigate={onNavigate} />
        : space === "team" && listsAgents(route)
        ? <SessionNavigation key={`${props.actor}:${projectId}`} token={props.token} actorId={props.actor} projectId={projectId} selectedId={selectedSession}
          onNavigate={onNavigate} state={props.sessionState} onState={props.onSessionState} />
        : <>
          {onToday && <TodayRail projectId={projectId} onNavigate={onNavigate} />}
          {(inDrawer || !compact) && <ContextRailSlot className="empty:hidden" onNavigate={onNavigate} />}
        </>}
    </div>
    {/* 今天 (the page itself, not 目标与里程碑, whose list is the goal tree) ends with 团队现在 (left out on a window under 820px tall, where the reports above it need the room): who runs and whether anyone waits for the reader, leading to 统筹安排. */}
    {onToday && <div data-ui="" className="[@media(max-height:820px)]:hidden"><TeamNowCard projectId={projectId} token={props.token} onNavigate={onNavigate} heldSessionIds={held?.sessionIds} /></div>}
    <div data-ui="" data-account-row="" className="flex items-center gap-2.5 border-t border-border pl-1.5 pt-3" title={`${props.actorLabel}，${permissionText(props.permissions)}`}>
      <PersonAvatar name={props.actorLabel} self size={32} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate font-semibold leading-(--leading-tight)">{props.actorLabel}</span>
        <span className="truncate text-caption text-muted-foreground" data-account-role="">{roleText(props.permissions)}</span>
      </span>
      {account}
    </div>
    {/* In the phone's drawer the whole drawer scrolls, so a long list is cut by the screen's edge: its last 24px fade into the drawer's ground
        (a band that stays at the bottom while there is more below), and the same band is the room at the end. */}
    {inDrawer && <div aria-hidden="true" data-drawer-fade="" className="pointer-events-none sticky bottom-0 -mx-2 h-6 shrink-0 bg-linear-to-t from-sunken to-transparent" />}
  </aside>;
}
