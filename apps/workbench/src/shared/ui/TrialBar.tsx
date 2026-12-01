// A duty's trial as a span of time (docs/frontend/visual-language-design.md: 时间用时间线，过期用斜纹; design drawing AgentE, 试行): past the review date
// the bar runs from the start to today, neutral before the date and amber stripes after it; before the date it runs to the review date and the part up to
// today is filled. The dates stand under it in numerals. It draws what shared/duties.ts read (`trialSpan`, `trialElapsed`); without a recorded start,
// before the date there is no bar, only the dates. The agent's page and the 职责 page draw the same trial with this one component.
import { StackedBar, cn } from "@evoloop/ui";
import type { TrialSpan } from "../duties";

export function TrialBar({ span, elapsed, className }: { span: TrialSpan; /** `trialElapsed` of the same duty; used only before the review date. */ elapsed: number | null; className?: string }) {
  const past = span.overdueDays > 0;
  return <div data-trial-bar={past ? "due" : "ahead"} className={cn("flex min-w-0 flex-col gap-1.5", className)}>
    {past
      ? <StackedBar thin label={span.label} total={100} segments={[{ value: span.beforeReview, tone: "idle", label: "回看日前" }, { value: 100 - span.beforeReview, tone: "waiting", overdue: true, label: "回看日后" }]} />
      : elapsed !== null ? <StackedBar thin label={span.label} total={100} segments={[{ value: elapsed, tone: "idle", label: "已试行" }]} /> : null}
    <div className="flex min-w-0 justify-between gap-2 font-numeric text-caption tabular-nums text-muted-foreground">
      <span>{span.startLabel ? `${span.startLabel} 开始` : "开始日未记录"}</span>
      <span>{span.reviewLabel} 回看日</span>
      {past && <span>今天</span>}
    </div>
  </div>;
}
