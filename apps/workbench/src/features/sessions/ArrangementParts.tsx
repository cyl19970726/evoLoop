// The small pieces 统筹安排's centre and right column share: a task line, a queued line, the three groups of one agent's work, and the card surface.
import type { ReactNode } from "react";
import { cardSurface, cn } from "@evoloop/ui";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { dutyName } from "../../shared/actorNames";
import { withReturn, type ReturnFrom } from "../../shared/returnLink";
import { href } from "../../shared/ui/shared";
import type { Arrangement, ArrangementRow, PersonalArrangement, QueuedWork } from "./arrangementModel";
import { boardPhaseText, directoryWorkCaption, personalPhaseText, queuePhaseText, type ReadState } from "./arrangementPresentation";

/** A card of the team pages (the drawing's .box): the shared card surface (14px corners, one line, a faint light along the top in dark). */
export const box = cn(cardSurface, "flex min-w-0 flex-col gap-2.5 p-3.5");
export const boxHeading = "m-0 flex min-w-0 items-center gap-1.5 text-label font-semibold text-text-secondary";
export const sectionHeading = "m-0 text-figure font-semibold text-foreground";
export const muted = "text-caption text-muted-foreground";
export const link = "rounded-sm outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";

export const shortDate = (value: string) => {
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? value : at.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

/** Links out of 统筹安排 come back to it (“返回统筹安排”). */
export const taskHref = (projectId: string, taskId: string, from: ReturnFrom) => withReturn(href(projectId, "task", taskId), from);

export function TaskLine({ projectId, task, personal, waiting, checkQueue, extra, from, stale }: {
  personal?: PersonalArrangement | undefined; waiting?: QueuedWork | undefined; checkQueue?: boolean;
  projectId: string; task: LeaderWorkTask; extra?: string | undefined; from: ReturnFrom; stale: Arrangement["stale"];
}) {
  const due = task.plan?.dueAt;
  const staleKind = stale.get(task.taskId) ?? null;
  const phase = personal ? personalPhaseText(personal, dutyName(personal.actorId, from.actorId) ?? "项目成员")
    : waiting ? queuePhaseText(waiting) : checkQueue ? "先核对排队记录和任务版本" : boardPhaseText(task, staleKind);
  return <li className="min-w-0" data-stale-assignment={staleKind ? "" : undefined}>
    <a href={taskHref(projectId, task.taskId, from)} className={cn(link, "block truncate text-small text-foreground")} title={task.title}>{task.title}</a>
    <span className={cn("block text-caption", staleKind || personal?.state === "stale" ? "text-warning" : "text-muted-foreground")}>
      {phase}{task.plan?.priority ? ` · P${task.plan.priority}` : ""}{due ? ` · 截止 ${shortDate(due)}` : ""}{extra && !checkQueue ? ` · ${extra}` : ""}
    </span>
  </li>;
}

export function QueuedLine({ projectId, item, from }: { projectId: string; item: QueuedWork; from: ReturnFrom }) {
  return <li className="min-w-0">
    <a href={taskHref(projectId, item.taskId, from)} className={cn(link, "block truncate text-small text-foreground")} title={item.title}>{item.title}</a>
    <span className="block text-caption text-muted-foreground">{queuePhaseText(item)}</span>
  </li>;
}

function Group({ label, empty, children }: { label: string; empty: string; children: ReactNode[] }) {
  return <div role="group" aria-label={label} className="min-w-0">
    <span className="mb-1 block text-caption text-muted-foreground">{label}</span>
    {children.length ? <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{children}</ul> : <span className="text-caption text-muted-foreground">{empty}</span>}
  </div>;
}

const unreadText = (state: ReadState, what: string) => state === "loading" ? "正在读取" : state === "failed" ? `${what}未读取` : "—";

/**
 * Everything one agent holds, in the three groups the records give: 正在做, 已分派, 排队. It opens under the agent's row (or its card in the system layer),
 * so the row itself can stay one line. While Tasks cannot be read, 已分派 shows the directory's own record of current work, labelled as such.
 */
export function WorkDetail({ projectId, row, claimed, stale, tasks, queues, from }: {
  projectId: string; row: ArrangementRow; claimed: ReadonlySet<string>; stale: Arrangement["stale"]; tasks: ReadState; queues: ReadState; from: ReturnFrom;
}) {
  const fallback = tasks === "failed" ? row.session.currentTask : null;
  const line = (task: LeaderWorkTask) =>
    <TaskLine key={task.taskId} projectId={projectId} task={task} extra={claimed.has(task.taskId) ? "从排队中领取" : undefined} from={from} stale={stale} />;
  return <div data-work-detail="" className="grid grid-cols-1 gap-3 @2xl:grid-cols-3 @2xl:gap-4">
    <Group label="正在做" empty={unreadText(tasks, "任务")}>{row.running.map(line)}</Group>
    <Group label="已分派" empty={unreadText(tasks, "任务")}>
      {fallback ? [<li key="directory" className="min-w-0">
        <a href={taskHref(projectId, fallback.id, from)} className={cn(link, "block truncate text-small text-foreground")} title={fallback.title}>{fallback.title}</a>
        <span className="block text-caption text-muted-foreground">{directoryWorkCaption(fallback.relation)}</span>
      </li>] : row.assigned.map(line)}
    </Group>
    <Group label="排队" empty={unreadText(queues, "队列")}>{row.queued.map(item => <QueuedLine key={`${item.queueId ?? "line"}:${item.taskId}`} projectId={projectId} item={item} from={from} />)}</Group>
  </div>;
}

/** How much one agent holds, as the row's detail toggle counts it; the directory's own record counts as one while Tasks cannot be read. */
export function heldCount(row: ArrangementRow, tasks: ReadState): number {
  return row.running.length + row.assigned.length + row.queued.length + (tasks === "failed" && row.session.currentTask ? 1 : 0);
}
