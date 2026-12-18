import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentAvatar, AvatarPlaceholder, Button, Icon, IconButton, Sheet, SheetContent, SheetDescription, SheetTitle, cn, railGroupTitle } from "@evoloop/ui";
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { href } from "../../shared/ui/shared";
import { withReturn, type ReturnFrom } from "../../shared/returnLink";
import { agentDisplayName, agentNameCollisions } from "../../shared/agentNamePresentation";
import { useDuties } from "../../shared/duties";
import { useSessionDirectoryGroup, type DirectoryMembership } from "./useSessionDirectoryGroup";
import { agentLook, presenceOf } from "./agentLook";
import { isLeaderSession } from "./arrangementModel";
import { leaderSeat, readStateOf } from "./arrangementPresentation";
import { groupSessionsByClass, sessionClassLabel, sessionClassOrder } from "./sessionDirectoryPresentation";
import { useAgentStatusOf } from "./useAgentStatusOf";
import { markSeen, onSeenChange, seenScope, unseen } from "./seenAgents";

/** A link to one agent; `from` (the page of this project it is opened from, the reader, optionally that page's name)
 * gives the agent page its way back (shared/returnLink.ts). */
export const sessionHref = (projectId: string, key: string, from?: ReturnFrom | null) =>
  withReturn(`${href(projectId, "sessions")}?${new URLSearchParams({ session: key })}`, from);

export interface SessionNavigationState {
  query: string;
  historyOpen: boolean;
  pages: Record<DirectoryMembership, number>;
  scrollTop: number;
}
export const emptySessionNavigationState = (): SessionNavigationState => ({
  query: "", historyOpen: false, pages: { current: 1, historical: 1, unclassified: 1 }, scrollTop: 0,
});

