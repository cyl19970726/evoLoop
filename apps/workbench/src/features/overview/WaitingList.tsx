// 等你处理的 on 今天: the complete list, in this one place (docs/frontend/core-layout-design.md 每个区域回答什么). Its rows come from the same reads as the
// count on 今天 (features/workflow/inboxReads.ts) plus this identity's unconfirmed operations, so the number beside the title is the number of rows.
// Each kind has its own icon and colour; a row opens the object it is about, and what can only be answered here is answered under its row.
// A kind that could not be read is said as unread: the page never turns a failed read into "nothing waits".
import * as React from "react";
import type { AcceptanceHumanItem } from "@evoloop/contracts/acceptance-relay";
import type { Impact } from "@evoloop/contracts";
import type { DecisionItem, SessionQuestion } from "@evoloop/contracts/decision-requests";
import { AgentAvatar, Button, Chip, Icon, IconButton, IconTile, PersonAvatar, cn, type IconName, type Tone } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { agentNameKey, readAgent } from "../../shared/agentRead";
import { useDuties } from "../../shared/duties";
import { appHistory, onAddressChange } from "../../shared/navigation";
import { useProjectQuery } from "../../shared/query";
import { FullIdentifiers, type IdentifierRow } from "../../shared/ui/FullIdentifiers";
import { SessionName, agentNameRead, useSessionName, useTaskName } from "../../shared/ui/RecordName";
import { date, href } from "../../shared/ui/shared";
import { useTodayKey } from "./briefReads";
import { dutyName } from "../../shared/actorNames";
import { holdCauseLabel, holdFacts, holdIdentifiers, holdSummary, type HeldProvider } from "../../shared/providerHoldPresentation";
import { useHoldSentence } from "../../shared/ui/HoldSentence";
import { nameOnly } from "../../shared/workPresentation";
import {
  decisionKindText, decisionLink, decisionLinkProblem, inboxTaskLink, lastUseText, todoTasksHref, useInboxReads, useRequirementText as requirementText, type DeliveryForMe, type UsageAlert,
} from "../workflow";
import { originText, receiptOrigin, useOriginRead, type ReceiptFacts } from "../settings";
import { agentLook } from "../sessions";
import type { StalledTask } from "./overviewFirstScreen";
import {
  decisionLook, sessionQuestionText, shortWhen, waitingAnchor, waitingCountText, waitingKindAnchor, waitingKindLabel, waitingKindLook, waitingRowLimit, waitingPhoneRowLimit as phoneRowLimit, waitingTotal, type WaitingKind,
} from "./todayPresentation";

const muted = "text-caption text-muted-foreground";
const sessionHref = (projectId: string, sessionId: string) => `/p/${projectId}/sessions?session=${encodeURIComponent(`owned:${sessionId}`)}`;

/** The reader's day, read once for the whole list (one timer, however many rows). */
const DayContext = React.createContext("");

/** A time at the end of a row: the word for what happened, then the time as a short figure (the full time is its title). */
function When({ label, at }: { label: string; at: string | null | undefined }) {
  const todayKey = React.useContext(DayContext);
  return <>{label} <time dateTime={at ?? undefined} title={at ? date(at) : undefined} className="font-numeric tabular-nums">{shortWhen(at, todayKey)}</time></>;
}

/** A row that has only a time: the clock, then the time as the page writes times. */
function ClockWhen({ label, at }: { label: string; at: string | null | undefined }) {
  return <><Icon name="clock" size={16} className="shrink-0" /><span data-waiting-when=""><When label={label} at={at} /></span></>;
}

/**
 * The agent a row is about, as the team pages draw it: its avatar in the duty's colour and its name. An agent that could not be read is said in
 * words, without an avatar; no one is drawn that was not read.
 */
