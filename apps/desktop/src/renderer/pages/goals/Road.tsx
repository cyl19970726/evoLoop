/** 走到哪 as it is drawn (canvas board GoalDone): each goal's line with its stations, its own card, and under all of it those at their end. */
import { memo } from "react";
import { Check, ChevronRight } from "lucide-react";
import { figure, goalTitle, watched, type GoalMap, type GoalMeasure } from "../../../shared/goal-map";
import { ask } from "../../data/hooks";
import { lineAt, roadSummary, type RoadDrawing, type RoadRow, type StationState } from "./stations";
import { at, card } from "./Whole";

const tone: Record<StationState, string> = { achieved: "text-(--role-green)", partial: "text-running", counting: "text-text-secondary", missed: "text-destructive", other: "text-text-secondary" };
const dot: Record<StationState, string> = { achieved: "border-(--role-green) bg-(--role-green)", partial: "border-running goal-half", counting: "border-text-secondary bg-background", missed: "border-destructive bg-background", other: "border-text-secondary bg-background" };
/** The states the head of the page counts and the foot names, with their marks. */
export const namedStates = [["achieved", "达成", "border-(--role-green) bg-(--role-green)"], ["partial", "部分达成", "border-running bg-running"], ["counting", "统筹在数", "border-text-secondary"]] as const;

/** Where a number was read: a sentence, or an address that opens. */
export function Source({ words }: { words: string }) {
  return /^https?:\/\/\S+$/.test(words)
    ? <button type="button" title={words} onClick={() => void ask("external.open", { url: words })} className="flex max-w-full items-center gap-1 rounded-sm text-left hover:underline"><span className="truncate">{words}</span><ChevronRight size={14} aria-hidden="true" className="flex-none" /></button>
    : <span title={words} className="block truncate">{words}</span>;
}

const sparkSize = { w: 92, h: 36 }, edge = 3;
/** The readings as a line, each as far along as its day, and what is wanted as a dashed one. */
function Spark({ held }: { held: GoalMeasure }) {
  const { readings, target } = held, days = readings.map(item => Date.parse(item.readOn)), from = days[0]!, span = days.at(-1)! - from;
  const values = readings.map(item => item.value), low = Math.min(target, ...values), tall = Math.max(target, ...values) - low || 1;
  const x = (n: number) => edge + (sparkSize.w - 2 * edge) * (span ? (days[n]! - from) / span : n / (readings.length - 1));
  const y = (value: number) => sparkSize.h - edge - (sparkSize.h - 2 * edge) * (value - low) / tall;
  return (
    <svg role="img" aria-label={`读到过 ${readings.length} 次，最早 ${figure(values[0]!)}，最近 ${figure(values.at(-1)!)}，要到 ${figure(target)}`} width={sparkSize.w} height={sparkSize.h} className="flex-none" fill="none">
      <line x1={edge} x2={sparkSize.w - edge} y1={y(target)} y2={y(target)} stroke="var(--text-muted)" strokeDasharray="3 3" />
      <polyline points={values.map((value, n) => `${x(n)},${y(value)}`).join(" ")} stroke="var(--running)" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx={x(values.length - 1)} cy={y(values.at(-1)!)} r="2.5" fill="var(--running)" />
    </svg>
  );
}

const press = "flex h-[30px] flex-none items-center whitespace-nowrap rounded-md px-3 text-label transition-colors duration-150 hover:bg-selected";
interface Presses { onGoal: (goalId: string) => void; onStation: (goalId: string, stageId: string) => void; onNumbers: (goalId: string) => void; /** Absent: there is nobody to say it to. */ onWrong: ((goalId: string) => void) | undefined }

