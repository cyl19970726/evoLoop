/** 正在做, 等别人, 返工 and 放着没动: who is on what and how far, or whom it waits for. */
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { TaskDetail } from "@evoloop/contracts";
import type { OpenWork } from "../../../shared/resources";
import type { TeamMember } from "../../../shared/team";
import { useZone } from "../../data/hooks";
import { comingOn, maybeStuck, triesAt } from "../../shell/state";
import { placeDot } from "../agent/TaskCard";
import type { GoalMap } from "../../../shared/goal-map";
import { yourSession } from "../../../shared/who";
import { colourOf, placeOf } from "../goals/look";
import { standingOf } from "../task/model";
import { named } from "../task/side";
import { taskFacts, type TaskStep } from "../task";
import { since } from "./order";
import { awaitsOf } from "./awaits";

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
/** A line with two things to press: the Task, anywhere on it, and a name. */
const opened = "relative flex min-h-[45px] w-full items-center gap-3 border-t border-border px-3.5 transition-colors duration-150 first:border-t-0 hover:bg-selected";
const bar: Record<Exclude<TaskStep["state"], "now">, string> = { done: "bg-(--role-green)", bad: "bg-destructive", ahead: "bg-line-strong" };

/** A Session of one's own at work: what the side says of it, and when it was last spoken to. */
export interface OwnAtWork { id: string; title: string; word: string; dot: string; stuck: boolean; saidAt: string }

/** A row that asks for its Task's record once it comes near the view: a long list opened does not read them all. */
const whenSeen = (onSeen: () => void) => (element: Element | null) => {
  if (!element) return;
  const observer = new IntersectionObserver(([entry]) => { if (entry?.isIntersecting) { observer.disconnect(); onSeen(); } }, { rootMargin: "200px" });
  observer.observe(element);
  return () => observer.disconnect();
};

