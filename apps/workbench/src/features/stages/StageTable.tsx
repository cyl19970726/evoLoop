import type { ReactNode } from "react";
import type { StageProjectionStage } from "@evoloop/contracts/stage-projection";
import { ChevronRight } from "lucide-react";
import { Button, StatusTag, cn } from "@evoloop/ui";
import type { JourneyMilestone } from "./journeyMilestones";
import { dueCell } from "./stagesPresentation";

const columns = "@xl:grid-cols-[minmax(8rem,1.2fr)_4rem_minmax(6.5rem,1fr)_minmax(0,1.6fr)_4rem]";

export function StageTable({ rows, openId, onToggle, detail }: {
  rows: readonly JourneyMilestone[];
  openId: string | null;
  onToggle(id: string): void;
  detail(stage: StageProjectionStage): ReactNode;
}) {
  return <div className="@container rounded-xl border border-border bg-raised" data-stage-table="">
    <div aria-hidden="true" className={cn("hidden gap-x-3 py-2 pl-7 pr-3 text-caption text-muted-foreground @xl:grid", columns)}>
      <span>里程碑</span><span>到期日</span><span>状态</span><span>还差什么</span><span className="text-right">任务</span>
    </div>
    <ul aria-label="里程碑" className="m-0 list-none p-0">{rows.map(({ stage, name, current, status, tone, gap, taskCount }) => {
      const due = dueCell(stage.dueOn);
      const open = openId === stage.id;
      const factsId = `stage-facts-${stage.id}`;
      return <li key={stage.id} className="border-t border-border first:border-t-0 @xl:first:border-t" data-stage-row={stage.id} data-current={current || undefined}>
        <Button variant="row" aria-expanded={open} aria-current={current || undefined} aria-label={`${name}：${open ? "收起" : "展开"}`} aria-describedby={factsId}
          onClick={() => onToggle(stage.id)} className={cn("relative grid w-full min-w-0 grid-cols-1 items-baseline gap-x-3 gap-y-1 py-2.5 pl-7 pr-3 text-left text-small leading-(--leading-tight) text-text-secondary", columns)}>
          <ChevronRight aria-hidden="true" size={14} className={cn("absolute left-2.5 top-3 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
          <span className="min-w-0 font-medium text-primary [overflow-wrap:anywhere]">
            {current && <span data-current-mark="" className="mr-1.5 text-caption">当前</span>}{name}
          </span>
          <span id={factsId} className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 @xl:contents">
            <span className="tabular-nums" title={due.title}><span className="sr-only">到期日 </span>{due.text}</span>
            <span data-stage-status="" className="min-w-0"><StatusTag tone={tone} label={status} /></span>
            <span data-stage-gap="" className="order-last w-full min-w-0 [overflow-wrap:anywhere] @xl:order-none"><span className="sr-only">还差什么 </span>{gap}</span>
            <span data-stage-task-count="" className="whitespace-nowrap tabular-nums @xl:text-right"><span className="sr-only">任务 已关闭 / 全部 </span>{taskCount}</span>
          </span>
        </Button>
        {open && <div role="region" aria-label={`${name}的任务与回看`} className="px-3 pb-3 pl-7" data-stage-detail={stage.id}>{detail(stage)}</div>}
      </li>;
    })}</ul>
  </div>;
}
