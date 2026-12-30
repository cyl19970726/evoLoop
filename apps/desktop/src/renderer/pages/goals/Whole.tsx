/** The whole (canvas board Goals): the goals, their Tasks a square each, and where they stand. */
import { ChevronRight } from "lucide-react";
import { memo, useState, type KeyboardEvent } from "react";
import { goalTitle, pileNames, placeNames, watched, watchedLine, type GoalMap, type GoalMapTask, type Pile } from "../../../shared/goal-map";
import { since } from "../today/order";
import { curve, square, type Box, type Numbers, type Overview } from "./layout";
import { counted, mark, noGoal, pileColourOf, placeOf, stroke } from "./look";

export const at = ({ x, y, w, h }: Box) => ({ left: x, top: y, width: w, height: h });
export const card = "absolute rounded-lg border border-line-strong bg-card";

/** Used, handed over, and what is left, as parts of one line. Not all read: of what they are parts is not known. */
export function Bar({ numbers: { used, handedOver, all }, truncated }: { numbers: Numbers; truncated: boolean }) {
  return truncated ? null : (
    <span role="img" aria-label={`${all} 件，真用过 ${used} 件，交了 ${handedOver} 件`} className="flex h-[7px] flex-none overflow-hidden rounded-[3px] bg-line-strong">
      {all > 0 && <><span className="bg-(--role-green)" style={{ width: `${100 * used / all}%` }} /><span className="goal-stripes" style={{ width: `${100 * handedOver / all}%` }} /></>}
    </span>
  );
}
/** The line under a goal. `behind`: written in red, by the one rule in docs/architecture/goal-map.md, "目标落后". */
export function said({ used, handedOver, all }: Numbers, truncated: boolean, ofGoal: boolean): { words: string; behind: boolean } {
  if (truncated) return { words: all ? `${used ? `真用过至少 ${used}，` : ""}共至少 ${all}` : "没读到它的任务", behind: false };
  if (!all) return { words: "还没有任务", behind: false };
  const given = used + handedOver;
  // Not a new goal with little handed over yet, and never the line of those without a goal.
  if (ofGoal && given >= 5 && used * 2 < given) return { words: `交了 ${given} 件，真用过 ${used} 件`, behind: true };
  return { words: used ? `真用过 ${used}，交了 ${handedOver}，共 ${all}` : `${all} 件，还没有一件真用过`, behind: false };
}
/** What is written at the end of a line about a Task, listed under the name of its place: who it waits for, or since when it stands there. */
export const beside = (task: GoalMapTask, now: number): string => {
  const long = task.since ? since(task.since, now) : "", words = placeOf(task);
  if (task.place === "waiting_other" && task.waitingOn) return `等${task.waitingOn}${long ? ` ${long}` : ""}`;
  // Under 放着没动 the name it is listed under says nothing of where it stands.
  if (task.stale) return `${words}${long ? ` ${long}` : ""}`;
  // The line's own word only where it says more than the name it is listed under.
  return words !== placeNames[task.place] && !task.closed ? words : long;
};

type Placed = Overview["rows"][number]["squares"];
/** Where an arrow leads from one square: along the rows as they are read, or to the nearest one of the row above or below; at an end it stays. Null: not a key for this. */
function toward(squares: Placed, from: number, key: string): number | null {
  if (key === "ArrowLeft" || key === "ArrowRight") return Math.max(0, Math.min(squares.length - 1, from + (key === "ArrowLeft" ? -1 : 1)));
  if (key === "Home" || key === "End") return key === "Home" ? 0 : squares.length - 1;
  if (key !== "ArrowUp" && key !== "ArrowDown") return null;
  const here = squares[from]!, sign = key === "ArrowUp" ? -1 : 1;
  const far = (n: number) => [(squares[n]!.y - here.y) * sign, Math.abs(squares[n]!.x - here.x)] as const;
  return squares.map((_, n) => n).filter(n => far(n)[0] > 0).sort((a, b) => far(a)[0] - far(b)[0] || far(a)[1] - far(b)[1])[0] ?? from;
}
/** A goal's squares are one stop for Tab: the arrows go among them, and Tab comes back to the one last on. With Shift the arrows still move the canvas. */
function Squares({ squares, on, onTask, onHover }: { squares: Placed; on: ReadonlySet<string> | null; onTask: (task: GoalMapTask) => void; onHover: (task: GoalMapTask | null, on: Element | null) => void }) {
  const [last, setLast] = useState<string | null>(null), stop = squares.some(item => item.task.id === last) ? last : squares[0]?.task.id;
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, from: number) => {
    const to = event.shiftKey || event.metaKey || event.ctrlKey || event.altKey ? null : toward(squares, from, event.key);
    if (to === null) return;
    event.preventDefault();
    event.currentTarget.parentElement!.querySelector<HTMLElement>(`[data-task="${squares[to]!.task.id}"]`)!.focus({ preventScroll: true });
  };
  return <>{squares.map(({ task, x, y }, n) => (
    <button key={task.id} type="button" data-task={task.id} data-on={on?.has(task.id) ? "" : undefined} aria-label={`${task.title}，${placeOf(task)}`} tabIndex={task.id === stop ? 0 : -1}
      onFocus={() => setLast(task.id)} onKeyDown={event => keyDown(event, n)} onClick={() => onTask(task)} onPointerEnter={event => onHover(task, event.currentTarget)} onPointerLeave={() => onHover(null, null)}
      className={`goal-square absolute rounded-[3px] border-[1.5px] ${mark[pileColourOf(task)]}`} style={{ left: x, top: y, width: square, height: square }} />
  ))}</>;
}