function AgentWho({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const key = `owned:${sessionId}`;
  const query = useProjectQuery(projectId, agentNameKey(key), signal => readAgent(projectId, key, signal));
  const { toneOf } = useDuties(projectId);
  const read = agentNameRead(query);
  if (read.state !== "named" || !query.data) return <span data-waiting-who="unread">{nameOnly("智能体", read)}</span>;
  const look = agentLook(query.data, toneOf);
  return <span data-waiting-who="agent" className="flex min-w-0 items-center gap-1.5">
    <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="panel" size={18} />
    <span className="min-w-0 max-w-56 truncate" title={read.name}>{read.name}</span></span>;
}

interface RowProps {
  kind: WaitingKind;
  /** The first row of its kind carries the kind's anchor. */
  first: boolean;
  to?: string | null | undefined;
  icon?: IconName; tone?: Tone;
  /** What it is, in plain text: the row's link when it has a place to open. */
  title: string;
  caption?: string | undefined;
  /** A state beside the title (已到上限). */
  mark?: React.ReactNode;
  /** What is asked, in a sentence. The line under the title is the kind alone, as drawn; this sentence opens with 详情. */
  note?: React.ReactNode;
  /** Who or when, at the right end. On a phone the row stays short (tile, title, kind): there it is in its 详情. */
  meta?: React.ReactNode;
  /** What is told or answered under the row: detail, the answer form, the source layer. Folded behind 详情 unless `open`. */
  children?: React.ReactNode;
  /** The detail starts open: what must be read or answered right here. */
  open?: boolean;
}

/**
 * One thing that waits: its kind as an icon tile, what it is, who or when, and the arrow to where it is handled. The title is the link and its
 * box covers the whole row (as the 里程碑 table does), so the 详情 button beside it stays a control of its own.
 */
function Row({ kind, first, to, icon, tone, title, caption, mark, note, meta, children, open: startOpen = false }: RowProps) {
  const look = waitingKindLook[kind];
  const [open, setOpen] = React.useState(startOpen);
  // A phone cuts the title to one line; its 详情 then says the whole title, and only when it was cut.
  const titleRef = React.useRef<HTMLElement | null>(null);
  const [cut, setCut] = React.useState(false);
  React.useLayoutEffect(() => {
    if (!open) return;
    // Measured when 详情 opens, and again when the width changes while it is open (a phone turned on its side).
    const measure = () => { const node = titleRef.current; if (node) setCut(node.scrollWidth > node.clientWidth + 1); };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, title]);
  const detailId = React.useId();
  // 详情 holds the sentence of what is asked (at every width), who or when (on a phone, where the row has no room for it) and the row's own detail.
  const detail = !!children || !!note;
  const toggle = detail || !!meta;
  return <li id={first ? waitingKindAnchor(kind) : undefined} data-waiting-row={kind} className="scroll-mt-4 border-t border-border first:border-t-0">
    {/* As the drawing's .row: 56px high at least, the tile, the title (15px) over the kind (12px), who or when at the end. */}
    <div className={cn("group relative -mx-3 flex min-h-14 items-center gap-3 rounded-row px-3 py-1.5 compact:gap-3.5",
      to && "transition-colors duration-150 hover:bg-selected has-[[data-waiting-link]:focus-visible]:shadow-[var(--focus-ring)] motion-reduce:transition-none")}>
      <IconTile icon={<Icon name={icon ?? look.icon} size={20} />} tone={tone ?? look.tone} size={36} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-x-2 gap-y-0.5 compact:flex-wrap">
          {/* A phone keeps the title on one line (the whole of it is the link's title and in 详情); a wide screen lets it wrap. */}
          {to ? <a ref={node => { titleRef.current = node; }} href={to} title={title} data-waiting-link="" data-waiting-title="" className="min-w-0 text-figure text-foreground outline-none [overflow-wrap:anywhere] after:absolute after:inset-0 after:z-[1] after:rounded-row after:content-[''] max-compact:truncate">{title}</a>
            : <span ref={node => { titleRef.current = node; }} data-waiting-title="" title={title} className="min-w-0 text-figure text-foreground [overflow-wrap:anywhere] max-compact:truncate">{title}</span>}
          {mark}
        </span>
        <span data-waiting-caption="" className={cn(muted, "[overflow-wrap:anywhere]")}>{caption ?? waitingKindLabel[kind]}</span>
      </span>
      {meta && <span className={cn(muted, "hidden shrink-0 items-center gap-1.5 whitespace-nowrap compact:flex")} data-waiting-meta="">{meta}</span>}
      {/* 详情 is not in the drawing: on a wide screen it shows while the row is hovered or has keyboard focus, and stays while open; a touch screen,
          which cannot hover, always shows it. A row whose detail is only who-or-when has none on a wide screen, where that sits in the row. */}
      {toggle && <IconButton compact label={`${open ? "收起" : "展开"}详情：${title}`} title={open ? "收起详情" : "展开详情"} aria-expanded={open} aria-controls={detailId} data-waiting-detail-toggle=""
        onClick={() => setOpen(value => !value)} className={cn("relative z-[2] shrink-0 text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none", !detail && "compact:hidden",
          !open && "compact:opacity-0 compact:group-hover:opacity-100 compact:group-has-[:focus-visible]:opacity-100 compact:pointer-coarse:opacity-100")}
        icon={<Icon name="chevrons-vertical" size={16} className={open ? "text-foreground" : undefined} />} />}
      {/* The arrow shows on hover and on keyboard focus of the row's link only, as the drawing's .go does; a phone has no hover and shows none. */}
      {to && <Icon name="arrow-right" size={18} data-waiting-go="" className="hidden shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-x-0 group-hover:opacity-100 group-has-[[data-waiting-link]:focus-visible]:translate-x-0 group-has-[[data-waiting-link]:focus-visible]:opacity-100 motion-reduce:transition-none compact:block" />}
    </div>
    {toggle && open && <div id={detailId} data-waiting-detail="" className={cn("flex flex-col gap-1.5 pb-2.5 pl-[3.125rem] text-small text-text-secondary", !detail && "compact:hidden")}>
      {(cut || meta) && <p className="m-0 flex flex-col gap-1 compact:hidden" data-waiting-phone-extra="">
        {cut && <span className="[overflow-wrap:anywhere]" data-waiting-whole-title="">{title}</span>}{meta && <span className="flex items-center gap-1.5">{meta}</span>}</p>}
      {note && <p className="m-0 [overflow-wrap:anywhere]" data-waiting-note="">{note}</p>}
      {children}</div>}
  </li>;
}

/** A name read from the project (a task, an agent) as plain text for a row's title; unread is said as unread. */
function useAgentText(projectId: string, sessionId: string | null): string {
  const read = useSessionName(projectId, sessionId ? `owned:${sessionId}` : null);
  return read.state === "named" ? read.name : nameOnly("智能体", read);
}

/**
 * One hold, in the very sentence of the bar above every page (shared/ui/HoldSentence: the same count of affected agents, the same name rule), so the two
 * never tell it differently. A hold that stops one agent opens that agent; one that stops several has no single place and lists them under the row.
 */
function HoldRow({ projectId, hold, first, openedAt }: { projectId: string; hold: HeldProvider; first: boolean; openedAt: string | undefined }) {
  const only = hold.sessionIds.length === 1 ? hold.sessionIds[0]! : null;
  const summary = React.useMemo(() => ({ holds: [hold], sessionIds: hold.sessionIds, queuedMessages: hold.queuedMessages }), [hold]);
  const sentence = useHoldSentence(projectId, summary) ?? holdCauseLabel(hold);
  return <Row kind="runtime" first={first} to={only ? sessionHref(projectId, only) : null} open title={sentence}
    note="充值或重新授权后，还要放行一次"
    meta={only ? <AgentWho projectId={projectId} sessionId={only} /> : openedAt ? <ClockWhen label="自" at={openedAt} /> : undefined}>
    <p className="m-0" data-hold-facts="">{holdFacts(hold)}</p>
    {/* With one agent the row's end is that agent; since when it has been held is said here (the detail is open from the start), nowhere else. */}
    {only && openedAt && <p className="m-0 flex items-center gap-1.5" data-hold-since=""><ClockWhen label="自" at={openedAt} /></p>}
    {hold.sessionIds.length > 1 && <ul aria-label="受影响的智能体" className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0" data-hold-agents="">{hold.sessionIds.map(id => <li key={id}>
      <a className="rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" href={sessionHref(projectId, id)}><SessionName projectId={projectId} sessionKey={`owned:${id}`} /></a></li>)}</ul>}
    <FullIdentifiers rows={holdIdentifiers(summary)} />
  </Row>;
}

