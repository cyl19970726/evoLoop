/** 目标与任务 (canvas boards Goals, GoalZoom, GoalDone). For now its list only: every Task under the place it stands at. The canvas comes next. */
import { placeNames, placesInOrder } from "../../shared/goal-map";
import { useResource } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import { Age, NothingYet } from "./ReadState";

export function GoalsPage({ onOpenTask }: { onOpenTask: (taskId: string) => void }) {
  const read = useResource("goalMap"), map = read.data;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead title="目标与任务"><Age read={read} /></PageHead>
      {!map ? <NothingYet read={read} thing="任务" /> : (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[1192px] flex-col gap-5 px-7 py-5">
            {!map.tasks.length && <p role="status" className="text-text-secondary">还没有任务</p>}
            {placesInOrder.map(place => {
              const tasks = map.tasks.filter(task => task.place === place);
              return tasks.length > 0 && (
                <section key={place} aria-label={placeNames[place]} className="flex flex-col gap-2.5">
                  <h2 className="flex items-baseline gap-2 font-semibold">{placeNames[place]}{!map.truncated && <span className="text-label font-normal tabular-nums text-text-secondary">{tasks.length} 件</span>}</h2>
                  <ul className="overflow-hidden rounded-lg border border-border bg-card">
                    {tasks.map(task => (
                      <li key={task.id} className="border-t border-border first:border-t-0">
                        <button type="button" onClick={() => onOpenTask(task.id)} className="flex min-h-10 w-full items-center gap-3 px-3.5 text-left hover:bg-selected">
                          <span className="min-w-0 flex-1 truncate">{task.title}</span>
                          {place === "waiting_other" && task.waitingOn && <span className="max-w-[40%] flex-none truncate text-label text-text-secondary">等{task.waitingOn}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {map.truncated && <p className="text-label text-text-secondary">还有更多</p>}
          </div>
        </div>
      )}
    </div>
  );
}
