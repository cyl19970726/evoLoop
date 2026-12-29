/**
 * On the page of a Task that has been left alone (放着没动, canvas board 124): whom it waits for, how long, and what comes next. Said here once:
 * the step it is at says neither again.
 */
import type { ReactNode } from "react";
import type { TeamMember } from "../../../shared/team";
import type { Awaits } from "../today/awaits";

export function LeftAlone({ awaited, long, next, dot, whom, onOpenAgent }: { awaited: Awaits; /** How long it has stood so: "13 天". */ long: string | null; next: string | null;
  dot: string; /** The one the name in it is. */ whom: TeamMember | undefined; onOpenAgent: (memberId: string) => void }): ReactNode {
  return (
    <div role="group" aria-label="放着没动" className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="flex items-baseline gap-2 font-semibold">
        <span aria-hidden="true" className={`size-[7px] flex-none -translate-y-px rounded-full ${dot}`} />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          {awaited.before}{awaited.name && (whom ? <button type="button" onClick={() => onOpenAgent(whom.id)} className="font-semibold underline underline-offset-4 hover:text-foreground">{awaited.name}</button> : awaited.name)}{awaited.after}{long && `，${long}了`}
        </span>
      </p>
      {next && <p className="pl-[15px] pt-1 [overflow-wrap:anywhere]">下一步：{next}</p>}
    </div>
  );
}
