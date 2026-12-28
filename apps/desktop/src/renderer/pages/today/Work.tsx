/** 正在做: who is on what and how far. */
import type { ReactNode } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { OpenWork } from "../../../shared/resources";
import type { TeamMember } from "../../../shared/team";
import { useResources } from "../../data/hooks";
import { maybeStuck, stateNow } from "../../shell/state";
import { placeDot } from "../agent/TaskCard";
import type { GoalMap } from "../../../shared/goal-map";
import { colourOf, placeOf } from "../goals/look";
import { standingOf } from "../task/model";
import { named } from "../task/side";
import { taskFacts, type TaskStep } from "../task";
import { since } from "./order";

/** `count`: only when it is the total. */
export function Section({ name, count, children }: { name: string; count?: number; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 font-semibold">{name}{count !== undefined && <span className="text-label font-normal text-muted-foreground">{count} 件</span>}</h2>
      {children}
    </section>
  );
}

const box = "overflow-hidden rounded-lg border border-border bg-card";
const line = "flex min-h-[45px] w-full items-center gap-3 border-t border-border px-3.5 text-left first:border-t-0 enabled:transition-colors enabled:duration-150 enabled:hover:bg-selected disabled:cursor-default";
const bar: Record<TaskStep["state"], string> = { done: "bg-(--role-green)", now: "bg-running", bad: "bg-destructive", ahead: "bg-line-strong" };

/** A row that asks for its Task's record once it comes near the view: a long list opened does not read them all. */
const whenSeen = (onSeen: () => void) => (element: Element | null) => {
  if (!element) return;
  const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) { observer.disconnect(); onSeen(); } }, { rootMargin: "200px" });
  observer.observe(element);
  return () => observer.disconnect();
};

/**
 * Whether what a Task waits for is surely not its maker. 「等别人」 covers their own too (a Run nobody heard the end of, a basis to look over, an answer
 * to take up), and the goal map then names the maker's role, or the maker. So: another Task is waited for, or a name that is neither of the two.
 */
function outOfHands(standing: GoalMap["tasks"][number], maker: string | undefined, role: string | undefined): boolean {
  if (standing.place === "waiting_you" || standing.place === "handed_over") return true;
  if (standing.place !== "waiting_other") return false;
  return !!standing.waitingTaskId || !!standing.waitingOn && !!role && standing.waitingOn !== role && standing.waitingOn !== maker;
}

