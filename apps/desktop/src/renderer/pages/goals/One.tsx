/** One goal (canvas board GoalZoom): its stages, and its Tasks as cards that can be read. */
import { memo } from "react";
import { goalTitle, pileNames, pilesInOrder, watched, type GoalMap, type GoalMapTask } from "../../../shared/goal-map";
import { curve, type Ghost, type Zoomed } from "./layout";
import { counted, ink, mark, noGoal, noStage, pileColourOf, placeOf } from "./look";
import { stationOf } from "./stations";
import { at, Bar, beside, card, said } from "./Whole";

function Beside({ ghost, truncated, onGoal }: { ghost: Ghost; truncated: boolean; onGoal: (goalId: string | null) => void }) {
  const { goal, box, numbers } = ghost, name = goal ? goalTitle(goal) : noGoal;
  return (
    <button type="button" aria-label={`看这个目标：${name}`} onClick={() => onGoal(goal?.id ?? null)} className={`${card} flex flex-col justify-center gap-1 px-[18px] text-left opacity-40 transition-opacity duration-150 hover:opacity-100 focus-visible:opacity-100`} style={at(box)}>
      <span className="truncate text-[15px] font-semibold">{name}</span><span className="text-label text-text-secondary">{truncated ? said(numbers, true, !!goal).words : `真用过 ${numbers.used} / ${numbers.all}`}</span>
    </button>
  );
}

const take = (element: HTMLElement | null) => element?.focus({ preventScroll: true });
export const One = memo(function One({ map, asked, drawn, truncated, now, chosen, on, onGoal, onTask, onHere, focus }: {
  map: GoalMap; /** The station that was pressed on 走到哪. */ asked: string | null; drawn: Zoomed; /** Not all Tasks were read. */ truncated: boolean; now: number; chosen: string | null; on: ReadonlySet<string> | null; onGoal: (goalId: string | null) => void; onTask: (task: GoalMapTask) => void;
  /** The card of the goal itself: all of it in the window. */ onHere: () => void; /** It was opened with the keyboard. */ focus: boolean;
}) {
  const { goal, numbers, groups } = drawn, words = said(numbers, truncated, !!goal), number = goal ? watched(map, goal) : null, stuckAt = (["waiting_you", "waiting_other", "rework", "stale"] as const).filter(place => numbers.at[place]);
  // Where the keyboard goes when a station brought it here.
  const atStation = focus && groups.some(group => group.stage?.id === asked);
  return <>
    <svg aria-hidden="true" width="1" height="1" className="absolute left-0 top-0 overflow-visible" fill="none">{drawn.curves.map(line => <path key={line.key} d={curve(line)} stroke="var(--border-strong)" strokeWidth={line.width} />)}</svg>
    {drawn.before && <Beside ghost={drawn.before} truncated={truncated} onGoal={onGoal} />}
    <button type="button" autoFocus={focus && !atStation} aria-label={`目标：${goal ? goalTitle(goal) : noGoal}`} onClick={onHere} className={`${card} flex flex-col gap-3 border-text-secondary p-[18px] text-left`} style={at(drawn.card)}>
      {goal && <span className="text-label text-muted-foreground">目标</span>}
      <span className={`${number ? "line-clamp-3" : "line-clamp-5"} flex-none text-[19px] font-semibold leading-[1.45]`}>{goal ? goalTitle(goal) : noGoal}</span>
      <Bar numbers={numbers} truncated={truncated} />
      <span className={`text-small ${words.behind ? "text-destructive" : "text-text-secondary"}`}>{words.words}</span>
      {number && <span className="flex flex-col gap-0.5 text-label text-text-secondary">
        {!number.set ? <span>还没定看哪个数</span> : <>
          <span title={number.target} className="line-clamp-2">要到：{number.target}</span>
          <span className="truncate">现在：{number.now ? `${number.now.amount}${number.now.unit ? ` ${number.now.unit}` : ""}，${number.now.on}读的` : "还没读过"}</span>
        </>}
      </span>}
      {stuckAt.length > 0 && <span className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-small">{stuckAt.map(place => <span key={place} className={ink[place]}>{counted(numbers.at[place], truncated)}{pileNames[place]}</span>)}</span>}
    </button>
    {groups.map(({ stage, card: box, tasks, numbers: of }) => (
      <section key={stage?.id ?? ""} aria-label={stage?.name ?? noStage}>
        {stage && (stage.current || stationOf(map, stage).state === "counting") && <span className="absolute flex h-6 items-center gap-2 whitespace-nowrap text-label font-semibold" style={{ left: box.x, top: box.y - 29 }}>
          {stage.current && <span className="flex h-6 items-center rounded-md bg-ink px-2 text-on-ink">现在在这</span>}
          {stationOf(map, stage).state === "counting" && <span className="text-text-secondary">统筹在数</span>}
        </span>}
        <div data-at={stage && stage.id === asked ? "" : undefined} tabIndex={stage && stage.id === asked ? -1 : undefined} ref={atStation && stage?.id === asked ? take : undefined} className={`${card} flex flex-col justify-center gap-1.5 px-3.5 py-2 ${stage ? "" : "border-dashed"} ${stage && stage.id === asked ? "border-primary shadow-[0_0_0_1px_var(--accent)]" : ""}`} style={at(box)}>
          <h2 className="line-clamp-2 flex-none text-[15px] font-semibold leading-[1.4]">{stage?.name ?? noStage}</h2>
          {of.all > 0 && !truncated && <span aria-hidden="true" className="flex h-1.5 flex-none overflow-hidden rounded-[3px]">{pilesInOrder.map(place => of.at[place] > 0 && <span key={place} className={`h-1.5 border-y ${mark[place]}`} style={{ width: `${100 * of.at[place] / (of.all + of.at.cancelled)}%` }} />)}</span>}
          <span className="flex justify-between gap-2 text-caption tabular-nums text-muted-foreground"><span>{stage?.dueOn?.slice(5) ?? ""}</span><span>{counted(of.all, truncated)}</span></span>
        </div>
        {tasks.map(({ task, box: place }) => {
          // The place is written here, so what the end of the line would say of it again is left out.
          const status = placeOf(task), end = beside(task, now), time = end === status ? "" : end, here = task.id === chosen;
          return (
            <button key={task.id} type="button" data-task={task.id} data-on={on?.has(task.id) ? "" : undefined} aria-pressed={here} onClick={() => onTask(task)}
              className={`${card} goal-card flex flex-col justify-center gap-1.5 px-3.5 text-left ${here ? "border-primary shadow-[0_0_0_1px_var(--accent)]" : "hover:border-text-secondary"}`} style={at(place)}>
              <span className="line-clamp-2 text-[14.5px] font-semibold leading-[1.4]">{task.title}</span>
              <span className={`flex items-center gap-[7px] text-label ${ink[pileColourOf(task)]}`}><span aria-hidden="true" className={`size-2 flex-none rounded-[2px] border-[1.5px] ${mark[pileColourOf(task)]}`} /><span className="flex-none">{status}</span><span className="min-w-0 flex-1 truncate text-right text-caption tabular-nums text-text-secondary">{time}</span></span>
            </button>
          );
        })}
      </section>
    ))}
    {drawn.after && <Beside ghost={drawn.after} truncated={truncated} onGoal={onGoal} />}
  </>;
});
