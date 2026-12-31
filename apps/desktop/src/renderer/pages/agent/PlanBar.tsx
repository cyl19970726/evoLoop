/**
 * The strip that stands on the box (board 144): 环环 at its left, the step under way with what its hands are at under it, and a square a step;
 * pressed, the steps unfold upward, half of the conversation at most. One element from start to end, so nothing above moves as the words and the
 * drawing change (board 145). What did not go through, or is not known, is said on its second line, one sentence at a time (said.ts). A stop takes
 * the row over (Stopped.tsx), in the same frame.
 */
import { Fragment, useRef } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ReactNode } from "react";
import type { OwnSessionHelper } from "@evoloop/contracts/own-sessions";
import { Buddy } from "./Buddy";
import type { PlanStep, StepTimes } from "./plan";
import { duration } from "./rows";
import { figure, useElapsed } from "./Running";
import type { Line } from "./line";
import { moods, type Doing } from "./WorkingLine";

export interface AtWork { state: Doing; doing: string; target: string; /** When the command it names began; null: no command, or not known. */ since: string | null; /** Something asked for did not get done: a list ticked off to the end does not say over it that all is done. */ amiss?: true }
export interface Listed { steps: PlanStep[]; times: StepTimes }

/** A square a step, up to this many; more are counted in figures. */
const mostSquares = 8;

/** The frame on the box, as wide as the box. Unfolded it takes half of what it shares with the conversation at most, and in a small window gives way down to its row. */
export function Dock({ unfolded, children }: { unfolded: boolean; children: ReactNode }) {
  return (
    <div data-dock="" className={`mx-auto flex w-full max-w-[1192px] flex-none flex-col px-7 pb-1 ${unfolded ? "max-h-[50%] min-h-14" : ""}`}>
      <div className="flex min-h-0 flex-col rounded-lg border border-border bg-raised">{children}</div>
    </div>
  );
}

/** The second line where something did not go through, or is not known. */
export function SaidLine({ said }: { said: Line }) {
  return <span role={said.tone === "quiet" ? "status" : "alert"} className={`block text-caption [overflow-wrap:anywhere] ${said.tone === "bad" ? "text-destructive" : "text-text-secondary"}`}>{said.words}</span>;
}

