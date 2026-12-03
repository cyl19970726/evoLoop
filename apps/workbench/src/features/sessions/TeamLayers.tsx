// The centre of 统筹安排 above the task lists (docs/frontend/pages/sessions.md, design drawing TeamE): 现在的状态 and 今天的用量 as two cards, the system layer
// as three fixed positions, and the business layer as one table with a row per agent. Each figure is a reading the page made: a part that was not read is
// drawn dashed and said in words.
import { useEffect, useState, type ReactNode } from "react";
import { AgentAvatar, AvatarPlaceholder, Button, Chip, Icon, IconButton, Meter, StackedBar, cardSurface, cn, toneColor, type IconName, type Tone } from "@evoloop/ui";
import type { UsageOverview } from "@evoloop/contracts";
import type { ObservedSession, SessionDirectory } from "@evoloop/contracts/session-observation";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { trialStanding, trialStandingText, type Duties, type TrialStanding } from "../../shared/duties";
import type { ReturnFrom } from "../../shared/returnLink";
import { roleStateText } from "../../shared/rolePresentation";
import { href } from "../../shared/ui/shared";
import { agentLook, presenceOf, stateChipOf } from "./agentLook";
import type { Arrangement, ArrangementRow } from "./arrangementModel";
import { staleLabel, type LeaderSeat, type ReadState } from "./arrangementPresentation";
import { WorkDetail, box, boxHeading, heldCount, link, muted, sectionHeading, taskHref } from "./ArrangementParts";
import { sessionHref } from "./SessionNavigation";
import type { AgentStatusOf } from "./useAgentStatusOf";
import { projectUsageAnchor } from "./UsageBudgetPanel";
import {
  doingLine, largestUsage, ownedIdOf, presenceCounts, presenceSegments, presenceSentence, slotPurpose, systemSlots, usageCard, usageSegments, wanFigure,
  type DoingLine, type UsageShare,
} from "./teamNowPresentation";
import { isLeaderSession } from "./arrangementModel";
import { sessionClass } from "./sessionDirectoryPresentation";
import { unusableLabel } from "./sessionStatusPresentation";
import { tokenFullText } from "./usagePresentation";

export interface UsageRead { usage: UsageOverview | null; error: string | null; stale: boolean; today: ReadonlyMap<string, number | null> }

/** Project-wide counts the agent directory reports, independent of how many agents were read. */
function Waiting({ attention, stale }: { attention: SessionDirectory["attention"]; stale: boolean }) {
  return <p className={cn(muted, "m-0")}>
    项目里：{attention.pendingMessages} 条待处理消息 · {attention.unansweredQuestions} 个待答问题 · {attention.pendingAcceptance === null ? "待验收数待核对" : `${attention.pendingAcceptance} 项待验收`}{stale ? ` · ${staleLabel}` : ""}
  </p>;
}

