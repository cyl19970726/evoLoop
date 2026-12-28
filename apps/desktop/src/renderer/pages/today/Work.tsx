/** 正在做: who is on what and how far. */
import type { ReactNode } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import type { OpenWork } from "../../../shared/resources";
import type { TeamMember } from "../../../shared/team";
import { useZone } from "../../data/hooks";
import { comingOn, maybeStuck, stateNow, triesAt } from "../../shell/state";
import { placeDot } from "../agent/TaskCard";
import type { GoalMap } from "../../../shared/goal-map";
import { yourSession } from "../../../shared/who";
import { colourOf, placeOf } from "../goals/look";
import { standingOf } from "../task/model";
import { named } from "../task/side";
import { taskFacts, type TaskStep } from "../task";
import { since } from "./order";

/** `count`: only when it is the total. */
/** `count` in words: where what is counted is not all of one kind. */
export function Section({ name, count, children }: { name: string; count?: number | string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 font-semibold">{name}{count !== undefined && <span className="text-label font-normal text-muted-foreground">{typeof count === "number" ? `${count} 件` : count}</span>}</h2>
      {children}
    </section>
  );
}

const box = "overflow-hidden rounded-lg border border-border bg-card";
const line = "flex min-h-[45px] w-full items-center gap-3 border-t border-border px-3.5 text-left first:border-t-0 enabled:transition-colors enabled:duration-150 enabled:hover:bg-selected disabled:cursor-default";
const bar: Record<TaskStep["state"], string> = { done: "bg-(--role-green)", now: "bg-running", bad: "bg-destructive", ahead: "bg-line-strong" };

/** A Session of one's own at work: what the side says of it, and when it was last spoken to. */
export interface OwnAtWork { id: string; title: string; word: string; dot: string; stuck: boolean; saidAt: string }

/** A row that asks for its Task's record once it comes near the view: a long list opened does not read them all. */
const whenSeen = (onSeen: () => void) => (element: Element | null) => {
  if (!element) return;
  const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) { observer.disconnect(); onSeen(); } }, { rootMargin: "200px" });
  observer.observe(element);
  return () => observer.disconnect();
};