export function Doing({ tasks, details, map, sessions, onOpenSession, asked, stuck: circling, offline, now, waitedTo, memberOfRole, holderOf, stoppedRole, held, onOpenAgent, onOpenTask, onSeen, as, memberNamed }: {
  onSeen: (taskId: string) => void; offline: boolean; onOpenTask: (taskId: string, keyboard: boolean) => void;
  /** Rows of 等别人 or of 放着没动: they say whom each waits for, and for what. Those left alone have no steps drawn. */ as?: "waiting" | "stale";
  /** The one of the team who goes by that name. */ memberNamed: (name: string) => TeamMember | undefined;
  tasks: OpenWork["tasks"]; details: ReadonlyMap<string, TaskDetail>; map: GoalMap | null;
  /** One's own Sessions at work, but those whose Task is listed here. */ sessions: ReadonlyArray<OwnAtWork>; onOpenSession: (id: string) => void; /** The Tasks a card under 等你 is about. */ asked: ReadonlyMap<string, unknown>; /** Those said to go in circles, by the page: once, for here and for 停住了. */ stuck: ReadonlySet<string>;
  now: number; /** What the wait of a Task is counted to. */ waitedTo: number; memberOfRole: (roleId: string) => TeamMember | undefined; /** The Tasks that stand still with somebody, and who that is, where it is one of the team. */ held: ReadonlyMap<string, TeamMember | null>;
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
        // Whom it waits for and for what, unless something of its own says more.
        const waits = as && !yours && !still && !stuck && !coming && standing && !standing.stopped ? awaitsOf(task, standing, id => map?.tasks.find(each => each.id === id)?.title) : null;
        const whom = waits?.name ? memberNamed(waits.name) : undefined;
        const press = "relative z-10 inline-block truncate align-bottom underline-offset-4 hover:text-foreground hover:underline";
        const dot = waits ? placeDot(standing ? colourOf(standing) : "waiting_other") : status?.dot;
        // The step it is at has the colour of the row's own dot: grey where somebody else is waited for, or nobody is at it.
        const at = ["bg-running", "bg-warning", "bg-destructive"].find(fill => dot?.split(" ").includes(fill)) ?? "bg-muted-foreground";
        return (
          <li key={task.id} ref={detail ? undefined : whenSeen(() => onSeen(task.id))} className={opened}>
            {/* The whole line opens the Task; a name on it opens who goes by it. */}
            <button type="button" data-doing={task.id} onClick={event => onOpenTask(task.id, event.detail === 0)} className="min-w-0 flex-[2] truncate text-left font-semibold after:absolute after:inset-0">{task.title}</button>
            <span title={coming ? triesAt(member?.retryAt, zone, new Date(now)) : undefined} className={`flex min-w-[120px] flex-1 items-center gap-2 text-label text-text-secondary`}>
              {dot && <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${dot}`} />}
              {waits ? <span className="min-w-0 flex-1 truncate">
                {waits.before}{waits.name && (whom ? <button type="button" onClick={() => onOpenAgent(whom.id)} className={`${press} max-w-full font-semibold`}>{waits.name}</button> : waits.name)}{waits.after}
              </span> : <span className="min-w-0 flex-1 truncate">
                {/* Where it is short of room the name gives way before what is said of it. */}
                {name && <span className="inline-block min-w-[26px] align-bottom" style={{ maxWidth: status ? `calc(100% - ${status.words.length + 1}em)` : "100%" }}>
                  {member ? <button type="button" onClick={() => onOpenAgent(member.id)} className={`${press} max-w-full`}>{name}</button> : <span className="inline-block max-w-full truncate align-bottom">{name}</span>}
                </span>}
                {name && status && " · "}{status?.words}
              </span>}
            </span>
            {as !== "stale" && <span role="img" aria-label={facts ? `走到第 ${reached} 步，共 ${facts.steps.length} 步` : "正在读"} className="flex w-[112px] flex-none gap-1">
              {facts?.steps.map(step => <span key={step.name} title={step.name} className={`h-[5px] min-w-0 flex-1 rounded-full ${step.state === "now" ? at : bar[step.state]}`} />)}
            </span>}
            <span className="w-[64px] flex-none text-right text-caption text-muted-foreground">{task.at?.since ? since(task.at.since, waitedTo) : ""}</span>
          </li>
        );
      })}
      {/* Right after the Tasks, in their columns: a Session has no five steps, and says how long since something was last said to it. */}
      {sessions.map(session => (
        <li key={session.id} className="border-t border-border first:border-t-0">
          <button type="button" onClick={() => onOpenSession(session.id)} className={line}>
            <span className="min-w-0 flex-[2] truncate font-semibold">{session.title}</span>
            <span className={`flex min-w-[120px] flex-1 items-center gap-2 text-label text-text-secondary`}>
              <span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${session.dot}`} />
              <span className="min-w-0 flex-1 truncate">{yourSession} · {session.word}</span>
            </span>
            <span aria-hidden="true" className="w-[112px] flex-none" />
            <span className="w-[64px] flex-none text-right text-caption text-muted-foreground">{since(session.saidAt, now)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 放着没动, folded to one line: how many, and how long the longest of them has stood (canvas board 124). Neither is said where not all was read. */
export function Stale({ count, oldest, open, onToggle, children }: { count: number | undefined; oldest: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section aria-label="放着没动" className="flex flex-col gap-2">
      <h2><button type="button" aria-expanded={open} onClick={onToggle} className="flex min-h-[45px] w-full items-center gap-2 rounded-lg border border-border bg-card px-3.5 text-left transition-colors duration-150 hover:bg-selected">
        <span className="font-semibold">放着没动</span>{count !== undefined && <span className="text-label text-text-secondary">{count} 件{oldest && `，最久 ${oldest}`}</span>}
        <ChevronDown size={14} aria-hidden="true" className={`ml-auto flex-none text-muted-foreground ${open ? "rotate-180" : ""}`} />
      </button></h2>
      {open && children}
    </section>
  );
}
