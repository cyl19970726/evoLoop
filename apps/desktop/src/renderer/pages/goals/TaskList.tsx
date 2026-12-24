/** 列表: every Task under the place it stands at. The same Tasks and the same numbers as on the canvas, in plain rows. */
import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { goalTitle, placeNames, placesInOrder, type GoalMap, type GoalMapTask, type TaskPlace } from "../../../shared/goal-map";
import { isShown, longestFirst } from "./layout";
import { counted, mark, noGoal } from "./look";
import { beside } from "./Whole";

const Row = memo(function Row({ task, goal, time, onOpen }: { task: GoalMapTask; goal: string; time: string; onOpen: (taskId: string) => void }) {
  return (
    <li className="border-t border-border first:border-t-0">
      <button type="button" data-task={task.id} onClick={() => onOpen(task.id)} className="flex min-h-10 w-full items-center gap-4 px-3.5 text-left hover:bg-selected">
        <span className="min-w-0 flex-[3] truncate">{task.title}</span>
        <span className="min-w-0 flex-[2] truncate text-label text-text-secondary">{goal}</span>
        <span className="w-[132px] flex-none truncate text-right text-caption tabular-nums text-text-secondary">{time}</span>
      </button>
    </li>
  );
});

export function TaskList({ map, now, onlyOpen, only, onAll, byKeys, find, top, onTop, onOpen }: {
  map: GoalMap; now: number; onlyOpen: boolean; /** The Tasks of this place only, and the way to all of them again. */ only: TaskPlace | null; onAll: () => void;
  /** What brought the reader here was pressed with the keyboard. */ byKeys: RefObject<boolean>; /** Only those with this in their name. */ find: string; top: number; onTop: (top: number) => void; onOpen: (taskId: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null), began = useRef(top);
  useLayoutEffect(() => { scroller.current!.scrollTop = began.current; }, []);
  const goals = new Map(map.goals.map(goal => [goal.id, goalTitle(goal)])), looked = find.trim().toLowerCase();
  const shown = map.tasks.filter(task => (!only || task.place === only) && isShown(task, { onlyOpen }) && task.title.toLowerCase().includes(looked));
  // Only as it comes up: what was pressed to get here is gone. Later the keyboard is where the reader puts it, in the search box for one.
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!byKeys.current) return;
    byKeys.current = false;
    (back.current ?? scroller.current!.querySelector<HTMLElement>("button[data-task]"))?.focus({ preventScroll: true });
  }, [byKeys]);
  const all = <button type="button" ref={back} onClick={onAll} className="ml-auto flex h-7 flex-none items-center rounded-md px-2.5 text-label font-normal text-primary hover:bg-selected">看全部任务</button>;
  // Rows that are not where they were take no press for a moment: it was meant for the one that was there. What the reader scrolls does not count.
  const order = placesInOrder.map(place => longestFirst(shown.filter(task => task.place === place)).map(task => task.id).join()).join(";"), quietUntil = useRef(0);
  useLayoutEffect(() => { quietUntil.current = performance.now() + 500; }, [order]);
  useEffect(() => {
    const element = scroller.current!, click = (event: MouseEvent) => { if (event.detail && performance.now() < quietUntil.current) { event.preventDefault(); event.stopPropagation(); } };
    element.addEventListener("click", click, true);
    return () => element.removeEventListener("click", click, true);
  }, []);
  return (
    <div ref={scroller} onScroll={event => onTop(event.currentTarget.scrollTop)} className="goal-in flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1192px] flex-col gap-5 px-7 py-5">
        {!shown.length && <p role="status" className="flex items-center gap-2 text-text-secondary">{looked ? "没有这样的任务" : only ? `没有${placeNames[only]}的任务` : "还没有任务"}{only && all}</p>}
        {placesInOrder.map(place => {
          const tasks = longestFirst(shown.filter(task => task.place === place));
          return tasks.length > 0 && (
            <section key={place} aria-label={placeNames[place]} className="flex flex-col gap-2.5">
              <h2 className="flex items-center gap-2 font-semibold"><span aria-hidden="true" className={`size-[9px] flex-none rounded-[2px] border-[1.5px] ${mark[place]}`} />{placeNames[place]}<span data-count={place} className="text-label font-normal tabular-nums text-text-secondary">{counted(tasks.length, map.truncated)}</span>{only && all}</h2>
              <ul className="overflow-hidden rounded-lg border border-border bg-card">{tasks.map(task => <Row key={task.id} task={task} goal={goals.get(task.goalId ?? "") ?? noGoal} time={beside(task, now)} onOpen={onOpen} />)}</ul>
            </section>
          );
        })}
        {map.truncated && <p className="text-label text-text-secondary">还有更多</p>}
      </div>
    </div>
  );
}