export function Doing({ tasks, details, map, others, sessions, onOpenSession, asked, stuck: circling, offline, now, memberOfRole, holderOf, stoppedRole, held, onOpenAgent, onOpenTask, onSeen }: {
  onSeen: (taskId: string) => void; offline: boolean; onOpenTask: (taskId: string, keyboard: boolean) => void;
  tasks: OpenWork["tasks"]; details: ReadonlyMap<string, TaskDetail>; map: GoalMap | null; /** Agents at work on no Task listed here. */ others: TeamMember[];
  /** One's own Sessions at work, but those whose Task is listed here. */ sessions: ReadonlyArray<OwnAtWork>; onOpenSession: (id: string) => void; /** The Tasks a card under 等你 is about. */ asked: ReadonlyMap<string, unknown>; /** Those said to go in circles, by the page: once, for here and for 停住了. */ stuck: ReadonlySet<string>;
  now: number; memberOfRole: (roleId: string) => TeamMember | undefined; /** The Tasks that stand still with somebody, and who that is, where it is one of the team. */ held: ReadonlyMap<string, TeamMember | null>;
  /** Who has a Task, by its row. */ holderOf: (at: OpenWork["tasks"][number]["at"], working: boolean | undefined) => TeamMember | typeof yourSession | "nobody" | undefined; stoppedRole: (roleId: string | null) => boolean; onOpenAgent: (memberId: string) => void;
}) {
  const zone = useZone();
  return (
    <ul className={box}>
      {tasks.map(task => {
        // Stopped with somebody, it is them it is with; else the one of its role, unless that one stands still and it was given to another.
        const detail = details.get(task.id), still = held.has(task.id), ofRole = task.owner ? memberOfRole(task.owner) : undefined;
        // What the goal map says of it, unless the record read of the Task is newer than the map.
        const standing = detail ? standingOf(map, detail) : map?.tasks.find(each => each.id === task.id) ?? null;
        const holder = !still && ofRole && stoppedRole(task.owner) ? holderOf(task.at, standing?.working) : undefined;
        const member = still ? held.get(task.id) ?? undefined : typeof holder === "string" ? undefined : holder ?? ofRole;
        // Nobody of the team to go to where it is a Session of one's own: the Task is opened.
        const name = holder === yourSession ? yourSession : member?.name;
        const facts = detail ? taskFacts(detail, standing) : null;
        const changed = detail ? detail.deliveries?.at(-1)?.createdAt ?? detail.revision.createdAt : null;
        const reached = facts?.steps.filter(step => step.state === "done").length ?? 0;
        // Where it stands is the goal map's word; nobody is doing it while who has it is stopped.
        // A card about it stands under 等你: it is the person it waits for, unless somebody stands stopped in it.
        const yours = asked.has(task.id) && !still && !standing?.stopped;
        // One that goes in circles gets nowhere only with what is still its own to do.
        const stuck = !yours && !!member && !standing?.back && !standing?.stopped && !still && (facts?.status.place === "doing" || facts?.status.place === "rework") && circling.has(member.id);
        // The service tries its model again for them: nobody is at it until then, and it is not stopped.
        const coming = !yours && !stuck && !still && !standing?.stopped && !offline && !!member?.retryAt && member.state === "idle" && (facts?.status.place === "doing" || facts?.status.place === "rework");
        // Its role stands still and it is not with them: they do not hold it up, and whom it waits for is said, as 目标与任务 has it.
        const away = !still && stoppedRole(task.owner) ? standing : null;
        const awaited = away?.place === "waiting_other" ? named(away)!.waitingOn : null;
        // In their hands and they stand still: that is said before 返工. What nobody makes keeps its own words, which say why where somebody stands in it.
        const unmade = standing?.again && !standing.back ? standing : null;
        // Nobody makes what stands still: its dot is not the blue of what is under way.
        const status = still ? unmade ? { words: placeOf(unmade), dot: placeDot(colourOf(unmade)) } : { words: standing?.stopped ?? "停住了", dot: "bg-destructive" }
          : yours ? { words: "等你", dot: placeDot("waiting_you") }
          : stuck ? { words: maybeStuck.word, dot: maybeStuck.dot }
          : coming ? { words: comingOn.word, dot: comingOn.dot }
          : awaited ? { words: `等${awaited}`, dot: placeDot("waiting_other") }
          : facts ? { words: facts.status.words, dot: placeDot(facts.status.place) }
          : away ? { words: placeOf(away), dot: placeDot(colourOf(away)) } : null;
        return (
          <li key={task.id} ref={detail ? undefined : whenSeen(() => onSeen(task.id))} className="border-t border-border first:border-t-0">
            {/* Nobody to go to: the Task itself is opened. */}
            <button type="button" data-doing={task.id} onClick={event => member ? onOpenAgent(member.id) : onOpenTask(task.id, event.detail === 0)} className={line}>
              <span className="min-w-0 flex-[2] truncate font-semibold">{task.title}</span>
              <span title={coming ? triesAt(member?.retryAt, zone, new Date(now)) : undefined} className={`flex min-w-[120px] flex-1 items-center gap-2 text-label ${stuck ? "text-warning" : "text-text-secondary"}`}>
                {status && <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${status.dot}`} />}
                {/* Where it is short of room the name gives way before what is said of it. */}
                <span className="min-w-0 flex-1 truncate">
                  {name && <span className="inline-block min-w-[26px] truncate align-bottom" style={{ maxWidth: status ? `calc(100% - ${status.words.length + 1}em)` : "100%" }}>{name}</span>}
                  {name && status && " · "}{status?.words}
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
      {/* Right after the Tasks, in their columns: a Session has no five steps, and says how long it has been at it. */}
      {sessions.map(session => (
        <li key={session.id} className="border-t border-border first:border-t-0">
          <button type="button" onClick={() => onOpenSession(session.id)} className={line}>
            <span className="min-w-0 flex-[2] truncate font-semibold">{session.title}</span>
            <span className={`flex min-w-[120px] flex-1 items-center gap-2 text-label ${session.stuck ? "text-warning" : "text-text-secondary"}`}>
              <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${session.dot}`} />
              <span className="min-w-0 flex-1 truncate">{yourSession} · {session.word}</span>
            </span>
            <span aria-hidden="true" className="w-[112px] flex-none" />
            <span className="w-[64px] flex-none text-right text-caption text-muted-foreground">{since(session.saidAt, now)}</span>
          </button>
        </li>
      ))}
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
