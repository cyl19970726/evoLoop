// The milestone the task list is narrowed to (`?milestone=`), named, as the rail's 里程碑筛选 on a task page shows it. On `/work` the chips
// above the list say it (TaskList's 里程碑).
export interface MilestoneFilter { name: string; outside: boolean; onClear(): void }
