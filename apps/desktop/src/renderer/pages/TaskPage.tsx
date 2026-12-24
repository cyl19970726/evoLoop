/** One Task (canvas boards TaskStates to TaskFields). For now only which one it is and how it stands. */
import { useResource } from "../data/hooks";
import { PageHead } from "../shell/PageHead";
import { toneDot } from "./agent/TaskCard";
import { Age, NothingYet } from "./ReadState";
import { taskFacts } from "./task";

export function TaskPage({ taskId, back }: { taskId: string; /** The page it was opened from. */ back: { name: string; go: () => void } }) {
  const read = useResource("task", taskId), detail = read.data;
  const status = detail && taskFacts(detail).status;
  return (
    <div className="appear flex min-h-0 flex-1 flex-col">
      <PageHead back={back} title="任务"><Age read={read} /></PageHead>
      {!detail ? <NothingYet read={read} thing="任务" /> : (
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-[1192px] flex-wrap items-center gap-x-4 gap-y-2 px-7 py-5">
            <h2 className="select-text text-title font-semibold">{detail.task.title}</h2>
            {status && <span className="flex flex-none items-center gap-2"><span aria-hidden="true" className={`size-[7px] flex-none rounded-full ${toneDot[status.tone]}`} />{status.words}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
