/** Below who is at what: how much of the work is held up and how much is not, as the two lists of 协作 have it, and the way there (canvas boards 84, 124). */
import { ChevronRight } from "lucide-react";
import { Age } from "../ReadState";
import { useTrust } from "../trust";
import { heldUp } from "./heldUp";
import { useFlow } from "./useFlow";

export function Handing({ clock, onWork }: { clock: number; onWork: () => void }) {
  const { work, workRead, settled, missing, flow } = useFlow(clock), old = useTrust(workRead) === "old", unread = !work && old;
  // Not read is not the same as nothing: that is said. What is still being read is not.
  const held = unread || work && settled ? heldUp(flow, { unread, missing, more: !!work?.more }) : null;
  if (!held) return null;
  return (
    <button type="button" onClick={onWork} className="flex min-h-[46px] w-full items-center gap-3.5 rounded-lg border border-line-strong bg-card px-4 text-left transition-colors duration-150 hover:bg-selected">
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${held.red ? "bg-destructive" : "bg-muted-foreground"}`} />
      {held.alone ? <span className="min-w-0 truncate">{held.alone}</span> : <span className="flex min-w-0 flex-wrap gap-x-6">
        {held.parts.map(({ name, count }) => <span key={name} className="whitespace-nowrap"><b className="font-semibold">{name}</b>{count && <> <span className="tabular-nums">{count}</span></>}</span>)}
      </span>}
      {missing && !held.alone && <span role="status" className="flex-none text-label text-text-secondary">没读全</span>}
      {work && <Age read={workRead} />}
      <span className="ml-auto flex flex-none items-center gap-1.5 text-text-secondary">看协作<ChevronRight size={14} aria-hidden="true" /></span>
    </button>
  );
}
