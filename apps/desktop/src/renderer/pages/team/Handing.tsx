/** Below who is at what: how much of the work waits for somebody to take it up, how much of that too long, and the way to it (canvas board 84). */
import { ChevronRight } from "lucide-react";
import { tasksIn, toTakeUp } from "../../../shared/steps";
import { counted } from "../goals/look";
import { Age } from "../ReadState";
import { useTrust } from "../trust";
import { useFlow } from "./useFlow";

export function Handing({ clock, onWork }: { clock: number; onWork: () => void }) {
  const { work, workRead, settled, missing, flow } = useFlow(clock), old = useTrust(workRead) === "old", unread = !work && old;
  const late = tasksIn(flow.long), waits = late + tasksIn(flow.fine.filter(toTakeUp));
  // Not read is not the same as nothing: that is said. What is still being read is not.
  if (!unread && (!work || !settled || !missing && !waits)) return null;
  return (
    <button type="button" onClick={onWork} className="flex min-h-[46px] w-full items-center gap-3.5 rounded-lg border border-line-strong bg-card px-4 text-left transition-colors duration-150 hover:bg-selected">
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${late && !missing ? "bg-destructive" : "bg-muted-foreground"}`} />
      <span className="min-w-0 truncate">{unread ? "几件在等别人接手没读到" : `${counted(waits, work!.more)}在等别人接手${late ? `，${counted(late, work!.more)}等太久了` : ""}`}</span>
      {missing && <span role="status" className="flex-none text-label text-text-secondary">没读全</span>}
      {work && <Age read={workRead} />}
      <span className="ml-auto flex flex-none items-center gap-1.5 text-text-secondary">看协作<ChevronRight size={14} aria-hidden="true" /></span>
    </button>
  );
}
