// 团队 (`/team`): one page in place of 统筹安排, 职责 and 复盘, drawn from the canvas boards Team, TeamScale and ShellTeam (2026-12-11). From the top: one
// sentence, four figures, 出了状况的, 职责和人, 这周分工改了什么, 花了多少. Only what the service already gives is shown; a part that was not read says so.
// The rules of the page (states, rows, limits, words) live in teamModel.ts.
import { LeaderRecipientAlertNotice } from "../../shared/LeaderRecipientAlertNotice";
import * as React from "react";
import { useIsFetching } from "@tanstack/react-query";
import { AgentAvatar, Button, DayBars, ErrorState, Icon, IconButton, IdentityAvatar, LoadingState, Meter, Notice, StackedBar, StatusDot, cn, type AgentPresence, type Ground, type Tone } from "@evoloop/ui";
import type { DecisionItem, SessionStallAttention } from "@evoloop/contracts/decision-requests";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { MutationContext } from "../../shared/ActionForm";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { api, errorText } from "../../shared/api";
import { useDuties, type Duties } from "../../shared/duties";
import { appendLeaderWorkPage } from "../../shared/leaderWorkLoad";
import { queryKeys, useProjectQuery } from "../../shared/query";
import { queueClient } from "../../shared/queueClient";
import { decisionRequestHref } from "../../shared/decisionRequestLink";
import { href } from "../../shared/routes";
import { withReturn } from "../../shared/returnLink";
import { personalHandoffSection, taskSectionHref } from "../../shared/taskNavigation";
import { pageCount, pageHeading, pageLink, pageMuted, pagePanel, pageSection, pageWidth } from "../../shared/ui/pageBlocks";
import { taskBlockage } from "../../shared/workPresentation";
import { buildArrangement, identityLook, isLeaderSession, sessionHref, usageTodayBySession, useAgentStatusOf, useCurrentSessionDirectory, useUsageRead, type IdentityLook } from "../sessions";
import { inboxKeys, readDecisions } from "../workflow";
import { TeamGroupBlock, TeamGroupFlags, groupDutyLine, useTeamGroups, type GroupReading, type TeamGroups } from "../groups";
import {
  amountText, clockText, movedText, usedUntil,  dutiesNamed, dutyChanges, flagRowLimit, flagSummary, flags, groupPeople, heldTasks, holdingCount, unreadHolding, type HeldTask, openAllUpTo, peopleLine, personStateTone,
  personStateWord, shortQuestion, spanText,  suggestionOf, taskTail, taskWord, taskWordText, taskWordTone, tasksToAskLater, teamDecisions, trialText, 
  type DutyGroup, type Flag, type FlagTarget, type Person, type PersonState,
} from "./teamModel";
import { actorText } from "../../shared/actorPresentation";
import { reachRows } from "./reachModel";
import { TeamReach } from "./TeamReach";
import { TeamSpendSection } from "./TeamSpend";
import { readerName } from "../../shared/readerNames";
import { teamSpend, usualPhrase } from "../../shared/spendPresentation";
import { changeDutyLimit, useDutyHistories, useLaterLooks, useMyHandoffs, useReviewNotes, type MyHandoff, type ReviewNote, useAppliedTeam } from "./teamReads";

const maxTaskPages = 20;
async function readOpenTasks(projectId: string, signal: AbortSignal) {
  const read = async (cursor?: string) => await api().leaderWork(projectId, "tasks", cursor, false, signal) as LeaderWorkPage<LeaderWorkTask>;
  let page = await read();
  for (let pages = 1; page.nextCursor && pages < maxTaskPages; pages++) {
    signal.throwIfAborted();
    page = appendLeaderWorkPage(page, await read(page.nextCursor));
  }
  return { items: page.items.filter(item => item.kind === "task"), complete: !page.nextCursor && !page.partial, observedAt: page.observedAt };
}

const presenceOf: Record<PersonState, AgentPresence | undefined> = { doing: "running", idle: "idle", stopped: "stopped", waiting: "waiting", unknown: undefined };
const stateOrder: Record<PersonState, number> = { doing: 0, waiting: 1, stopped: 2, idle: 3, unknown: 4 };
const stateText: Record<string, string> = { running: "text-running", idle: "text-muted-foreground", blocked: "text-destructive", waiting: "text-warning" };

