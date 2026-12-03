// 上下文与用量 in the agent's right column (docs/frontend/pages/sessions.md 右栏): “它还能用多久” — the context against its
// hand-off threshold as a ring — beside “它今天用了多少”: today's input as a big figure, a meter for this agent's share of the
// project's daily limit (there is no limit per agent, and the caption says so), and the agent's own last seven days as
// columns with today lit. Today's four figures follow, then this Session's running total folded. The project's own days and
// time zone are 项目用量 on 统筹安排 (ProjectUsageSection); a project close to or at its limit is one line linking there.
// A missing count is 未知 or 没有记录, never 0; a day without a record is a dashed column; a missing cost 未报告.
import type { UsageOverview } from "@evoloop/contracts";
import { DayBars, Icon, Meter, Notice, Ring, StatusTag, cn, type LitTone } from "@evoloop/ui";
import { runtimeClient } from "../../shared/runtimeClient";
import { useProjectQuery } from "../../shared/query";
import { mutedText } from "../../shared/ui/PageParts";
import { date, href } from "../../shared/ui/shared";
import { budgetReminder, contextGauge, contextPercent, projectLimitShare, projectToday, recordedToday, todayTiles, tokenFigure, tokenFullText, tokenText, usageDayText, weekColumns } from "./usagePresentation";
import { panelCardHeading } from "./panelCard";

const bar: Record<string, string> = { done: "bg-primary", waiting: "bg-warning", blocked: "bg-destructive" };
/** Where 项目用量 sits on 统筹安排; an agent's reminder links here. */
export const projectUsageAnchor = "project-usage";

function range(): { from: string; to: string } {
  // Include tomorrow in UTC so the project's local "today" is inside the window even east of UTC.
  const to = new Date(Date.now() + 86_400_000);
  const from = new Date(to.getTime() - 13 * 86_400_000);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** The project's usage over the last two weeks, shared by an agent's card and 统筹安排 (one query key, one cache). */
export function useUsageRead(projectId: string, token: string) {
  const { from, to } = range();
  return useProjectQuery(projectId, ["runtime", "usage", from, to], async () => {
    const value = await runtimeClient(token, projectId).usage(from, to);
    if (!value || !Array.isArray(value.sessions) || !Array.isArray(value.daily) || !value.budget) throw new Error("用量响应不完整");
    return value;
  }, { refetchInterval: 60_000 });
}

/** A bar for a share of a threshold (an agent's context, the project's daily limit), coloured by its state. */
export function UsageBar({ ratio, tone, label, valueText }: { ratio: number; tone: string; label: string; valueText?: string | null }) {
  return <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} {...(valueText ? { "aria-valuetext": valueText } : {})}
    className="h-1.5 w-full overflow-hidden rounded-sm bg-field">
    <div className={cn("h-full rounded-sm", bar[tone] ?? "bg-primary")} style={{ width: `${Math.max(2, Math.round(ratio * 100))}%` }} />
  </div>;
}

/** What the native host last reported for this thread (the observation, not the ledger), when there is one. */
export interface NativeUsage { inputTokens: number | null; outputTokens: number | null; current: boolean }