export function Doing({ tasks, details, map, others, asked, stuck: circling, offline, now, memberOfRole, stoppedRole, onOpenAgent, onOpenTask, onSeen }: {
  onSeen: (taskId: string) => void; offline: boolean; onOpenTask: (taskId: string, keyboard: boolean) => void;
  tasks: OpenWork["tasks"]; details: ReadonlyMap<string, TaskDetail>; map: GoalMap | null; /** Agents at work on no Task listed here. */ others: TeamMember[]; /** The Tasks a card under 等你 is about. */ asked: ReadonlyMap<string, unknown>; /** Those said to go in circles, by the page: once, for here and for 停住了. */ stuck: ReadonlySet<string>;
  now: number; memberOfRole: (roleId: string) => TeamMember | undefined; stoppedRole: (roleId: string | null) => boolean; onOpenAgent: (memberId: string) => void;
}) {
  // A role's title is what the goal map writes for a Task that waits for that role: read for the roles that stand still.
  const roles = useResources("role", [...new Set(tasks.flatMap(task => task.owner && stoppedRole(task.owner) ? [task.owner] : []))]);
  return (
    <ul className={box}>
      {tasks.map(task => {
        const detail = details.get(task.id), member = task.owner ? memberOfRole(task.owner) : undefined;
        // What the goal map says of it, unless the record read of the Task is newer than the map.
        const standing = detail ? standingOf(map, detail) : map?.tasks.find(each => each.id === task.id) ?? null;
        const facts = detail ? taskFacts(detail, standing) : null;
        const changed = detail ? detail.deliveries?.at(-1)?.createdAt ?? detail.revision.createdAt : null;
        const reached = facts?.steps.filter(step => step.state === "done").length ?? 0;
        // Where it stands is the goal map's word; nobody is doing it while its agent is stopped.
        const still = stoppedRole(task.owner);
        // One that goes in circles gets nowhere only with what is still its own to do.
        // A card about it stands under 等你: it is the person it waits for, unless somebody stands stopped in it.
        const yours = asked.has(task.id) && !still && !standing?.stopped;
        const stuck = !yours && !!member && !standing?.back && !standing?.stopped && !still && (facts?.status.place === "doing" || facts?.status.place === "rework") && circling.has(member.id);
        // Out of its maker's hands for certain, it is not held up by them: that they stand still is not said of it, and who it waits for is, as 目标与任务 has it.
        const elsewhere = still && standing && outOfHands(standing, member?.name, roles.get(task.owner!)?.data?.proposal.title) ? standing : null;
        // In their hands and they stand still: that is said before 返工. What nobody makes keeps its own words, which say why where somebody stands in it.
        const unmade = standing?.again && !standing.back ? standing : null;
        const awaited = elsewhere?.place === "waiting_other" ? named(elsewhere)!.waitingOn : null;
        // Nobody makes what stands still: its dot is not the blue of what is under way.
        const status = still && !elsewhere ? unmade ? { words: placeOf(unmade), dot: placeDot(colourOf(unmade)) } : { words: standing?.stopped ?? "停住了", dot: "bg-destructive" }
          : yours ? { words: "等你", dot: placeDot("waiting_you") }
          : stuck ? { words: maybeStuck.word, dot: maybeStuck.dot }
          : awaited ? { words: `等${awaited}`, dot: placeDot("waiting_other") }
          : facts ? { words: facts.status.words, dot: placeDot(facts.status.place) }
          : elsewhere ? { words: placeOf(elsewhere), dot: placeDot(colourOf(elsewhere)) } : null;
        return (
          <li key={task.id} ref={detail ? undefined : whenSeen(() => onSeen(task.id))} className="border-t border-border first:border-t-0">
            {/* Nobody to go to: the Task itself is opened. */}
            <button type="button" data-doing={task.id} onClick={event => member ? onOpenAgent(member.id) : onOpenTask(task.id, event.detail === 0)} className={line}>
              <span className="min-w-0 flex-[2] truncate font-semibold">{task.title}</span>
              <span className={`flex min-w-[120px] flex-1 items-center gap-2 text-label ${stuck ? "text-warning" : "text-text-secondary"}`}>
                {status && <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${status.dot}`} />}
                {/* Where it is short of room the name gives way before what is said of it. */}
                <span className="min-w-0 flex-1 truncate">
                  {member && <span className="inline-block min-w-[26px] truncate align-bottom" style={{ maxWidth: status ? `calc(100% - ${status.words.length + 1}em)` : "100%" }}>{member.name}</span>}
                  {member && status && " · "}{status?.words}
                </span>
              </span>
              <span role="img" aria-label={facts ? `走到第 ${reached} 步，共 ${facts.steps.length} 步` : "正在读"} className="flex w-[112px] flex-none gap-1">
                {facts?.steps.map(step => <span key={step.name} title={step.name} className={`h-[5px] min-w-0 flex-1 rounded-full ${bar[step.state]}`} />)}
              </span>
              <span className="w-[64px] flex-none text-right text-caption text-muted-foreground">{changed ? since(changed, now) : ""}</span>
            </button>
          </li>
        );
      })}
      {others.map(member => {
        const stuck = circling.has(member.id), state = stuck ? maybeStuck : stateNow("working", offline);
        return (
          <li key={member.id} className="border-t border-border first:border-t-0">
            <button type="button" onClick={() => onOpenAgent(member.id)} className={line}>
              <span className="min-w-0 flex-1 truncate font-semibold">{member.name}</span>
              <span className={`flex flex-none items-center gap-2 text-label ${stuck ? "text-warning" : "text-text-secondary"}`}>
                <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${state.dot}`} />{state.word}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