function DecisionRow({ context, item, first }: { context: MutationContext; item: Exclude<DecisionItem, { kind: "decision_request" }>; first: boolean }) {
  const { projectId } = context;
  const look = decisionLook(item.kind);
  const problem = decisionLinkProblem(item);
  const to = decisionLink(projectId, item, context.principal.actorId);
  // Who asked, as the reader says it (需求会话, 项目负责人 …): the identity's own name stays out of the row, as on every other page.
  const asker = dutyName(item.proposedBy, context.principal.actorId) ?? "未登记名称的身份";
  return <Row kind="decision" first={first}
    icon={look.icon} tone={look.tone} to={to} open={!!problem}
    title={item.title} note={decisionKindText[item.kind]}
    meta={<><PersonAvatar name={asker} self={item.proposedBy === context.principal.actorId} size={18} /><span data-decision-asker=""><When label={`${asker}提出`} at={item.at} /></span></>}>
    {problem && <p className="m-0" role="status" data-decision-link-problem="">{problem}</p>}
    {item.detail.trim() && <p className="m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{item.detail}</p>}
    <FullIdentifiers rows={[{ label: item.kind === "task_question" ? "问题事件" : "编号", value: item.id }]} />
  </Row>;
}

/** An agent's Turn waiting on the reader's answer: the row opens that agent, whose page holds the answer card (only it answers the live question). */
function QuestionRow({ projectId, item, first }: { projectId: string; item: SessionQuestion; first: boolean }) {
  const look = decisionLook("task_question");
  const text = sessionQuestionText(item);
  return <Row kind="decision" first={first} icon={look.icon} tone={look.tone} to={sessionHref(projectId, item.sessionId)}
    title={text.title} caption="智能体在问你" note={text.choices}
    meta={<><AgentWho projectId={projectId} sessionId={item.sessionId} /><span data-question-when=""><When label="问于" at={item.at} /></span></>}>
    <FullIdentifiers rows={[{ label: "提问", value: item.id }, { label: "会话", value: item.sessionId }, ...(item.turnId ? [{ label: "回合", value: item.turnId }] : [])]} />
  </Row>;
}

function AcceptanceRow({ projectId, actorId, item, first }: { projectId: string; actorId: string; item: AcceptanceHumanItem; first: boolean }) {
  const task = nameOnly("任务", useTaskName(projectId, item.taskId));
  return <Row kind="acceptance" first={first} to={inboxTaskLink(projectId, item.taskId, actorId, "delivery")} title={task}
    note={`${item.stage === "formal" ? "正式复验" : "候选验收"} · ${item.scopeDescription}`} meta={<ClockWhen label="安排于" at={item.createdAt} />}>
    <p className="m-0">第 {item.version} 次安排 · {item.readAt ? `读于 ${date(item.readAt)}` : "尚未读取"} · {item.observationId ? "已有使用观察" : "尚未留使用观察"}
      {item.entrypoint ? ` · 入口：${item.entrypoint}` : ""}</p>
    <p className="m-0">读过没有、用得怎样，由验收人本人记录：在命令行里记，或在任务的“交付与使用”里记录使用。这里只列出安排与当前进度。</p>
    <FullIdentifiers rows={[{ label: "验收安排", value: item.relayId }, { label: "固定交付", value: item.deliveryId },
      { label: "任务修订", value: item.taskRevisionId }, { label: "验收范围", value: item.scopeKey }]} />
  </Row>;
}

function DeliveryRow({ projectId, actorId, item, first }: { projectId: string; actorId: string; item: DeliveryForMe; first: boolean }) {
  return <Row kind="delivery" first={first} to={inboxTaskLink(projectId, item.taskId, actorId, item.reader === "opinion" ? undefined : "delivery")} title={item.title}
    caption={item.reader === "opinion" ? "轮到你给意见" : item.reader === "acceptance" ? "轮到你验收" : undefined}
    note={item.reader === "opinion" ? undefined : `${requirementText(item.useRequired)} · ${lastUseText(item.last)}`}
    meta={item.deliveredAt ? <ClockWhen label="交付于" at={item.deliveredAt} /> : "交付时间未读回"}>
    <p className="m-0">{item.reader === "opinion" ? "在任务页查看具体问题和固定成果，准备好后给意见。"
      : "任务声明你是这次交付的使用者，你还没有记录“已使用”。打开任务的“交付与使用”读成果，并记录用过的版本和结果。你记过“使用失败”的交付由执行者返工，不在这里列出。"}</p>
    {(item.last?.at || item.othersObserved) && <p className="m-0">{[...item.last?.at ? [`你上次记录于 ${date(item.last.at)}`] : [],
      ...item.othersObserved ? ["这次交付最近一条观察来自别人，你的观察按任务记录核对"] : []].join(" · ")}</p>}
    <FullIdentifiers rows={[{ label: "当前交付", value: item.deliveryId }, { label: "任务修订", value: item.taskRevisionId }]} />
  </Row>;
}

function ImpactRow({ projectId, actorId, item, first }: { projectId: string; actorId: string; item: Impact; first: boolean }) {
  const task = nameOnly("任务", useTaskName(projectId, item.taskId));
  return <Row kind="impact" first={first} to={inboxTaskLink(projectId, item.taskId, actorId, "basis")} title={task}
    note="依据有新版，待你决定采用新版还是保留原依据" meta={<ClockWhen label="发现于" at={item.createdAt} />}>
    <FullIdentifiers rows={[{ label: "依据文档", value: item.documentId }, { label: "固定修订", value: item.fromRevisionId }, { label: "新采纳修订", value: item.toRevisionId }]} />
  </Row>;
}

function UsageRow({ projectId, item, first }: { projectId: string; item: UsageAlert; first: boolean }) {
  const agent = useAgentText(projectId, item.sessionId ?? null);
  const limit = item.severity === "limit";
  return <Row kind="usage" first={first} tone={limit ? "blocked" : "amber"} to={item.sessionId ? sessionHref(projectId, item.sessionId) : null}
    title={item.kind === "budget" ? "今日用量" : item.sessionId ? `智能体上下文：${agent}` : "智能体上下文"}
    mark={<Chip tone={limit ? "blocked" : "waiting"} data-alert-severity={item.severity}>{limit ? "已到上限" : "接近上限"}</Chip>}
    note={item.text}
    meta={item.sessionId ? <AgentWho projectId={projectId} sessionId={item.sessionId} /> : undefined}>
    <p className="m-0">这些告警发给你，不发给 Leader；处理方式在“智能体”页的用量与对话里。</p>
  </Row>;
}

function OperationRow({ projectId, receipt, first }: { projectId: string; receipt: ReceiptFacts; first: boolean }) {
  const origin = receiptOrigin(receipt);
  const read = useOriginRead(projectId, origin);
  const identifiers: IdentifierRow[] = [{ label: "原操作", value: receipt.operationId }, { label: "原操作类型", value: receipt.commandType }];
  return <Row kind="operation" first={first} to={href(projectId, "operations")} title={originText(origin, read)}
    note="结果确认前，这类提交已暂缓" meta="按原操作查回">
    <FullIdentifiers summary="完整标识" rows={identifiers} />
  </Row>;
}

export interface WaitingListProps {
  context: MutationContext;
  enabled: boolean;
  /** The unconfirmed operations of this identity in this project (app/App.tsx keeps them); they count on 今天 with the rest. */
  receipts: readonly ReceiptFacts[];
}

/**
 * The list and its count. The count is the rows on the page when every kind was read whole; otherwise it says 至少 N or 待核对, as the dot on 今天 does.
 * More than eight rows: the rest opens in place. An address that names a kind (`#waiting-runtime`) opens the whole list and brings that kind into view.
 */
export function WaitingList({ context, enabled, receipts }: WaitingListProps) {
  const { projectId } = context;
  const actorId = context.principal.actorId;
  const todayKey = useTodayKey();
  const reads = useInboxReads(projectId, context.principal, enabled);
  const { acceptance, impacts, deliveries, decisions, alerts, holds } = reads;
  const sessionAttention = decisions.data?.sessionAttention ?? [];
  const held = holdSummary(holds.data);
  const otherDecisions = decisions.data?.items.filter(item => item.kind !== "decision_request");
  const questions = decisions.data?.sessionQuestions ?? [];
  const requestsAbove = decisions.data?.items.some(item => item.kind === "decision_request");
  const pending = impacts.data?.filter(item => item.state === "pending");
  const total = waitingTotal([
    { kind: "runtime", count: holds.data ? (held?.holds.length ?? 0) + sessionAttention.length : undefined,
      failed: holds.isError, incomplete: !decisions.data || decisions.isError },
    { kind: "decision", count: otherDecisions && otherDecisions.length + questions.length, failed: decisions.isError },
    { kind: "acceptance", count: acceptance.data?.items.length, failed: acceptance.isError },
    { kind: "delivery", count: deliveries.data?.items.length, failed: deliveries.isError, incomplete: deliveries.data ? !deliveries.data.complete : false },
    { kind: "impact", count: pending?.length, failed: impacts.isError },
    { kind: "usage", count: alerts.data?.length, failed: alerts.isError },
    { kind: "operation", count: receipts.length, failed: false },
  ]);
  const opened = new Map((holds.data?.items ?? []).map(item => [item.id, item.openedAt]));
  const rows: React.ReactNode[] = [];
  const seen = new Set<WaitingKind>();
  const first = (kind: WaitingKind) => { const is = !seen.has(kind); seen.add(kind); return is; };
  for (const hold of held?.holds ?? []) rows.push(<HoldRow key={`hold:${hold.id}`} projectId={projectId} hold={hold} first={first("runtime")} openedAt={opened.get(hold.id)} />);
  for (const item of sessionAttention) rows.push(<Row key={item.id} kind="runtime" first={first("runtime")}
    to={sessionHref(projectId, item.sessionId)} title={item.reason} caption="会话卡住" tone="blocked" note={item.nextStep}
    meta={<ClockWhen label="开始于" at={item.startedAt} />}>
    <AgentWho projectId={projectId} sessionId={item.sessionId} />
    <FullIdentifiers rows={[
      { label: "会话", value: item.sessionId },
      { label: "原因消息", value: item.causeMessageId ?? "未关联普通消息" },
      ...(item.causeQueueEntryId ? [{ label: "队伍项", value: item.causeQueueEntryId }] : []),
    ]} />
  </Row>);
  for (const item of questions) rows.push(<QuestionRow key={`question:${item.id}`} projectId={projectId} item={item} first={first("decision")} />);
  for (const item of otherDecisions ?? []) rows.push(<DecisionRow key={`decision:${item.kind}:${item.id}`} context={context} item={item} first={first("decision")} />);
  for (const item of acceptance.data?.items ?? []) rows.push(<AcceptanceRow key={`acceptance:${item.relayId}`} projectId={projectId} actorId={actorId} item={item} first={first("acceptance")} />);
  for (const item of deliveries.data?.items ?? []) rows.push(<DeliveryRow key={`delivery:${item.deliveryId}`} projectId={projectId} actorId={actorId} item={item} first={first("delivery")} />);
  for (const item of pending ?? []) rows.push(<ImpactRow key={`impact:${item.id}`} projectId={projectId} actorId={actorId} item={item} first={first("impact")} />);
  (alerts.data ?? []).forEach((item, index) => rows.push(<UsageRow key={`usage:${item.kind}:${item.sessionId ?? "day"}:${index}`} projectId={projectId} item={item} first={first("usage")} />));
  for (const receipt of receipts) rows.push(<OperationRow key={`operation:${receipt.operationId}`} projectId={projectId} receipt={receipt} first={first("operation")} />);

  const [open, setOpen] = React.useState(false);
  // An address that names the list or one of its kinds (`#waiting`, `#waiting-runtime`): once the rows are in, open the whole list and bring the place
  // into view, once for each such address (the bar above every page links here while the reader may already be on 今天).
  const hash = React.useSyncExternalStore(onAddressChange, () => appHistory().location.hash, () => "");
  const handled = React.useRef("");
  const ready = !total.reading;
  // The page stays mounted after it is left: coming back on the same address is a new visit and goes to the place again.
  React.useEffect(() => { if (!enabled) handled.current = ""; }, [enabled]);
  React.useEffect(() => {
    let id = hash.slice(1); try { id = decodeURIComponent(id); } catch { /* kept as written */ }
    if (handled.current === hash || !ready || !enabled || !(id === waitingAnchor || id.startsWith(`${waitingAnchor}-`))) return;
    handled.current = hash;
    setOpen(true);
    // The named row may be past the fold of the list and is drawn only after the list has opened: wait for it a few frames, then settle for the list.
    let frame = 0, tries = 0;
    const go = () => {
      const node = document.getElementById(id);
      if (node || ++tries > 20) {
        (node ?? document.getElementById(waitingAnchor))?.scrollIntoView?.({ block: "start" });
        return;
      }
      frame = requestAnimationFrame(go);
    };
    frame = requestAnimationFrame(go);
    return () => cancelAnimationFrame(frame);
  }, [hash, ready, enabled]);
  const more = rows.length > waitingRowLimit ? rows.length - waitingRowLimit : 0;
  const retry = <Button variant="ghost" size="compact" onClick={() => { for (const read of [holds, decisions, acceptance, impacts, deliveries, alerts]) void read.refetch(); }} className="-ml-2">重试</Button>;
  const partial = deliveries.data && !deliveries.data.complete;
  return <DayContext.Provider value={todayKey}><section id={waitingAnchor} aria-labelledby="today-waiting" data-today-block="waiting" data-waiting-settled={total.settled ? "true" : "false"} className="flex min-w-0 scroll-mt-4 flex-col gap-1">
    {/* The title line as drawn: the title, the count, 完整清单只在这里 (a phone draws the title and the count only, 14px). */}
    <div className="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 compact:gap-x-2.5">
      <h2 id="today-waiting" className="text-small font-semibold text-foreground compact:text-figure">等你处理的</h2>
      {(rows.length > 0 || !total.reading) && <span data-waiting-count={total.settled ? total.listed : ""} title={total.settled ? `${total.listed} 件等你处理${total.empty.length > 0 ? `；当前没有事项的类别：${total.empty.map(kind => kind === waitingKindLabel.decision && requestsAbove ? "提案和讨论问题" : kind).join("、")}` : ""}` : "有类别没有读全，数目不是全部"}
        className={cn("inline-flex h-[1.375rem] min-w-[1.375rem] items-center justify-center rounded-(--radius-pill) px-1.5 font-numeric text-figure font-semibold tabular-nums",
          total.settled && total.listed > 0 ? "bg-count-bg text-count-fg" : "bg-field text-muted-foreground")}>{waitingCountText(total)}</span>}
    </div>
    {/* The row the list puts first is the one that needs the reader first, so its title is the heavier one (the drawing's first row). A phone shows three rows until the rest is opened. */}
    {rows.length > 0 && <ul aria-label="等你处理的" data-waiting-list="" className={cn("m-0 flex list-none flex-col p-0", rows.length > 1 && "[&>li:first-child_[data-waiting-title]]:font-semibold",
      !open && "max-compact:[&>li:nth-child(n+4)]:hidden")}>{open ? rows : rows.slice(0, waitingRowLimit)}</ul>}
    {more > 0 && <p className="m-0 max-compact:hidden"><Button variant="ghost" size="compact" aria-expanded={open} onClick={() => setOpen(value => !value)} className="-ml-2" data-waiting-more="">{open ? "收起" : `还有 ${more} 项`}</Button></p>}
    {rows.length > phoneRowLimit && <p className="m-0 compact:hidden"><Button variant="ghost" size="compact" aria-expanded={open} onClick={() => setOpen(value => !value)} className="-ml-2 h-10 font-normal text-primary" data-waiting-more-phone="">{open ? "收起" : `还有 ${rows.length - phoneRowLimit} 件`}</Button></p>}
    {rows.length === 0 && total.reading && <p className="m-0 text-small text-text-secondary" role="status">正在读取…</p>}
    {rows.length === 0 && total.settled && <div className="flex min-w-0 items-center gap-3.5 rounded-xl border border-dashed border-line-strong px-4 py-3.5 compact:px-[18px]" data-waiting-empty="">
      <Icon name="tray" size={44} filled={false} className="shrink-0 text-idle" />
      <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">{requestsAbove ? "这里没有其他待处理事项。" : "现在没有等你处理的事。有了会列在这里，并计在“今天”的数上。"}</p>
    </div>}
    {partial && <p className="m-0 text-small text-text-secondary" role="status">等我使用的交付只读了前 {deliveries.data!.tasksRead} 项未关闭的任务，后面的还没有读到，不能说没有。</p>}
    {total.failed.length > 0 && <p className="m-0 text-small text-text-secondary" role="status" data-waiting-failed="">有 {total.failed.length} 类没读到（{total.failed.join("、")}）：读取失败不代表没有事{rows.length ? "，上面只是读到的部分" : ""}。
      {total.stale.length > 0 && `其中${total.stale.join("、")}的行是上次读回的，当前待核对。`}{retry}</p>}
    <p className="m-0 text-label" data-waiting-todo-line="">
      <a href={todoTasksHref(projectId)} className="rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" data-waiting-todo="">看待办任务</a></p>
  </section></DayContext.Provider>;
}

/** 卡住的任务: blocked or waiting-for-rework Tasks with no progress for three days or more. They are the organisation's to move, so they are not in the count above. */
export function StalledList({ projectId, stalled, failed }: { projectId: string; stalled: readonly StalledTask[]; failed: boolean }) {
  if (!stalled.length && !failed) return null;
  return <section aria-labelledby="today-stalled" data-today-block="stalled" className="flex min-w-0 flex-col gap-1">
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <h2 id="today-stalled" title="受阻或待返工，三天以上没有进展；不计入上面的数" className="text-figure font-semibold text-foreground">卡住的任务{stalled.length ? ` · ${stalled.length}` : ""}</h2>
    </div>
    {stalled.length > 0 && <ul aria-label="卡住的任务" className="m-0 flex list-none flex-col p-0">{stalled.map(task => <li key={task.taskId} data-stalled-row={task.taskId} className="border-t border-border first:border-t-0">
      <a href={href(projectId, "task", task.taskId)} className="group -mx-3 flex min-h-14 items-center gap-3.5 rounded-row px-3 py-2 outline-none transition-colors duration-150 hover:bg-selected focus-visible:shadow-[var(--focus-ring)] motion-reduce:transition-none">
        <IconTile icon={<Icon name="clock" size={20} />} tone="blocked" size={36} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-figure text-foreground [overflow-wrap:anywhere]">{task.title}</span>
          <span className={cn(muted, "[overflow-wrap:anywhere]")}>{task.reason}</span>
        </span>
        <Chip tone="blocked" className="font-numeric tabular-nums">卡了 {task.days} 天</Chip>
        <Icon name="arrow-right" size={18} className="hidden shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100 motion-reduce:transition-none compact:block" />
      </a></li>)}</ul>}
    {failed && <p className="m-0 text-small text-text-secondary" role="status">卡住的任务这次没有读到：读取失败不代表没有。</p>}
  </section>;
}