function GoalCard({ map, row, onGoal, onNumbers, onWrong }: { map: GoalMap; row: RoadRow } & Omit<Presses, "onStation">) {
  const { goal, stations } = row.road, name = goalTitle(goal), seen = watched(map, goal), held = seen?.set ? goal.measure : null, sum = roadSummary(row.road);
  return (
    <section aria-label={name} className={`${card} flex flex-col gap-2 overflow-hidden border-text-secondary p-4`} style={at(row.card)}>
      <h2 className="flex-none text-[17px] font-semibold leading-[1.45]"><button type="button" title={name} onClick={() => onGoal(goal.id)} className="line-clamp-2 rounded-sm text-left hover:underline">{name}</button></h2>
      {seen && <p title={seen.set ? seen.target : undefined} className="line-clamp-3 flex-none leading-[1.55]"><span className="text-muted-foreground">要到：</span>{seen.set ? seen.target : <span className="text-text-secondary">还没定看哪个数</span>}</p>}
      {seen?.set && <div className="flex flex-none items-end justify-between gap-2">
        <span className="min-w-0 truncate leading-[1.2]"><span className="text-muted-foreground">现在：</span>{seen.now ? <><b className="text-[26px] font-semibold tabular-nums">{seen.now.amount}</b>{seen.now.unit && <span> {seen.now.unit}</span>}</> : "还没读过"}</span>
        {held && held.readings.length > 1 && <Spark held={held} />}
      </div>}
      {held?.unreadDays && <p className="flex-none text-label text-text-secondary">{held.unreadDays} 天没读了</p>}
      {seen?.set && seen.now && <div className="min-w-0 flex-none text-label leading-[1.5] text-text-secondary"><p>{seen.now.on}读的</p><Source words={seen.now.source} /></div>}
      <p className={`mt-auto flex-none text-label ${sum.late ? "text-destructive" : "text-text-secondary"}`}>{sum.words}</p>
      <span className="flex flex-none gap-1.5">
        {held?.readings.length ? <button type="button" onClick={() => onNumbers(goal.id)} className={`${press} border border-line-strong`}>看这些数</button>
          : stations.length > 0 && <button type="button" onClick={() => onGoal(goal.id)} className={`${press} border border-line-strong`}>看这 {stations.length} 站</button>}
        {held && onWrong && <button type="button" onClick={() => onWrong(goal.id)} className={`${press} text-text-secondary`}>写得不对</button>}
      </span>
    </section>
  );
}

export const Road = memo(function Road({ map, drawn, sees, lit, onGoal, onStation, onNumbers, onWrong }: { map: GoalMap; drawn: RoadDrawing; /** What a station is to show. */ sees: (stageId: string) => string | null; lit: StationState | null } & Presses) {
  return <>
    {drawn.rows.map(row => {
      const { road: { goal }, line, marker } = row, top = line.y - lineAt;
      return (
        <div key={goal.id}>
          <GoalCard map={map} row={row} onGoal={onGoal} onNumbers={onNumbers} onWrong={onWrong} />
          <span aria-hidden="true" className="goal-road absolute rounded" style={at(line)} />
          <span aria-hidden="true" className="absolute rounded bg-(--role-green)" style={at({ ...line, w: row.done })} />
          {marker !== null && <>
            <span className="absolute flex h-[30px] w-[88px] items-center justify-center rounded-md bg-ink text-[13.5px] font-semibold text-on-ink" style={{ left: Math.max(line.x - 2, marker - 44), top: top + 20 }}>现在在这</span>
            <span aria-hidden="true" className="absolute h-[38px] w-0.5 bg-ink" style={{ left: marker - 1, top: top + 50 }} />
          </>}
          {row.stations.map(({ station: { stage, state, words }, node, card: box }) => {
            const see = sees(stage.id);
            return (
              <div key={stage.id}>
                <span aria-hidden="true" className={`absolute flex size-7 items-center justify-center rounded-full border-[3px] text-background shadow-[0_0_0_5px_var(--background)] ${dot[state]}`} style={{ left: node - 14, top: line.y - 10 }}>{state === "achieved" && <Check size={14} strokeWidth={3} />}</span>
                <button type="button" data-on={lit === state ? "" : undefined} aria-label={`${stage.name}，${words}${stage.current ? "，现在在这" : ""}`} onClick={() => onStation(goal.id, stage.id)}
                  className={`${card} goal-card flex flex-col gap-[7px] overflow-hidden px-2.5 py-[11px] text-left hover:border-text-secondary`} style={at(box)}>
                  <span className={`flex-none truncate text-label ${tone[state]}`}>{words}</span>
                  <span title={stage.name} className="line-clamp-3 flex-none text-[14.5px] font-semibold leading-[1.45]">{stage.name}</span>
                  {see && <span title={see} className="line-clamp-3 text-label leading-[1.55] text-text-secondary">要看到：{see}</span>}
                  <span className="mt-auto flex-none text-caption tabular-nums text-muted-foreground">{stage.dueOn?.slice(5) ?? ""}</span>
                </button>
              </div>
            );
          })}
        </div>
      );
    })}
    <section aria-label="走到终点的目标" className="absolute flex flex-wrap content-center items-center gap-x-3.5 gap-y-1 overflow-hidden whitespace-nowrap rounded-lg border border-dashed border-line-strong px-[18px] text-text-secondary" style={at(drawn.strip)}>
      <b className="flex-none font-semibold text-foreground">走到终点的目标</b>
      {drawn.reached.length ? drawn.reached.map(({ goal }) => <button key={goal.id} type="button" onClick={() => onGoal(goal.id)} title={goalTitle(goal)} className="max-w-[220px] flex-none truncate rounded-sm hover:underline">{goalTitle(goal)}</button>) : <span>还没有</span>}
    </section>
  </>;
});
