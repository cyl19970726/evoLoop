/** What the Task is and what counts as done: the same words at every time. */
import { useMemo, useState, type CSSProperties } from "react";
import { leadFirst } from "./side";
import { Markdown } from "../agent/Markdown";
import { Check, X } from "lucide-react";
import { acceptanceConditions, acceptanceLayout } from "@evoloop/contracts";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import { itemsOf, type Facts } from "./model";
import { resultsOf, type Mark, type Results, type Seen } from "./results";

export function Story({ detail, big = false }: { detail: Facts; /** A short first paragraph is set larger, where it stands. */ big?: boolean }) {
  // The table the service writes into the body is drawn by `Acceptance`, once.
  const words = useMemo(() => stripAcceptanceBlock(detail.revision.content), [detail.revision.content]);
  return <div className={`text-body ${big && leadFirst(words) ? "[&>div>p:first-child]:text-[17px] [&>div>p:first-child]:text-text-secondary" : ""}`}><Markdown source={words} /></div>;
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

function Cell({ mark }: { mark: Mark | null }) {
  if (mark === "passed") return <Check size={16} aria-label="过" className="text-(--role-green)" />;
  if (mark === "failed") return <X size={16} aria-label="没过" className="text-destructive" />;
  // The ring with a dot, as 今天 draws it.
  if (mark === "unseen") return <span role="img" aria-label="没看成" className="flex size-[18px] items-center justify-center rounded-full border-[1.5px] border-warning"><i className="size-[7px] rounded-full bg-warning" /></span>;
  return mark ? <span role="img" aria-label="还没试" className="size-2.5 rounded-full border-[1.5px] border-warning" /> : null;
}

/** Read out on a cell that has something written: which time, how it went, and that pressing shows the words. */
const asked: Record<Mark, string> = { passed: "过了，看看到了什么", failed: "没过，看原因", unseen: "没看成，看原因", untried: "还没试" };

/** Each condition with what was found of it: the last three deliveries, in a narrow window the last one. */
function Table({ detail, results, name, onRecords }: { detail: Facts; results: Results; name: (id: string) => string; onRecords: () => void }) {
  // By the delivery, not the column: a new one handed in does not move what is being read.
  const [picked, setPicked] = useState<Record<number, string>>({});
  const items = itemsOf(detail), written = items.some(item => item.expect !== null);
  const layout = acceptanceLayout(detail.revision.acceptance), { before } = layout;
  // The service puts what does not count after the words it makes of the entries; it stands in its own box under the table. A rule of the
  // project may be written after that line, so the line is taken out wherever it is.
  const notPass = detail.proposal?.notPass?.replace(/\s+/g, " ").trim(), said = `什么不算过：${notPass}`;
  const after = notPass ? layout.after.split("\n").filter(line => line.trim() !== said).join("\n").trim() : layout.after;
  const { columns, rows, phases } = results;
  // The delivery that stands takes two places once it was looked at both before it went out and after.
  const places: Array<{ column: (typeof columns)[number]; at: number; phase?: "before" | "after" }> = columns.flatMap((column, at) =>
    column.current && phases ? [{ column, at, phase: "before" as const }, { column, at, phase: "after" as const }] : [{ column, at }]);
  const keyOf = ({ column, phase }: (typeof places)[number]) => phase ? `${column.deliveryId}:${phase}` : column.deliveryId;
  const titleOf = ({ column, at, phase }: (typeof places)[number]) => phase ? phase === "before" ? "上线前" : "上线后" : columns.length === 1 && column.current ? "结果" : `第 ${at + 1} 次`;
  /** What was found at a place, and what it has written of it. */
  const foundAt = (number: number, { at, phase }: (typeof places)[number]): { mark: Mark | null; words: Seen | null } => {
    if (!phase) return { mark: rows[number]?.cells[at] ?? null, words: rows[number]?.said[at] ?? null };
    const side = phases![number]?.[phase];
    return side ? { mark: side.mark, words: side.words || side.mark === "unseen" ? { column: at, words: side.words, by: side.by, mark: side.mark } : null } : { mark: null, words: null };
  };
  // The last three, narrow the last one; and whatever is being read, however many came after it, until another is pressed.
  const held = new Set(Object.values(picked).map(key => key.split(":")[0]));
  const shown = places.filter(({ column, at }) => at >= columns.length - 3 || held.has(column.deliveryId));
  const times = (of: typeof shown) => new Set(of.map(each => each.at)).size;
  const inNarrow = ({ column, at }: (typeof shown)[number]) => at === columns.length - 1 || held.has(column.deliveryId);
  const template = (count: number) => `minmax(0,1fr) ${written ? "minmax(0,1fr) " : ""}repeat(${count}, 52px)`;
  const narrow = (each: (typeof shown)[number]) => inNarrow(each) ? "" : "@max-[860px]:hidden";
  const more = (count: number, when: string) => count > 0 && <button type="button" onClick={onRecords} className={`${when} flex-none rounded-sm underline underline-offset-2 hover:text-foreground`}>前面还有 {count} 次</button>;
  const row = "grid gap-x-3 px-3.5 [grid-template-columns:var(--wide)] @max-[860px]:[grid-template-columns:var(--narrow)]";
  return (
    <>
      {before && <div className="text-body"><Markdown source={before} /></div>}
      <div role="table" aria-label="验收" className="overflow-hidden rounded-lg border border-border bg-card" style={{ "--wide": template(shown.length), "--narrow": template(shown.filter(inNarrow).length) } as CSSProperties}>
        <div role="row" className={`${row} py-2 text-label text-muted-foreground`}>
          <span role="columnheader" className="flex flex-wrap items-baseline justify-between gap-x-2"><span>{written ? "怎么试" : "要做到"}</span>
            {more(columns.length - times(shown), "@max-[860px]:hidden")}{more(columns.length - times(shown.filter(inNarrow)), "hidden @max-[860px]:inline")}</span>
          {written && <span role="columnheader">应该看到</span>}
          {shown.map(each => <span key={keyOf(each)} role="columnheader" className={`text-center ${narrow(each)}`}>{titleOf(each)}</span>)}
        </div>
        {items.map((item, number) => {
          const found = rows[number], chosen = places.find(place => keyOf(place) === picked[number]);
          const kept = chosen ? foundAt(number, chosen).words : null, latest = found?.seen;
          const under = (seen: Seen) => (
            <div role="cell" className={`col-span-full flex gap-2.5 rounded-md px-2.5 py-1.5 ${tints[seen.mark].row}`}>
              <span className={`flex-none text-label ${tints[seen.mark].label}`}>{heading(seen.mark === "unseen")}</span>
              <span className="min-w-0 select-text whitespace-pre-wrap break-words">{columns[seen.column]!.current ? "" : `第 ${seen.column + 1} 次 · `}{name(seen.by)}{seen.words && `：${seen.words}`}</span>
            </div>
          );
          // Under what could not be seen once out: what had been seen of it until then, in grey, for it no longer stands.
          const spoken = kept ?? latest, before = spoken && columns[spoken.column]!.current && !(kept && chosen?.phase === "before") ? found!.dot?.before : null;
          // Nothing in any of them, not even a circle: every record there is kept other words here, so the condition is new.
          const anew = !!found && found.cells.every(cell => cell === null);
          return (
            <div key={number} role="row" className={`${row} gap-y-2 border-t border-border py-3`}>
              <div role="cell" className={`min-w-0 select-text ${item.how ? "" : "text-warning"}`}>{item.how ? <Markdown source={item.how} /> : "还没写怎么试"}</div>
              {written && <div role="cell" className={`min-w-0 select-text ${item.expect ? "text-text-secondary" : "text-warning"}`}>{item.expect ? <Markdown source={item.expect} /> : "还没写应该看到什么"}</div>}
              {shown.map(each => {
                const key = keyOf(each), { mark, words } = foundAt(number, each), on = picked[number] === key;
                return <span key={key} role="cell" data-mark={mark ?? undefined} className={`flex h-6 items-center justify-center ${narrow(each)}`}>
                  {words?.words ? <button type="button" aria-pressed={on} aria-label={`${each.phase ? titleOf(each) : `第 ${each.at + 1} 次`}，${asked[words.mark]}`}
                    onClick={() => setPicked(({ [number]: was, ...others }) => was === key ? others : { ...others, [number]: key })}
                    className={`flex size-6 items-center justify-center rounded-md hover:bg-selected ${on ? "bg-selected ring-1 ring-line-strong" : ""}`}><Cell mark={mark} /></button>
                    : anew && each.at === columns.length - 1 && each.phase !== "before" ? <span className="whitespace-nowrap text-label text-warning">新改的</span> : <Cell mark={mark} />}
                </span>;
              })}
              {spoken && under(spoken)}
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

export function Acceptance({ detail, name, onRecords }: { detail: Facts; name: (id: string) => string; /** To the records, where the deliveries no longer in the table are. */ onRecords: () => void }) {
  // Where an opinion is asked for there is nothing to pass; where nothing was handed in, nothing to tick.
  const results = detail.proposal?.acceptancePurpose === "opinion" ? null : resultsOf(detail, acceptanceConditions(detail.revision.acceptance));
  const items = detail.proposal?.acceptanceItems, seen = seenOf(detail), notPass = detail.proposal?.notPass;
  const conditions = items ?? (acceptanceConditions(detail.revision.acceptance).length ? undefined : []);
  return (
    <div className="flex flex-col gap-3">
      {results?.columns.length && itemsOf(detail).length ? <Table detail={detail} results={results} name={name} onRecords={onRecords} /> : items ? (
        <ol className="flex flex-col gap-2.5">
          {items.map((item, index) => (
            <li key={index} className={`flex flex-col gap-2 rounded-lg border bg-card px-3.5 py-3 ${item.how && item.expect ? "border-border" : "border-warning"}`}>
              <div className="grid grid-cols-2 gap-3.5">
                <span className={`select-text ${item.how ? "" : "text-warning"}`}>{item.how ?? "还没写怎么试"}</span>
                <span className={`select-text ${item.expect ? "text-text-secondary" : "text-warning"}`}>{item.expect ?? "还没写应该看到什么"}</span>
              </div>
              {seen[index] && <p className="select-text rounded-md bg-selected px-2.5 py-1.5"><span className="mr-2 text-label text-muted-foreground">{heading(seen[index].unseen)}</span>{seen[index].words}</p>}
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
