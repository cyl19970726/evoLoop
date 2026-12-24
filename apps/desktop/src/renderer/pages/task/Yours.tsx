/** What the person handed in on this delivery, in their own words, and how it came out. */
import { Check, X } from "lucide-react";
import type { TaskDetail } from "@evoloop/contracts";

export function Yours({ observations, opinion }: { observations: NonNullable<TaskDetail["observations"]>; opinion: boolean }) {
  if (!observations.length) return null;
  return (
    <section aria-label="你交过的" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5">
      <h2 className="text-heading">{opinion ? "你给的意见" : "你交的验收"}</h2>
      <ul className="flex flex-col gap-2">
        {observations.map(item => (
          <li key={item.id} className="flex items-start gap-2">
            {!opinion && (item.result === "used" ? <span className="flex flex-none items-center gap-1 font-semibold"><Check size={15} aria-hidden="true" className="text-(--role-green)" />通过</span>
              : <span className="flex flex-none items-center gap-1 font-semibold"><X size={15} aria-hidden="true" className="text-destructive" />没通过</span>)}
            <p className="min-w-0 select-text whitespace-pre-wrap">{item.reason}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
