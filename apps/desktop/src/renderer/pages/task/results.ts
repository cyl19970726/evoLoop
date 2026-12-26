/** What was found of each written condition, delivery by delivery: the ticks beside what counts as done. */
import { deliveryOf, type Facts } from "./model";

export type Mark = "passed" | "failed" | "untried";
/** One delivery that was tried, or the one that stands checked and waits to be. */
export interface Column { deliveryId: string; current: boolean }
/** What was seen, with the column whose cell it goes with and who said it. */
export interface Seen { column: number; words: string; by: string; mark: Mark }
/** `said`: what each delivery's cell has written of it; `seen`: the latest of them, which stands under the condition. */
export interface Results { columns: Column[]; rows: Array<{ cells: Array<Mark | null>; said: Array<Seen | null>; seen: Seen | null }>; passed: number }

export function resultsOf(detail: Facts, conditions: readonly string[]): Results {
  // A record goes to the condition whose words it kept: the one at its number, else the only other with the same words, else none.
  const rowOf = (number: number, words: string): number => {
    if (conditions[number - 1] === words) return number - 1;
    const first = conditions.indexOf(words);
    return first === conditions.lastIndexOf(words) ? first : -1;
  };
  const records = [...detail.observations ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .flatMap(record => record.conditionReview?.results.length ? [{ ...record, review: record.conditionReview }] : []);
  const current = deliveryOf(detail);
  // It waits to be tried only while nothing at all is on record of it: a record that did not go condition by condition leaves no cell to fill.
  const waits = current?.technicalResult === "passed" && !detail.observations?.some(record => record.deliveryId === current.id) ? current.id : null;
  const columns = [...detail.deliveries ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .filter(delivery => delivery.id === waits || records.some(record => record.deliveryId === delivery.id))
    .map(delivery => ({ deliveryId: delivery.id, current: delivery.id === current?.id }));

  const rows = conditions.map((_, row) => {
    const found = columns.map(column => {
      const said = records.filter(record => record.deliveryId === column.deliveryId)
        .flatMap(record => record.review.results.filter(result => rowOf(result.number, result.condition) === row).map(result => ({ result, by: record.observer })));
      // The last record to say pass or not decides the cell, and its own words go with it; one that could not check takes nothing back.
      const decides = said.filter(one => one.result.result !== "notChecked").at(-1) ?? said.at(-1);
      // No record of it: to be tried, of the delivery that stands now; of an earlier one the condition was not yet written.
      if (!decides) return { mark: column.current ? "untried" as const : null, words: undefined, by: "" };
      const { result } = decides;
      return { mark: result.result === "notChecked" ? "untried" as const : result.result,
        words: result.seen ?? (result.result === "failed" ? result.reason : undefined), by: decides.by };
    });
    const said = found.map((cell, column) => cell.words ? { column, words: cell.words, by: cell.by, mark: cell.mark! } : null);
    return { cells: found.map(cell => cell.mark), said, seen: said.findLast(Boolean) ?? null };
  });

  const standing = columns.findIndex(column => column.current);
  return { columns, rows, passed: standing < 0 ? 0 : rows.filter(row => row.cells[standing] === "passed").length };
}
