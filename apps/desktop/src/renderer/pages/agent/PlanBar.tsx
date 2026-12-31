/**
 * The strip that stands on the box (board 144): 环环 at its left, the step under way with what its hands are at under it, and a square a step;
 * pressed, the steps unfold upward, half of the conversation at most. One element from start to end, so nothing above moves as the words and the
 * drawing change (board 145). What did not go through, or is not known, is said on its second line, one sentence at a time (said.ts). A stop takes
 * the row over (Stopped.tsx), in the same frame.
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import type { OwnSessionHelper } from "@evoloop/contracts/own-sessions";
import { Buddy } from "./Buddy";
import type { PlanStep, StepTimes } from "./plan";
import { duration } from "./rows";
import { useElapsed } from "./Running";
import type { Line } from "./line";
import { moods, type Doing } from "./WorkingLine";
import { hop } from "../session/landing";
import { plainCodeText } from "./Markdown";

export interface AtWork { state: Doing; doing: string; target: string; /** When the command it names, or the thought, began; null: not known. */ since: string | null; /** It is what it is doing, not whose turn it is: how long it has been at it is said after it. */ timed?: boolean; noTime?: true; /** Something asked for did not get done: a list ticked off to the end does not say over it that all is done. */ amiss?: true; /** Its own second line, where what is said is not of a step of its plan. */ sub?: string }
export interface Listed { steps: PlanStep[]; times: StepTimes }

/** A square a step, up to this many; more are counted in figures. */
const mostSquares = 8;
/** A thing it does is said this long at least, so that a run of short ones does not flicker. */
const stayMs = 1_000;
/** At the same thing for so long, how long follows it; that it thinks, from the start. */
const longMs = 10_000;

/** The thing to say now. One thing it does holds its place for a moment before the next; a question, and that it is done, do not wait, nor
 * anything where `now`: what stands beside it has changed already. */
function useStays(given: AtWork, now: boolean): AtWork {
  const keyOf = (at: AtWork) => `${at.state}\n${at.doing}\n${at.target}`, going = (at: AtWork) => at.state !== "waiting" && at.state !== "done" && at.state !== "stopping";
  const [shown, setShown] = useState(() => ({ at: given, since: Date.now() })), latest = useRef(given);
  latest.current = given;
  const key = keyOf(given), changed = keyOf(shown.at) !== key;
  const left = changed && !now && going(given) && going(shown.at) ? Math.max(0, shown.since + stayMs - Date.now()) : 0;
  useEffect(() => {
    if (!changed) return;
    const timer = setTimeout(() => setShown({ at: latest.current, since: Date.now() }), left);
    return () => clearTimeout(timer);
  }, [key, changed, left]);
  return left > 0 ? shown.at : given;
}