/** 现在的状态 and 今天的用量: who runs, who waits for the reader and who is free; then today's use against the daily limit, split by agent. */
export function NowCards({ projectId, sessions, status, duties, usage, attention, directoryStale, more }: {
  projectId: string; sessions: readonly ObservedSession[]; status: AgentStatusOf; duties: Duties; usage: UsageRead;
  attention: SessionDirectory["attention"] | null; directoryStale: boolean; more: boolean;
}) {
  const counts = presenceCounts(sessions.map(session => status.statusOf(session).kind));
  const card = usage.usage ? usageCard(usage.usage) : null;
  const shares: UsageShare[] = sessions.flatMap(session => {
    const id = ownedIdOf(session.key);
    const tokens = id ? usage.today.get(id) ?? null : null;
    return tokens === null ? [] : [{ key: session.key, name: agentDisplayName(session), tone: (agentLook(session, duties.toneOf).tone ?? "idle") as Tone, tokens }];
  });
  return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-3.5" aria-label="概况">
    <section className={box} aria-labelledby="team-now-state" data-team-card="state">
      <h2 id="team-now-state" className={boxHeading}><Icon name="clock" size={16} />现在的状态
        {directoryStale && <span className="ml-auto font-normal text-warning">{staleLabel}</span>}</h2>
      {counts.total ? <StackedBar segments={presenceSegments(counts)} label={`${counts.total} 个智能体的状态`} legend />
        : <p className="m-0 text-small text-text-secondary">还没有智能体。</p>}
      {more && <p className={cn(muted, "m-0")}>智能体较多，这里只数了已读到的 {counts.total} 个：{presenceSentence(counts)}。</p>}
      {attention && <Waiting attention={attention} stale={directoryStale} />}
    </section>
    <section className={box} aria-labelledby="team-now-usage" data-team-card="usage">
      {/* The limit at the end of the heading, as drawn; it leads to the project's daily limit and recent days further down (no line of its own). */}
      <h2 id="team-now-usage" className={boxHeading}><Icon name="bars" size={16} />今天的用量
        <span className="ml-auto font-normal text-muted-foreground">{card ? <a className={cn(link, "hover:text-foreground")} href={`${href(projectId, "arrangement")}#${projectUsageAnchor}`}
          title="近 7 天和每日上限" data-usage-limit-link="">{card.limit}<span className="sr-only">，看近 7 天和每日上限</span></a> : ""}{usage.stale ? ` · ${staleLabel}` : ""}</span></h2>
      {usage.error ? <>
        <StackedBar segments={[]} label="今天的用量没有读到" />
        <p className="m-0 text-small text-text-secondary" role="status">用量这次没有读到（{usage.error}）。读取失败不代表没有用量。</p>
      </> : !card ? <p className={cn(muted, "m-0")} role="status">正在读取用量…</p> : <>
        <p className="m-0 flex flex-wrap items-baseline gap-x-1" {...(card.exact ? { title: card.exact } : {})}>
          {card.figure !== null && <span className="font-numeric text-figure-large font-semibold leading-(--leading-tight) tabular-nums text-foreground" data-usage-figure="">{card.figure}</span>}
          <span className={cn("text-small", card.state === "exhausted" ? "text-destructive" : card.state === "warning" ? "text-warning" : "text-text-secondary")}>{card.after}</span>
        </p>
        <StackedBar segments={usageSegments(shares, card.used)} total={card.total ?? undefined} label="各智能体今天的用量（输入令牌）" />
      </>}
    </section>
  </div>;
}

function StateChip({ session, status, still = false, fill = false }: { session: ObservedSession; status: AgentStatusOf; still?: boolean; fill?: boolean }) {
  const chip = stateChipOf(status.statusOf(session).kind);
  // The table's chips are still, as the drawing draws them; only the Leader card's 运行中 carries the pulse.
  // In the table every chip fills its column, so the column reads as one band of colour down the table (the drawing's 84px chips).
  return <Chip tone={chip.tone} live={chip.live && !still} title={status.rowStatusOf(session).text} data-agent-state={chip.label} className={cn("justify-center", fill ? "w-full" : "min-w-[4.25rem]")}>{chip.label}</Chip>;
}

function Doing({ projectId, line, from, empty, quiet = false }: { projectId: string; line: DoingLine | null; from: ReturnFrom; empty: string;
  /** The system cards' line under the purpose: small and muted, as the drawing's caption there (在排 3 项任务的顺序). */
  quiet?: boolean }) {
  const words = quiet ? "text-caption text-muted-foreground" : "text-small text-foreground";
  if (!line) return <span className={cn("min-w-0", quiet ? "text-caption" : "text-small", "text-muted-foreground")}>{empty}</span>;
  const overloaded = line.phase.startsWith("同时做");
  return <span className="flex min-w-0 items-start gap-2">
    <Icon name={line.icon} size={quiet ? 12 : 14} strokeWidth={2.4} label={line.phase} style={{ color: toneColor(line.tone) }} className={cn("shrink-0", quiet ? "mt-[3px]" : "mt-[3px]")} />
    <span className="flex min-w-0 flex-col">
      {line.taskId ? <a href={taskHref(projectId, line.taskId, from)} className={cn(link, "line-clamp-2 [overflow-wrap:anywhere]", words)} title={line.text}>{line.text}</a>
        : <span className={cn("line-clamp-2 [overflow-wrap:anywhere]", words)}>{line.text}</span>}
      {(overloaded || line.more > 0) && <span className={cn("text-caption", overloaded ? "text-destructive" : "text-muted-foreground")}>
        {overloaded ? line.phase : ""}{overloaded && line.more > 0 ? " · " : ""}{line.more > 0 ? `另有 ${line.more} 项` : ""}</span>}
    </span>
  </span>;
}

