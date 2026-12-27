/** What one agent was at today, a Task a line, and where each of them stands (canvas board 43). As many as the number at the end of its line in the list. */
import { turned } from "../../../shared/day";
import { placeNames, type GoalMapTask } from "../../../shared/goal-map";
import { undone, type StandsAt } from "../../../shared/steps";
import { tasksAt, turnsOfEach } from "../../../shared/team-day";
import { stopWords } from "../../../shared/waiting";
import { useResource, useZone } from "../../data/hooks";
import { counted, ink, mark, placeOf } from "../goals/look";
import { named } from "../task/side";
import { since } from "../today/order";
import { Age } from "../ReadState";
import { useTrust } from "../trust";
import { useRows, useStoppedIn } from "./given";
import "../goals/goals.css";

/** Whom it waits for and how long, or where it stands. What the map has as its rework is 返工 only where somebody sent it back. `row`: null, it is not in the list; undefined, that was not read yet. */
const stands = (task: GoalMapTask, now: number, row: StandsAt | null | undefined): string => {
  if (task.place === "rework") return row ? row.back ? placeNames.rework : undone(row.why) : row === null ? "没读到" : "";
  const who = named(task)?.waitingOn, long = task.since ? since(task.since, now) : "";
  return task.place === "waiting_other" ? [`等${who ?? "别人"}`, long].filter(Boolean).join(" ") : task.place === "waiting_you" ? [placeNames.waiting_you, long].filter(Boolean).join(" ") : placeOf(task);
};

export function TodayWork({ id, now, onOpenTask }: { /** TeamMember.id */ id: string; now: number; onOpenTask: (id: string) => void }) {
  const zone = useZone(), members = useResource("team").data?.members, read = useResource("teamDay"), missed = useTrust(read) === "old", places = useResource("goalMap"), stopped = useStoppedIn(id), rows = useRows();
  const member = members?.find(each => each.id === id), day = !zone || turned(read.data, now, zone) ? null : read.data;
  if (!member) return null;
  const tasks = day ? tasksAt(turnsOfEach(day, members!).get(id) ?? []) : [];
  if (!tasks.length && (day || !missed)) return null;
  const stand = new Map(places.data?.tasks.map(task => [task.id, task]));
  return (
    <section aria-label={`${member.name}今天的活`} className="flex flex-col gap-2">
      <h2 className="flex items-baseline gap-2.5"><b className="text-[15px] font-semibold">{member.name}今天的活</b>{day && <span className="text-label text-text-secondary">{counted(tasks.length, !day.whole)}</span>}{day && <Age read={places} />}</h2>
      {!day ? <p role="status">没读到</p> : (
        <ul className="overflow-hidden rounded-lg border border-line-strong bg-card">
          {tasks.map(({ id: taskId, title }) => {
            const task = stand.get(taskId), row = rows.at ? rows.at.get(taskId) ?? null : rows.missed ? null : undefined, stop = task?.place === "rework" && row?.back ? undefined : stopped.get(taskId);
            return (
              <li key={taskId} className="border-t border-border first:border-t-0">
                <button type="button" onClick={() => onOpenTask(taskId)} className="flex min-h-[46px] w-full items-center gap-3 px-4 py-1.5 text-left transition-colors duration-150 hover:bg-selected">
                  <span aria-hidden="true" className={`size-[9px] flex-none rounded-[2px] border-[1.5px] ${stop ? mark.rework : task ? mark[task.place] : "border-transparent"}`} />
                  <span className="line-clamp-2 min-w-[8em] flex-1 basis-0 [overflow-wrap:anywhere]">{task?.title ?? title ?? "一个任务"}</span>
                  {(stop || task) && <span className={`max-w-[45%] truncate text-label ${stop ? "text-destructive" : ink[task!.place]}`}>{stop ? stopWords(stop.cause) : stands(task!, now, row)}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
