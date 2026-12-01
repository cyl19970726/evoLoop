// The parts of the agent's right column that the design drawing gives their own form (docs/frontend/pages/sessions.md 右栏,
// tools/design-canvas AgentE): who it is (a large avatar, the duty's line, chips for the layer and the trial), its trial
// as a span of time, its latest deliveries as rows with a tile per kind, and the 资料库 list. The page passes readings in;
// nothing here reads on its own, and a missing reading is said in words, never drawn as 0 or as a made-up bar.
import type { ReactNode } from "react";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { ObservedSession, SessionResult } from "@evoloop/contracts/session-observation";
import { AgentAvatar, Button, Chip, Icon, IconTile, StackedBar, StatusDot, cn, type StateTone } from "@evoloop/ui";
import { deliveryTarget } from "../../shared/deliveryPresentation";
import { trialSpan, trialStanding, trialStandingText } from "../../shared/duties";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { date } from "../../shared/ui/shared";
import type { AgentLook } from "./agentLook";
import { panelCard, panelCardHeading } from "./panelCard";
import { layerChip, recentResults, resultKind, resultUse, trialElapsed, trialLine } from "./agentPanelPresentation";
import { SessionIdentityMark } from "./SessionIdentityMark";

// Only "now" glows (visual-language-design.md 发光只给现在): a soft ring in the running colour while the agent runs.
const runningGlow = "shadow-[0_0_0_3px_var(--background),0_0_0_5px_color-mix(in_srgb,var(--running)_55%,transparent),0_0_18px_color-mix(in_srgb,var(--running)_45%,transparent)]";

/** What the page knows about the duties read: the agent's own duty record, or why there is none. */
export type DutyRead = { status: "loading" } | { status: "failed" } | { status: "ready"; role: RoleRecord | null };

/** 56px avatar, the name with the agent's own mark, what the duty is for, the duty and where the agent runs, and chips for the layer and the trial. */
export function AgentIdentityBlock({ session, name, look, running, duty, now, facts, status }: {
  session: ObservedSession; name: string; look: AgentLook; running: boolean; duty: DutyRead; now: number;
  /** The header's status sentence, said here too so the column and the header read the same. */
  status: { tone: StateTone; live: boolean; label: string };
  /** One quiet line of where it runs and whose it is (项目受管 · 当前团队 · …). */
  facts: string;
}) {
  const role = session.roles[0];
  const responsibility = session.roles.map(item => item.responsibility).filter(Boolean).join("；") || session.profile?.purpose || "职责待核对";
  const standing = duty.status === "ready" && duty.role ? trialStanding(duty.role, now) : null;
  const trialChip: ReactNode = duty.status === "failed" ? <Chip tone="idle" icon={<Icon name="clock" size={16} />}>试行未读到</Chip>
    : standing === "due" ? <Chip overdue icon={<Icon name="clock" size={16} />}>{trialStandingText.due}</Chip>
      : standing === "trial" ? <Chip tone="amber" icon={<Icon name="clock" size={16} />}>{trialStandingText.trial}</Chip>
        : standing === "active" || standing === "closing" ? <Chip tone="ink" icon={<Icon name="check" size={16} />}>{trialStandingText[standing]}</Chip>
          : null;
  return <section aria-label="智能体" className="session-identity flex min-w-0 items-center gap-3.5 pb-0.5 pl-1.5 pr-0.5 pt-1.5">
    <span className={cn("inline-flex shrink-0", look.shape === "square" ? "rounded-lg" : "rounded-full", running && runningGlow)} data-running={running ? "" : undefined}>
      <AgentAvatar seed={session.key} roleSeed={look.roleSeed} tone={look.tone} shape={look.shape} ground="panel" size={56} />
    </span>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      <p className="flex min-w-0 items-center gap-1.5 text-body font-semibold leading-(--leading-tight)">
        <span className="min-w-0 truncate" title={name}>{name}</span>
        <SessionIdentityMark target={session.target} identity={session.identity} name={name} size="small" />
      </p>
      <p className="text-small text-text-secondary [overflow-wrap:anywhere]">{responsibility}</p>
      <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">{session.roles.map(item => item.title).join("、") || "职责待核对"} · {facts}</p>
      <p className="flex min-w-0 items-center gap-1.5 text-caption text-text-secondary"><StatusDot tone={status.tone} live={status.live} /><span className="min-w-0 [overflow-wrap:anywhere]">{status.label}</span></p>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <Chip tone="ink" icon={<Icon name="circle" size={16} />}>{layerChip[look.layer]}</Chip>
        {role && trialChip}
      </div>
    </div>
  </section>;
}

/**
 * 试行: the trial as a span of time, start → review date → today, the part past the review date in amber stripes, then how
 * far the review date is and a way to the duty's page. Nothing for a duty that is not on trial or whose dates cannot be read.
 */