export function SessionNavigation({ token, actorId, projectId, selectedId, onNavigate, state, onState }: {
  token: string; actorId: string; projectId: string; selectedId?: string; onNavigate(): void;
  state: SessionNavigationState; onState(update: (state: SessionNavigationState) => SessionNavigationState): void;
}) {
  const { query, historyOpen } = state;
  const root = useRef<HTMLElement>(null);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const scrollRestored = useRef(false);
  const [search, setSearch] = useState(query.trim());
  const searchPending = query.trim() !== search;
  const [connectOpen, setConnectOpen] = useState(false);
  // The search field is shown when the reader asks for it, and whenever a query is kept (coming back to the directory with one).
  const [searchShown, setSearchShown] = useState(false);
  const searchOpen = searchShown || !!query;
  const [retries, setRetries] = useState<Record<DirectoryMembership, number>>({ current: 0, historical: 0, unclassified: 0 });
  useEffect(() => { const timer = window.setTimeout(() => setSearch(query.trim()), 250); return () => window.clearTimeout(timer); }, [query]);
  const rememberPages = (membership: DirectoryMembership) => (count: number) => onState(previous =>
    previous.query.trim() !== search ? previous : { ...previous, pages: { ...previous.pages, [membership]: count } });
  const current = useSessionDirectoryGroup(token, projectId, "current", search, retries.current, !searchPending, state.pages.current, rememberPages("current"));
  // A selected agent that is not among the current team may be inside the 历史与待归类 fold: read it then, and open the fold once for it.
  const probing = !!selectedId && !!current.page && !current.items.some(session => session.key === selectedId);
  const historical = useSessionDirectoryGroup(token, projectId, "historical", search, retries.historical, (historyOpen || probing) && !searchPending, state.pages.historical, rememberPages("historical"));
  const unclassified = useSessionDirectoryGroup(token, projectId, "unclassified", search, retries.unclassified, (historyOpen || probing) && !searchPending, state.pages.unclassified, rememberPages("unclassified"));
  const openedFor = useRef<string | null>(null);
  const insideHistory = !!selectedId && [...historical.items, ...unclassified.items].some(session => session.key === selectedId);
  useEffect(() => {
    if (!insideHistory || openedFor.current === selectedId) return;
    openedFor.current = selectedId ?? null;
    onStateRef.current(previous => previous.historyOpen ? previous : { ...previous, historyOpen: true });
  }, [insideHistory, selectedId]);
  useEffect(() => {
    const host = root.current?.closest<HTMLElement>(".mobile-navigation") ?? root.current;
    if (!host) return;
    const remember = () => onStateRef.current(previous => previous.scrollTop === host.scrollTop ? previous : { ...previous, scrollTop: host.scrollTop });
    host.addEventListener("scroll", remember, { passive: true });
    return () => host.removeEventListener("scroll", remember);
  }, []);
  useEffect(() => {
    if (!current.page || scrollRestored.current) return;
    const host = root.current?.closest<HTMLElement>(".mobile-navigation") ?? root.current;
    if (!host) return;
    host.scrollTop = state.scrollTop;
    scrollRestored.current = true;
  }, [current.page, state.scrollTop]);
  // After a reload the selected agent may sit below the fold or inside the folded 历史与待归类 group: bring its row into view once per selection.
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId || scrolledTo.current === selectedId) return;
    const row = root.current?.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!row) return;
    scrolledTo.current = selectedId;
    row.scrollIntoView({ block: "center" });
  });
  // 不在这一页也知道 (ChatFlow): a row whose agent has news since you were last on its page says 有新的; being on the page marks it seen.
  const listed = [...current.items, ...historical.items, ...unclassified.items];
  const [, setSeenTick] = useState(0);
  const seen = seenScope(actorId, projectId);
  useEffect(() => onSeenChange(seen, () => setSeenTick(tick => tick + 1)), [seen]);
  const selectedProgress = listed.find(session => session.key === selectedId)?.lastProgressAt ?? null;
  useEffect(() => {
    if (!selectedId) return;
    const mark = () => { if (!document.hidden) markSeen(seen, selectedId, selectedProgress); };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [seen, selectedId, selectedProgress]);
  const news = unseen(seen, listed, selectedId ?? null);
  const totals = current.page?.totals;
  const grouped = groupSessionsByClass(current.items);
  const historicalCount = (totals?.historical ?? 0) + (totals?.unclassified ?? 0);
  // A closed agent says 已关闭 after its name; agents still open that would show the same name are told apart by their short identifier (a last
  // resort: business seats are numbered by duty, rememberSeats, so this is left for two open agents of one system duty).
  const collisions = agentNameCollisions([...current.items, ...historical.items, ...unclassified.items].filter(session => session.runtimeState !== "closed"));
  // One judgement of each agent's state, shared with 统筹安排 and the agent's page header (useAgentStatusOf), and one colour per duty (shared/duties.ts).
  const judged = useAgentStatusOf(projectId);
  const duties = useDuties(projectId);
  const emptyLeader = leaderSeat(duties, readStateOf({ data: current.page ?? undefined, error: current.error }), current.page);
  const statusOf = judged.rowStatusOf;
  // Row (design drawing TeamE): one line, as the section rows above it: the avatar says who (the duty's colour), which layer (a square for the system
  // layer) and the state (the dot at its corner), then the display name (the first four characters of the identifier after it only where two agents share
  // the name). An agent that waits for the reader says 等你 at the end of the row. The status sentence (the same wording source as the page header and
  // 统筹安排) is the avatar's hover hint and part of the link's accessible name. Engineering identifiers live in the right column.
  function item(session: ObservedSession) {
    const name = agentDisplayName(session);
    const closed = session.kind === "owned" && session.runtimeState === "closed";
    const short = closed ? null : collisions.get(session.key)?.slice(0, 4);
    const status = statusOf(session);
    const selected = selectedId === session.key;
    const look = agentLook(session, duties.toneOf);
    return <a key={session.key} href={sessionHref(projectId, session.key)} aria-current={selected ? "page" : undefined} onClick={onNavigate} data-tone={status.tone}
      className={cn("selected-mark session-nav-item flex h-[38px] items-center gap-2.5 rounded-md px-2.5 text-text-secondary hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)] outline-none",
        selected && "bg-accent font-semibold text-foreground hover:bg-accent")}>
      {/* Keep the hover hint on the decorative avatar so it cannot duplicate the link's accessible name. */}
      <span aria-hidden="true" title={`${name}：${status.text}`} className="inline-flex shrink-0"><AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} presence={presenceOf(judged.statusOf(session).kind)} ground="shell" size={28} /></span>
      <span className="session-nav-name flex min-w-0 flex-1 items-baseline gap-1.5"><span className="truncate">{name}</span>
        {short && <span className="session-nav-short shrink-0 text-caption font-normal text-muted-foreground">{short}</span>}
        {closed && <span className="session-nav-closed shrink-0 text-caption font-normal text-muted-foreground" aria-hidden="true">已关闭</span>}</span>
      <span className="sr-only" data-nav-status="">，{status.text}</span>
      {status.waitingOnMe ? <span className="shrink-0 text-caption font-normal text-warning" aria-hidden="true" data-nav-waiting="">等你</span>
        : news.has(session.key) && <><span className="sr-only">，有你没看过的新内容</span>
          <span className="flex shrink-0 items-center gap-1 text-caption font-normal text-primary animate-in fade-in-0 duration-(--duration-base) motion-reduce:animate-none" aria-hidden="true" data-nav-news="">
            <span className="size-1.5 rounded-full bg-primary" />有新的</span></>}
    </a>;
  }
  // A fixed position of the system layer nobody holds (DEC-055): a dashed seat and what is true of it, never a made-up agent.
  const seat = (name: string, state: string, glyph: "replay" | "message" | "leader", note?: string, failed = false) => <div key={name} data-system-seat={name} title={note}
    className="flex h-[38px] items-center gap-2.5 rounded-md px-2.5 text-text-secondary">
    <AvatarPlaceholder size={28} label={`${name}，${state}`} glyph={glyph} />
    <span className="min-w-0 flex-1 truncate">{name}</span><span className={cn("shrink-0 text-caption", failed ? "text-destructive" : "text-muted-foreground")}>{state}</span>
  </div>;
  function groupError(membership: DirectoryMembership, message: string) {
    return <p role="alert" className="session-nav-error px-3 py-2 text-small text-destructive">智能体目录暂不可读取：{message}。<Button variant="link" className="ml-1" onClick={() => setRetries(value => ({ ...value, [membership]: value[membership] + 1 }))}>重试</Button></p>;
  }
  const muted = (text: string) => <p className="session-nav-muted px-3 py-1.5 text-small text-muted-foreground">{text}</p>;
  // A group's caption is its name, as the drawing writes it (the shared rail group title: 12px, 10px in, 10px above); how many it holds is the caption's title.
  // The tools, where a caption carries them, stand centred in its 31px and inside it, so nothing above or below (the search field) covers them.
  const groupLabel = (text: string, count?: number, tools?: ReactNode) => <span className={cn(railGroupTitle, "relative flex min-h-[31px] items-end", tools && "pr-16")} data-count={count}>
    <span className="min-w-0 flex-1" data-nav-caption="" title={count === undefined ? undefined : `${count} 个`}>{text}</span>{tools}</span>;
  // What the drawing does not draw stays, as two small icon buttons at the right end of the first group's caption: search, and 连接或建立智能体.
  // The search field opens under the caption when asked for, and stays open while it holds a query.
  const directoryTools = <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center" data-directory-tools="">
    <IconButton label={searchOpen ? "收起搜索" : "搜索智能体"} aria-expanded={searchOpen} icon={<Icon name="search" size={15} />} compact className="size-6 text-muted-foreground" onClick={() => {
      // Closing a search that has words in it also clears them: a filter the reader cannot see must not stay on.
      if (searchOpen && query) onState(previous => ({ ...previous, query: "", pages: { current: 1, historical: 1, unclassified: 1 } }));
      setSearchShown(!searchOpen);
    }} />
    <IconButton label="连接或建立智能体" icon={<Icon name="plus" size={16} />} compact className="size-6 text-muted-foreground" onClick={() => setConnectOpen(true)} />
  </span>;
  // Focused, one ring the reader can see, as the composer draws it: a 2px outline in the focus blue laid over the 1px line (the shared focus ring, an
  // accent edge with a band of the panel colour inside it, read here as two rings, a bright one and a dark one within).
  const searchField = searchOpen && <label className="mx-2.5 mb-1 flex h-9 items-center gap-2 rounded-md border border-line-strong bg-field px-3 text-muted-foreground has-[input:focus-visible]:outline-solid has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-primary">
    <Icon name="search" size={14} />
    <input aria-label="搜索智能体名称或职责" placeholder="搜索智能体" value={query} autoFocus={searchShown} className="w-full bg-transparent text-foreground outline-none max-compact:text-body" onChange={event => onState(previous => ({ ...previous, query: event.target.value,
      pages: { current: 1, historical: 1, unclassified: 1 },
    }))} />
  </label>;
  const moreButton = (busy: boolean, label: string, onClick: () => void) => <Button variant="ghost" disabled={busy} onClick={onClick}
    className="session-nav-more mx-3 my-1 h-auto rounded-md px-2 py-1 text-small font-normal text-primary hover:bg-accent hover:text-primary disabled:text-muted-foreground disabled:opacity-100">{busy ? "加载中…" : label}</Button>;
  // The groups the directory shows, in order: the first one's caption carries the tools (with no group at all, a caption of their own).
  const showSystemSeats = !search && (!!current.page || !!current.error);
  const shownGroups = sessionClassOrder.filter(groupName => grouped[groupName].length > 0 || groupName === "system" && showSystemSeats);
  return <section ref={root} className="session-navigation flex flex-col" aria-label="智能体目录" data-ui="">
    {/* The directory's total, with history and unclassified: for screen readers and tests; the rows themselves are what the reader sees. */}
    {totals && <span className="sr-only" data-directory-total="">共 {totals.current + totals.historical + totals.unclassified} 个智能体</span>}
    {!shownGroups.length && groupLabel("智能体", undefined, directoryTools)}
    {!shownGroups.length && searchField}
    {current.error && groupError("current", current.error)}
    {(searchPending || current.loading && !current.page) && muted("正在读取智能体目录…")}
    <div className="session-nav-group session-nav-current flex flex-col gap-2">
      {/* 没有匹配 only answers a search; with none, the group is simply empty. */}
      {!current.loading && current.page && current.items.length === 0 && muted(search ? "没有匹配的当前智能体。" : "还没有当前的智能体，可以用“+”连接或建立一个。")}
      {shownGroups.map((groupName, index) => {
        const entries = grouped[groupName];
        // The system layer always lists its fixed positions while the whole directory is shown: Leader, 复盘 and 需求. The two the workbench has no agent for
        // are drawn as empty seats; a search lists only what matches.
        const seats = groupName === "system" && showSystemSeats;
        const others = grouped.system.some(session => !isLeaderSession(session));
        return <div className="session-nav-class flex flex-col gap-2" key={groupName} data-nav-layer={groupName}>
          <div className="flex flex-col">{groupLabel(sessionClassLabel[groupName], entries.length, index === 0 ? directoryTools : undefined)}{index === 0 && searchField}</div>
          {entries.map(item)}
          {seats && <>
            {!grouped.system.some(isLeaderSession) && seat("统筹", emptyLeader.label, "leader", emptyLeader.note, emptyLeader.failed)}
            {current.page && <>{!others && seat("复盘", current.hasMore ? "待核对" : "未配置", "replay")}{seat("需求", "在工作台外", "message")}</>}
          </>}</div>;
      })}
    </div>
    {current.hasMore && moreButton(current.moreBusy || current.loading, "加载更多当前智能体", () => void current.more())}
    {historicalCount > 0 && <div className="session-nav-group mt-3 flex flex-col gap-0.5 border-t border-border pt-2">
      <Button variant="row" onClick={() => onState(previous => ({ ...previous, historyOpen: !previous.historyOpen }))} aria-expanded={historyOpen}
        className="session-nav-history gap-1.5 px-3 py-1.5 text-small">
        <Icon name="chevron-right" size={13} className={cn("transition-transform", historyOpen && "rotate-90")} />历史与待归类{totals && ` · ${historicalCount}`}
      </Button>
      {historyOpen && <>
        {groupLabel(`历史 · ${totals?.historical ?? 0}`)}
        {historical.error && groupError("historical", historical.error)}
        {historical.loading && !historical.page && muted("正在读取历史智能体…")}
        {historical.items.map(item)}
        {historical.page && historical.items.length === 0 && muted(search ? "没有匹配的历史智能体。" : "没有历史智能体。")}
        {historical.hasMore && moreButton(historical.moreBusy || historical.loading, "加载更多历史智能体", () => void historical.more())}
        {groupLabel(`待归类 · ${totals?.unclassified ?? 0}`)}
        {unclassified.error && groupError("unclassified", unclassified.error)}
        {unclassified.loading && !unclassified.page && muted("正在读取待归类智能体…")}
        {unclassified.items.map(item)}
        {unclassified.page && unclassified.items.length === 0 && muted(search ? "没有匹配的待归类智能体。" : "没有待归类的智能体。")}
        {unclassified.hasMore && moreButton(unclassified.moreBusy || unclassified.loading, "加载更多待归类智能体", () => void unclassified.more())}
      </>}
    </div>}
    <Sheet open={connectOpen} onOpenChange={setConnectOpen}>
      <SheetContent side="left">
        <SheetTitle>连接或建立智能体</SheetTitle>
        <SheetDescription>同一职责可以有多个承接的智能体。登记不表示已发送消息或开始执行。</SheetDescription>
        <div className="grid gap-3">
          <article className="border-t border-border px-0 py-4"><h3 className="font-medium">连接已有会话</h3><p className="mt-1 text-small text-text-secondary">登记原会话引用，核实打开、读取和人工接单能力。</p>
            <a className="mt-2 inline-block text-small text-primary" href={href(projectId, "roles")} onClick={() => { setConnectOpen(false); onNavigate(); }}>查看职责档案并连接</a></article>
          <article className="border-t border-border px-0 py-4"><h3 className="font-medium">建立受管智能体</h3><p className="mt-1 text-small text-text-secondary">使用项目授权预留，之后核实运行状态。</p>
            <a className="mt-2 inline-block text-small text-primary" href={href(projectId, "runtime")} onClick={() => { setConnectOpen(false); onNavigate(); }}>打开受管执行入口</a></article>
        </div>
      </SheetContent>
    </Sheet>
  </section>;
}
