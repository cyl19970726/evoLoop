/** What was found of each thing to try, as the 任务 tab has it: before the version was installed, and after it where somebody has looked since. */
import { acceptanceConditions } from "@evoloop/contracts";
import { itemsOf, type Facts } from "../task/model";
import { resultsOf, type Mark, type Results } from "../task/results";

export interface Tried { key: number; how: string; marks: Mark[]; words: string; failed: boolean; /** What is said of it is of the delivery that stands. */ ofLast: boolean }

/**
 * What was found, as it stood at `boundary` and, where somebody has looked since, apart from that: each judged on its own records.
 * `standing`: the column of the delivery that stands, -1 where it has none.
 */
export function stagesOf(detail: Facts, conditions: readonly string[], boundary: string | null): Array<{ results: Results; standing: number }> {
  const records = detail.observations ?? [];
  const later = boundary ? records.filter(item => item.createdAt > boundary) : [];
  return (later.length ? [records.filter(item => item.createdAt <= boundary!), later] : [records]).map(observations => {
    const results = resultsOf({ ...detail, observations }, conditions);
    return { results, standing: results.columns.findIndex(column => column.current) };
  });
}

/** `twice`: each has a mark for before it was installed and one for after. Failed ones first. */
export function triedOf(detail: Facts, installedAt: string | null): { rows: Tried[]; twice: boolean } {
  // A record keeps of a condition its whole line, as the service wrote it: matched by that, not by the short 怎么试 shown here.
  const conditions = acceptanceConditions(detail.revision.acceptance);
  const stages = stagesOf(detail, conditions, installedAt);
  const rows = itemsOf(detail).map((item, index): Tried => {
    // With items written and no numbered line in what counts as done there is no row of it: nothing was found.
    const marks = stages.map(({ results, standing }): Mark => results.rows[index]?.cells[standing] ?? "untried");
    const last = stages.map(({ results, standing }) => ({ seen: results.rows[index]?.seen, standing })).findLast(stage => stage.seen);
    const earlier = !!last && last.seen!.column !== last.standing;
    const words = last ? `${earlier ? "前一版：" : ""}${last.seen!.words}` : item.expect ? `应该看到：${item.expect}` : "";
    return { key: index, how: item.how, marks, words, failed: marks.includes("failed"), ofLast: !!last && !earlier };
  }).sort((a, b) => Number(b.failed) - Number(a.failed));
  return { rows, twice: stages.length > 1 };
}