export const Whole = memo(function Whole({ map, drawn, all, truncated, now, on, onGoal, onTask, onList, onHover }: {
  map: GoalMap; drawn: Overview; /** Without a number when not all were read. */ all: number; truncated: boolean; now: number; /** Lit up. */ on: ReadonlySet<string> | null;
  onGoal: (goalId: string | null) => void; onTask: (task: GoalMapTask) => void; /** All of a pile, as a list. */ onList: (place: Pile) => void; onHover: (task: GoalMapTask | null, on: Element | null) => void;
}) {
  const head = "absolute text-label text-muted-foreground";
  return <>
    <svg aria-hidden="true" width="1" height="1" className="absolute left-0 top-0 overflow-visible" fill="none">
      {drawn.stems.map(line => <path key={line.key} d={curve(line)} stroke="var(--border-strong)" strokeWidth={line.width} />)}
      {drawn.lines.map(line => <path key={line.key} className="goal-line" d={curve(line)} stroke={stroke[line.place!]} strokeWidth={line.width} strokeOpacity={line.place === "waiting_you" || line.place === "rework" ? .75 : .5} />)}
    </svg>
    <span className={head} style={at(drawn.heads.goals)}>目标</span>
    <span className={head} style={at(drawn.heads.tasks)}>任务{truncated ? "" : `，${all} 件`}</span>
    <span className={head} style={at(drawn.heads.places)}>停在哪</span>
    <div className="absolute rounded-[10px] border border-line-strong bg-background/60" style={at(drawn.frame)} />
    {drawn.rows.map(({ goal, card: box, tasksBox, squares, shown, numbers }) => {
      const words = said(numbers, truncated, !!goal), name = goal ? goalTitle(goal) : noGoal, number = goal ? watched(map, goal) : null;
      return (
        <section key={goal?.id ?? ""} aria-label={name}>
          <button type="button" data-goal={goal?.id ?? ""} aria-label={`看这个目标：${name}`} onClick={() => onGoal(goal?.id ?? null)} className={`${card} flex flex-col justify-center gap-[7px] px-3.5 py-2 text-left transition-colors duration-150 hover:border-text-secondary ${goal ? "" : "border-dashed"}`} style={at(box)}>
            <span className="line-clamp-2 flex-none text-[15px] font-semibold leading-[1.4]">{name}</span>
            <Bar numbers={numbers} truncated={truncated} />
            <span className={`truncate text-label ${words.behind ? "text-destructive" : "text-text-secondary"}`}>{words.words}</span>
            {number && <span title={watchedLine(number)} className="truncate text-label text-muted-foreground">{watchedLine(number)}</span>}
          </button>
          <div className={card} style={at(tasksBox)} />
          {(numbers.all > 0 || truncated) && <span className="absolute text-label text-text-secondary" style={{ left: tasksBox.x + 14, top: (squares[0]?.y ?? tasksBox.y + tasksBox.h / 2 + 18) - 28, width: 160 }}>{counted(shown, truncated)}任务</span>}
          <Squares squares={squares} on={on} onTask={onTask} onHover={onHover} />
        </section>
      );
    })}
    {drawn.places.map(({ place, box, count, rows, left }) => (
      <section key={place} aria-label={`${pileNames[place]} ${counted(count, truncated)}`} className={`${card} flex flex-col px-3.5 py-2 ${place === "waiting_you" && count ? "border-warning" : ""}`} style={at(box)}>
        <h2 className="flex h-6 flex-none items-center gap-2 text-[14.5px] font-semibold">
          <span aria-hidden="true" className={`size-[9px] flex-none rounded-[2px] border-[1.5px] ${mark[place]}`} /><span className="flex-1 whitespace-nowrap">{pileNames[place]}</span>
          {place === "stale" && rows[0]?.since && <span className="text-label font-normal tabular-nums text-text-secondary">最久 {since(rows[0].since, now)}</span>}<span className="text-label font-normal tabular-nums text-text-secondary">{counted(count, truncated)}</span>
        </h2>
        {place === "used" && !truncated && <span aria-hidden="true" className="mt-1.5 flex h-1.5 overflow-hidden rounded-[3px] bg-line-strong"><span className="bg-(--role-green)" style={{ width: `${all ? 100 * count / all : 0}%` }} /></span>}
        {rows.map(task => (
          <button key={task.id} type="button" onClick={() => onTask(task)} className="group -mx-1.5 flex h-6 flex-none items-center gap-2.5 rounded-sm px-1.5 text-left text-[13.5px] text-text-secondary hover:bg-selected hover:text-foreground">
            <span className="min-w-0 flex-1 truncate">{task.title}</span><span className="max-w-[45%] flex-none truncate text-caption tabular-nums text-muted-foreground">{beside(task, now)}</span>
          </button>
        ))}
        {left > 0 && <button type="button" aria-label={`在列表里看全部${pileNames[place]}`} onClick={() => onList(place)} className="-mx-1.5 flex h-6 flex-none items-center rounded-sm px-1.5 text-left text-label hover:bg-selected">还有{truncated ? "" : " "}{counted(left, truncated)}<ChevronRight size={14} aria-hidden="true" className="flex-none" /></button>}
      </section>
    ))}
  </>;
});
