// The line that says the task list is narrowed to one milestone (`?milestone=`), or to the work outside every milestone, with a way back to all of it.
// The count on the 里程碑 table of 今天 links here. The filter's control is in the task rail (TaskRail's 里程碑筛选); this line is said once, in the table view only,
// so a screen reader does not read it twice.
import { Button, Chip, Icon, cn } from "@evoloop/ui";

export interface MilestoneFilter { name: string; outside: boolean; onClear(): void }

export function MilestoneFilterLine({ filter, className }: { filter: MilestoneFilter; className?: string }) {
  return <p className={cn("m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-text-secondary", className)} data-milestone-filter="" role="status">
    <Chip tone={filter.outside ? "idle" : "blue"} icon={<Icon name="flag" />} title={filter.name} className="max-w-full">{filter.outside ? "不属于里程碑" : `里程碑：${filter.name}`}</Chip>
    <span>{filter.outside ? "只列不属于任何里程碑的未完成任务" : "只列这个里程碑名下的未完成任务"}</span>
    <Button variant="link" onClick={filter.onClear}>看全部任务</Button>
  </p>;
}