/** `asked`: what waits for the person, in its words. `began`: when the Turn under way began. `note`: what stands on the second line when it has nothing else. */
/** A helper: what it was asked, how it got on, and how long it took. */
/** `unlisted`: the service lists them no longer, so one last seen at work is over, and how it ended was not read. */
function Helper({ one, unlisted }: { one: OwnSessionHelper; unlisted: boolean }) {
  const working = one.state === "working" && !unlisted;
  const ran = useElapsed(working ? one.startedAt : null);
  const how = one.state === "working" ? unlisted ? "结束了" : "在干" : one.state === "done" ? "交了" : one.state === "stopped" ? "停了" : one.problem ?? "没办成";
  const dot = working ? "bg-running" : { working: "bg-idle", done: "bg-(--role-green)", failed: "bg-destructive", stopped: "bg-idle" }[one.state];
  return (
    <li className="flex items-center gap-3 py-1 pl-10 pr-4 text-label">
      <i aria-hidden="true" className={`size-2 flex-none rounded-full ${dot}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-text-secondary" title={one.asked ?? undefined}>{one.asked ?? "帮手"}</span>
        <span className={`block truncate text-caption ${one.state === "failed" ? "text-destructive" : "text-muted-foreground"}`} title={one.problem}>{how}</span>
      </span>
      <span className="flex-none text-caption tabular-nums text-muted-foreground">{working ? ran : one.endedAt ? duration(Math.max(0, Date.parse(one.endedAt) - Date.parse(one.startedAt))) : ""}</span>
    </li>
  );
}
const Helpers = ({ list, unlisted }: { list: readonly OwnSessionHelper[]; unlisted: boolean }) => <ul aria-label="帮手">{list.map(one => <Helper key={one.id} one={one} unlisted={unlisted} />)}</ul>;

/** `helpers`: those it opened, listed under the step it is on. `tally`: what stands under the title while they are at work. `action`: a button in the row. */
export function PlanBar({ at, plan, asked, began, over, open, toggle, said = null, note = null, helpers, unlisted = false, tally = null, action = null }: { at: AtWork; plan: Listed | null; asked: string; began: string | null; /** Its Turn is over and helpers go on: no step is under way. */ over: boolean; open: boolean; toggle: () => void; said?: Line | null; note?: string | null; helpers?: readonly OwnSessionHelper[] | undefined; unlisted?: boolean; tally?: string | null; action?: ReactNode }) {
  const steps = plan?.steps ?? [], count = steps.length;
  const all = count > 0 && steps.every(step => step.state === "completed"), finished = steps.filter(step => step.state === "completed").length;
  const under = steps.findIndex(step => step.state === "inProgress");
  // The one it is on: the one it says it is on, else the first not done.
  const on = under >= 0 ? under : steps.findIndex(step => step.state !== "completed");
  const waiting = at.state === "waiting", done = at.state === "done", many = helpers?.length ?? 0, unfolds = count > 0 || many > 0, unfolded = open && unfolds;
  // How long it has been thinking is part of the words: there is nothing else to say of it. With no thought to time it by, from when it was seen to begin.
  const seen = useRef<string | null>(null);
  if (at.state !== "thinking") seen.current = null; else seen.current ??= new Date().toISOString();
  const thought = useElapsed(at.state === "thinking" ? at.since ?? seen.current : null);
  const activity = at.target ? `${at.doing} ${at.target}` : at.doing;
  const step = done || over || on < 0 ? undefined : steps[on];
  const first = done ? all && !at.amiss ? `${count} 步都做完了` : at.doing : waiting ? step?.words ?? at.doing : step?.words ?? activity;
  const second = tally ?? (done ? note ?? "" : waiting ? asked ? `等你答：${asked}` : step ? at.doing : "" : step ? activity : "");
  // Unfolded, the step is in the list: the row says the rest alone.
  const [title, below] = unfolded && count > 0 && second ? [second, ""] : [first, second];
  const ran = useElapsed(at.state === "thinking" ? null : at.since), sinceBegan = useElapsed(!count && at.state === "writing" ? began : null);
  const from = unfolded && !over && under >= 0 ? plan!.times.from[under] ?? null : null;
  const spent = useElapsed(from === null ? null : new Date(from).toISOString());
  // Done while this was looked at: 环环 settles down. Done before: it is found at rest.
  const worked = useRef(false);
  if (!done) worked.current = true;
  const square = (each: PlanStep, index: number) => each.state === "completed" ? "bg-(--role-green)"
    : !done && index === on && waiting ? "bg-warning" : !done && !over && each.state === "inProgress" ? "bg-running" : "border-[1.5px] border-idle";
  const Chevron = unfolded ? ChevronDown : ChevronUp;
  // The seconds are drawn and not told: a reader of the screen would hear the words again at each.
  const timed = (words: string) => thought && words === activity ? <>{words}<span aria-hidden="true">，{thought}</span></> : words;
  return (
    <Dock unfolded={unfolded}>
        {unfolded && <div className="grid min-h-0 grid-rows-[1fr] border-b border-border transition-[grid-template-rows] duration-200 motion-reduce:transition-none starting:grid-rows-[0fr]">
          {count === 0 ? <div tabIndex={0} className="min-h-0 overflow-y-auto py-2"><Helpers list={helpers!} unlisted={unlisted} /></div>
          : <ol aria-label="计划的步子" tabIndex={0} className="min-h-0 overflow-y-auto py-2">
            {steps.map((each, index) => {
              const took = each.state === "completed" ? plan!.times.ms[index] ?? null : null;
              return (
                <Fragment key={index}>
                <li className="flex min-h-8 items-center gap-3 px-4 text-label">
                  <i aria-hidden="true" className={`size-3 flex-none rounded-[2px] ${square(each, index)}`} />
                  <span className="sr-only">{each.state === "completed" ? "完成" : each.state === "inProgress" ? done || over ? "没做完" : "进行中" : "未开始"}：</span>
                  <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] ${index === on && !done ? "font-semibold text-foreground" : "text-text-secondary"}`}>{each.words}</span>
                  <span className="flex-none text-caption tabular-nums text-muted-foreground">{took !== null ? duration(took) : index === under && !done && !over ? spent : ""}</span>
                </li>
                {many > 0 && index === (on < 0 ? count - 1 : on) && <li><Helpers list={helpers!} unlisted={unlisted} /></li>}
                </Fragment>
              );
            })}
          </ol>}
        </div>}
        <div data-doing={at.state} className="relative flex min-h-14 flex-none items-center gap-3 pl-3 pr-4">
          <Buddy mood={moods[at.state]} still={!worked.current} />
          <div className="min-w-0 flex-1 py-1">
            <p role="status">
              <span className={`block truncate text-label font-semibold ${unfolded && waiting && second ? "text-warning" : ""}`}>{timed(title)}</span>
              {!said && below && <span className={`block truncate text-caption ${waiting ? "text-warning" : "text-text-secondary"}`}>{timed(below)}</span>}
            </p>
            {said && <SaidLine said={said} />}
          </div>
          {(ran || sinceBegan) && <span aria-hidden="true" className={`${figure} text-muted-foreground`}>{ran || sinceBegan}</span>}
          {action && <span className="relative z-10 flex flex-none">{action}</span>}
          {unfolds && <>
            {count > 0 && <span role="img" aria-label={`计划 ${count} 步，做完 ${finished} 步`} className="flex flex-none items-center gap-1">
              {count <= mostSquares ? steps.map((each, index) => <i key={index} data-step={each.state} className={`size-3 rounded-[2px] ${square(each, index)}`} />)
                : <span className="text-label tabular-nums text-text-secondary">{on < 0 ? count : on + 1} / {count}</span>}
            </span>}
            <Chevron size={16} aria-hidden="true" className="flex-none text-text-secondary" />
            {/* The whole row is pressed; the words in it stay the status, not the name of a button. */}
            <button type="button" aria-expanded={unfolded} aria-label={`${unfolded ? "收起" : "展开"}${count > 0 ? "计划" : "帮手"}`} title={[first, second].filter(Boolean).join("\n")} onClick={toggle} className="absolute inset-0 rounded-lg hover:bg-selected/40" />
          </>}
        </div>
    </Dock>
  );
}