const emptyDoing = (tasks: ReadState) => tasks === "loading" ? "正在读取任务" : tasks === "failed" ? "任务未读取" : "没有在做的任务";

interface LayerProps {
  projectId: string; board: Arrangement; status: AgentStatusOf; duties: Duties; tasks: ReadState; queues: ReadState; from: ReturnFrom;
}

function Slot({ empty = false, children }: { empty?: boolean; children: ReactNode }) {
  // A held position is the shared card; an empty one is its dashed outline on the panel.
  return <li className={cn("@container flex min-w-0 flex-col gap-2 p-3.5", empty ? "rounded-lg border border-dashed border-line-strong" : cardSurface)}
    data-system-slot={empty ? "empty" : "held"}>{children}</li>;
}

function EmptySlot({ name, state, purpose, note, glyph, failed = false }: { name: string; state: string; purpose: string; note: string; glyph: IconName; failed?: boolean }) {
  return <Slot empty>
    <span className="flex min-w-0 items-center gap-2.5">
      <AvatarPlaceholder size={36} label={`${name}，${state}`} glyph={glyph} />
      <span className="min-w-0 flex-1 truncate text-figure font-semibold text-foreground">{name}</span>
      <Chip tone="idle">{state}</Chip>
    </span>
    <span className="text-small text-text-secondary">{purpose}</span>
    <span className={cn("text-caption", failed ? "text-destructive" : "text-muted-foreground")}>{note}</span>
  </Slot>;
}

function HeldSlot({ row, leader, ...props }: LayerProps & { row: ArrangementRow; leader: boolean }) {
  const { projectId, status, duties, tasks, queues, from, board } = props;
  const { session } = row;
  const [open, setOpen] = useState(false);
  const look = agentLook(session, duties.toneOf);
  const kind = status.statusOf(session).kind;
  const name = agentDisplayName(session);
  const role = session.roles[0];
  const line = doingLine(row, kind, tasks === "ready" || tasks === "stale", unusableLabel(row.session));
  const held = heldCount(row, tasks);
  // The drawing's card: avatar, name and the state chip on one line, the duty's purpose, one quiet line of what it does now. What the drawing does not
  // draw stays as two small icon buttons at the end of the first line: 与 Leader 对话 (the conversation itself) and the card's work detail.
  return <Slot>
    <span className="flex min-w-0 items-center gap-2.5">
      {/* The state chip on this line says the state; the avatar's dot is not read a second time. */}
      <span aria-hidden="true" className="inline-flex shrink-0"><AgentAvatar glyph={look.glyph} tone={look.tone} shape="square" presence={presenceOf(kind)} ground="card" size={36} /></span>
      <a href={sessionHref(projectId, session.key, from)} className={cn(link, "min-w-0 flex-1 truncate text-figure font-semibold text-foreground")}
        title={role && role.title !== name ? `${name}（${role.title}）` : name}>{name}{role && role.title !== name && <span className="sr-only">，{role.title}</span>}</a>
      <StateChip session={session} status={status} />
      <span className="-my-1 -mr-1.5 flex shrink-0 items-center">
        {leader && <IconButton asChild compact label="与 Leader 对话" className="text-primary"
          icon={<a href={sessionHref(projectId, session.key, from)} data-leader-chat=""><Icon name="message" size={16} /></a>} />}
        {held > 0 && <IconButton compact label={`${open ? "收起" : "展开"}${name}的安排`} aria-expanded={open} icon={<Icon name="chevrons-vertical" size={16} />} onClick={() => setOpen(value => !value)} />}
      </span>
    </span>
    <span className="text-small text-text-secondary [overflow-wrap:anywhere]">{role?.responsibility?.trim() || (leader ? slotPurpose.leader : "系统层的职责")}</span>
    <Doing projectId={projectId} line={line} from={from} empty={emptyDoing(tasks)} quiet />
    {open && held > 0 && <div className="border-t border-border pt-3"><WorkDetail projectId={projectId} row={row} claimed={board.claimed} stale={board.stale} tasks={tasks} queues={queues} from={from} /></div>}
  </Slot>;
}