/** The frame on the box, as wide as the box. Unfolded it takes half of what it shares with the conversation at most, and in a small window gives way down to its row. */
export function Dock({ unfolded, children }: { unfolded: boolean; children: ReactNode }) {
  return (
    // The upper half of the block; the lower is round the box (Composer.tsx). 6 beyond the box at the sides and below; the row of 56 is all there
    // is between the top of the blue and the box. What unfolds over the row brings its own 6, so that nothing is added where it shows nothing.
    <div data-dock="" className={`mx-auto flex w-full max-w-[1192px] flex-none flex-col px-7 ${unfolded ? "max-h-[50%] min-h-14" : ""}`}>
      <div className="buddy-ground buddy-on -mx-1.5 flex min-h-0 flex-col rounded-t-lg px-1.5">{children}</div>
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
export function PlanBar({ at: given, plan, asked, over, open, toggle, said = null, note = null, helpers, unlisted = false, tally = null, action = null, ask }: { at: AtWork; plan: Listed | null; asked: string; /** Its Turn is over and helpers go on: no step is under way. */ over: boolean; open: boolean; toggle: () => void; said?: Line | null; note?: string | null; helpers?: readonly OwnSessionHelper[] | undefined; unlisted?: boolean; tally?: string | null; action?: ReactNode; /** Goes to what it asks. */ ask?: ((event: MouseEvent) => void) | undefined }) {
  const at = useStays(given, over || tally !== null);
  const steps = plan?.steps ?? [], count = steps.length;
  const all = count > 0 && steps.every(step => step.state === "completed"), finished = steps.filter(step => step.state === "completed").length;
  const under = steps.findIndex(step => step.state === "inProgress");
  // The one it is on: the one it says it is on, else the first not done.
  const on = under >= 0 ? under : steps.findIndex(step => step.state !== "completed");
  const waiting = at.state === "waiting", done = at.state === "done", many = helpers?.length ?? 0, unfolds = count > 0 || many > 0, unfolded = open && unfolds;
  const activity = at.target ? `${at.doing} ${at.target}` : at.doing;
  // How long it has been at this is part of the words. With nothing to time it by, from when these words were first seen.
  const seen = useRef({ words: "", at: "" });
  if (seen.current.words !== activity) seen.current = { words: activity, at: new Date().toISOString() };
  const since = at.timed && !done && !waiting ? at.since ?? (at.noTime ? null : seen.current.at) : null, spell = useElapsed(since);
  const long = since !== null && (at.state === "thinking" || Date.now() - Date.parse(since) >= longMs);
  // A stop on its way is the title (board 145): under a step's words it would give way to the count of the helpers, or to what could not be read.
  const halting = at.state === "stopping", step = done || over || halting || on < 0 || at.sub !== undefined ? undefined : steps[on];
  const first = done ? all && !at.amiss ? `${count} 步都做完了` : at.doing : waiting ? step?.words ?? at.doing : step?.words ?? activity;
  const second = tally ?? at.sub ?? (done ? note ?? "" : waiting ? asked ? `等你答：${plainCodeText(asked)}` : step ? at.doing : "" : step ? activity : "");
  // Unfolded, the step is in the list: the row says the rest alone.
  const [title, below] = unfolded && count > 0 && second && !halting && at.sub === undefined ? [second, ""] : [first, second];
  const from = unfolded && !over && under >= 0 ? plan!.times.from[under] ?? null : null;
  const spent = useElapsed(from === null ? null : new Date(from).toISOString());
  // Done while this was looked at: 环环 settles down. Done before: it is found at rest.
  const worked = useRef(false);
  if (!done) worked.current = true;
  const square = (each: PlanStep, index: number) => each.state === "completed" ? "bg-(--role-green) transition-colors duration-300 motion-reduce:transition-none"
    : !done && index === on && waiting && at.sub === undefined ? "bg-warning" : !done && !over && each.state === "inProgress" ? "bg-running" : "border-[1.5px] border-(--unstarted)";
  const buddy = useRef<HTMLSpanElement>(null), mood = moods[at.state], was = useRef(mood);
  // A question, and work of the conversation's that is done, are worth a small jump.
  const jumps = waiting || done && !!at.timed;
  useEffect(() => {
    if (was.current === mood) return;
    was.current = mood;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    buddy.current?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 100 });
    if (jumps) buddy.current?.animate(hop, { duration: 300, easing: "cubic-bezier(.2,0,0,1)" });
  }, [mood, jumps]);
  const Chevron = unfolded ? ChevronDown : ChevronUp;
  // The seconds are drawn and not told: a reader of the screen would hear the words again at each.
  // Cut short, the words give way and the time stays.
  const timed = (words: string) => long && words === activity ? <span className="flex min-w-0"><span className="truncate">{words}</span><span aria-hidden="true" className="flex-none tabular-nums">，{spell}</span></span> : words;
  return (
    <Dock unfolded={unfolded}>
        {unfolded && <div className="grid min-h-0 grid-rows-[1fr] pt-1.5 border-b border-border transition-[grid-template-rows] duration-200 motion-reduce:transition-none starting:grid-rows-[0fr]">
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
          <span ref={buddy} data-buddy="" className="flex flex-none transition-[rotate] duration-200 motion-reduce:transition-none data-looking:rotate-12"><Buddy mood={mood} still={!worked.current} /></span>
          <div className="min-w-0 flex-1 py-1">
            <p role="status">
              <span className={`block truncate text-label font-semibold ${unfolded && waiting && second ? "text-warning" : ""}`}>{timed(title)}</span>
              {!said && below && <span className={`block truncate text-caption ${waiting ? "text-warning" : "text-text-secondary"}`}>{timed(below)}</span>}
            </p>
            {said && <SaidLine said={said} />}
          </div>
          {action && <span className="relative z-10 flex flex-none">{action}</span>}
          {/* Asked something, the row goes to it; the steps are unfolded by their squares. */}
          {ask && waiting && <button type="button" aria-label="看它问的那道题" title={[first, second].filter(Boolean).join("\n")} onClick={ask} className="absolute inset-0 rounded-lg hover:bg-selected/40" />}
          {unfolds && <>
            {count > 0 && <span role="img" aria-label={`计划 ${count} 步，做完 ${finished} 步`} className="flex flex-none items-center gap-1">
              {count <= mostSquares ? steps.map((each, index) => <i key={index} data-step={each.state} className={`size-3 rounded-[2px] ${square(each, index)}`} />)
                : <span className="text-label tabular-nums text-text-secondary">{on < 0 ? count : on + 1} / {count}</span>}
            </span>}
            <Chevron size={16} aria-hidden="true" className="flex-none text-text-secondary" />
            {/* The whole row is pressed; the words in it stay the status, not the name of a button. */}
            <button type="button" aria-expanded={unfolded} aria-label={`${unfolded ? "收起" : "展开"}${count > 0 ? "计划" : "帮手"}`} title={[first, second].filter(Boolean).join("\n")} onClick={toggle} className={ask && waiting ? "absolute inset-y-0 right-0 w-10 rounded-lg hover:bg-selected/40" : "absolute inset-0 rounded-lg hover:bg-selected/40"} />
          </>}
        </div>
    </Dock>
  );
}