export function TeamPage({ context, refresh, active = true }: { context: MutationContext; refresh: number; active?: boolean }) {
  const { projectId, token, principal } = context;
  const sessions = useCurrentSessionDirectory(token, projectId);
  const tasks = useProjectQuery(projectId, ["team", "tasks"], signal => readOpenTasks(projectId, signal));
  const queues = useProjectQuery(projectId, ["arrangement", "queues"], signal => queueClient(token, projectId).list(signal));
  const usage = useUsageRead(projectId, token);
  const duties = useDuties(projectId);
  const status = useAgentStatusOf(projectId);
  const decisions = useProjectQuery(projectId, inboxKeys.decisions(principal.actorId), () => readDecisions(projectId));
  const handoffs = useMyHandoffs(projectId, principal.actorId, active);
  const applied = useAppliedTeam(projectId);
  const histories = useDutyHistories(projectId, duties.roles);
  const reviews = useReviewNotes(projectId);
  const teamGroups = useTeamGroups(projectId, Date.now());
  const reread = () => { teamGroups.reread(); void sessions.refetch(); void tasks.refetch(); void queues.refetch(); void usage.refetch(); duties.reread(); void decisions.refetch(); void applied.refetch(); if (active) void handoffs.refetch(); void histories.refetch(); void reviews.refetch(); };
  React.useEffect(() => { if (refresh) reread(); }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = useIsFetching({ queryKey: queryKeys.project(projectId) }) > 0;
  const now = Date.now();

  const agents = sessions.data?.items ?? [];
  const board = buildArrangement(agents, tasks.data?.items ?? [], queues.data ?? [], now, {
    tasksComplete: !!tasks.data?.complete, queuesRead: !!queues.data, directoryComplete: !!sessions.data && !sessions.data.page.nextCursor,
  });
  const rowOf = new Map(board.rows.map(row => [row.session.key, row]));
  const taskById = new Map((tasks.data?.items ?? []).map(task => [task.taskId, task]));
  const read = { tasksComplete: !!tasks.data?.complete, queuesRead: !!queues.data };
  const today = usageTodayBySession(usage.data);
  const groups = groupPeople({
    sessions: agents, kindOf: session => status.statusOf(session).kind, now, roles: duties.roles, usedToday: today, isLeader: isLeaderSession,
    tasksOf: session => { const row = rowOf.get(session.key); return row ? heldTasks(row, taskById) : []; },
    unreadOf: session => unreadHolding(read, rowOf.get(session.key), taskById),
    unassigned: board.unassigned, queuesRead: !!queues.data, nameOf: session => agentDisplayName(session), usedUntil: usage.data ? usedUntil(usage.data) : undefined,
  });
  // The next look agreed for the tasks the exceptions speak of (nobody holds them, or their one holder has been free for a day): said where they are named.
  const later = useLaterLooks(projectId, tasks.data ? tasksToAskLater(groups, board.unassigned) : []);

  if (sessions.isError && !sessions.data) return <Frame busy={busy} reread={reread}><ErrorState title="智能体名单这次没有读到" happened={errorText(sessions.error)} next="稍后重试；一直读不到时，看服务是否在运行。" action={<Button onClick={reread}>重试</Button>} /></Frame>;
  if (!sessions.data) return <Frame busy={busy} reread={reread}><LoadingState label="正在读取团队" lines={4} /></Frame>;

  const laterAt = later.data ?? new Map<string, string>();
  const people = groups.flatMap(group => group.people);
  const asked = teamDecisions(decisions.data?.items ?? []);
  const askedTasks = new Set((decisions.data?.items ?? []).flatMap(item => item.kind === "decision_request" && item.taskId ? [item.taskId] : []));
  const flagRows = tasks.data ? flags(groups, board.unassigned, [...board.stale.keys()], now, asked.some(item => /试行/u.test(item.title)), laterAt, !!queues.data) : [];
  // With the queues not read (still reading, or the read failed), a task no one is assigned to may be waiting in a line: it is not 没人接.
  const unplaced = new Set(queues.data ? [] : board.unassigned.filter(task => task.taskState === "todo" || task.taskState === "in_progress").map(task => task.taskId));
  const doing = people.filter(person => person.state === "doing").length;
  const idle = people.filter(person => person.state === "idle").length;
  const stopped = people.filter(person => person.state === "stopped").length;
  // No number when what was read cannot say who has nothing.
  const holding = holdingCount(people, !!tasks.data);
  const roleTitles = new Map((duties.roles ?? []).map(role => [role.id, readerName(role.proposal.title)]));
  // One definition with the agent page (shared/spendPresentation): read, re-reading included, plus written; a day from 08:00 Beijing.
  const spend = usage.data ? teamSpend(usage.data, id => roleTitles.get(id) ?? groups.find(group => group.id === id)?.name ?? null,
    id => people.find(person => person.key === `owned:${id}`)?.name ?? null) : null;
  const usualText = spend ? usualPhrase(spend.ratio) : null;
  const limitText = !usage.data ? "" : !usage.data.budget.configured ? "没设每日上限" : usage.data.budget.ratio !== null ? `占上限 ${Math.round(usage.data.budget.ratio * 100)}%` : "每日上限没有读到";
  const dutyCount = groups.filter(group => group.role).length;
  const notes = reviews.data?.notes ?? null;
  const leader = people.find(person => isLeaderSession(person.session)) ?? null;
  const sessionAttention = decisions.data?.sessionAttention;
  const attentionRead = Array.isArray(sessionAttention);
  const attentionNote = decisions.isError && attentionRead ? "会话提醒这次重读没成功，下面沿用上次读到的提醒。"
    : decisions.isError || (decisions.data && !attentionRead) ? "会话提醒这次没有读到。" : null;
  const ctx: RowContext = { projectId, duties, now, askedTasks, tasksRead: !!tasks.data, tasksWhole: read.tasksComplete, laterAt, usageRead: !!usage.data,
    leaderKey: leader?.key ?? null, leaderNote: notes?.find(note => note.author === "leader") ?? null, unheldIds: new Set(queues.data ? board.unassigned.map(task => task.taskId) : []), unplaced,
    readerId: principal.actorId, groups: teamGroups,
    sessionAttention: new Map(attentionRead ? sessionAttention.map(item => [`owned:${item.sessionId}`, item]) : []),
    sessionStateText: session => status.rowStatusOf(session).text };
  const groupFlags = teamGroups.flagged.length;
  const groupsUnread = teamGroups.unread ? "群名册没读到" : "";
  const queuesUnread = unplaced.size && queues.isError ? "排队情况没读到" : "";
  // A count of nothing is not said while the roster, which it would count from, was not read.
  const countText = (count: number) => !count && groupsUnread ? "—" : String(count);
  // A group whose customer waited past its limit waits on its owner: when that is the reader, it is one of the things that wait on them.
  const groupsAsking = teamGroups.flagged.filter(reading => reading.word === "you" && reading.group.ownerActorId === principal.actorId).map(reading => reading.group.label);
  const groupNames = `${groupsAsking.slice(0, 2).join("、")}${groupsAsking.length > 2 ? ` 等 ${groupsAsking.length} 个群` : ""}`;
  const groupAsk = groupsAsking.length ? `${groupNames}${/[A-Za-z0-9]$/.test(groupNames) ? " " : ""}有客户消息等你回。` : "";

  const sentence = [
    !people.length ? "项目里还没有智能体。" : doing || stopped
      ? `${people.length} 个智能体里 ${[doing && `${doing} 个正在做`, idle && `${idle} 个闲着`, stopped && `${stopped} 个停住了`].filter(Boolean).join("，")}${holding !== null ? `，${holding} 个手上有活` : ""}。`
      : `${people.length} 个智能体现在${idle === people.length ? "都闲着" : `${idle} 个闲着`}${holding !== null ? `，${holding} 个手上有活` : ""}。`,
    // What waits is named in the sentence itself, as the drawing does: the first clause of each question, two at most.
    decisions.data ? asked.length ? `团队有 ${asked.length} 件事等你定：${asked.slice(0, 2).map(item => shortQuestion(item.title)).join("，")}${asked.length > 2 ? " 等" : ""}。` : groupAsk || groupsUnread ? "" : "团队现在没有事等你定。" : "",
    groupAsk,
    groupsUnread && `${groupsUnread}，有没有群在等你还不知道。`,
    spend?.today != null ? `今天用了 ${amountText(spend.today)}${usualText ? `，${usualText}` : ""}。` : "",
  ].join("");

  return <Frame busy={busy} reread={reread} meta={<span className="text-label text-primary">{people.length} 个智能体 · {dutyCount} 项职责</span>}>
    <LeaderRecipientAlertNotice projectId={projectId} />
    <p className="m-0 max-w-[900px] text-body text-foreground compact:text-heading" data-team-sentence="">{sentence}</p>
    {sessions.data.page.nextCursor && <Notice tone="waiting">智能体较多，下面只包含已读到的前 {agents.length} 个。</Notice>}
    <div className="grid grid-cols-1 gap-3 min-[560px]:grid-cols-2 desktop:grid-cols-4" data-team-tiles="">
      {/* A group counted here is not on 今天: the count then leads to the list on this page that names it. */}
      <Tile hot={asked.length + groupsAsking.length > 0} label="团队的事等你" figure={decisions.data ? countText(asked.length + groupsAsking.length) : "—"} unit="件" to={groupsAsking.length ? "#team-flagged" : href(projectId, "overview")}
        sub={!decisions.data ? "等你的事这次没有读到" : [asked.length + groupsAsking.length
          ? [...asked.slice(0, 2).map(item => shortQuestion(item.title)), ...groupsAsking.slice(0, 2).map(label => `${label} 没回`)].slice(0, 2).join(" · ") : groupsUnread ? "" : "没有要你定的", groupsUnread].filter(Boolean).join(" · ")} />
      <Tile label="现在" figure={String(doing)} unit="个正在做" to="#team-people" sub={`${idle} 个闲着${stopped ? ` · ${stopped} 个停住了` : ""}${holding !== null ? ` · ${holding} 个手上有活` : ""}`}
        figureArt={people.length ? <StackedBar label={`${people.length} 个智能体`} segments={[...people].sort((a, b) => stateOrder[a.state] - stateOrder[b.state]).map(person => ({ value: 1, tone: personStateTone[person.state], label: `${person.name}：${personStateWord[person.state]}` }))} /> : null} />
      <Tile label="出了状况" figure={tasks.data && !(unplaced.size && !(flagRows.length + groupFlags)) ? countText(flagRows.length + groupFlags) : "—"} unit="条" to="#team-flagged"
        sub={!tasks.data ? "任务还没读到" : [groupFlags ? `${groupFlags} 个群` : "", flagRows.length ? flagSummary(flagRows) : "", groupsUnread, unplaced.size ? queuesUnread || "排队情况还没读到" : ""].filter(Boolean).join(" · ") || "没有出状况的"} />
      <Tile label="今天用了" figure={spend?.today != null ? amountText(spend.today).split(" ")[0]! : "—"} unit={spend?.today != null ? amountText(spend.today).split(" ")[1] ?? "" : ""} to="#team-spend-block"
        sub={spend ? [usualText ?? `近 7 天 ${amountText(spend.week)}`, limitText].filter(Boolean).join(" · ") : usage.isError ? "用量这次没有读到" : "正在读用量"}
        figureArt={spend ? <DayBars height={26} label="近 7 天每天的用量，今天在最右" values={spend.days.map(entry => entry.total)} /> : null} />
    </div>
    <MyHandoffs projectId={projectId} readerId={principal.actorId} rows={handoffs.data} failed={handoffs.isError} />
    <FlaggedSection ctx={ctx} asked={asked} groups={groups} rows={flagRows} tasksRead={!!tasks.data} queuesUnread={queuesUnread} rereadQueues={() => void queues.refetch()}
      tasksError={tasks.isError ? errorText(tasks.error) : null} attentionNote={attentionNote} />
    <PeopleSection ctx={ctx} groups={groups} people={people} tasksRead={!!tasks.data} />
    <ChangesSection projectId={projectId} histories={histories.data ?? null} failed={histories.isError && !histories.data} reviews={notes}
      reviewer={groups.find(group => /复盘/u.test(group.name))?.people[0] ?? null} leader={leader}
      nameOfSession={id => { const person = people.find(item => item.key === `owned:${id}`); return person?.name ?? null; }} now={now} />
    <TeamSpendSection spend={spend} usage={usage.data ?? null} failed={usage.isError && !usage.data} looks={{
      colorOf: id => { const own = dutyIdentity(groups.find(group => group.id === id)); return own ? `var(--identity-${own.color})` : "var(--figure-rest)"; },
      avatarOf: (id, size = 22) => { const group = groups.find(item => item.id === id); if (group) return <DutyAvatar group={group} duties={duties} size={size} />;
        const look = duties.lookOf(id); return <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="card" size={size} />; },
    }} />
    {applied.data?.spec && <TeamReach projectId={projectId} version={applied.data.version} rows={reachRows(applied.data.spec, {
      session: id => people.find(person => person.key === `owned:${id}`)?.name ?? null,
      duty: id => roleTitles.get(id) ?? null,
      actor: id => actorText(id, principal.actorId),
    })} />}
  </Frame>;
}


function MyHandoffs({ projectId, readerId, rows, failed }: {
  projectId: string; readerId: string; rows: readonly MyHandoff[] | undefined; failed: boolean;
}) {
  if (failed) return <p className={cn(pagePanel, "m-0 py-3 text-label text-text-secondary")} role="status" data-team-my-handoffs="failed">个人交接未读到</p>;
  if (!rows?.length) return null;

  const list = <ul className="m-0 min-w-0 list-none divide-y divide-border p-0">
    {rows.map(row => <li key={row.taskId} className="grid min-w-0 gap-x-4 gap-y-1 py-1.5 compact:grid-cols-[minmax(0,1fr)_auto]">
      <a className={cn(pageLink, "min-w-0 [overflow-wrap:anywhere]")} href={withReturn(
        `${taskSectionHref(projectId, row.taskId)}?section=${personalHandoffSection}`,
        { href: href(projectId, "team"), actorId: readerId },
      )}>{row.title}</a>
      <span className="text-text-secondary">{row.state === "assigned" ? "待确认接手" : "待交证据"}</span>
    </li>)}
  </ul>;

  return <section aria-labelledby="team-my-handoffs" className={cn(pagePanel, "text-label")} data-team-my-handoffs="">
    {rows.length === 1
      ? <div className="grid min-w-0 items-baseline gap-x-4 py-2 compact:grid-cols-[auto_minmax(0,1fr)]">
          <h2 className="m-0 text-label font-semibold" id="team-my-handoffs">交给我的</h2>
          {list}
        </div>
      : <details open className="py-3">
          <summary className="w-fit cursor-pointer rounded-sm focus-visible:outline focus-visible:outline-primary">
            <h2 className="inline text-label font-semibold" id="team-my-handoffs">交给我的</h2>
          </summary>
          <div className="mt-2">{list}</div>
        </details>}
  </section>;
}


interface RowContext { projectId: string; duties: Duties; now: number; askedTasks: ReadonlySet<string>; tasksRead: boolean; tasksWhole: boolean;
  /** The next look agreed for a task on a later day, by task id (only the tasks the exceptions name are asked). */
  laterAt: ReadonlyMap<string, string>; usageRead: boolean; leaderKey: string | null; leaderNote: ReviewNote | null;
  /** The open tasks nobody holds. */
  unheldIds: ReadonlySet<string>;
  /** Tasks no one is assigned to whose line is not known, because the queues are not read. */
  unplaced: ReadonlySet<string>;
  readerId: string; groups: TeamGroups;
  sessionAttention: ReadonlyMap<string, SessionStallAttention>;
  sessionStateText(session: Person["session"]): string;
}

/** One agent as itself: its own colour and mark (the team drawing gives every agent its own), with the state dot. */
function PersonAvatar({ person, size = 28, ground = "card", dot = true, className }: { person: Person; size?: number; ground?: Ground; dot?: boolean; className?: string }) {
  const look = identityLook(person.session);
  return <IdentityAvatar color={look.color} mark={look.mark} presence={dot ? presenceOf[person.state] : undefined} ground={ground} size={size} className={className} />;
}
/** A duty is drawn as the first agent that carries it; a duty nobody carries keeps the duty's own figure. */
const dutyIdentity = (group: DutyGroup | undefined): IdentityLook | null => group?.people[0] ? identityLook(group.people[0].session) : null;
function DutyAvatar({ group, duties, size = 28, ground = "card", className }: { group: DutyGroup; duties: Duties; size?: number; ground?: Ground; className?: string }) {
  const own = dutyIdentity(group);
  if (own) return <IdentityAvatar color={own.color} mark={own.mark} ground={ground} size={size} className={className} />;
  const look = duties.lookOf(group.id);
  return <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground={ground} size={size} className={className} />;
}

function Frame({ children, busy, reread, meta }: { children: React.ReactNode; busy: boolean; reread(): void; meta?: React.ReactNode }) {
  return <div data-ui="" data-team-page="" className={cn(pageWidth, "flex min-w-0 flex-col gap-6 px-4 py-6 compact:gap-9 compact:px-6 compact:py-10")}>
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 tabIndex={-1} className="m-0 text-title font-semibold text-foreground outline-none compact:text-display">团队</h1>
        {meta}
        <span className="flex-1" />
        <IconButton label="重新读取" onClick={reread} disabled={busy} data-rereading={busy ? "" : undefined} icon={<Icon name="refresh" size={18} className={busy ? "animate-spin motion-reduce:animate-none" : undefined} />} />
      </div>
    </header>
    {children}
  </div>;
}

function Tile({ label, figure, unit, sub, to, hot = false, figureArt }: { label: string; figure: string; unit: string; sub: string; to: string; hot?: boolean; figureArt?: React.ReactNode }) {
  return <a href={to} data-team-tile={label} className={cn("flex min-w-0 flex-col gap-1 rounded-lg border px-4 py-3.5 no-underline outline-none focus-visible:shadow-[var(--focus-ring)]",
    hot ? "border-warning/40 bg-warning-soft hover:border-warning" : "border-border bg-raised shadow-card hover:border-line-strong")}>
    <span className={cn("text-caption", hot ? "text-warning" : "text-muted-foreground")}>{label}</span>
    <span className={cn("font-numeric text-display font-semibold tabular-nums", hot ? "text-warning" : "text-foreground")}>{figure} <span className="text-small font-normal">{unit}</span></span>
    {figureArt && <span className="block py-1">{figureArt}</span>}
    <span className="text-caption text-text-secondary [overflow-wrap:anywhere]">{sub}</span>
  </a>;
}

function Heading({ id, text, count, side, warn = false }: { id: string; text: string; count?: string; side?: string; warn?: boolean }) {
  return <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
    <h2 id={id} className={pageHeading}>{text}{count && <span className={cn(pageCount, warn && "text-warning")}> · {count}</span>}</h2>
    {side && <span className={pageMuted}>{side}</span>}
  </div>;
}

function Who({ ctx, people, duties, label, ground }: { ctx: RowContext; people: Person[]; duties: DutyGroup[]; label: string; ground: "card" | "shell" }) {
  // One agent keeps its state dot; a row of several is drawn overlapped without dots, as the drawing does.
  const avatars = people.length ? people.slice(0, 5).map(person => <PersonAvatar key={person.key} person={person} ground={ground} dot={people.length === 1} className="ground-ring -ml-2 first:ml-0" />)
    : duties.slice(0, 5).map(group => <DutyAvatar key={group.id ?? group.name} group={group} duties={ctx.duties} ground={ground} className="ground-ring -ml-2 first:ml-0" />);
  return <span className="flex min-w-0 items-center gap-2.5 font-medium text-foreground"><span className="flex shrink-0 items-center pl-0.5" aria-hidden="true">{avatars}</span><span className="min-w-0">{label}</span></span>;
}

function flagHref(projectId: string, to: FlagTarget): string {
  if (to.kind === "task") return href(projectId, "task", to.taskId);
  if (to.kind === "agent") return sessionHref(projectId, to.key);
  if (to.kind === "duty") return `${href(projectId, "roles")}?role=${encodeURIComponent(to.roleId)}`;
  return "#team-people";
}

const exceptionGrid = "grid min-w-0 grid-cols-1 items-center gap-x-5 gap-y-2 py-3.5 compact:grid-cols-[132px_200px_minmax(0,1fr)_auto]";
const exceptionRow = `${exceptionGrid} border-t first:border-t-0`;

function FlaggedSection({ ctx, asked, groups, rows, tasksRead, tasksError, attentionNote, queuesUnread, rereadQueues }: {
  ctx: RowContext; asked: DecisionItem[]; groups: DutyGroup[]; rows: Flag[]; tasksRead: boolean; tasksError: string | null; attentionNote: string | null; queuesUnread: string; rereadQueues: () => void;
}) {
  const shownAsked = asked.slice(0, flagRowLimit);
  const shown = rows.slice(0, flagRowLimit);
  const hidden = rows.slice(shown.length);
  // 看这 N 项 opens the row's own tasks under it: the number in the row and the list it opens are the same tasks.
  const [openRows, setOpenRows] = React.useState<Record<string, boolean>>({});
  const groupFlags = ctx.groups.flagged;
  const groupAsked = groupFlags.filter(reading => reading.word === "you").length;
  const total = asked.length + rows.length + groupFlags.length;
  return <section aria-labelledby="team-flagged" id="team-flagged-block" className={pageSection}>
    <Heading id="team-flagged" text="出了状况的" count={tasksRead && (total || !ctx.groups.unread && !ctx.unplaced.size) ? String(total) : undefined} warn={total > 0} />
    {attentionNote && <p className="m-0 text-small text-text-secondary" role="status">{attentionNote}</p>}
    {tasksError && !tasksRead && <Notice tone="error" title="任务这次没有读到">{tasksError}。谁手上有什么、哪些没人接，现在都说不准。</Notice>}
    {tasksError && tasksRead && <p className="m-0 text-small text-warning" data-team-tasks-kept="">任务这次重读没成功，下面沿用上次读到的，可能已经变了。</p>}
    {queuesUnread && <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-foreground" role="status" data-team-queues-unread="">
      {queuesUnread}，{ctx.unplaced.size} 项任务有没有人接说不准。<Button variant="link" size="inline" onClick={rereadQueues}>重读</Button></p>}
    {ctx.groups.unread && <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-warning" role="alert" data-team-groups-unread="">
      群名册没读到，有没有群在等你、停住了，现在说不准。<Button variant="link" size="inline" onClick={ctx.groups.reread}>重读</Button></p>}
    {(shownAsked.length > 0 || groupAsked > 0) && <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 compact:px-4.5" data-team-asked="">
      <TeamGroupFlags projectId={ctx.projectId} readerId={ctx.readerId} flagged={groupFlags} now={ctx.now} row={exceptionRow} tone="asked" />
      {shownAsked.map(item => { const named = dutiesNamed(item, groups); const suggestion = suggestionOf(item);
        return <div key={item.id} className={cn(exceptionRow, "border-warning/30")} data-team-ask="">
          <span><span className="inline-flex rounded-full bg-warning/20 px-2.5 text-caption font-semibold text-warning">等你</span></span>
          <Who ctx={ctx} people={[]} duties={named} label={named.length > 1 ? `${named.length} 项职责` : named[0]?.name ?? "团队"} ground="card" />
          <span className="min-w-0 text-small text-text-secondary [overflow-wrap:anywhere]"><span className="text-foreground">{item.title}</span>{suggestion && <> {suggestion}</>}</span>
          <a className={cn(pageLink, "whitespace-nowrap font-medium")} href={item.kind === "decision_request" ? decisionRequestHref(ctx.projectId, item.id) : href(ctx.projectId, "overview")}>去决定</a>
        </div>; })}
      {asked.length > shownAsked.length && <p className="m-0 pb-3 text-label"><a className={pageLink} href={href(ctx.projectId, "overview")}>还有 {asked.length - shownAsked.length} 件，在今天页</a></p>}
    </div>}
    {(shown.length > 0 || groupFlags.length > groupAsked) && <div className={pagePanel} data-team-flags="">
      <TeamGroupFlags projectId={ctx.projectId} readerId={ctx.readerId} flagged={groupFlags} now={ctx.now} row={exceptionRow} tone="other" />
      {shown.map(row => { const listed = row.link.to.kind === "tasks" ? row.tasks ?? [] : []; const open = !!openRows[row.kind]; const listId = `team-flag-tasks-${row.kind}`;
        return <div key={row.kind} className="border-t border-border first:border-t-0" data-team-flag={row.kind}>
          <div className={exceptionGrid}>
            <span className={cn("inline-flex items-center gap-1.5 text-caption", stateText[row.wordTone])}><StatusDot tone={row.wordTone} />{row.word}</span>
            <Who ctx={ctx} people={row.people} duties={row.duties} label={row.who} ground="card" />
            <span className="min-w-0 text-small text-text-secondary [overflow-wrap:anywhere]"><span className="text-foreground">{row.lead}</span>{row.rest}</span>
            {listed.length ? <Button variant="link" size="inline" className="justify-self-start whitespace-nowrap font-medium compact:justify-self-end" aria-expanded={open} aria-controls={listId}
              onClick={() => setOpenRows(state => ({ ...state, [row.kind]: !open }))} data-team-flag-open="">{open ? "收起" : row.link.label}</Button>
              : <a className={cn(pageLink, "whitespace-nowrap font-medium")} href={flagHref(ctx.projectId, row.link.to)}>{row.link.label}</a>}
          </div>
          {open && listed.length > 0 && <ul id={listId} className="m-0 flex list-none flex-col gap-2.5 p-0 pb-4 compact:pl-[152px]" data-team-flag-tasks={listed.length}>
            {listed.map(task => <li key={task.taskId} className="min-w-0"><TaskLine ctx={ctx} task={task} unheld={ctx.unheldIds.has(task.taskId)} as={row.kind === "back" || row.kind === "none" ? row.kind : undefined} /></li>)}
          </ul>}
        </div>; })}
    </div>}
    {hidden.length > 0 && <a href="#team-people" className={cn(pageLink, "text-label")}>还有 {hidden.length} 条（{flagSummary(hidden)}）</a>}
    {tasksRead && !total && !ctx.groups.unread && !ctx.unplaced.size && <p className="m-0 text-small text-text-secondary">没有出状况的。</p>}
  </section>;
}

type PeopleFilter = "all" | "flagged" | "doing" | "idle" | "business" | "system";

function PeopleSection({ ctx, groups, people, tasksRead }: { ctx: RowContext; groups: DutyGroup[]; people: Person[]; tasksRead: boolean }) {
  const many = people.length > openAllUpTo;
  const [filter, setFilter] = React.useState<PeopleFilter>("all");
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  const [whole, setWhole] = React.useState<Record<string, boolean>>({});
  const keyOf = (group: DutyGroup) => group.id ?? group.name;
  // A duty whose people serve groups (群助手) lists its groups, not its sessions one by one (canvas board TeamGroups).
  const groupsOf = (group: DutyGroup): GroupReading[] => group.people.flatMap(person => { const reading = ctx.groups.bySession.get(person.key); return reading ? [reading] : []; });
  const groupFlagged = (group: DutyGroup) => groupsOf(group).some(reading => ctx.groups.flagged.includes(reading));
  const visible = groups.filter(group => filter === "all" || filter === "business" && group.layer === "business" || filter === "system" && group.layer === "system"
    || filter === "flagged" && (group.flagged || groupFlagged(group)) || filter === "doing" && group.people.some(person => person.state === "doing") || filter === "idle" && group.people.some(person => person.state === "idle"));
  const counts: Record<PeopleFilter, number> = {
    all: people.length, flagged: people.filter(person => person.flagged).length, doing: people.filter(person => person.state === "doing").length,
    idle: people.filter(person => person.state === "idle").length, business: groups.filter(group => group.layer === "business").reduce((sum, group) => sum + group.people.length, 0),
    system: groups.filter(group => group.layer === "system").reduce((sum, group) => sum + group.people.length, 0),
  };
  const filters: [PeopleFilter, string][] = [["all", "全部"], ["flagged", "出了状况的"], ["doing", "正在做"], ["idle", "闲着"], ["business", "业务职责"], ["system", "系统职责"]];
  const top = Math.max(1, ...groups.map(group => group.usedToday ?? 0));
  const layers: ["business" | "system", string][] = [["business", "业务职责"], ["system", "系统职责"]];
  return <section aria-labelledby="team-people" id="team-people-block" className={pageSection}>
    <Heading id="team-people" text="职责和人" count={`${groups.filter(group => group.role).length} 项职责，${people.length} 个智能体`} />
    {many && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="只看">
      <span className={pageMuted}>只看</span>
      {filters.map(([id, label]) => <Button key={id} size="compact" variant={filter === id ? "secondary" : "ghost"} aria-pressed={filter === id} onClick={() => setFilter(id)}>
        {label} <span className="font-numeric tabular-nums text-muted-foreground">{counts[id]}</span></Button>)}
    </div>}
    {layers.map(([layer, title]) => { const inLayer = visible.filter(group => group.layer === layer); if (!inLayer.length) return null;
      return <div key={layer} className="flex flex-col gap-2">
        <h3 className="m-0 px-0.5 text-caption font-semibold text-muted-foreground">{title} · {inLayer.length}</h3>
        <div className="overflow-hidden rounded-lg border border-border bg-raised shadow-card" data-team-layer={layer}>
          {inLayer.map(group => { const key = keyOf(group); const served = groupsOf(group); const expanded = open[key] ?? (!many || group.flagged || groupFlagged(group));
            const others = served.length ? group.people.filter(person => !ctx.groups.bySession.has(person.key)) : group.people;
            const listed = many && !whole[key] ? others.filter(person => person.flagged) : others;
            const quiet = others.filter(person => !listed.includes(person));
            return <div key={key} className="border-t border-border first:border-t-0" data-team-duty={group.name}>
              <DutyRow ctx={ctx} group={group} expanded={expanded} toggle={() => setOpen(state => ({ ...state, [key]: !expanded }))} top={top} tasksRead={tasksRead}
                line={served.length ? groupDutyLine(served) : undefined} />
              {expanded && <>
                {served.length > 0 && <TeamGroupBlock projectId={ctx.projectId} readerId={ctx.readerId} readings={served} now={ctx.now}
                  usage={sessionKey => { const person = group.people.find(item => item.key === sessionKey); return <UsageCell used={person?.usedToday ?? null} top={top} read={ctx.usageRead} />; }} />}
                {[...listed].sort((a, b) => Number(b.flagged) - Number(a.flagged)).map(person => <PersonRow key={person.key} ctx={ctx} person={person} top={top} />)}
                {quiet.length > 0 && <div className="border-t border-border py-3 pl-4 pr-4 compact:pl-14">
                  <Button variant="link" size="inline" onClick={() => setWhole(state => ({ ...state, [key]: true }))}>
                    这项职责里另外 {quiet.length} 个没出状况：{peopleLine(quiet).split(" · ")[1]}</Button></div>}
                {group.unheld.length > 0 && <UnheldRow ctx={ctx} tasks={group.unheld} />}
                {!group.people.length && !group.unheld.length && !served.length && <p className={cn(pageMuted, "m-0 border-t border-border py-3 pl-4 compact:pl-14")}>这项职责现在没有人，也没有任务。</p>}
              </>}
            </div>; })}
        </div>
      </div>; })}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border bg-sunken px-4 py-3 text-small text-text-secondary">
      <span aria-hidden="true" className="size-6 shrink-0 rounded-md border-[1.5px] border-dashed border-line-strong" />
      <span className="font-medium text-foreground">需求</span>
      <span className="min-w-0 flex-1">在工作台外的对话里进行，结论回到任务和文档，不算在这 {people.length} 个里。</span>
    </div>
  </section>;
}

// No entry for today in a ledger that was read is 今天没用 (the ledger writes a row for every use); a ledger that was not read says so.
function UsageCell({ used, top, read }: { used: number | null; top: number; read: boolean }) {
  if (!used) return <span className="text-caption text-muted-foreground">{read ? "今天没用" : "用量没读到"}</span>;
  return <span className="flex min-w-0 items-center gap-2 text-caption text-text-secondary tabular-nums">
    <Meter thin percent={Math.max(3, used / top * 100)} label={`今天用了 ${amountText(used)}`} className="w-16 shrink-0" /><span className="whitespace-nowrap">今天 {amountText(used)}</span></span>;
}

function DutyRow({ ctx, group, expanded, toggle, top, tasksRead, line }: { ctx: RowContext; group: DutyGroup; expanded: boolean; toggle(): void; top: number; tasksRead: boolean;
  /** Said in place of the people when the duty serves groups: 36 个群 · 33 个在岗. */
  line?: string | undefined }) {
  const trial = trialText(group.role, ctx.now);
  const held = group.people.reduce((sum, person) => sum + person.tasks.length, 0) + group.unheld.length;
  return <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 bg-sunken/60 px-3 py-3 compact:px-4.5">
    <IconButton label={`${expanded ? "收起" : "展开"}${group.name}`} aria-expanded={expanded} onClick={toggle}
      icon={<Icon name="chevron-right" size={16} className={cn("transition-transform motion-reduce:transition-none", expanded && "rotate-90")} />} className="size-7 text-muted-foreground" />
    {group.id ? <a href={`${href(ctx.projectId, "roles")}?role=${encodeURIComponent(group.id)}`} className="text-figure font-semibold text-foreground no-underline hover:underline" data-duty-link="">{group.name}</a>
      : <span className="text-figure font-semibold text-foreground">{group.name}</span>}
    <span className="rounded-full border border-line-strong px-2 text-caption text-muted-foreground">{group.layer === "business" ? "业务" : "系统"}</span>
    <span className="flex min-w-[180px] flex-1 items-center gap-2 text-label text-text-secondary">
      <span className="flex gap-1" aria-hidden="true">{group.people.slice(0, 12).map(person => <StatusDot key={person.key} size={8} tone={personStateTone[person.state]} />)}</span>
      {line ?? peopleLine(group.people)}</span>
    <a href={href(ctx.projectId, "work")} className={cn(pageLink, "text-label tabular-nums compact:w-24")}>{!tasksRead ? "任务没读到" : !ctx.tasksWhole || group.people.some(person => person.unread) ? "任务没读全" : `手上 ${held} 项`}</a>
    <span className="compact:w-40"><UsageCell used={group.usedToday} top={top} read={ctx.usageRead} /></span>
    {trial && <span className={cn("flex items-center gap-1.5 text-caption compact:w-44 compact:justify-end", trial.late ? "text-text-secondary" : "text-muted-foreground")}>
      {trial.late && <StatusDot tone="waiting" size={6} />}{trial.text}</span>}
  </div>;
}

// `as` is the word of the exception row a task is listed under (被打回, 没人接): the row counted it as that, so the list says that, and a question
// that also waits for the reader is added to the quiet words instead of replacing the word.
function TaskLine({ ctx, task, unheld = false, as }: { ctx: RowContext; task: HeldTask; unheld?: boolean; as?: "back" | "none" | undefined }) {
  const asked = ctx.askedTasks.has(task.taskId);
  const word = as ? as === "none" && task.phase === "rework" ? "back" : as : taskWord(task, asked);
  // Its line not read: neither 没人接 nor 等接手 can be said of it. The row it is listed in says 排队没读到.
  const unsaid = ctx.unplaced.has(task.taskId) && (word === "none" || word === "take");
  const tail = [taskTail(task, word, { unheld, laterAt: ctx.laterAt.get(task.taskId), now: ctx.now }), as && asked ? "有一件事等你定" : ""].filter(Boolean).join("，");
  return <span className="block min-w-0" data-team-task={word}>
    <span className="block text-small [overflow-wrap:anywhere]">
      {unsaid ? null : word === "you" ? <span className="mr-2 inline-flex rounded-full bg-warning/20 px-2 align-[1px] text-caption font-semibold text-warning">等你</span>
        : <span className="mr-2 inline-flex items-center gap-1.5 align-[1px] text-caption"><StatusDot tone={dotTone(taskWordTone[word])} live={word === "doing"} />
          <span className={stateTextFor(taskWordTone[word])}>{taskWordText[word]}</span></span>}
      <a href={href(ctx.projectId, "task", task.taskId)} className={pageLink}>{task.title}</a>
    </span>
    {!as && task.phase === "blocked" && <TaskBlockage projectId={ctx.projectId} task={task} />}
    {tail && <span className="block text-caption text-muted-foreground">{tail}</span>}
  </span>;
}

function TaskBlockage({ projectId, task }: { projectId: string; task: LeaderWorkTask }) {
  const { impact, prerequisites, remaining, queue } = taskBlockage(task);
  return <span className="block text-small text-text-secondary [overflow-wrap:anywhere]">
    {impact && <span className="block">{impact}</span>}
    {prerequisites.length > 0 && <span className="block">等待前置任务{prerequisites.map(item =>
      <React.Fragment key={item.taskId}>「<a href={href(projectId, "task", item.taskId)} className={pageLink}>{item.title}</a>」</React.Fragment>
    )}{remaining}通过验收</span>}
    {queue && <span className="block">{queue}</span>}
    {!impact && !prerequisites.length && !queue && "任务受阻原因待核对"}
  </span>;
}
const dotTone = (tone: Tone): "running" | "waiting" | "blocked" | "idle" => tone === "running" || tone === "waiting" || tone === "blocked" ? tone : "idle";
const stateTextFor = (tone: Tone) => tone === "running" ? "text-running" : tone === "waiting" ? "text-warning" : tone === "blocked" ? "text-destructive" : tone === "sky" ? "text-primary" : tone === "violet" ? "text-text-secondary" : "text-muted-foreground";

const personRow = "grid min-w-0 grid-cols-1 items-start gap-x-5 gap-y-2 border-t border-border px-4 py-3 compact:grid-cols-[230px_minmax(0,1fr)_118px_150px] compact:pl-14";

function PersonRow({ ctx, person, top }: { ctx: RowContext; person: Person; top: number }) {
  const idleLong = person.idleMs !== null && person.idleMs > 24 * 3_600_000;
  // 统筹 with nothing in hand: when it last wrote its response, with the way to it (the drawing: 手上没有任务。…今天 09:14 写完。读今天的对账).
  const note = person.key === ctx.leaderKey ? ctx.leaderNote : null;
  const word = idleLong ? `闲了 ${spanText(person.idleMs!)}`
    : person.state === "stopped" ? "会话停住了" : personStateWord[person.state];
  const sessionReason = person.state === "stopped" ? ctx.sessionStateText(person.session) : null;
  const attention = ctx.sessionAttention.get(person.key);
  return <div className={personRow} data-team-person={person.name} data-state={person.state}>
    <div className="min-w-0">
      <a href={sessionHref(ctx.projectId, person.key)} className="flex min-w-0 items-center gap-2.5 text-foreground no-underline hover:underline">
        <PersonAvatar person={person} />
        <span className="flex min-w-0 flex-col">
          <span className="truncate font-medium">{person.name}</span>
          <span className={cn("text-caption", idleLong ? "text-warning" : stateText[personStateTone[person.state]])}>{word}</span>
        </span>
      </a>
      {sessionReason && <p className="m-0 mt-1 text-small text-text-secondary [overflow-wrap:anywhere]">{sessionReason}</p>}
      {attention && <p className="m-0 mt-1 text-small text-text-secondary [overflow-wrap:anywhere]">会话提醒 · {attention.reason?.trim() || "原因暂未读到"}</p>}
    </div>
    <div className="flex min-w-0 flex-col gap-1.5">
      {person.tasks.length ? person.tasks.slice(0, 3).map(task => <TaskLine key={task.taskId} ctx={ctx} task={task} />)
        : <span className="text-small text-text-secondary">{!ctx.tasksRead ? "任务没读到，说不准手上有什么。" : person.unread ?? "手上没有任务。"}
          {ctx.tasksRead && !person.unread && note && <>最近一份回应{clockText(note.at, ctx.now)} 写完。<a className={cn(pageLink, "whitespace-nowrap")} href={href(ctx.projectId, "document", note.document.id)} data-team-leader-note="">读这份回应</a></>}</span>}
      {person.tasks.length > 3 && <a href={sessionHref(ctx.projectId, person.key)} className={cn(pageLink, "text-caption")}>另有 {person.tasks.length - 3} 项</a>}
    </div>
    <span className="pt-0.5 text-caption text-muted-foreground tabular-nums">上次动 <span className="text-text-secondary">{movedText(person.moved, ctx.now)}</span></span>
    <span className="pt-0.5"><UsageCell used={person.usedToday} top={top} read={ctx.usageRead} /></span>
  </div>;
}

function UnheldRow({ ctx, tasks }: { ctx: RowContext; tasks: LeaderWorkTask[] }) {
  const unread = tasks.some(task => ctx.unplaced.has(task.taskId));
  return <div className={personRow} data-team-unheld="">
    <span className="flex items-center gap-2.5 text-muted-foreground"><span aria-hidden="true" className="size-7 shrink-0 rounded-md border-[1.5px] border-dashed border-line-strong" />{unread ? "排队没读到" : "还没人接"}</span>
    <div className="flex min-w-0 flex-col gap-1.5">{tasks.slice(0, 5).map(task => <TaskLine key={task.taskId} ctx={ctx} task={task} unheld={!unread} />)}
      {tasks.length > 5 && <a href={href(ctx.projectId, "work")} className={cn(pageLink, "text-caption")}>另有 {tasks.length - 5} 项</a>}</div>
    <span />
    {!unread && <span className="pt-0.5 text-caption text-muted-foreground">等统筹指定人</span>}
  </div>;
}

const changeRowsOpen = 30;
function ChangesSection({ projectId, histories, failed, reviews, reviewer, leader, nameOfSession, now }: { projectId: string;
  histories: { histories: Parameters<typeof dutyChanges>[0]; complete: boolean } | null; failed: boolean; reviews: ReviewNote[] | null;
  reviewer: Person | null; leader: Person | null; nameOfSession(id: string): string | null; now: number }) {
  const all = histories ? dutyChanges(histories.histories, nameOfSession, now) : [];
  // The last seven days counting today, by the reader's calendar: the heading names the first one.
  const from = new Date(now - 6 * 24 * 3_600_000); from.setHours(0, 0, 0, 0);
  const week = all.filter(change => Date.parse(change.at) >= from.getTime());
  const older = all.length - week.length;
  // Six rows at first; 展开 adds the rest of the week and the earlier changes, up to 30 rows, after which each duty's own page has its history.
  const [more, setMore] = React.useState(false);
  const shown = more ? all.slice(0, changeRowsOpen) : week.slice(0, 6);
  const hidden = all.length - shown.length;
  const review = reviews?.find(note => note.author === "evocation") ?? reviews?.find(note => note.author !== "leader") ?? null;
  const answer = reviews?.find(note => note.author === "leader") ?? null;
  return <section aria-labelledby="team-changes" className={pageSection}>
    <Heading id="team-changes" text="这周分工改了什么" count={histories ? `${week.length} 处` : undefined} side={`${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")} 到今天`} />
    <div className="grid min-w-0 grid-cols-1 items-start gap-3 desktop:grid-cols-[3fr_2fr]">
      <div className={cn(pagePanel, "py-1")}>
        {failed ? <p className="m-0 py-3 text-small text-text-secondary">职责的修改记录这次没有读到。</p>
          : !histories ? <p className={cn(pageMuted, "m-0 py-3")}>正在读职责的修改记录…</p>
            : !shown.length ? <p className="m-0 py-3 text-small text-text-secondary">这 7 天职责和人手都没有变。</p>
              : <ul className="m-0 list-none p-0">{shown.map((change, index) => <li key={`${change.roleId}:${change.at}:${index}`} className="flex min-w-0 gap-3 border-t border-border py-3 first:border-t-0" data-team-change={change.kind}>
                <span aria-hidden="true" className={cn("flex size-6 shrink-0 items-center justify-center rounded-full", change.kind === "changed" ? "bg-running/15 text-running" : change.kind === "closed" ? "bg-danger-soft text-destructive" : "bg-done-soft text-done")}>
                  <Icon name={change.kind === "changed" ? "pencil" : change.kind === "closed" ? "x" : "plus"} size={14} /></span>
                <span className="w-24 shrink-0 pt-0.5 text-caption text-muted-foreground tabular-nums">{clockText(change.at, now)}</span>
                <span className="min-w-0 flex-1 text-small [overflow-wrap:anywhere]">{change.text} <a className={cn(pageLink, "whitespace-nowrap")} href={`${href(projectId, "roles")}?role=${encodeURIComponent(change.roleId)}`}>看职责</a></span>
              </li>)}</ul>}
        {histories && (hidden > 0 || !histories.complete) && <p className={cn(pageMuted, "m-0 flex flex-wrap items-center gap-x-2 pb-3")} data-team-changes-more="">
          {!more && hidden > 0 && <Button variant="link" size="inline" onClick={() => setMore(true)}>
            {week.length > 6 && older > 0 ? `展开其余 ${Math.min(hidden, changeRowsOpen - shown.length)} 处（这周 ${week.length - 6} 处，更早 ${older} 处）`
              : week.length > 6 ? `展开这周其余 ${week.length - 6} 处` : `展开更早的 ${Math.min(older, changeRowsOpen - shown.length)} 处`}</Button>}
          {more && hidden > 0 && <span title="更早的在各职责的历次修订里（每行的“看职责”）">{`还有更早的 ${hidden} 处`}</span>}
          {!histories.complete && <span className="text-small text-text-secondary">{`只读了前 ${changeDutyLimit} 项职责。`}</span>}</p>}
      </div>
      <div className={cn(pagePanel, "flex flex-col gap-4 py-4")} data-team-review="">
        <Note projectId={projectId} title="复盘怎么说" note={review} empty="还没有复盘文档。" now={now} wrote="复盘写了一份" link="读这份复盘" who={reviewer} quote />
        <span className="h-px bg-border" />
        <Note projectId={projectId} title="统筹怎么回" note={answer} empty="统筹还没有写回应。" now={now} wrote="统筹回应了" link="读统筹的回应" who={leader} />
        {!reviews && <p className={cn(pageMuted, "m-0")}>正在读复盘文档…</p>}
      </div>
    </div>
  </section>;
}

// A note shows the sentence that says what was decided or concluded; when the text has none, only that it was written and the link (no stand-in sentence).
// `who` is the agent that wrote it, drawn before the title as the drawing does; `quote` puts what a review said in quotation marks, since it is its own words.
function Note({ projectId, title, note, empty, now, wrote, link, who, quote = false }: { projectId: string; title: string; note: ReviewNote | null; empty: string; now: number; wrote: string; link: string;
  who: Person | null; quote?: boolean }) {
  const said = note?.sentence ? quote && !/^[“"「]/u.test(note.sentence) ? `“${note.sentence}”` : note.sentence : "";
  return <div className="flex min-w-0 flex-col gap-1.5">
    <span className="flex items-center gap-2 text-caption text-muted-foreground">{who && <PersonAvatar person={who} size={22} dot={false} />}<span className="font-medium text-text-secondary">{title}</span>{note && clockText(note.at, now)}</span>
    {note ? <>
      {said && <p className="m-0 text-body text-foreground [overflow-wrap:anywhere]" data-team-note-sentence="">{said}</p>}
      <span className="text-label text-text-secondary">{note.sentence ? `${note.document.title} ` : `${wrote}，`}<a className={cn(pageLink, "whitespace-nowrap")} href={href(projectId, "document", note.document.id)}>{link}</a></span>
    </> : <p className="m-0 text-small text-text-secondary">{empty}</p>}
  </div>;
}

