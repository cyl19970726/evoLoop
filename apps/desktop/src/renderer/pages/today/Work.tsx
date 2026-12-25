/** 正在做 and 今天办完的: who is on what and how far, and what got finished today. */
import type { ReactNode } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import { Check, Circle } from "lucide-react";
import type { OpenWork } from "../../../shared/resources";
import type { TeamMember } from "../../../shared/team";
import { stateNow } from "../../shell/state";
import { placeDot } from "../agent/TaskCard";
import { placeOf } from "../goals/look";
import type { GoalMap, GoalMapTask } from "../../../shared/goal-map";
import { standingOf } from "../task/model";
import { taskFacts, type TaskStep } from "../task";
import { since } from "./order";

/** `count`: only when it is the total. `note`: what about them needs saying. */
export function Section({ name, count, note, children }: { name: string; count?: number; note?: string | undefined; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2 font-semibold">{name}{count !== undefined && <span className="text-label font-normal text-muted-foreground">{count} 件</span>}{note && <span className="text-label font-normal text-warning">{note}</span>}</h2>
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

export function Doing({ tasks, details, map, others, offline, now, memberOfRole, stoppedRole, onOpenAgent, onSeen }: {
  onSeen: (taskId: string) => void; offline: boolean;
  tasks: OpenWork["tasks"]; details: ReadonlyMap<string, TaskDetail>; map: GoalMap | null; /** Agents at work on no Task listed here. */ others: TeamMember[];
  now: number; memberOfRole: (roleId: string) => TeamMember | undefined; stoppedRole: (roleId: string | null) => boolean; onOpenAgent: (memberId: string) => void;
}) {
  return (
    <ul className={box}>
      {tasks.map(task => {
        const detail = details.get(task.id), member = task.owner ? memberOfRole(task.owner) : undefined;
        const facts = detail ? taskFacts(detail, standingOf(map, detail)) : null;
        const changed = detail ? detail.deliveries?.at(-1)?.createdAt ?? detail.revision.createdAt : null;
        const reached = facts?.steps.filter(step => step.state === "done").length ?? 0;
        // Where it stands is the goal map's word; nobody is doing it while its agent is stopped.
        const status = stoppedRole(task.owner) ? { words: "停住了", dot: "bg-destructive" } : facts ? { words: facts.status.words, dot: placeDot(facts.status.place) } : null;
        return (
          <li key={task.id} ref={detail ? undefined : whenSeen(() => onSeen(task.id))} className="border-t border-border first:border-t-0">
            <button type="button" disabled={!member} onClick={() => member && onOpenAgent(member.id)} className={line}>
              <span className="min-w-0 flex-[2] truncate font-semibold">{task.title}</span>
              <span className="flex min-w-0 flex-1 items-center gap-2 text-label text-text-secondary">
                {status && <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${status.dot}`} />}
                <span className="truncate">{[member?.name, status?.words].filter(Boolean).join(" · ")}</span>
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
        const state = stateNow("working", offline);
        return (
          <li key={member.id} className="border-t border-border first:border-t-0">
            <button type="button" onClick={() => onOpenAgent(member.id)} className={line}>
              <span className="min-w-0 flex-1 truncate font-semibold">{member.name}</span>
              <span className="flex flex-none items-center gap-2 text-label text-text-secondary">
                <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${state.dot}`} />{state.word}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** `standing` null: the goal map has not said where it stands. Only what was really used gets the tick. */
export function Done({ items }: { items: Array<{ id: string; title: string; standing: GoalMapTask | null }> }) {
  return (
    <ul className={`${box} grid min-[1100px]:grid-cols-2 px-2 py-1.5`}>
      {items.map(item => (
        <li key={item.id} className="flex min-h-[34px] items-center gap-2.5 px-2">
          {item.standing?.place === "used" ? <Check size={13} aria-hidden="true" className="flex-none text-(--role-green)" /> : <Circle size={11} aria-hidden="true" className="mx-px flex-none text-(--role-green)" />}
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          <span className="flex-none text-label text-text-secondary">{item.standing ? placeOf(item.standing) : "还没读到"}</span>
        </li>
      ))}
    </ul>
  );
}
