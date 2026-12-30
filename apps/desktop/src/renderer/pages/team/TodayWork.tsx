/** What one agent was at today, a Task a line, and where each of them stands (canvas board 43). As many as the number at the end of its line in the list. */
import { turned } from "../../../shared/day";
import { placeNames, type GoalMapTask } from "../../../shared/goal-map";
import { tasksAt, turnsOfEach } from "../../../shared/team-day";
import { stopWords } from "../../../shared/waiting";
import { useResource, useZone } from "../../data/hooks";
import { colourOf, counted, ink, mark, placeOf } from "../goals/look";
import { useStands } from "../goals/useStands";
import { named } from "../task/side";
import { since } from "../today/order";
import { Age } from "../ReadState";
import { useTrust } from "../trust";
import { useStoppedIn } from "./given";
import "../goals/goals.css";

/** Whom it waits for and how long, or where it stands. */
const stands = (task: GoalMapTask, now: number): string => {
  const who = named(task)?.waitingOn, long = task.since ? since(task.since, now) : "";
  return task.place === "waiting_other" ? [`等${who ?? "别人"}`, long].filter(Boolean).join(" ") : task.place === "waiting_you" ? [placeNames.waiting_you, long].filter(Boolean).join(" ") : placeOf(task);
};

export function TodayWork({ id, now, onOpenTask }: { /** TeamMember.id */ id: string; now: number; onOpenTask: (id: string) => void }) {
  const zone = useZone(), members = useResource("team").data?.members, read = useResource("teamDay"), missed = useTrust(read) === "old", places = useResource("goalMap"), stopped = useStoppedIn(id), map = useStands(places.data);
  const member = members?.find(each => each.id === id), day = !zone || turned(read.data, now, zone) ? null : read.data;
  if (!member) return null;
  const tasks = day ? tasksAt(turnsOfEach(day, members!).get(id) ?? []) : [];
  if (!tasks.length && (day || !missed)) return null;
  const stand = new Map(map?.tasks.map(task => [task.id, task]));
  return (
    <section aria-label={`${member.name}今天的活`} className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2.5"><b className="text-[15px] font-semibold">{member.name}今天的活</b>{day && <span className="text-label text-text-secondary">{counted(tasks.length, !day.whole)}</span>}{day && <Age read={places} />}</h2>
      {!day ? <p role="status" className="text-text-secondary">没读到</p> : (
        <ul className="overflow-hidden rounded-lg border border-line-strong bg-card">
          {tasks.map(({ id: taskId, title }) => {
            const task = stand.get(taskId), stop = task?.place === "rework" ? undefined : stopped.get(taskId);
            return (
              <li key={taskId} className="border-t border-border first:border-t-0">
                <button type="button" onClick={() => onOpenTask(taskId)} className="flex min-h-[46px] w-full items-center gap-3 px-4 py-1.5 text-left transition-colors duration-150 hover:bg-selected">
                  <span aria-hidden="true" className={`size-[9px] flex-none rounded-[2px] border-[1.5px] ${stop ? mark.rework : task ? mark[colourOf(task)] : "border-transparent"}`} />
                  <span className="line-clamp-2 min-w-[8em] flex-1 basis-0 [overflow-wrap:anywhere]">{task?.title ?? title ?? "一个任务"}</span>
                  {(stop || task) && <span className={`max-w-[45%] truncate text-label ${stop ? "text-destructive" : ink[colourOf(task!)]}`}>{stop ? stopWords(stop.cause) : stands(task!, now)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
