// The goal card's 离到期还差什么 as the canvas draws it (Journey.dc.html): up to three cards side by side. The reviews waiting for the reader (amber,
// out when there are none), the milestones still in work (one sentence each), and what blocks the whole team (red): the provider hold the bar above
// every page tells, from the same read and in the same sentence; out while nothing is held or the holds are unread.
import { Fragment } from "react";
import { cn } from "@evoloop/ui";
import { shortWhen } from "../../shared/dayTime";
import { holdSummary, holdTarget } from "../../shared/providerHoldPresentation";
import { useProviderHolds } from "../../shared/providerHolds";
import { useHoldSentence } from "../../shared/ui/HoldSentence";
import { href } from "../../shared/ui/shared";
import type { JourneyMilestone } from "../stages";
import { link } from "./journeyParts";
import { goalGaps } from "./journeyPresentation";

const card = "flex min-w-0 flex-[1_1_18.75rem] flex-col gap-1 rounded-lg border px-4 py-3.5 text-label [overflow-wrap:anywhere]";
const title = "m-0 text-caption font-medium";

function HoldCard({ projectId, active }: { projectId: string; active: boolean }) {
  const read = useProviderHolds(projectId, active);
  const summary = holdSummary(read.data);
  const sentence = useHoldSentence(projectId, summary);
  if (!summary || !sentence) return null;
  const opened = read.data?.items.filter(hold => hold.state === "held").map(hold => hold.openedAt).sort()[0];
  const from = opened && !Number.isNaN(Date.parse(opened)) ? shortWhen(opened) : null;
  return <div data-goal-blocker="" className={cn(card, "border-destructive/40 bg-danger-soft")}>
    <h4 className={cn(title, "text-destructive")}>挡着的事：模型服务停了，新的运行都起不来</h4>
    <p className="m-0 text-foreground">{sentence}。{from && <>从 <time dateTime={opened}>{from}</time> 起暂停，放行之前不会有新的运行。</>}</p>
    <a className={cn(link, "w-fit font-medium text-destructive")} href={holdTarget(projectId, summary)}>去处理</a>
  </div>;
}

export function GoalGaps({ projectId, active, milestones, projectionError, canReview }: {
  projectId: string; active: boolean; milestones: JourneyMilestone[] | null; projectionError: boolean; canReview: boolean;
}) {
  const { review, working } = goalGaps(milestones ?? []);
  const stageHref = (id: string) => `${href(projectId, "journey")}?stage=${id}`;
  const reviewHref = (id: string) => `${stageHref(id)}&action=review`;
  const canReviewStage = (row: JourneyMilestone) => canReview && row.stage.state === "active";
  const singleReview = review.length === 1 ? review.find(canReviewStage) : undefined;
  const allWorking = working.every(row => row.group === "working");
  const overdue = review.filter(row => row.late > 0).length, done = review.filter(row => row.allClosed).length;
  const name = (row: JourneyMilestone, opensReview = false) => <a className={cn(link, "text-foreground")}
    href={opensReview ? reviewHref(row.stage.id) : stageHref(row.stage.id)}
    aria-label={opensReview ? `${row.name}，记录里程碑回看` : undefined}>“{row.name}”</a>;
  return <section aria-label="离到期还差什么" className="flex flex-col gap-2">
    <h3 className="sr-only">离到期还差什么</h3>
    {!milestones || !(review.length + working.length) ? <p className="m-0 text-label text-text-secondary">{!milestones ? projectionError ? "里程碑没有读回，暂不能判断离到期还差什么。" : "正在读取里程碑。"
      : milestones.length ? "里程碑均已达成。" : "这个目标还没有登记里程碑。"}</p> : null}
    <div className="flex flex-wrap gap-3">
      {review.length > 0 && <div data-goal-gaps="review" className={cn(card, "border-warning/40 bg-warning-soft")}>
        <h4 className={cn(title, "text-warning")}>还差：{canReview && "你的 "}{review.length} 个回看结论</h4>
        <p className="m-0 text-foreground">{review.map((row, index) => <Fragment key={row.stage.id}>{index > 0 && "、"}<span data-goal-gap={row.stage.id}>{name(row, canReviewStage(row))}</span></Fragment>)}
          {overdue > 0 ? `${overdue === review.length ? "都" : `有 ${overdue} 个`}已过期` : "到了回看的时候"}{done > 0 && `，${done === review.length ? "任务都做完了" : `${done} 个的任务都做完了`}`}{canReview ? "，等你说算不算达成。" : "，等待回看结论。"}</p>
        {singleReview && <a className={cn(link, "w-fit font-medium text-warning")} href={reviewHref(singleReview.stage.id)}>记录里程碑回看</a>}
        {review.length > 1 && review.some(canReviewStage) && <p className="m-0 text-text-secondary">点里程碑名称记录回看。</p>}
      </div>}
      {working.length > 0 && <div data-goal-gaps="working" className={cn(card, "border-border bg-background")}>
        <h4 className={cn(title, "text-running")}>还差：{working.length} 个里程碑{allWorking ? "在做" : "没做完"}</h4>
        <p className="m-0 text-text-secondary">{working.map((row, index) => <Fragment key={row.stage.id}>{index > 0 && "；"}<span data-goal-gap={row.stage.id}>
          {name(row)}{row.group === "other" && `${row.status}，`}{row.gap}{row.stage.dueOn ? `，${row.stage.dueOn.slice(5)} 到期` : ""}</span></Fragment>)}。</p>
      </div>}
      <HoldCard projectId={projectId} active={active} />
    </div>
  </section>;
}
