import { acceptanceConditions } from "@evoloop/contracts";
import type { Facts } from "../task/model";
import { resultsOf } from "../task/results";

/** Said of one left unlooked at with no words of it. */
const wordless = "有一条没看成";

/**
 * What could not be looked at once it was out: the words of the last record saying so of a condition nobody has said pass or not since; null:
 * nothing. Only what was written since the handover counts, for before the merge much can only be seen once merged. Which record decides a
 * condition is resultsOf's to say.
 */
export function uncheckedOut(detail: Facts): string | null {
  const since = detail.completion?.handedOver?.handedOverAt;
  if (!since) return null;
  const out = (detail.observations ?? []).filter(record => record.createdAt > since).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(record => record.conditionReview ? { ...record, conditionReview: { ...record.conditionReview,
      results: record.conditionReview.results.map(result => result.result === "notChecked" && !result.seen ? { ...result, seen: wordless } : result) } } : record);
  // A record keeps of a condition its whole line, as the service wrote it, so that is what it is matched by.
  const { columns, rows } = resultsOf({ ...detail, observations: out }, acceptanceConditions(detail.revision.acceptance));
  const standing = columns.findIndex(column => column.current);
  const left = new Set(rows.flatMap(row => row.said[standing]?.mark === "untried" ? [row.said[standing]!.words] : []));
  return out.flatMap(record => record.conditionReview?.results ?? [])
    .flatMap(result => result.result === "notChecked" && left.has(result.seen!) ? [result.seen!] : []).at(-1) ?? null;
}
