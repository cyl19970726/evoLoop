/** What was found of each written condition, delivery by delivery: the ticks beside what counts as done. */
import { deliveryOf, type Facts } from "./model";

/** `unseen`: tried and could not be looked at; `untried`: nothing is on record of it. */
export type Mark = "passed" | "failed" | "unseen" | "untried";
/** One delivery that was tried, or the one that stands checked and waits to be. */
export interface Column { deliveryId: string; current: boolean }
/** What was seen, with the column whose cell it goes with and who said it. */
export interface Seen { column: number; words: string; by: string; mark: Mark }
/**
 * The yellow dot of the delivery that stands: when it was last said it could not be looked at, and in what words. `before`: what had been seen of it
 * until it went out, and whether it had passed then, where only what was said since left it unseen.
 */
export interface Dot { at: string; words: string; before: { words: string; by: string; result: "passed" | "failed" } | null }
/** What was found on one side of the delivery going out. */
export interface Found { mark: Mark; words: string; by: string }
/**
 * `said`: what each delivery's cell has written of it; `seen`: the latest of them, which stands under the condition; `dot`: null unless the delivery
 * that stands draws the yellow dot there, which the Task's page and 今天 both go by. `passed` and `unseen` count that delivery.
 */
export interface Results { columns: Column[]; rows: Array<{ cells: Array<Mark | null>; said: Array<Seen | null>; seen: Seen | null; dot: Dot | null }>; passed: number; unseen: number;
  /** Of the delivery that stands, what was found before it went out and what after, row by row; null unless it was looked at on both sides. */
  phases: Array<{ before: Found | null; after: Found | null }> | null }

export function resultsOf(detail: Facts, conditions: readonly string[]): Results {
  // A record goes to the condition whose words it kept: the one at its number, else the only other with the same words, else none.
  const rowOf = (number: number, words: string): number => {
    if (conditions[number - 1] === words) return number - 1;
    const first = conditions.indexOf(words);
    return first === conditions.lastIndexOf(words) ? first : -1;
  };
  const records = [...detail.observations ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap(record => record.conditionReview?.results.length ? [{ ...record, review: record.conditionReview }] : []);
  const current = deliveryOf(detail), since = detail.completion?.handedOver?.handedOverAt;
  // It waits to be tried only while nothing at all is on record of it: a record that did not go condition by condition leaves no cell to fill.
  const waits = current?.technicalResult === "passed" && !detail.observations?.some(record => record.deliveryId === current.id) ? current.id : null;
  const columns = [...detail.deliveries ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .filter(delivery => delivery.id === waits || records.some(record => record.deliveryId === delivery.id))
    .map(delivery => ({ deliveryId: delivery.id, current: delivery.id === current?.id }));

  const own = since && columns.some(column => column.current) ? records.filter(record => record.deliveryId === current!.id) : [];
  const phases: Results["phases"] = own.some(record => record.createdAt <= since!) && own.some(record => record.createdAt > since!) ? [] : null;

  const rows = conditions.map((_, row) => {
    let dot: Dot | null = null;
    const found = columns.map(column => {
      const said = records.filter(record => record.deliveryId === column.deliveryId)
        .flatMap(record => record.review.results.filter(result => rowOf(result.number, result.condition) === row).map(result => ({ result, by: record.observer, at: record.createdAt })));
      // Of the delivery that stands, what was said since it went out goes first: before the merge much can only be seen once merged.
      const out = column.current && since ? said.filter(one => one.at > since) : [];
      // The last record to say pass or not decides the cell, and its own words go with it; one that could not check takes nothing back.
      const last = (of: typeof said) => of.filter(one => one.result.result !== "notChecked").at(-1) ?? of.at(-1);
      const decides = last(out.length ? out : said);
      if (column.current && phases) {
        const found = (one: (typeof said)[number] | undefined): Found | null => one ? { mark: one.result.result === "notChecked" ? "unseen" : one.result.result,
          words: one.result.seen ?? (one.result.result === "failed" ? one.result.reason : ""), by: one.by } : null;
        phases[row] = { before: found(last(said.filter(one => one.at <= since!))), after: found(last(out)) };
      }
      if (column.current && decides?.result.result === "notChecked") {
        const before = out.length ? said.filter(one => one.at <= since! && one.result.result !== "notChecked").at(-1) : undefined;
        dot = { at: decides.at, words: decides.result.seen ?? "",
          before: before ? { words: before.result.seen ?? (before.result.result === "failed" ? before.result.reason : ""), by: before.by, result: before.result.result === "failed" ? "failed" : "passed" } : null };
      }
      // No record of it: to be tried, of the delivery that stands now; of an earlier one the condition was not yet written.
      if (!decides) return { mark: column.current ? "untried" as const : null, words: undefined, by: "" };
      const { result } = decides;
      return { mark: result.result === "notChecked" ? "unseen" as const : result.result,
        words: result.seen ?? (result.result === "failed" ? result.reason : undefined), by: decides.by };
    });
    // Of the delivery that stands, that it could not be seen is said even with no words of why.
    const said = found.map((cell, column) => cell.words || cell.mark === "unseen" && columns[column]!.current ? { column, words: cell.words ?? "", by: cell.by, mark: cell.mark! } : null);
    return { cells: found.map(cell => cell.mark), said, seen: said.findLast(Boolean) ?? null, dot: dot as Dot | null };
  });

  const standing = columns.findIndex(column => column.current);
  const count = (mark: Mark) => standing < 0 ? 0 : rows.filter(row => row.cells[standing] === mark).length;
  return { columns, rows, passed: count("passed"), unseen: count("unseen"), phases };
}
