import { isSampleTitle } from "../../shared/sampleObjects";
import { useEffect } from "react";
import { CalendarClock } from "lucide-react";
import { Button, EmptyState, Notice as UiNotice, cn } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { api, type TaskTimingSeriesSummary } from "../../shared/api";
import { useProjectPages } from "../../shared/query";
import { date } from "../../shared/ui/shared";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { taskStateLabel } from "../workflow";
import type { SchedulingStatus } from "./client";
import { copyBlockedByCoordinator, latestTaskText, nextTimeText, seriesKindText, seriesStateText, timedTaskHref } from "./timedTasks";

const muted = "text-caption text-muted-foreground";

export interface TimedTasksReadView {
  items: TaskTimingSeriesSummary[]; loaded: boolean; error: string | null; hasMore: boolean; fetching: boolean; fetchingMore: boolean;
  pageFailed: boolean; readAt: string | null;
}

/** 定时任务: the Tasks with an execution time of their own, beside the schedule definitions. Changing one stays on its Task page. */
export function TimedTasksSection({ context, status, focus }: { context: MutationContext; status: SchedulingStatus | null; focus: string | null }) {
  const read = useProjectPages(context.projectId, ["task-timings"], (cursor, signal) => api(context.token).taskTimings(context.projectId, cursor, signal));
  const view: TimedTasksReadView = {
    items: read.data?.pages.flatMap(page => page.items) ?? [], loaded: read.data !== undefined,
    error: read.isError ? (read.error instanceof Error ? read.error.message : "暂时无法读取") : null,
    hasMore: !!read.hasNextPage, fetching: read.isFetching, fetchingMore: read.isFetchingNextPage, pageFailed: read.pageFailed,
    readAt: read.data ? new Date(read.dataUpdatedAt).toISOString() : null,
  };
  return <TimedTasksView view={view} projectId={context.projectId} actorId={context.principal.actorId} coordinator={status?.state ?? null} focus={focus}
    onRefresh={() => void read.refetch()} onMore={() => void read.fetchNextPage()} />;
}

export function TimedTasksView({ view, projectId, actorId, coordinator, focus, onRefresh, onMore, now }: {
  view: TimedTasksReadView; projectId: string; actorId: string; coordinator: string | null; focus: string | null;
  onRefresh(): void; onMore(): void; now?: number;
}) {
  const { items, loaded } = view;
  const hasFocusItem = !!focus && items.some(item => item.rootTaskId === focus);
  // A link back from a timed Task lands on its item. The page's own content above this section (the schedule's
  // detail, its dispatch history) can still be reading and growing taller after this section has already scrolled
  // once, pushing the focused row back out of view (task 9e45cd20's D3); keep bringing it back for as long as the
  // reads above are still settling, until the reader takes over. Taking over is not only a scroll the reveal itself
  // did not cause (Home, Page Up, the arrow keys and a dragged scrollbar all count, not just wheel and touch): a
  // reader who presses, clicks or types anything on the page — opening a fold under the focused row, say — has
  // taken the page back too, even before anything scrolls, so a later resize from that click must not recentre them
  // either; resizing the window itself (not the page's own content loading) counts the same way.
  useEffect(() => {
    if (!hasFocusItem) return;
    let overridden = false, frame = 0, lastSetY: number | null = null;
    const reveal = () => {
      if (overridden) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (overridden) return;
        document.getElementById(`timing-${focus}`)?.scrollIntoView({ block: "center" });
        lastSetY = window.scrollY;
      });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(document.documentElement);
    // A scroll event whose position does not match the one `reveal` itself just set is the reader's own move.
    const onScroll = () => { if (lastSetY !== null && Math.abs(window.scrollY - lastSetY) > 1) overridden = true; };
    const takeOver = () => { overridden = true; };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pointerdown", takeOver);
    window.addEventListener("keydown", takeOver);
    window.addEventListener("resize", takeOver);
    return () => {
      overridden = true; cancelAnimationFrame(frame); observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointerdown", takeOver);
      window.removeEventListener("keydown", takeOver);
      window.removeEventListener("resize", takeOver);
    };
  }, [focus, hasFocusItem]); // eslint-disable-line react-hooks/exhaustive-deps
  const copyBlocked = copyBlockedByCoordinator(coordinator) && items.some(item => item.repeat === "daily" && item.seriesState === "active");
