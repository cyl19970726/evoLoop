// The goal card's 离到期还差什么 as the canvas draws it (Journey.dc.html): up to three cards side by side. The reviews waiting for the reader (amber,
// out when there are none), the milestones still in work (one sentence each), and what blocks the whole team (red): the provider hold the bar above
// every page tells, from the same read and in the same sentence; out while nothing is held or the holds are unread.
import { Fragment } from "react";
import { cn } from "@evoloop/ui";
import { holdSummary, holdTarget } from "../../shared/providerHoldPresentation";
import { useProviderHolds } from "../../shared/providerHolds";
import { useHoldSentence } from "../../shared/ui/HoldSentence";
import { href } from "../../shared/ui/shared";
import type { JourneyMilestone } from "../stages";
import { link } from "./journeyParts";
import { goalGaps } from "./journeyPresentation";

const card = "flex min-w-0 flex-[1_1_18.75rem] flex-col gap-1 rounded-lg border px-4 py-3.5 text-label [overflow-wrap:anywhere]";
const title = "m-0 text-caption font-medium";

/** MM-DD HH:mm in the reader's time zone. */
function since(at: string): string | null {
  const time = new Date(at);
  if (Number.isNaN(time.getTime())) return null;
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
}

function HoldCard({ projectId, active }: { projectId: string; active: boolean }) {
  const read = useProviderHolds(projectId, active);
  const summary = holdSummary(read.data);
  const sentence = useHoldSentence(projectId, summary);
  if (!summary || !sentence) return null;
  const opened = read.data?.items.filter(hold => hold.state === "held").map(hold => hold.openedAt).sort()[0];
  const from = opened ? since(opened) : null;
  const who = summary.sessionIds.length ? `${summary.sessionIds.length} 个智能体停着` : "新的运行已暂停";
  return <div data-goal-blocker="" className={cn(card, "border-destructive/40 bg-danger-soft")}>
    <h4 className={cn(title, "text-destructive")}>挡着的事：{who}</h4>
    <p className="m-0 text-foreground">{sentence}。{from && <>从 <time dateTime={opened}>{from}</time> 起暂停，放行之前不会有新的运行。</>}</p>
    <a className={cn(link, "w-fit font-medium text-destructive")} href={holdTarget(projectId, summary)}>去处理</a>
  </div>;
}

export function GoalGaps({ projectId, active, milestones, projectionError }: { projectId: string; active: boolean; milestones: JourneyMilestone[] | null; projectionError: boolean }) {
  const { review, working } = goalGaps(milestones ?? []);
  const stageHref = (id: string) => `${href(projectId, "journey")}?stage=${id}`;
  const allWorking = working.every(row => row.group === "working");
  const overdue = review.filter(row => row.late > 0).length, done = review.filter(row => row.allClosed).length;
  const name = (row: JourneyMilestone) => <a className={cn(link, "text-foreground")} href={stageHref(row.stage.id)}>“{row.name}”</a>;
  return <section aria-label="离到期还差什么" className="flex flex-col gap-2">
    <h3 className="sr-only">离到期还差什么</h3>
    {!milestones || !(review.length + working.length) ? <p className="m-0 text-label text-text-secondary">{!milestones ? projectionError ? "里程碑没有读回，暂不能判断离到期还差什么。" : "正在读取里程碑。"
      : milestones.length ? "里程碑均已达成。" : "这个目标还没有登记里程碑。"}</p> : null}
    <div className="flex flex-wrap gap-3">
      {review.length > 0 && <div data-goal-gaps="review" className={cn(card, "border-warning/40 bg-warning-soft")}>
        <h4 className={cn(title, "text-warning")}>还差：你的 {review.length} 个回看结论</h4>
        <p className="m-0 text-foreground">{review.map((row, index) => <Fragment key={row.stage.id}>{index > 0 && "、"}<span data-goal-gap={row.stage.id}>{name(row)}</span></Fragment>)}
          {overdue > 0 ? `${overdue === review.length ? "都" : `有 ${overdue} 个`}已过期` : "到了回看的时候"}{done > 0 && `，${done === review.length ? "任务都做完了" : `${done} 个的任务都做完了`}`}，等你说算不算达成。</p>
        <a className={cn(link, "w-fit font-medium text-warning")} href={`${href(projectId, "overview")}#today-decisions`}>去今天页决定</a>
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