/**
 * 系统层: three fixed positions that exist with the project (DEC-055). Leader is the agent of the `lead` duty. The contracts have no mark for the 复盘
 * (Evocation) duty, so that position is drawn as not configured unless the directory lists another system-layer agent, which is then shown under its own
 * duty's name instead; 需求 is clarified outside the workbench. Nothing is made up for a position nobody holds.
 */
export function SystemLayer(props: Omit<LayerProps, "board"> & {
  board: Arrangement | null; rows: readonly ArrangementRow[]; directoryComplete: boolean; leaderSeat: LeaderSeat;
}) {
  const slots = systemSlots(props.rows.map(row => row.session), isLeaderSession);
  const rowOf = (session: ObservedSession) => props.rows.find(row => row.session === session)!;
  const { board, leaderSeat } = props;
  return <section aria-labelledby="team-system" className="flex flex-col gap-2.5" data-team-layer="system">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id="team-system" className={sectionHeading}>系统层</h2>
      <span className={muted}>三个固定位置，随项目存在</span>
    </div>
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3.5 p-0">
      {slots.leader && board ? <HeldSlot {...props} board={board} row={rowOf(slots.leader)} leader />
        : <EmptySlot name="Leader" state={leaderSeat.label} purpose={slotPurpose.leader} note={leaderSeat.note} glyph="leader" failed={leaderSeat.failed} />}
      {board && slots.others.map(session => <HeldSlot key={session.key} {...props} board={board} row={rowOf(session)} leader={false} />)}
      {/* What was read is only that the directory lists no other system-layer agent; whether anyone writes the daily brief is not read here, so it is not said. */}
      {!slots.others.length && (props.directoryComplete
        ? <EmptySlot name="复盘" state="未配置" purpose={slotPurpose.review} note="智能体目录里没有做复盘的智能体" glyph="replay" />
        : <EmptySlot name="复盘" state="待核对" purpose={slotPurpose.review} note="智能体目录没有读全，暂不能判断" glyph="replay" />)}
      <EmptySlot name="需求" state="在工作台外" purpose={slotPurpose.requirement} note="在工作台外的对话里进行" glyph="message" />
    </ul>
  </section>;
}

/** The drawing's table (TeamE .thead, .trow): 196 / the rest / 150 / 80 / 84, 14px apart, 10px in from each side. */
const columns = "@2xl:grid-cols-[196px_minmax(0,1fr)_150px_80px_84px] @2xl:px-2.5";

/** The trial column is 80px wide: the standing in two or three characters, the full words as the chip's title. */
const trialShort: Record<Exclude<TrialStanding, "other">, string> = { trial: "试行中", due: "待回看", active: "持续", closing: "待关闭" };

function TrialChip({ session, duties }: { session: ObservedSession; duties: Duties }) {
  const role = duties.byId(session.roles[0]?.id);
  if (!role) return <span className={muted} title={duties.failed ? "职责没有读到" : duties.roles ? "这个智能体的职责不在已读到的职责里" : "正在读取职责"}>—</span>;
  const standing = trialStanding(role, Date.now());
  // Each chip fills the column, as the drawing's (80px), so the column reads as one band.
  if (standing === "due") return <Chip overdue data-trial="due" title="试行的回看日已过，还没有回看记录" className="@2xl:w-full">{trialStandingText.due}</Chip>;
  // A duty that is proposed or closed is not "untried": the column says its own state (待判断, 已撤回 …).
  if (standing === "other") return <Chip tone="idle" data-trial="other" title="这项职责不在试行" className="@2xl:w-full">{roleStateText(role.state)}</Chip>;
  return <Chip tone="idle" data-trial={standing} title={trialStandingText[standing]} className="@2xl:w-full">{trialShort[standing]}</Chip>;
}

