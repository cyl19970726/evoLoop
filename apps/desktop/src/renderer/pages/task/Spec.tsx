/** What the Task is and what counts as done: the same words at every time. */
import { useMemo } from "react";
import { Markdown } from "../agent/Markdown";
import { acceptanceConditions } from "@evoloop/contracts";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import type { Facts } from "./model";

export function Story({ detail }: { detail: Facts }) {
  // The table the service writes into the body is drawn by `Acceptance`, once.
  const words = useMemo(() => stripAcceptanceBlock(detail.revision.content), [detail.revision.content]);
  return <div className="text-body"><Markdown source={words} /></div>;
}

/** What was last seen of each condition, by whoever tried it. */
function seenOf(detail: Facts): Array<string | null> {
  const records = [...detail.observations ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return records.reduce<Array<string | null>>((all, record) => {
    for (const [index, result] of (record.conditionReview?.results ?? []).entries()) if (result.seen) all[index] = result.seen;
    return all;
  }, []);
}

export function Acceptance({ detail }: { detail: Facts }) {
  const items = detail.proposal?.acceptanceItems, seen = seenOf(detail), notPass = detail.proposal?.notPass;
  const conditions = items ?? (acceptanceConditions(detail.revision.acceptance).length ? undefined : []);
  return (
    <div className="flex flex-col gap-3">
      {items ? (
        <ol className="flex flex-col gap-2.5">
          {items.map((item, index) => (
            <li key={index} className={`flex flex-col gap-2 rounded-lg border bg-card px-3.5 py-3 ${item.how && item.expect ? "border-border" : "border-warning"}`}>
              <div className="grid grid-cols-2 gap-3.5">
                <span className={`select-text ${item.how ? "" : "text-warning"}`}>{item.how ?? "还没写怎么试"}</span>
                <span className={`select-text ${item.expect ? "text-text-secondary" : "text-warning"}`}>{item.expect ?? "还没写应该看到什么"}</span>
              </div>
              {seen[index] && <p className="select-text rounded-md bg-selected px-2.5 py-1.5"><span className="mr-2 text-label text-muted-foreground">实际看到</span>{seen[index]}</p>}
            </li>
          ))}
        </ol>
      ) : conditions?.length === 0 ? <p className="text-text-secondary">还没写怎样算完成</p>
        : <div className="text-body"><Markdown source={detail.revision.acceptance} /></div>}
      {notPass && (
        <div className="border-l-2 border-destructive pl-4">
          <h3 className="font-semibold">这些不算过</h3>
          <p className="select-text whitespace-pre-wrap text-text-secondary">{notPass}</p>
        </div>
      )}
    </div>
  );
}
