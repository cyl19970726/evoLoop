/** What the person handed in on this delivery, in their own words, and how it came out. */
import { Check, X } from "lucide-react";
import type { ConsumerObservation, TaskDetail } from "@evoloop/contracts";
import { returns, wordsOf } from "./model";

/** How it came out, as the service counts it: not every answer that is not a pass sends the delivery back. */
function Outcome({ item, flowName }: { item: ConsumerObservation; flowName: string | null | undefined }) {
  const word = "flex flex-none items-center gap-1 font-semibold";
  if (item.result === "used") return <span className={word}><Check size={15} aria-hidden="true" className="text-(--role-green)" />通过</span>;
  if (returns(item, flowName)) return <span className={word}><X size={15} aria-hidden="true" className="text-destructive" />没通过</span>;
  return <span className={`${word} text-text-secondary`}>{item.reviewVerdict === "owner" ? "交给使用者定" : "没核完，没有退回"}</span>;
}

export function Yours({ observations, opinion, flowName }: { observations: NonNullable<TaskDetail["observations"]>; opinion: boolean; flowName: string | null | undefined }) {
  if (!observations.length) return null;
  return (
    <section aria-label="你交过的" className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3.5">
      <h2 className="text-heading">{opinion ? "你给的意见" : "你交的验收"}</h2>
      <ul className="flex flex-col gap-2">
        {observations.map(item => (
          <li key={item.id} className="flex items-start gap-2">
            {!opinion && <Outcome item={item} flowName={flowName} />}
            <p className="min-w-0 select-text whitespace-pre-wrap">{wordsOf(item)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