function UsageCell({ tokens, most, name, unread }: { tokens: number | null; most: number; name: string; unread: string | null }) {
  const said = unread ?? (tokens === null ? "今天没有用量记录" : `今天用了 ${tokenFullText(tokens)}（输入）`);
  return <span className="flex min-w-0 items-center gap-2" title={said} data-usage-cell="">
    <Meter thin className="min-w-0 flex-1" percent={tokens === null ? null : most > 0 ? (tokens / most) * 100 : 0} label={`${name}：${said}`} />
    <span className={cn("w-[30px] shrink-0 text-right font-numeric text-figure font-medium tabular-nums", tokens === null ? "text-muted-foreground" : "text-foreground")} aria-hidden="true">{tokens === null ? "—" : wanFigure(tokens)}</span>
  </span>;
}

function BusinessRow({ row, usage, most, all, ...props }: LayerProps & { row: ArrangementRow; usage: UsageRead; most: number;
  /** The layer's 全部展开 / 全部收起: each press sets every row at once (`turn` counts the presses); a row toggled afterwards is its own again. */
  all: { open: boolean; turn: number } }) {
  const { projectId, status, duties, tasks, queues, from, board } = props;
  const { session } = row;
  const [open, setOpen] = useState(all.open);
  useEffect(() => { if (all.turn) setOpen(all.open); }, [all.turn, all.open]);
  const look = agentLook(session, duties.toneOf);
  const kind = status.statusOf(session).kind;
  const name = agentDisplayName(session);
  const roles = session.roles.map(role => role.title).join("、") || "职责待核对";
  const line = doingLine(row, kind, tasks === "ready" || tasks === "stale", unusableLabel(row.session));
  const held = heldCount(row, tasks);
  const id = ownedIdOf(session.key);
  const tokens = id ? usage.today.get(id) ?? null : null;
  const unread = usage.error ? "用量没有读到" : !usage.usage ? "正在读取用量" : !id ? "外部智能体没有用量记录" : null;
  // On a wide table the row is the drawing's one line; its detail toggle (not drawn) sits just past the row's end and shows while the row is hovered or
  // holds the focus, and always where there is no hover (a touch screen). On a narrow one the row stacks and the toggle has its own line.
  return <li className="arrangement-row group/row relative min-w-0 border-t border-border first:border-t-0" data-agent-row={session.key}>
    <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 py-2.5 @2xl:min-h-[54px] @2xl:gap-x-3.5 @2xl:rounded-row @2xl:py-1.5 @2xl:hover:bg-selected", columns)}>
      <span className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden="true" className="inline-flex shrink-0"><AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} presence={presenceOf(kind)} ground="panel" size={28} /></span>
        <span className="flex min-w-0 flex-col">
          <a href={sessionHref(projectId, session.key, from)} className={cn(link, "truncate text-small font-semibold text-foreground")} title={name}>{name}</a>
          {roles !== name && <span className={cn(muted, "truncate")} title={roles}>{roles}</span>}
        </span>
      </span>
      <span className="justify-self-end @2xl:order-last @2xl:hidden"><StateChip session={session} status={status} still /></span>
      <span className="col-span-2 min-w-0 @2xl:col-span-1" data-agent-doing=""><Doing projectId={projectId} line={line} from={from} empty={emptyDoing(tasks)} /></span>
      <span className="min-w-0"><UsageCell tokens={tokens} most={most} name={name} unread={unread} /></span>
      <span className="flex justify-self-end @2xl:justify-self-stretch"><TrialChip session={session} duties={duties} /></span>
      <span className="hidden @2xl:flex"><StateChip session={session} status={status} still fill /></span>
      <span className={cn("col-span-2 flex justify-end",
        "@2xl:absolute @2xl:right-0 @2xl:top-[27px] @2xl:translate-x-[calc(100%-8px)] @2xl:-translate-y-1/2",
        !open && "@2xl:[@media(hover:hover)]:opacity-0 @2xl:[@media(hover:hover)]:group-hover/row:opacity-100 @2xl:[@media(hover:hover)]:group-focus-within/row:opacity-100")}>
        {held > 0 && <IconButton compact label={`${open ? "收起" : "展开"}${name}的安排`} aria-expanded={open} icon={<Icon name="chevrons-vertical" size={16} />} onClick={() => setOpen(value => !value)} data-agent-detail-toggle="" />}
      </span>
    </div>
    {open && held > 0 && <div className="pb-3 pl-0 @2xl:pl-12 @2xl:pr-2.5"><WorkDetail projectId={projectId} row={row} claimed={board.claimed} stale={board.stale} tasks={tasks} queues={queues} from={from} /></div>}
  </li>;
}