const renderList = (list: typeof items) => (
    list.length > 0 && <ul className="flex flex-col">{list.map(item => <li key={item.seriesId} id={`timing-${item.rootTaskId}`}
      className={cn("flex flex-col gap-1 border-t border-border py-3 first:border-t-0", focus === item.rootTaskId && "rounded-lg px-3 outline outline-2 outline-offset-2 outline-foreground/30")}>
      <div className="flex flex-wrap items-center gap-2">
        <CalendarClock size={15} aria-hidden="true" className="text-muted-foreground" />
        <a href={timedTaskHref(projectId, item.latestTask.taskId, item, actorId)} className="text-small font-medium text-foreground underline">{item.title}</a>
        <span className="rounded-md bg-field px-2.5 py-0.5 text-caption text-muted-foreground">{seriesKindText(item)}</span>
        <span className={cn("text-caption", item.seriesState === "stopped" ? "text-muted-foreground" : "font-medium text-foreground")}>{seriesStateText(item)}</span>
      </div>
      <dl className="m-0 flex flex-col gap-0.5 text-small">
        <div className="flex flex-wrap gap-x-2"><dt className={muted}>下次时间</dt><dd className="m-0 text-foreground">{nextTimeText(item, now)}</dd></div>
        <div className="flex flex-wrap gap-x-2"><dt className={muted}>最近产生的任务</dt><dd className="m-0 text-foreground">{latestTaskText(item, taskStateLabel)}</dd></div>
        {item.occurrenceCount > 1 || item.skippedCount > 0 ? <div className="flex flex-wrap gap-x-2"><dt className={muted}>已产生</dt>
          <dd className="m-0 text-foreground">{item.occurrenceCount} 份{item.skippedCount > 0 ? `，漏过 ${item.skippedCount} 个时点` : ""}</dd></div> : null}
      </dl>
      {item.rootTaskId !== item.latestTask.taskId && <a href={timedTaskHref(projectId, item.rootTaskId, item, actorId)} className="w-fit text-caption text-foreground underline">打开首个任务</a>}
      <FullIdentifiers rows={[{ label: "系列", value: item.seriesId }, { label: "首个任务", value: item.rootTaskId }, { label: "最近任务", value: item.latestTask.taskId }]} />
    </li>)}</ul>
  );
  return <section aria-label="定时任务" className="flex flex-col gap-3 rounded-xl bg-raised p-4 border border-border compact:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex flex-wrap items-center gap-2 text-heading font-semibold text-foreground">定时任务{loaded ? ` · ${items.length}${view.hasMore ? "+" : ""}` : ""}<span className="rounded-md bg-field px-2.5 py-0.5 text-caption font-normal text-muted-foreground" data-kind="task-timing">Task 自己的执行时间</span></h2>
      <Button size="compact" variant="ghost" onClick={onRefresh} disabled={view.fetching}>{view.fetching ? "读取中…" : "重新读取"}</Button>
    </div>
    <p className={muted}>这不是上面的日程定义：日程是项目里的规则，这里列的是某个 Task 自己设的执行时间（一次定时与每日重复，含已停止的系列）。修改仍在任务详情里做；列出不等于已执行，也不等于已验收。</p>
    {view.error && <UiNotice tone="error">定时任务本次没有读到：{view.error}。这不表示没有定时任务。{loaded ? "下面保留上次读回，待核对。" : ""}</UiNotice>}
    {copyBlocked && <UiNotice tone="error">协调器当前{coordinator === "disabled" ? "未启用" : coordinator === "no-authority" ? "没有可运行授权" : "不可用"}：进行中的每日重复不会自行复制出新任务。</UiNotice>}
    {!loaded && !view.error && <p className="text-small text-text-secondary">正在读取定时任务…</p>}
    {loaded && items.length === 0 && !view.error && <EmptyState title="本项目没有设了执行时间的任务" reason="在任务详情的“定时任务”里设置后，会出现在这里。" />}
    {renderList(items.filter(item => !isSampleTitle(item.title)))}
    {items.some(item => isSampleTitle(item.title)) && <details data-sample-fold=""><summary className="cursor-pointer text-small text-muted-foreground">测试与样本 · {items.filter(item => isSampleTitle(item.title)).length}（默认折叠）</summary>{renderList(items.filter(item => isSampleTitle(item.title)))}</details>}
    {view.hasMore && <Button className="w-fit" onClick={onMore} disabled={view.fetchingMore}>{view.fetchingMore ? "继续读取中…" : "加载更多定时任务"}</Button>}
    {view.pageFailed && <UiNotice tone="error">下一页没有读到，已显示的是已读部分。</UiNotice>}
    {view.readAt && <p className={muted}>读于 {date(view.readAt)}。</p>}
  </section>;
}
