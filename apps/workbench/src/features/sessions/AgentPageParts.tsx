// The parts of one agent's page as the owner-approved drawing has them (reports/agent-detail-1215, canvas board Agent / AgentPhone): the
// header (who, what this seat does, its state and for how long, the time zone and read time, the ··· menu that holds closing it), the
// 现在 card on top of the centre (what it does now, the four steps, how long, its last sign of life; amber with 卡在 / 等谁 when stuck), and
// the right rail's four cards (手上的活, 最近做完, 花了多少, 你能对它做什么). The page passes readings in; nothing here reads on its own, and a
// missing reading is said in owner words, never drawn as 0.
import { useContext, useEffect, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  AgentAvatar, Button, Chip, DayBars, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
  Icon, IconButton, Ring, StatusTag, Steps, cn, type LitTone, type StatusTone, type Tone,
} from "@evoloop/ui";
import { PageActive } from "../../shared/ui/pageActive";
import { ShortTime } from "../../shared/ui/ShortTime";
import { spanText } from "../../shared/shanghaiTime";
import { taskSteps } from "../../shared/taskSteps";
import { amountText, usdText } from "../../shared/spendPresentation";
import { modelPriceSource } from "../../shared/modelPrices";
import type { AgentLook } from "./agentLook";
import type { StripMark } from "./agentPagePresentation";
import { panelCard, panelCardHeading } from "./panelCard";

/** One quiet coloured strip of a round's steps: blue done, red failed, the running one lit. */
export function StepStrip({ marks, className }: { marks: readonly StripMark[]; className?: string }) {
  if (!marks.length) return null;
  return <span aria-hidden="true" data-step-strip="" className={cn("inline-flex shrink-0 items-end gap-[3px]", className)}>
    {marks.map((mark, index) => <span key={index} className={cn("h-3.5 w-2 rounded-sm",
      mark === "failed" ? "bg-destructive" : mark === "running" ? "animate-pulse bg-primary motion-reduce:animate-none" : mark === "done" ? "bg-primary/45" : "bg-line-strong")} />)}
  </span>;
}

// ------------------------------------------------------------------------------------------------------------------- header
export interface HeaderMenuAction { key: string; label: string; detail?: string | undefined; danger?: boolean | undefined; disabled?: boolean | undefined; onSelect(): void }

/** The header's state chip; `statusTone` is the one judgement of the agent's state that the directory row also shows (agentStatus). */
export interface HeadChip { tone: Tone; live: boolean; label: string; title: string; statusTone: string; /** At 760px and up the header carries the chip; below, the state line does. */ inHeader: boolean }
/** The status sentence, read with the chip and not shown (the chip's hover hint shows it). */
function StatusSentence({ chip }: { chip: HeadChip }) {
  return <><span className="sr-only">，</span><span className="session-status-badge sr-only" data-tone={chip.statusTone}>{chip.title}</span></>;
}

