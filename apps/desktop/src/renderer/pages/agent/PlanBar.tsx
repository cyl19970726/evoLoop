/**
 * The strip that stands on the box (board 144): 环环 at its left, the step under way with what its hands are at under it, and a square a step;
 * pressed, the steps unfold upward, half of the conversation at most. One element from start to end, so nothing above moves as the words and the
 * drawing change. A stop is said on its card, not here. What more is to hang on it (board 145) goes above the row, where the steps unfold.
 */
import { useRef } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Buddy } from "./Buddy";
import type { PlanStep, StepTimes } from "./plan";
import { duration } from "./rows";
import { figure, useElapsed } from "./Running";
import { moods, type Doing } from "./WorkingLine";

export interface AtWork { state: Doing; doing: string; target: string; /** When the command it names began; null: no command, or not known. */ since: string | null }
export interface Listed { steps: PlanStep[]; times: StepTimes }

/** A square a step, up to this many; more are counted in figures. */
const mostSquares = 8;

/** `asked`: what waits for the person, in its words. `began`: when the Turn under way began. */
export function PlanBar({ at, plan, asked, began, over, open, toggle }: { at: AtWork; plan: Listed | null; asked: string; began: string | null; /** Its Turn is over and helpers go on: no step is under way. */ over: boolean; open: boolean; toggle: () => void }) {
  const steps = plan?.steps ?? [], count = steps.length;
  const all = count > 0 && steps.every(step => step.state === "completed"), finished = steps.filter(step => step.state === "completed").length;
  const under = steps.findIndex(step => step.state === "inProgress");
  // The one it is on: the one it says it is on, else the first not done.
  const on = under >= 0 ? under : steps.findIndex(step => step.state !== "completed");
  const waiting = at.state === "waiting", done = at.state === "done", unfolded = open && count > 0;
  const activity = at.target ? `${at.doing} ${at.target}` : at.doing;
  const step = done || over || on < 0 ? undefined : steps[on];
  const first = done ? all ? `${count} 步都做完了` : at.doing : waiting ? step?.words ?? at.doing : step?.words ?? activity;
  const second = done ? "" : waiting ? asked ? `等你答：${asked}` : step ? at.doing : "" : step ? activity : "";
  // Unfolded, the step is in the list: the row says the rest alone.
  const [title, below] = unfolded && second ? [second, ""] : [first, second];
  const ran = useElapsed(at.since), sinceBegan = useElapsed(!count && (at.state === "thinking" || at.state === "writing") ? began : null);
  const from = unfolded && !over && under >= 0 ? plan!.times.from[under] ?? null : null;
  const spent = useElapsed(from === null ? null : new Date(from).toISOString());
  // Done while this was looked at: 环环 settles down. Done before: it is found at rest.
  const worked = useRef(false);
  if (!done) worked.current = true;
  const square = (each: PlanStep, index: number) => each.state === "completed" ? "bg-(--role-green)"
    : !done && index === on && waiting ? "bg-warning" : !done && !over && each.state === "inProgress" ? "bg-running" : "border-[1.5px] border-idle";
  const Chevron = unfolded ? ChevronDown : ChevronUp;
  // Unfolded it takes half of what it shares with the conversation at most, and in a small window gives way down to its row.
  return (
    <div data-dock="" className={`mx-auto flex w-full max-w-[1192px] flex-none flex-col px-7 pb-1 ${unfolded ? "max-h-[50%] min-h-14" : ""}`}>
      <div className="flex min-h-0 flex-col rounded-lg border border-border bg-raised">
        {unfolded && <div className="grid min-h-0 grid-rows-[1fr] border-b border-border transition-[grid-template-rows] duration-200 motion-reduce:transition-none starting:grid-rows-[0fr]">
          <ol aria-label="计划的步子" tabIndex={0} className="min-h-0 overflow-y-auto py-2">
            {steps.map((each, index) => {
              const took = each.state === "completed" ? plan!.times.ms[index] ?? null : null;
              return (
                <li key={index} className="flex min-h-8 items-center gap-3 px-4 text-label">
                  <i aria-hidden="true" className={`size-3 flex-none rounded-[2px] ${square(each, index)}`} />
                  <span className="sr-only">{each.state === "completed" ? "完成" : each.state === "inProgress" ? done || over ? "没做完" : "进行中" : "未开始"}：</span>
                  <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${index === on && !done ? "font-semibold text-foreground" : "text-text-secondary"}`}>{each.words}</span>
                  <span className="flex-none text-caption tabular-nums text-muted-foreground">{took !== null ? duration(took) : index === under && !done && !over ? spent : ""}</span>
                </li>
              );
            })}
          </ol>
        </div>}
        <div data-doing={at.state} className="relative flex h-14 flex-none items-center gap-3 pl-3 pr-4">
          <Buddy mood={moods[at.state]} still={!worked.current} />
          <p role="status" className="min-w-0 flex-1">
            <span className={`block truncate text-label font-semibold ${unfolded && waiting && second ? "text-warning" : ""}`}>{title}</span>
            {below && <span className={`block truncate text-caption ${waiting ? "text-warning" : "text-text-secondary"}`}>{below}</span>}
          </p>
          {(ran || sinceBegan) && <span aria-hidden="true" className={`${figure} text-muted-foreground`}>{ran || sinceBegan}</span>}
          {count > 0 && <>
            <span role="img" aria-label={`计划 ${count} 步，做完 ${finished} 步`} className="flex flex-none items-center gap-1">
              {count <= mostSquares ? steps.map((each, index) => <i key={index} data-step={each.state} className={`size-3 rounded-[2px] ${square(each, index)}`} />)
                : <span className="text-label tabular-nums text-text-secondary">{on < 0 ? count : on + 1} / {count}</span>}
            </span>
            <Chevron size={16} aria-hidden="true" className="flex-none text-text-secondary" />
            {/* The whole row is pressed; the words in it stay the status, not the name of a button. */}
            <button type="button" aria-expanded={unfolded} aria-label={unfolded ? "收起计划" : "展开计划"} title={[first, second].filter(Boolean).join("\n")} onClick={toggle} className="absolute inset-0 rounded-lg hover:bg-selected/40" />
          </>}
        </div>
      </div>
    </div>
  );
}
