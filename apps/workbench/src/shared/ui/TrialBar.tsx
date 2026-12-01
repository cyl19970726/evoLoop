// A duty's trial as a span of time (docs/frontend/visual-language-design.md: 时间用时间线，过期用斜纹): from the day it began to today, the part past the
// review date in amber stripes, with the two dates in numerals under it. It draws what shared/duties.ts `trialSpan` read; where that is null (not on
// trial, or a date that cannot be read) the caller draws no bar.
import { StackedBar, cn } from "@evoloop/ui";
import type { TrialSpan } from "../duties";

export function TrialBar({ span, className }: { span: TrialSpan; className?: string }) {
  const past = span.overdueDays > 0;
  return <div data-trial-bar={past ? "due" : "ahead"} className={cn("flex min-w-0 flex-col gap-1.5", className)}>
    <StackedBar thin total={100} label={span.label}
      segments={[{ value: span.beforeReview, tone: "amber" }, ...(past ? [{ value: 100 - span.beforeReview, tone: "waiting" as const, overdue: true }] : [])]} />
    {/* The review date sits where the stripes begin; while it is still ahead it is the right end and today is not on the bar. */}
    <div className="relative flex h-4 min-w-0 justify-between text-caption text-muted-foreground" aria-hidden="true">
      <span className="font-numeric tabular-nums">{span.startLabel ? `${span.startLabel} 开始` : "开始日没有记录"}</span>
      {past ? <>
        <span className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-numeric tabular-nums" style={{ left: `${Math.min(78, Math.max(40, span.beforeReview))}%` }}>{span.reviewLabel} 回看日</span>
        <span>今天</span>
      </> : <span className="font-numeric tabular-nums">{span.reviewLabel} 回看日</span>}
    </div>
  </div>;
}