export function AgentHeader({ name, look, line, chip, menu, onMenu, back, switcher }: {
  name: string; look: AgentLook;
  /** 对话 / 并排 / 阅读, beside the state and before ···. */
  switcher?: ReactNode;
  /** This seat's own job, then which duty it belongs to: “独立验收别人的交付，只验不改 · 业务职责「功能开发」5 人之一”. */
  line: string;
  chip: HeadChip;
  menu: HeaderMenuAction[];
  /** The ··· menu is about to open, or to close. */
  onMenu?: ((open: boolean) => void) | undefined;
  back?: ReactNode;
}) {
  // A visited page stays mounted, hidden, and the menu is drawn outside it: left open, it would hang over the page gone Back to.
  const shown = useContext(PageActive);
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => { setOpen(next); onMenu?.(next); };
  useEffect(() => { if (!shown && open) change(false); }, [shown]);
  return <header className="agent-header session-detail-header -mx-3 flex min-w-0 shrink-0 items-center gap-x-3.5 gap-y-1.5 border-b border-border px-3 py-3 compact:-mx-8 compact:px-8 compact:py-4" data-agent-header="">
    {back}
    <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="panel" size={44} />
    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
      <h1 className="min-w-0 truncate text-heading font-semibold leading-(--leading-tight)" title={name}>{name}</h1>
      {/* Beside the reading column, a conversation narrower than 640 keeps only the name and the state (ReaderStates 4). */}
      <p className="min-w-0 text-small text-text-secondary [overflow-wrap:anywhere] max-compact:line-clamp-2 @max-[640px]/chat:hidden" data-agent-line="">{line}</p>
    </div>
    {/* The state chip keeps one width class while it changes words, so the header does not jump. */}
    <span className="hidden shrink-0 compact:inline-flex" title={chip.title} data-header-status="">
      <Chip tone={chip.tone} live={chip.live} className="transition-colors duration-200 motion-reduce:transition-none">{chip.label}</Chip>
      {chip.inHeader && <StatusSentence chip={chip} />}
    </span>
    {switcher}
    <DropdownMenu open={open && shown} onOpenChange={change}>
      <DropdownMenuTrigger asChild>
        <IconButton label="更多：重新读取、诊断、关闭这个智能体" icon={<MoreHorizontal aria-hidden="true" strokeWidth={1.8} />} variant="secondary" data-agent-menu="" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(320px,calc(100vw-24px))]">
        {menu.map((item, index) => <div key={item.key}>
          {item.danger && index > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem danger={item.danger} disabled={item.disabled} onSelect={item.onSelect} className="flex flex-col items-start gap-0.5">
            <span>{item.label}</span>
            {item.detail && <span className="text-caption font-normal text-muted-foreground [overflow-wrap:anywhere]">{item.detail}</span>}
          </DropdownMenuItem>
        </div>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </header>;
}

/** On a phone the chip moves under the header, on its own line (the 390 drawing). */
export function AgentStateLine({ chip }: { chip: HeadChip }) {
  return <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 compact:hidden" data-agent-state-line="">
    <span title={chip.title} className="inline-flex"><Chip tone={chip.tone} live={chip.live}>{chip.label}</Chip>{!chip.inHeader && <StatusSentence chip={chip} />}</span>
  </div>;
}

// ------------------------------------------------------------------------------------------------------------------- 现在 card
export type NowCardView =
  | { kind: "task"; label: string; taskTitle: string; taskHref: string; step: number | null; stepNote: string | null; tone: LitTone;
      facts: Array<{ label: string; value: string; note?: string }>; flag: string | null;
      round: { total: number; failed: number; marks: StripMark[]; running: boolean } | null; after: string }
  | { kind: "stuck"; label: string; taskTitle: string; taskHref: string; step: number | null; stuckAt: string; waitingFor: string; since: string;
      actions: Array<{ label: string; href?: string; onClick?(): void; primary?: boolean }> }
  | { kind: "message"; label: string; summary: string; facts: Array<{ label: string; value: string; note?: string }>;
      round: { total: number; failed: number; marks: StripMark[]; running: boolean } | null }
  | { kind: "idle"; summary: string; last: { title: string; href: string; at: string | null } | null; note: string | null; facts: Array<{ label: string; value: string; note?: string }> }
  | { kind: "unknown"; summary: string };

const factRow = (facts: Array<{ label: string; value: string; note?: string }>) => <p className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-small text-text-secondary">
  {facts.map(fact => <span key={fact.label}>{fact.label} <b className="font-semibold text-foreground">{fact.value}</b>{fact.note && <span className="text-muted-foreground">（{fact.note}）</span>}</span>)}
</p>;

function RoundColumn({ round, after }: { round: { total: number; failed: number; marks: StripMark[]; running: boolean } | null; after: string | null }) {
  return <div className="flex min-w-0 flex-col gap-2 border-border text-small text-text-secondary min-[1280px]:border-l min-[1280px]:pl-4" data-now-round="">
    <p className="flex justify-between gap-3"><span>这一轮</span><b className="font-semibold text-foreground">{round ? `${round.running ? "正在做第 " : "做了 "}${round.total} 步${round.failed ? ` · ${round.failed} 步失败` : ""}` : "还没有步骤"}</b></p>
    {round && round.marks.length > 0 && <StepStrip marks={round.marks} className="h-7 items-end [&>span]:h-full [&>span]:max-w-2.5 [&>span]:flex-1" />}
    {after && <p className="flex justify-between gap-3"><span>做完以后</span><b className="text-right font-semibold text-foreground">{after}</b></p>}
  </div>;
}

/**
 * The card keeps its frame and height while its state changes (in work → stuck → idle); only the colours move, over 200ms, so nothing under
 * it jumps. Stuck is amber and says where it stopped and whom it waits on, with the ways forward.
 */
function NowCardFull({ view }: { view: NowCardView }) {
  const stuck = view.kind === "stuck";
  return <section aria-label="现在在做" data-now-card={view.kind} aria-live="polite"
    className={cn("agent-now relative grid min-w-0 gap-4 rounded-lg border p-4 transition-colors duration-200 motion-reduce:transition-none min-[1280px]:grid-cols-[minmax(0,1fr)_280px]",
      stuck ? "min-h-[132px] border-warning bg-warning-soft" : view.kind === "idle" || view.kind === "unknown" ? "border-border bg-raised" : "min-h-[132px] border-running bg-raised")}>
    {view.kind === "task" && <>
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-caption text-muted-foreground">{view.label}</p>
        <a href={view.taskHref} className="min-w-0 text-body font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere] hover:underline">{view.taskTitle}</a>
        {/* A step that was not read draws no empty strip: the note under the title says so in words. */}
        {view.step !== null && <Steps compact steps={taskSteps} current={view.step} tone={view.tone} className="my-0.5 max-w-[420px]" />}
        {view.stepNote && <p className="text-small text-text-secondary">{view.stepNote}</p>}
        {factRow(view.facts)}
        {view.flag && <span className="w-fit"><StatusTag tone="blocked" label={view.flag} /></span>}
      </div>
      <RoundColumn round={view.round} after={view.after} />
    </>}
    {view.kind === "message" && <>
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-caption text-muted-foreground">{view.label}</p>
        <p className="text-body font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere]">{view.summary}</p>
        {factRow(view.facts)}
      </div>
      <RoundColumn round={view.round} after={null} />
    </>}
    {view.kind === "stuck" && <div className="flex min-w-0 flex-col gap-2.5 min-[1280px]:col-span-2">
      <p className="text-caption text-warning">{view.label}</p>
      <a href={view.taskHref} className="min-w-0 text-body font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere] hover:underline">{view.taskTitle}</a>
      <Steps compact steps={taskSteps} current={view.step ?? Number.NaN} tone="amber" className="my-0.5 max-w-[420px]" />
      <div className="flex min-w-0 flex-col gap-1 rounded-md bg-sunken px-3.5 py-2.5 text-small text-foreground" data-stuck-detail="">
        <p><span className="text-text-secondary">卡在：</span>{view.stuckAt}</p>
        <p><span className="text-text-secondary">等谁：</span><b className="font-semibold text-warning">{view.waitingFor}</b>，{view.since}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {view.actions.map(action => action.href
          ? <Button key={action.label} asChild variant={action.primary ? "primary" : "secondary"} size="compact"><a href={action.href}>{action.label}</a></Button>
          : <Button key={action.label} variant={action.primary ? "primary" : "secondary"} size="compact" onClick={action.onClick}>{action.label}</Button>)}
      </div>
    </div>}
    {view.kind === "idle" && <div className="flex min-w-0 flex-col gap-1.5 min-[1280px]:col-span-2">
      <p className="text-caption text-muted-foreground">现在</p>
      <p className="flex items-center gap-2 text-body font-semibold text-foreground"><Icon name="circle" size={16} filled={false} className="text-muted-foreground" />{view.summary}</p>
      {view.last && <p className="text-small text-text-secondary">上一件：<a className="text-foreground hover:underline" href={view.last.href}>{view.last.title}</a>{view.last.at && <>（<ShortTime at={view.last.at} /> 做完）</>}</p>}
      {view.note && <p className="text-small text-text-secondary">{view.note}</p>}
      {/* The same facts row as a working card, so an idle card is not an empty band of the height every state keeps. */}
      {factRow(view.facts)}
    </div>}
    {view.kind === "unknown" && <div className="flex min-w-0 flex-col gap-1.5 min-[1280px]:col-span-2">
      <p className="text-caption text-muted-foreground">现在</p>
      <p className="text-body text-text-secondary">{view.summary}</p>
    </div>}
  </section>;
}

/** The one line the card folds to while the conversation is read down: what it is on and how the round stands. */
function nowLine(view: NowCardView): { text: string; tone: "run" | "warn" | "idle"; round: string | null } {
  const roundText = (round: { total: number; failed: number; running: boolean } | null) => round ? `${round.running ? "正在做第 " : "做了 "}${round.total} 步${round.failed ? ` · ${round.failed} 步失败` : ""}` : null;
  switch (view.kind) {
    case "task": return { text: view.taskTitle, tone: "run", round: roundText(view.round) };
    case "message": return { text: view.summary, tone: "run", round: roundText(view.round) };
    case "stuck": return { text: `卡住了 · ${view.taskTitle}`, tone: "warn", round: null };
    default: return { text: view.summary, tone: "idle", round: null };
  }
}

/**
 * 现在在做, which folds to one line once the reader has moved about 40px away from the live end and opens again at the live end, the top, or on a click: the height
 * eases over 200ms (none with reduced motion), and the folded card is out of the tab order.
 */
export function NowCard({ view, collapsed = false, onExpand }: { view: NowCardView; collapsed?: boolean; onExpand?: (() => void) | undefined }) {
  const line = nowLine(view);
  // Both views share a cell so the compact line does not add height while the full card is folding.
  return <div data-now-fold={collapsed ? "collapsed" : "open"} className="relative grid grid-cols-1 items-start">
    <div className={cn("col-start-1 row-start-1 grid transition-[grid-template-rows,opacity] duration-200 motion-reduce:transition-none", collapsed ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")}
      aria-hidden={collapsed || undefined} {...(collapsed ? { inert: true } : {})}>
      <div className="min-h-0 overflow-hidden"><NowCardFull view={view} /></div>
    </div>
    {collapsed && <Button variant="ghost" onClick={onExpand} aria-label="展开「现在在做」" data-now-line=""
      className={cn("col-start-1 row-start-1 h-9 w-full min-w-0 justify-start gap-2 rounded-lg border px-3 text-small font-normal animate-in fade-in-0 duration-200 motion-reduce:animate-none",
        line.tone === "warn" ? "border-warning bg-warning-soft" : line.tone === "run" ? "border-running bg-raised" : "border-border bg-raised")}>
      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", line.tone === "warn" ? "bg-warning" : line.tone === "run" ? "bg-running" : "bg-muted-foreground")} />
      <span className="min-w-0 truncate font-medium text-foreground">{line.text}</span>
      {line.round && <span className="shrink-0 text-text-secondary">· {line.round}</span>}
      <Icon name="chevrons-vertical" size={14} className="ml-auto shrink-0 text-muted-foreground" />
    </Button>}
  </div>;
}

// ------------------------------------------------------------------------------------------------------------------- rail cards
const heading = (icon: ReactNode, title: string, side?: ReactNode) => <h2 className={cn(panelCardHeading, "w-full text-foreground")}>
  <span aria-hidden="true" className="flex size-5 items-center justify-center rounded-md bg-field text-text-secondary">{icon}</span>{title}
  {side && <span className="ml-auto text-caption font-normal text-muted-foreground">{side}</span>}
</h2>;

export interface HandRow { key: string; order: number | null; title: string; href: string; caption: string; now?: boolean; flag?: { tone: StatusTone; label: string } | null }

/** 手上的活: what it is on, then the next in its line, then what was handed to it that nothing has put in a line yet. */
export function HandsCard({ rows, unordered, empty, note, teamHref, onRetry, compactList = false }: {
  rows: HandRow[]; unordered: HandRow[]; empty: string | null; note: string | null; teamHref: string; onRetry?: (() => void) | undefined; compactList?: boolean;
}) {
  const [all, setAll] = useState(false);
  const limit = compactList ? 6 : 4;
  const shown = all ? rows : rows.slice(0, limit);
  const total = rows.length + unordered.length;
  return <section aria-label="手上的活" className={panelCard} data-hands-card="">
    {heading(<Icon name="lines" size={12} />, "手上的活", total ? `${total} 项` : undefined)}
    {shown.length > 0 && <ol className="m-0 flex list-none flex-col gap-2.5 p-0">{shown.map(row => <li key={row.key} className="flex min-w-0 items-start gap-2.5" data-hand-current={row.now ? "" : undefined} aria-current={row.now ? "step" : undefined}>
      <span aria-hidden="true" className={cn("mt-px flex size-5 shrink-0 items-center justify-center rounded-sm font-numeric text-caption font-semibold",
        row.now ? "bg-primary text-on-brand" : "bg-line-strong text-foreground")}>{row.order ?? ""}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <a href={row.href} className="min-w-0 text-small font-medium text-foreground [overflow-wrap:anywhere] hover:underline">{row.title}</a>
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-caption text-muted-foreground">{row.caption}{row.flag && <StatusTag tone={row.flag.tone} label={row.flag.label} />}</span>
      </span>
    </li>)}</ol>}
    {rows.length > limit && <Button variant="link" className="self-start text-caption" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? "收起" : `还有 ${rows.length - limit} 项`}</Button>}
    {unordered.length > 0 && <div className="flex min-w-0 items-start gap-2.5 text-warning" data-hands-unordered="">
      <span aria-hidden="true" className="mt-px flex size-5 shrink-0 items-center justify-center rounded-sm bg-warning-soft text-caption font-semibold">!</span>
      <span className="flex min-w-0 flex-col gap-0.5 text-small">已分派但没排进队：{unordered.length} 项
        <span className="text-caption text-muted-foreground">{unordered.slice(0, 2).map(row => row.title).join("、")}{unordered.length > 2 ? " 等" : ""} · <a className="text-primary hover:underline" href={teamHref}>去团队页</a></span></span>
    </div>}
    {!total && empty && <p className="text-small text-text-secondary">{empty}</p>}
    {note && <p className="text-small text-text-secondary [overflow-wrap:anywhere]">{note}{onRetry && <> <Button variant="link" className="text-small" onClick={onRetry}>重读</Button></>}</p>}
  </section>;
}

export interface DoneRow { key: string; tag: { label: string; tone: StatusTone }; title: string; at: string | null; href: string; linkLabel: string }

/** 最近做完: the last deliveries, newest first, each with what became of it and a way to the delivery. */
export function DoneCard({ rows, weekCount, onShowAll }: { rows: DoneRow[]; weekCount: number; onShowAll?: (() => void) | undefined }) {
  return <section aria-label="最近做完" className={panelCard} data-done-card="">
    {heading(<Icon name="check" size={12} />, "最近做完", !rows.length ? undefined : weekCount ? `近 7 天 ${weekCount} 项` : "7 天内没有，下面是更早的")}
    {rows.length ? <ul className="m-0 flex list-none flex-col gap-2.5 p-0">{rows.slice(0, 3).map(row => <li key={row.key} className="flex min-w-0 items-start gap-2.5">
      <span className="mt-px shrink-0"><StatusTag tone={row.tag.tone} label={row.tag.label} /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="min-w-0 text-small text-foreground [overflow-wrap:anywhere]">{row.title}</span>
        <span className="text-caption text-muted-foreground">{row.at ? <ShortTime at={row.at} /> : "时间没记"} · <a className="text-primary hover:underline" href={row.href}>{row.linkLabel} →</a></span>
      </span>
    </li>)}</ul> : <p className="text-small text-text-secondary">还没有交过东西。</p>}
    {rows.length > 3 && onShowAll && <Button variant="link" className="self-start text-caption" onClick={onShowAll}>看全部 {rows.length} 项</Button>}
  </section>;
}

export interface SpendView {
  status: "ready" | "loading" | "failed" | "none";
  message?: string;
  today?: number | null; team?: number | null; share?: number | null; rank?: number | null; reread?: number | null;
  week?: Array<number | null>;
  money?: { usd: number | null; note: string };
  context?: { percent: number | null; text: string; tone: LitTone | "waiting" | "blocked" };
}

/** 花了多少: today's use (read, re-read included, plus written), its share of the team, seven days, an estimate in dollars, and the context ring. */
export function SpendCard({ view, tone }: { view: SpendView; tone: LitTone }) {
  return <section aria-label="花了多少" className={panelCard} data-spend-card="">
    {heading(<Icon name="bars" size={12} />, "花了多少", "今天")}
    {view.status === "loading" && <p role="status" className="text-small text-muted-foreground">正在读用量…</p>}
    {view.status === "failed" && <p className="text-small text-text-secondary">用量没读到：{view.message}</p>}
    {view.status === "none" && <p className="text-small text-text-secondary">{view.message}</p>}
    {view.status === "ready" && <>
      <div className="flex min-w-0 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {view.today !== null && view.today !== undefined
            ? <p className="flex items-baseline gap-1"><span className="font-numeric text-title font-semibold leading-(--leading-tight) text-foreground">{amountText(view.today).replace(/ (亿|万)$/, "")}</span>
              <span className="text-caption text-text-secondary">{/(亿|万)$/.exec(amountText(view.today))?.[1] ?? ""} token</span></p>
            : <p className="text-small text-text-secondary">今天没有记录，不按 0 算</p>}
          {/* Figures only (owner, 12-15): no explanatory small lines. What each figure means is in its tooltip. */}
          {view.team ? <p className="font-numeric text-caption text-text-secondary" title="团队今天一共用的 token，和它占多少">
            团队 {amountText(view.team)}{view.share !== null && view.share !== undefined ? ` · 占 ${Math.max(1, Math.round(view.share))}%` : ""}</p> : null}
          {view.reread !== null && view.reread !== undefined && <p className="font-numeric text-caption text-text-secondary" title="重读前面已经读过的内容占多少">重读 {Math.round(view.reread)}%</p>}
        </div>
        {view.context && <div className="flex w-[92px] shrink-0 flex-col items-center gap-1 text-center" data-spend-context="">
          <Ring size={56} percent={view.context.percent} tone={view.context.tone === "waiting" ? "waiting" : view.context.tone === "blocked" ? "blocked" : view.context.tone}
            label={view.context.percent === null ? `对话长度没有读数：${view.context.text}` : `对话已用满 ${Math.round(view.context.percent)}%，${view.context.text}`} />
          <p className="text-caption leading-(--leading-tight) text-muted-foreground" title={view.context.text}>对话长度</p>
        </div>}
      </div>
      {view.money?.usd !== null && view.money?.usd !== undefined && <p className="text-small text-text-secondary" data-spend-money=""
        title={`按公开单价估算（${modelPriceSource.label}，读于 ${modelPriceSource.readOn}），不是账单`}>约 <b className="font-numeric font-semibold text-foreground">{usdText(view.money.usd)}</b></p>}
      {view.week && view.week.length > 0 && <div className="flex min-w-0 items-end gap-2.5">
        <DayBars className="max-w-[180px] flex-1" tone={tone} height={30} values={view.week} label="最近 7 天它每天用了多少（token），今天在最右" />
        <span className="text-caption text-muted-foreground">近 7 天</span>
      </div>}
    </>}
  </section>;
}

export interface ActionRow { key: string; label: string; state: "ok" | "off" | "danger"; text: string;
  /** What pressing the row does, when it can be done now (item 10: every way the card names is a way in, not a description). */
  act?: { label: string; run(): void } | undefined }

/** 你能对它做什么: each way, open or not, and what it does or why it is closed. */
export function ActionsCard({ rows }: { rows: ActionRow[] }) {
  return <section aria-label="你能对它做什么" className={panelCard} data-actions-card="">
    {heading(<Icon name="flag" size={12} />, "你能对它做什么")}
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-small">
      {rows.map(row => <div key={row.key} className="contents">
        <dt className={cn("font-semibold", row.state === "ok" ? "text-done" : row.state === "danger" ? "text-destructive" : "text-muted-foreground")}>{row.label}</dt>
        <dd className="m-0 text-text-secondary [overflow-wrap:anywhere]">{row.text}{row.act && <Button variant="link" className={cn("ml-1.5 h-auto align-baseline text-small", row.state === "danger" && "text-destructive")}
          onClick={row.act.run} data-action-row={row.key}>{row.act.label}</Button>}</dd>
      </div>)}
    </dl>
  </section>;
}

/** The two figures under the 现在 card on a phone: how many in hand, how much today. Each opens its tab. */
export function PhoneTiles({ hands, spend, onHands, onSpend }: {
  hands: { count: number; caption: string }; spend: { figure: string; caption: string }; onHands(): void; onSpend(): void;
}) {
  const tile = "flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-lg border border-border bg-raised px-3.5 py-2.5 text-left h-auto font-normal";
  return <div className="grid grid-cols-2 gap-2.5 desktop:hidden" data-phone-tiles="">
    <Button variant="ghost" className={tile} onClick={onHands}><span className="text-caption text-muted-foreground">手上</span>
      <span className="font-numeric text-heading font-semibold text-foreground">{hands.count} 项</span><span className="text-caption text-text-secondary">{hands.caption}</span></Button>
    <Button variant="ghost" className={tile} onClick={onSpend}><span className="text-caption text-muted-foreground">今天花了</span>
      <span className="font-numeric text-heading font-semibold text-foreground">{spend.figure}</span><span className="text-caption text-text-secondary">{spend.caption}</span></Button>
  </div>;
}

export { spanText };