/** 业务层: one row per agent, the busiest first. The row is one line (who, what now, today's use, the duty's trial, the state); its detail lists everything it holds. */
export function BusinessLayer({ rows, usage, more, total, ...props }: LayerProps & { rows: readonly ArrangementRow[]; usage: UsageRead; more: boolean; total: number }) {
  const most = largestUsage(rows.map(row => { const id = ownedIdOf(row.session.key); return id ? usage.today.get(id) ?? null : null; }));
  // What each agent holds used to stand open on the old board; one press brings it all back (and folds it again).
  const [all, setAll] = useState({ open: false, turn: 0 });
  const anyHeld = rows.some(row => heldCount(row, props.tasks) > 0);
  const dutyCount = new Set(rows.flatMap(row => row.session.roles.map(role => role.id))).size;
  const unclassified = rows.filter(row => sessionClass(row.session) === "unclassified").length;
  return <section aria-labelledby="team-business" className="flex flex-col gap-1.5" data-team-layer="business">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id="team-business" className={sectionHeading}>业务层</h2>
      <span className={cn(muted, "min-w-[180px] flex-1")}>{rows.length > unclassified ? `${rows.length - unclassified} 个智能体，${dutyCount} 项职责，凭真实工作逐个增减` : "还没有归入业务层的智能体"}{unclassified ? `；另列 ${unclassified} 个待归类的` : ""}</span>
      {anyHeld && <Button size="compact" variant="ghost" aria-pressed={all.open} onClick={() => setAll(previous => ({ open: !previous.open, turn: previous.turn + 1 }))}
        className="gap-1.5 font-normal text-text-secondary" data-expand-all=""><Icon name="chevrons-vertical" size={16} />{all.open ? "全部收起" : "全部展开"}</Button>}
      <a href={href(props.projectId, "roles")} className={cn(link, "text-small text-primary")}>看职责与回看</a>
    </div>
    {rows.length ? <div className="@container min-w-0">
      <div aria-hidden="true" data-business-head="" className={cn("hidden min-h-[30px] items-center gap-x-3.5 text-caption text-muted-foreground @2xl:grid", columns)}>
        <span>智能体</span><span>正在做</span><span>今天的用量（万）</span><span>试行</span><span>状态</span>
      </div>
      <ul aria-label="各智能体的安排" className="m-0 list-none p-0">{rows.map(row => <BusinessRow key={row.session.key} {...props} row={row} usage={usage} most={most} all={all} />)}</ul>
    </div> : <p className="m-0 rounded-xl border border-dashed border-line-strong px-4 py-3.5 text-small text-text-secondary">{total ? "业务层还没有智能体。" : "项目里还没有当前的智能体。可以在左侧目录里连接或建立一个。"}</p>}
    {more && <p className={cn(muted, "m-0")}>智能体较多，这里只列了已读到的前 {total} 个；其余智能体承接的任务列在“未读到”的分组里。</p>}
  </section>;
}
