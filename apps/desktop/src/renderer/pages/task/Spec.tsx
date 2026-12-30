/** What the Task is and what counts as done: the same words at every time. */
import { useMemo, useState, type CSSProperties } from "react";
import { leadFirst } from "./side";
import { Markdown } from "../agent/Markdown";
import { Check, X } from "lucide-react";
import { acceptanceConditions, acceptanceLayout } from "@evoloop/contracts";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import type { PullRequestsView } from "@evoloop/contracts/pull-requests";
import { stagesOf } from "../scene/tried";
import { deliveryOf, itemsOf, type Facts } from "./model";
import { mergedAtOf } from "./pieces";
import { resultsOf, type Mark, type Results, type Seen } from "./results";

export function Story({ detail, big = false }: { detail: Facts; /** Spread: the headings written in the words are as large as the page's, and a short first paragraph is set larger. */ big?: boolean }) {
  // The table the service writes into the body is drawn by `Acceptance`, once.
  // "关闭后下一步：无" is written by the service into the text of a Task it registers for a pull request: with nothing after, it says nothing.
  const words = useMemo(() => stripAcceptanceBlock(detail.revision.content).replace(/^关闭后下一步：无[ \t]*(?:\n|$)/m, ""), [detail.revision.content]);
  return <div className={`text-body ${big ? "[&_:is(h1,h2,h3,h4,h5,h6)]:text-heading" : ""} ${big && leadFirst(words) ? "[&>div>p:first-child]:text-heading [&>div>p:first-child]:text-text-secondary" : ""}`}><Markdown source={words} /></div>;
}

/** What could not be looked at was not seen: its words say why, and are not headed as though it had been. */
const heading = (unseen: boolean) => unseen ? "没看成" : "实际看到";