export function TrialCard({ role, now, rolesHref }: { role: RoleRecord; now: number; rolesHref: string }) {
  const span = trialSpan(role, now);
  const line = trialLine(role, now);
  if (!span || !line) return null;
  const elapsed = span.overdueDays ? null : trialElapsed(role, now);
  // Past the review date the bar ends today: before it neutral, after it striped. Before the date the bar ends on the review
  // date and the part up to today is filled; without a recorded start, before the date there is no bar, only the words.
  const bar = span.overdueDays
    ? <StackedBar thin label={span.label} total={100} segments={[{ value: span.beforeReview, tone: "idle", label: "回看日前" }, { value: 100 - span.beforeReview, tone: "waiting", overdue: true, label: "回看日后" }]} />
    : elapsed !== null ? <StackedBar thin label={span.label} total={100} segments={[{ value: elapsed, tone: "idle", label: "已试行" }]} /> : null;
  return <section aria-label="试行" className={cn("session-trial", panelCard)}>
    <h3 className={panelCardHeading}><Icon name="clock" size={16} />试行</h3>
    {bar}
    <div className="flex min-w-0 justify-between gap-2 font-numeric text-caption text-muted-foreground">
      <span>{span.startLabel ? `${span.startLabel} 开始` : "开始日未记录"}</span>
      <span>{span.reviewLabel} 回看日</span>
      {span.overdueDays > 0 && <span>今天</span>}
    </div>
    <div className={cn("flex min-w-0 flex-wrap items-center gap-2 text-small font-semibold", line.overdue ? "text-warning" : "text-text-secondary")}>
      <Icon name={line.overdue ? "warning" : "clock"} size={16} />
      <span className="min-w-0 flex-1">{line.text}</span>
      <Button asChild size="compact" variant="secondary"><a href={rolesHref}>{line.overdue ? "去回看" : "查看职责"}</a></Button>
    </div>
  </section>;
}

/** One delivery as a row: a tile for its kind, the Task it was handed over for, and its use state at the end. */
function ResultLine({ item, projectId, taskHref, sourceUrl }: { item: SessionResult; projectId: string; taskHref(taskId: string): string; sourceUrl: string }) {
  const kind = resultKind(item.artifactRef, deliveryTarget(item, projectId, sourceUrl));
  const use = resultUse(item);
  return <li className="flex min-h-11 min-w-0 items-center gap-2.5">
    <IconTile icon={<Icon name={kind.icon} size={16} />} tone={kind.tone} size={32} label={kind.label} />
    <a className="min-w-0 flex-1 truncate rounded-sm text-small text-foreground outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" href={taskHref(item.taskId)} title={item.taskTitle}>{item.taskTitle || "任务标题未提供"}</a>
    <span className={cn("shrink-0 text-caption", use.failed ? "text-destructive" : "text-muted-foreground")}>{use.text}</span>
  </li>;
}

/** 最近的成果: the latest deliveries the page read for this agent; none is a dashed row that says so. */
export function RecentResultsCard({ results, partial, projectId, taskHref, sourceUrl, onShowAll }: {
  results: readonly SessionResult[]; partial: boolean; projectId: string; taskHref(taskId: string): string; sourceUrl: string; onShowAll(): void;
}) {
  const latest = recentResults(results);
  return <section aria-label="最近的成果" className={cn("session-recent-results gap-1", panelCard)}>
    <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
      <h3 className={panelCardHeading}><Icon name="box" size={16} />最近的成果</h3>
      {results.length > latest.length && <Button variant="link" className="text-caption" onClick={onShowAll}>全部 {results.length} 项</Button>}
    </div>
    {latest.length ? <ul className="flex min-w-0 flex-col">{latest.map(item => <ResultLine key={item.deliveryId} item={item} projectId={projectId} taskHref={taskHref} sourceUrl={sourceUrl} />)}</ul>
      : <p className="flex min-h-11 items-center gap-2.5 rounded-md border border-dashed border-line-strong px-2.5 text-small text-muted-foreground">
        <Icon name="box" size={16} filled={false} />{partial ? "已读范围内没有交付记录" : "还没有交付记录"}</p>}
  </section>;
}

/** 资料库: every delivery associated with this agent, one row each with its kind, use, fixed artifact and identifiers. */
export function ResultsLibrary({ results, partial, projectId, taskHref, sourceUrl }: {
  results: readonly SessionResult[]; partial: boolean; projectId: string; taskHref(taskId: string): string; sourceUrl: string;
}) {
  return <section aria-label="成果与使用" className={cn("gap-1", panelCard)}>
    <h2 className={cn(panelCardHeading, "mb-1")}><Icon name="library" size={16} />成果与使用</h2>
    <p className="text-caption text-muted-foreground">这里列出与这个智能体关联的交付；关联不证明由它提交。</p>
    {results.length ? <ul className="session-results flex min-w-0 flex-col">{recentResults(results, results.length).map(item => {
      const target = deliveryTarget(item, projectId, sourceUrl);
      const kind = resultKind(item.artifactRef, target);
      const use = resultUse(item);
      return <li key={item.deliveryId} className="flex min-w-0 items-start gap-2.5 border-t border-border py-2.5 first:border-t-0">
        <IconTile icon={<Icon name={kind.icon} size={16} />} tone={kind.tone} size={32} label={kind.label} />
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-small">
          <a className="font-medium text-foreground [overflow-wrap:anywhere] hover:underline" href={taskHref(item.taskId)}>{item.taskTitle}</a>
          <span className="text-caption text-text-secondary">技术结果：{item.technicalResult} · {item.latestUse ? `使用观察：${use.text}（${date(item.latestUse.createdAt)}）` : "尚无实际使用观察"}</span>
          <span className="text-caption">{target.href ? <a className="text-primary hover:underline" href={target.href}>打开固定成果</a> : target.kind === "fallback" ? target.label : "固定成果不可打开"} · 交付于 {date(item.submittedAt)}</span>
          <FullIdentifiers summary="交付来源与完整标识" rows={[{ label: "交付来源", value: item.artifactRef }, { label: "固定修订", value: item.artifactRevision }, { label: "内容 SHA-256", value: item.contentHash }, { label: "交付 ID", value: item.deliveryId }]} />
        </div>
      </li>;
    })}</ul> : <p className="flex min-h-11 items-center gap-2.5 rounded-md border border-dashed border-line-strong px-2.5 text-small text-muted-foreground">
      <Icon name="box" size={16} filled={false} />{partial ? "已读范围内没有交付记录；来源只读到部分记录。" : "还没有交付记录。"}</p>}
  </section>;
}