/** One agent's context and use, from the usage read. `tone` is the duty's colour, which the figures speak in while nothing is wrong. */
export function SessionUsageView({ usage, sessionId, projectId, nativeUsage = null, stale = false, tone }: {
  usage: UsageOverview; sessionId: string; projectId: string; nativeUsage?: NativeUsage | null; stale?: boolean; tone?: LitTone | undefined;
}) {
  const session = usage.sessions.find(item => item.sessionId === sessionId) ?? null;
  const gauge = contextGauge(session?.context);
  const percent = contextPercent(session?.context);
  const tiles = todayTiles(session);
  const reminder = budgetReminder(usage.budget);
  const recorded = recordedToday(session);
  const input = recorded ? session!.today.inputTokens : null;
  const share = projectLimitShare(input, usage.budget);
  const figure = input !== null && Number.isFinite(input) ? tokenFigure(input) : null;
  const exact = tokenFullText(input);
  const columns = weekColumns(session?.days ?? [], projectToday(usage.observedAt, usage.timeZone) ?? session?.today.day ?? null);
  const own: LitTone = tone ?? "blue";
  // The ring speaks in the duty's colour; close to or past the hand-off threshold it takes the state's colour instead.
  const ringTone = gauge.tone === "blocked" ? "blocked" : gauge.tone === "waiting" ? "waiting" : own;
  return <div className="flex min-w-0 flex-col gap-3">
    {/* Side by side while each has 128px, stacked below that (the drawing's auto-fit grid). */}
    <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(128px,100%),1fr))] gap-3">
      <div className="session-context flex min-w-0 flex-col items-center gap-1.5 rounded-lg border border-border bg-raised p-3.5">
        <h3 className={`${panelCardHeading} self-start`}><Icon name="lines" size={16} />上下文</h3>
        <Ring percent={percent} tone={ringTone} label={percent === null ? `上下文没有读数：${gauge.detail}` : `上下文已用 ${Math.round(percent)}%，${gauge.detail}`} />
        <p className="text-center font-numeric text-caption text-muted-foreground [overflow-wrap:anywhere]">{gauge.detail}</p>
        <StatusTag tone={gauge.tone} label={gauge.status} />
      </div>
      <div className="session-usage-figure flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-raised p-3.5">
        <h3 className={panelCardHeading}><Icon name="bars" size={16} />今天的用量</h3>
        {figure ? <p className="flex min-w-0 flex-wrap items-baseline gap-1" {...(exact ? { title: exact } : {})}>
          <span className="font-numeric text-title font-semibold leading-(--leading-tight) text-foreground">{figure.figure}</span>
          <span className="text-label text-text-secondary">{figure.unit}</span>
          {exact && <span className="sr-only">（完整值 {exact}）</span>}
        </p> : <p className="text-small text-text-secondary">{session ? "今日没有用量记录，不按 0 计" : "这个智能体还没有用量记录，不按 0 计"}</p>}
        {share.percent !== null && <Meter percent={share.percent} tone={own} label={`这个智能体今天的${share.caption}`} />}
        <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">{share.caption}</p>
        {columns.length > 0 && <DayBars className="mt-1" tone={own} values={columns.map(column => column.value)}
          label={`最近 7 天这个智能体的输入（万 token，${columns[0]!.day.slice(5)} 到 ${columns.at(-1)!.day.slice(5)}），今天在最右`} />}
      </div>
    </div>
    {gauge.handoff && <Notice tone="waiting" title="请交接新线程">
      上下文已到交接阈值：普通结果通知会留在队列里暂停，业务任务的运行不受影响。请用同一职责开新线程，并在交接里写明原智能体、原线程和固定任务。
      {" "}<a className="text-primary hover:underline" href={href(projectId, "runtime")}>去运行与接入</a>
    </Notice>}
    {/* Today's four figures, two by two: at four across a real day's figures (hundreds of millions of tokens) were cut to "2313…"
        with no unit. The figure wraps instead of being cut, and a rounded one carries its exact value as a tooltip and for screen readers. */}
    {tiles && <div className="session-usage-today min-w-0">
      <h3 className="sr-only">今日</h3>
      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1">{tiles.map(tile => <div key={tile.label} className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border py-1.5">
        <dt className="shrink-0 text-caption text-muted-foreground">{tile.label}</dt>
        <dd className="m-0 min-w-0 text-right font-numeric text-small font-medium text-foreground [overflow-wrap:anywhere]" {...(tile.full ? { title: tile.full } : {})}>
          {tile.value}{tile.full && <span className="sr-only">（完整值 {tile.full}）</span>}
        </dd>
      </div>)}</dl>
    </div>}
    {reminder && <p className={cn("text-caption [overflow-wrap:anywhere]", reminder.tone === "blocked" ? "text-destructive" : "text-warning")}>
      {reminder.text} · <a className="text-primary hover:underline" href={`${href(projectId, "arrangement")}#${projectUsageAnchor}`}>查看项目用量</a></p>}
    {(session?.recorded || nativeUsage) && <details className="min-w-0 text-caption text-text-secondary">
      <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">本会话累计</summary>
      <div className="mt-1 flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
        {session?.recorded && <p>记账：{usageDayText(session.total)}</p>}
        {nativeUsage && <p>原生回报（这条线程）：输入 {tokenText(nativeUsage.inputTokens)} · 输出 {tokenText(nativeUsage.outputTokens)}{nativeUsage.current ? "" : "（上次记录）"}</p>}
        <p className={mutedText}>读于 {date(usage.observedAt)}</p>
      </div>
    </details>}
    {stale && <p className={mutedText}>上次读回，当前待核对。</p>}
  </div>;
}

export function SessionUsagePanel({ projectId, token, sessionId, nativeUsage = null, tone }: {
  projectId: string; token: string; sessionId: string; nativeUsage?: NativeUsage | null; tone?: LitTone | undefined;
}) {
  const read = useUsageRead(projectId, token);
  return <section aria-label="上下文与用量" className="session-usage flex min-w-0 flex-col gap-2">
    <h2 className="sr-only">上下文与用量</h2>
    {read.isError && !read.data ? <Notice tone="error">用量暂不可读取：{read.error instanceof Error ? read.error.message : "读取失败"}。上下文和今日用量暂时无法判断。</Notice>
      : !read.data ? <p role="status" className={mutedText}>正在读取上下文与用量…</p>
        : <SessionUsageView usage={read.data} sessionId={sessionId} projectId={projectId} nativeUsage={nativeUsage} stale={read.stale} tone={tone} />}
  </section>;
}