/** What was last seen of each condition, by whoever tried it. */
function seenOf(detail: Facts): Array<{ words: string; unseen: boolean } | null> {
  const records = [...detail.observations ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return records.reduce<Array<{ words: string; unseen: boolean } | null>>((all, record) => {
    for (const [index, result] of (record.conditionReview?.results ?? []).entries()) if (result.seen) all[index] = { words: result.seen, unseen: result.result === "notChecked" };
    return all;
  }, []);
}

const tints: Record<Mark, { row: string; label: string }> = {
  passed: { row: "bg-selected", label: "text-(--role-green)" },
  failed: { row: "bg-danger-soft", label: "text-destructive" },
  unseen: { row: "bg-warning-soft", label: "text-warning" },
  untried: { row: "bg-warning-soft", label: "text-warning" },
};

/** `myTry`: the try that is still to be made is the person's. */
function Cell({ mark, myTry }: { mark: Mark | null; myTry: boolean }) {
  if (mark === "passed") return <Check size={16} aria-label="过" className="text-(--role-green)" />;
  if (mark === "failed") return <X size={16} aria-label="没过" className="text-destructive" />;
  // The ring with a dot, as 今天 draws it.
  if (mark === "unseen") return <span role="img" aria-label="没看成" className="flex size-[18px] items-center justify-center rounded-full border-[1.5px] border-warning"><i className="size-[7px] rounded-full bg-warning" /></span>;
  return mark ? <span role="img" aria-label="还没试" className={`size-2.5 rounded-full border-[1.5px] ${myTry ? "border-warning" : "border-muted-foreground"}`} /> : null;
}

/** Read out on a cell that has something written: which time, how it went, and that pressing shows the words. */
const asked: Record<Mark, string> = { passed: "过了，看看到了什么", failed: "没过，看原因", unseen: "没看成，看原因", untried: "还没试" };

/** A column: a delivery, or, of the one that stands, what was found before its merge or after it. `at`: its column in `results`. */
interface Column { key: string; deliveryId: string; after: boolean; head: string; said: string; results: Results; at: number }

/**
 * Each condition with what was found of it: the last three deliveries, in a narrow window the last one. Where the one that stands was merged and
 * somebody has looked at it since, its two sides of the merge only, and whichever earlier one is being read.
 */
function Table({ detail, results, mergedAt, name, myTry, onRecords }: { myTry: boolean; detail: Facts; results: Results; mergedAt: string | null; name: (id: string) => string; onRecords: () => void }) {
  // By the delivery, not the column: a new one handed in does not move what is being read, nor does a look after the merge.
  const [picked, setPicked] = useState<Record<number, { deliveryId: string; after: boolean }>>({});
  const items = itemsOf(detail), written = items.some(item => item.expect !== null);
  const layout = acceptanceLayout(detail.revision.acceptance), { before } = layout;
  // The service puts what does not count after the words it makes of the entries; it stands in its own box under the table. A rule of the
  // project may be written after that line, so the line is taken out wherever it is.
  const notPass = detail.proposal?.notPass?.replace(/\s+/g, " ").trim(), said = `什么不算过：${notPass}`;
  const after = notPass ? layout.after.split("\n").filter(line => line.trim() !== said).join("\n").trim() : layout.after;
  const { columns, rows } = results;
  const current = columns.find(column => column.current)?.deliveryId;
  // Only of one handed in by the time of the merge, and only by records that went condition by condition: of another a column would say
  // "not tried" of what there was nothing to try yet, or of what was seen only as a whole.
  const since = current && mergedAt && detail.deliveries!.find(delivery => delivery.id === current)!.createdAt <= mergedAt ? mergedAt : null;
  const records = detail.observations?.filter(record => record.deliveryId === current) ?? [], judged = records.filter(record => record.conditionReview?.results.length);
  const wholeBefore = since !== null && records.some(record => record.createdAt <= since) && !judged.some(record => record.createdAt <= since);
  const stages = since && !wholeBefore ? stagesOf({ ...detail, observations: judged }, acceptanceConditions(detail.revision.acceptance), since) : [];
  const split = stages.length === 2;
  const all: Column[] = columns.flatMap((column, at): Column[] => {
    const { deliveryId } = column;
    if (split && column.current) return stages.map((stage, side) => {
      const head = side ? "合并后" : "合并前";
      return { key: `${deliveryId} ${side}`, deliveryId, after: !!side, head, said: head, results: stage.results, at: stage.standing };
    });
    return [{ key: deliveryId, deliveryId, after: false, head: columns.length === 1 && column.current ? "结果" : `第 ${at + 1} 次`, said: `第 ${at + 1} 次`, results, at }];
  });
  // The last three, narrow the last one; and whatever is being read, however many came after it, until another is pressed.
  const held = new Set(Object.values(picked).map(each => each.deliveryId));
  const lately = (column: Column, last: number) => split ? column.deliveryId === current : column.at >= columns.length - last;
  const shown = all.filter(column => lately(column, 3) || held.has(column.deliveryId));
  const inNarrow = (column: Column) => lately(column, 1) || held.has(column.deliveryId);
  const template = (count: number) => `minmax(0,1fr) ${written ? "minmax(0,1fr) " : ""}repeat(${count}, 52px)`;
  const narrow = (column: Column) => inNarrow(column) ? "" : "@max-[860px]:hidden";
  const unshown = (among: Column[]) => columns.filter(column => !among.some(each => each.deliveryId === column.deliveryId)).length;
  const more = (count: number, when: string) => count > 0 && <button type="button" onClick={onRecords} className={`${when} flex-none rounded-sm underline underline-offset-2 hover:text-foreground`}>前面还有 {count} 次</button>;
  const row = "grid gap-x-3 px-3.5 [grid-template-columns:var(--wide)] @max-[860px]:[grid-template-columns:var(--narrow)]";
  return (
    <>
      {before && <div className="text-body"><Markdown source={before} /></div>}
      <div role="table" aria-label="验收" className="overflow-hidden rounded-lg border border-border bg-card" style={{ "--wide": template(shown.length), "--narrow": template(shown.filter(inNarrow).length) } as CSSProperties}>
        <div role="row" className={`${row} py-2 text-label text-muted-foreground`}>
          <span role="columnheader" className="flex flex-wrap items-baseline justify-between gap-x-2"><span>{written ? "怎么试" : "要做到"}</span>
            {more(unshown(shown), "@max-[860px]:hidden")}{more(unshown(shown.filter(inNarrow)), "hidden @max-[860px]:inline")}</span>
          {written && <span role="columnheader">应该看到</span>}
          {shown.map(column => <span key={column.key} role="columnheader" className={`whitespace-nowrap text-center ${narrow(column)}`}>{column.head}</span>)}
        </div>
        {items.map((item, number) => {
          const found = rows[number], mine = picked[number];
          // Of the delivery picked: the side of the merge that was pressed, or its one column where it has no two.
          const read = mine && (all.find(column => column.deliveryId === mine.deliveryId && column.after === mine.after) ?? all.find(column => column.deliveryId === mine.deliveryId));
          /** Words under the row, and before them which column they are of. */
          const from = (column: Column | undefined, seen: Seen | null | undefined) => column && seen ? { seen, of: column.head === "合并前" ? "合并前 · " : "" } : null;
          const own = (seen: Seen | null | undefined) => seen ? { seen, of: columns[seen.column]!.current ? "" : `第 ${seen.column + 1} 次 · ` } : null;
          const kept = read && (split && read.deliveryId === current ? from(read, read.results.rows[number]?.said[read.at]) : own(found?.said[read.at]));
          let latest = own(found?.seen);
          if (split) {
            const [sooner, later] = all.filter(column => column.deliveryId === current) as [Column, Column];
            const then = sooner.results.rows[number]?.seen, now = later.results.rows[number];
            // Passed since the merge with nothing said: the words of the time it failed are not set under it.
            latest = from(later, now?.seen) ?? (now?.cells[later.at] === "passed" && then?.mark !== "passed" ? null : from(sooner, then))
              ?? (latest?.of ? latest : null);
          }
          const spoken = kept ?? latest;
          // Under what could not be seen once out: what had been seen of it until then, in grey, for it no longer stands. Split, it has its column.
          const before = !split && spoken && columns[spoken.seen.column]!.current ? found!.dot?.before : null;
          // Nothing in any of them, not even a circle: every record there is kept other words here, so the condition is new.
          const anew = !!found && found.cells.every(cell => cell === null);
          return (
            <div key={number} role="row" className={`${row} gap-y-2 border-t border-border py-3`}>
              <div role="cell" className={`min-w-0 select-text ${item.how ? "" : "text-text-secondary"}`}>{item.how ? <Markdown source={item.how} /> : "还没写怎么试"}</div>
              {written && <div role="cell" className={`min-w-0 select-text text-text-secondary`}>{item.expect ? <Markdown source={item.expect} /> : "还没写应该看到什么"}</div>}
              {shown.map(column => {
                const at = column.results.rows[number], on = read?.key === column.key;
                // A side of the merge with no record of it was not looked at: it borrows no mark from the other.
                const mark = at?.cells[column.at] ?? (split && column.deliveryId === current ? "untried" : null), words = at?.said[column.at];
                return <span key={column.key} role="cell" data-mark={mark ?? undefined} className={`flex h-6 items-center justify-center ${narrow(column)}`}>
                  {words?.words ? <button type="button" aria-pressed={on} aria-label={`${column.said}，${asked[words.mark]}`}
                    onClick={() => setPicked(({ [number]: _was, ...others }) => on ? others : { ...others, [number]: { deliveryId: column.deliveryId, after: column.after } })}
                    className={`flex size-6 items-center justify-center rounded-md hover:bg-selected ${on ? "bg-selected ring-1 ring-line-strong" : ""}`}><Cell mark={mark} myTry={myTry} /></button>
                    : anew && column.at === columns.length - 1 ? <span className="whitespace-nowrap text-label text-text-secondary">新改的</span> : <Cell mark={mark} myTry={myTry} />}
                </span>;
              })}
              {spoken && <div role="cell" className={`col-span-full flex gap-2.5 rounded-md px-2.5 py-1.5 ${tints[spoken.seen.mark].row}`}>
                <span className={`flex-none text-label ${tints[spoken.seen.mark].label}`}>{heading(spoken.seen.mark === "unseen")}</span>
                <span className="min-w-0 select-text whitespace-pre-wrap break-words">{spoken.of}{name(spoken.seen.by)}{spoken.seen.words && `：${spoken.seen.words}`}</span>
              </div>}
              {before && <div role="cell" className="col-span-full flex gap-2.5 rounded-md bg-selected px-2.5 py-1.5">
                <span className="flex-none text-label text-muted-foreground">{before.result === "failed" ? "上线前没过" : "上线前看到"}</span>
                <span className="min-w-0 select-text whitespace-pre-wrap break-words">{name(before.by)}{before.words && `：${before.words}`}</span>
              </div>}
            </div>
          );
        })}
      </div>
      {after && <div className="text-body"><Markdown source={after} /></div>}
    </>
  );
}

export function Acceptance({ detail, pulls, name, myTry = false, onRecords }: { /** The try is the person's to make. */ myTry?: boolean; detail: Facts; pulls: PullRequestsView | null | undefined; name: (id: string) => string; /** To the records, where the deliveries no longer in the table are. */ onRecords: () => void }) {
  // Where an opinion is asked for there is nothing to pass; where nothing was handed in, nothing to tick.
  const results = detail.proposal?.acceptancePurpose === "opinion" ? null : resultsOf(detail, acceptanceConditions(detail.revision.acceptance));
  const items = detail.proposal?.acceptanceItems, seen = seenOf(detail), notPass = detail.proposal?.notPass;
  const conditions = items ?? (acceptanceConditions(detail.revision.acceptance).length ? undefined : []);
  const handed = deliveryOf(detail), mergedAt = handed ? mergedAtOf(handed, detail.completion?.pullRequest ?? null, pulls?.items ?? []) : null;
  return (
    <div className="flex flex-col gap-3">
      {results?.columns.length && itemsOf(detail).length ? <Table detail={detail} results={results} mergedAt={mergedAt} name={name} myTry={myTry} onRecords={onRecords} /> : items ? (
        <ol className="flex flex-col gap-2.5">
          {items.map((item, index) => (
            <li key={index} className={`flex flex-col gap-2 rounded-lg border bg-card px-3.5 py-3 ${item.how && item.expect ? "border-border" : "border-line-strong"}`}>
              <div className="grid grid-cols-2 gap-3.5">
                <span className={`select-text ${item.how ? "" : "text-text-secondary"}`}>{item.how ?? "还没写怎么试"}</span>
                <span className="select-text text-text-secondary">{item.expect ?? "还没写应该看到什么"}</span>
              </div>
              {seen[index] && <p className="select-text rounded-md bg-selected px-2.5 py-1.5"><span className="mr-2 text-label text-muted-foreground">{heading(seen[index].unseen)}</span>{seen[index].words}</p>}
            </li>
          ))}
        </ol>
      ) : conditions?.length === 0 ? <p>还没写怎样算完成</p>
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
