/** What the Task is and what counts as done: the same words at every time. */
import { useMemo, type CSSProperties } from "react";
import { leadFirst } from "./side";
import { Markdown } from "../agent/Markdown";
import { Check, X } from "lucide-react";
import { acceptanceConditions, acceptanceLayout } from "@evoloop/contracts";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import { itemsOf, type Facts } from "./model";
import { resultsOf, type Mark, type Results } from "./results";

export function Story({ detail, big = false }: { detail: Facts; /** A short first paragraph is set larger, where it stands. */ big?: boolean }) {
  // The table the service writes into the body is drawn by `Acceptance`, once.
  const words = useMemo(() => stripAcceptanceBlock(detail.revision.content), [detail.revision.content]);
  return <div className={`text-body ${big && leadFirst(words) ? "[&>div>p:first-child]:text-[17px] [&>div>p:first-child]:text-text-secondary" : ""}`}><Markdown source={words} /></div>;
}

/** What was last seen of each condition, by whoever tried it. */
/** What was not tried was not seen: its words say why, and are not headed as though it had been. */
const heading = (untried: boolean) => untried ? "没试成" : "实际看到";

function seenOf(detail: Facts): Array<{ words: string; untried: boolean } | null> {
  const records = [...detail.observations ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return records.reduce<Array<{ words: string; untried: boolean } | null>>((all, record) => {
    for (const [index, result] of (record.conditionReview?.results ?? []).entries()) if (result.seen) all[index] = { words: result.seen, untried: result.result === "notChecked" };
    return all;
  }, []);
}

const tints: Record<Mark, { row: string; label: string }> = {
  passed: { row: "bg-selected", label: "text-(--role-green)" },
  failed: { row: "bg-danger-soft", label: "text-destructive" },
  untried: { row: "bg-warning-soft", label: "text-warning" },
};

function Cell({ mark }: { mark: Mark | null }) {
  if (mark === "passed") return <Check size={16} aria-label="过" className="text-(--role-green)" />;
  if (mark === "failed") return <X size={16} aria-label="没过" className="text-destructive" />;
  return mark ? <span role="img" aria-label="还没试" className="size-2.5 rounded-full border-[1.5px] border-warning" /> : null;
}

/** Each condition with what was found of it: the last three deliveries, in a narrow window the last one. */
function Table({ detail, results, name }: { detail: Facts; results: Results; name: (id: string) => string }) {
  const items = itemsOf(detail), written = items.some(item => item.expect !== null);
  const layout = acceptanceLayout(detail.revision.acceptance), { before } = layout;
  // The service puts what does not count after the words it makes of the entries; it stands in its own box under the table. A rule of the
  // project may be written after that line, so the line is taken out wherever it is.
  const notPass = detail.proposal?.notPass?.replace(/\s+/g, " ").trim(), said = `什么不算过：${notPass}`;
  const after = notPass ? layout.after.split("\n").filter(line => line.trim() !== said).join("\n").trim() : layout.after;
  const { columns, rows } = results;
  const first = Math.max(0, columns.length - 3), shown = columns.slice(first);
  const template = (count: number) => `minmax(0,1fr) ${written ? "minmax(0,1fr) " : ""}repeat(${count}, 52px)`;
  const narrow = (index: number) => index < shown.length - 1 ? "@max-[860px]:hidden" : "";
  const row = "grid gap-x-3 px-3.5 [grid-template-columns:var(--wide)] @max-[860px]:[grid-template-columns:var(--narrow)]";
  return (
    <>
      {before && <div className="text-body"><Markdown source={before} /></div>}
      <div role="table" aria-label="验收" className="overflow-hidden rounded-lg border border-border bg-card" style={{ "--wide": template(shown.length), "--narrow": template(1) } as CSSProperties}>
        <div role="row" className={`${row} py-2 text-label text-muted-foreground`}>
          <span role="columnheader">{written ? "怎么试" : "要做到"}</span>
          {written && <span role="columnheader">应该看到</span>}
          {shown.map((column, index) => <span key={column.deliveryId} role="columnheader" className={`text-center ${narrow(index)}`}>
            {columns.length === 1 && column.current ? "结果" : `第 ${first + index + 1} 次`}</span>)}
        </div>
        {items.map((item, number) => {
          const found = rows[number], seen = found?.seen;
          return (
            <div key={number} role="row" className={`${row} gap-y-2 border-t border-border py-3`}>
              <div role="cell" className={`min-w-0 select-text ${item.how ? "" : "text-warning"}`}>{item.how ? <Markdown source={item.how} /> : "还没写怎么试"}</div>
              {written && <div role="cell" className={`min-w-0 select-text ${item.expect ? "text-text-secondary" : "text-warning"}`}>{item.expect ? <Markdown source={item.expect} /> : "还没写应该看到什么"}</div>}
              {shown.map((column, index) => {
                const mark = found?.cells[first + index] ?? null;
                return <span key={column.deliveryId} role="cell" data-mark={mark ?? undefined} className={`flex h-6 items-center justify-center ${narrow(index)}`}><Cell mark={mark} /></span>;
              })}
              {seen && (
                <div role="cell" className={`col-span-full flex gap-2.5 rounded-md px-2.5 py-1.5 ${tints[seen.mark].row}`}>
                  <span className={`flex-none text-label ${tints[seen.mark].label}`}>{heading(seen.mark === "untried")}</span>
                  <span className="min-w-0 select-text whitespace-pre-wrap break-words">{columns[seen.column]!.current ? "" : `第 ${seen.column + 1} 次 · `}{name(seen.by)}：{seen.words}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {after && <div className="text-body"><Markdown source={after} /></div>}
    </>
  );
}

export function Acceptance({ detail, name }: { detail: Facts; name: (id: string) => string }) {
  // Where an opinion is asked for there is nothing to pass; where nothing was handed in, nothing to tick.
  const results = detail.proposal?.acceptancePurpose === "opinion" ? null : resultsOf(detail, acceptanceConditions(detail.revision.acceptance));
  const items = detail.proposal?.acceptanceItems, seen = seenOf(detail), notPass = detail.proposal?.notPass;
  const conditions = items ?? (acceptanceConditions(detail.revision.acceptance).length ? undefined : []);
  return (
    <div className="flex flex-col gap-3">
      {results?.columns.length && itemsOf(detail).length ? <Table detail={detail} results={results} name={name} /> : items ? (
        <ol className="flex flex-col gap-2.5">
          {items.map((item, index) => (
            <li key={index} className={`flex flex-col gap-2 rounded-lg border bg-card px-3.5 py-3 ${item.how && item.expect ? "border-border" : "border-warning"}`}>
              <div className="grid grid-cols-2 gap-3.5">
                <span className={`select-text ${item.how ? "" : "text-warning"}`}>{item.how ?? "还没写怎么试"}</span>
                <span className={`select-text ${item.expect ? "text-text-secondary" : "text-warning"}`}>{item.expect ?? "还没写应该看到什么"}</span>
              </div>
              {seen[index] && <p className="select-text rounded-md bg-selected px-2.5 py-1.5"><span className="mr-2 text-label text-muted-foreground">{heading(seen[index].untried)}</span>{seen[index].words}</p>}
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
