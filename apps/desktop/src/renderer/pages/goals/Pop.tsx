/** The Task pressed on the canvas (canvas board GoalZoom, at the right): whose it is, how it stands, who does it, and the way to its page. */
import { useEffect, useRef, type ReactNode } from "react";
import { X, ChevronRight } from "lucide-react";
import { goalTitle, type GoalMap, type GoalMapTask } from "../../../shared/goal-map";
import type { TeamMember } from "../../../shared/team";
import { readTime } from "../../../shared/day";
import { ask, useZone } from "../../data/hooks";
import { useSettles } from "../agent/settle";
import { since } from "../today/order";
import { ink, noGoal, pileColourOf, placeOf, waited } from "./look";

/** The width it takes at the right of the canvas, with the space around it. */
export const popRoom = 350;

const Fact = ({ name, children }: { name: string; children: ReactNode }) => <><dt className="text-muted-foreground">{name}</dt><dd className="min-w-0 select-text">{children}</dd></>;

export function Pop({ focus, task, map, now, members, onOpen, onTask, onClose }: {
  /** It was opened with the keyboard. */ focus: boolean; task: GoalMapTask; map: GoalMap; now: number; members: readonly TeamMember[]; onOpen: () => void; onTask: (task: GoalMapTask) => void; onClose: () => void;
}) {
  const top = useRef<HTMLHeadingElement>(null), first = useRef(focus);
  useEffect(() => { if (first.current) top.current!.focus({ preventScroll: true }); }, []);
  const settles = useSettles(), zone = useZone(), change = /\/pull\/(\d+)/.exec(task.pullRequest ?? "")?.[1], goal = map.goals.find(item => item.id === task.goalId), stage = map.stages.find(item => item.id === task.stageId);
  const before = map.tasks.find(item => item.id === task.waitingTaskId);
  // With several of one role the Task does not say whose it is.
  const doers = members.filter(member => member.roleId === task.owner), doer = doers.length === 1 ? doers[0]!.name : null;
  return (
    <section ref={settles} data-pop="" aria-label={`任务：${task.title}`} className="appear absolute right-4 top-4 flex max-h-[calc(100%-88px)] w-[318px] flex-col gap-3.5 overflow-y-auto rounded-lg border border-line-strong bg-card p-4 shadow-lg">
      <div className="flex items-start gap-2">
        <h2 ref={top} tabIndex={-1} className="outline-none min-w-0 flex-1 select-text text-[16px] font-semibold leading-[1.45]">{task.title}</h2>
        <button type="button" aria-label="关闭" onClick={onClose} className="-mr-1.5 -mt-1 flex size-8 flex-none items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground"><X size={16} aria-hidden="true" /></button>
      </div>
      <dl className="grid grid-cols-[52px_minmax(0,1fr)] gap-y-2 text-[13.5px] leading-[1.5]">
        <Fact name="属于">{goal ? goalTitle(goal) : noGoal}{stage && <span className="block text-text-secondary">{stage.name}</span>}</Fact>
        <Fact name="现在"><span className={ink[pileColourOf(task)]}>{placeOf(task)}{task.since && `，${waited(task, since(task.since, now))}`}</span></Fact>
        {task.place === "waiting_other" && (task.waitingOn || before) && <Fact name="等谁">{task.waitingOn}{before && <button type="button" onClick={() => onTask(before)} className="flex items-center gap-1 text-left hover:underline">{before.title}<ChevronRight size={14} aria-hidden="true" className="flex-none" /></button>}</Fact>}
        {task.place === "handed_over" && !task.closed && task.waitingOn && <Fact name="谁来用">{task.waitingOn}{task.useDueAt && zone && `，${readTime(task.useDueAt, zone)}前`}</Fact>}
        {doer && <Fact name="谁做的">{doer}</Fact>}
      </dl>
      <div className="flex flex-none flex-wrap gap-2">
        <button type="button" data-open="" onClick={onOpen} className="flex h-[30px] items-center rounded-md bg-ink px-3 text-label font-semibold text-on-ink transition-opacity duration-150 hover:opacity-90">打开任务</button>
        {task.pullRequest && <button type="button" onClick={() => void ask("external.open", { url: task.pullRequest! })} className="flex h-[30px] items-center rounded-md border border-line-strong px-3 text-label font-semibold transition-colors duration-150 hover:bg-selected">看改动{change && ` #${change}`}</button>}
      </div>
    </section>
  );
}
