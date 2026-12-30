/** Under the head of a conversation: what is wrong with how the engine works in it, in the service's words (canvas boards 92 and 93). */
import { AlertTriangle, Info } from "lucide-react";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";
import type { Stop } from "./useStop";

/** How much of its memory is still taken after the last time it was compacted: the empty end is what it has left to work with. */
export function Memory({ percent }: { percent: number }) {
  return (
    <span className="flex flex-none items-center gap-2 whitespace-nowrap text-label text-text-secondary">记忆
      <span role="meter" aria-label={`记忆占了 ${percent}%`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="flex h-2.5 w-[168px] rounded-[3px] border border-line-strong bg-background p-px">
        <span className="rounded-[2px] bg-muted-foreground" style={{ width: `${percent}%` }} />
      </span>
    </span>
  );
}

/** `stop`: the one of the box below, so that both say the same; absent where nothing may be stopped. */
export function Troubles({ troubles, stop }: { troubles: readonly SessionTrouble[]; stop: Stop | undefined }) {
  return troubles.map(trouble => {
    const stuck = trouble.kind === "compacting_in_circles";
    return (
      <div key={trouble.kind} className={`flex min-h-12 flex-none flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-5 py-2 ${stuck ? "bg-card" : ""}`}>
        {stuck ? <AlertTriangle size={15} aria-hidden="true" className="flex-none text-text-secondary" /> : <Info size={15} aria-hidden="true" className="flex-none text-text-secondary" />}
        <p role="status" className="min-w-0 flex-[1_1_200px] select-text text-pretty">{trouble.words}</p>
        {stuck && trouble.percent !== undefined && <Memory percent={trouble.percent} />}
        {stuck && stop && <button type="button" onClick={stop.press} disabled={stop.phase === "stopping"}
          className="flex h-[30px] flex-none items-center gap-2 rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-selected disabled:cursor-default disabled:opacity-60">
          <i aria-hidden="true" className="size-[9px] rounded-[2px] bg-current" />{stop.phase === "stopping" ? "正在停" : "停下"}
        </button>}
      </div>
    );
  });
}
