import { acceptanceConditions } from "@evoloop/contracts";
import type { Facts } from "../task/model";
import { resultsOf } from "../task/results";

/** Said of one left unlooked at with no words of it. */
const wordless = "有一条没看成";

/**
 * What could not be looked at once it was out: of the conditions resultsOf leaves unseen, the words last written; null: none. The Task's page reads
 * the same, so the two say one thing.
 */
export function uncheckedOut(detail: Facts): string | null {
  // A record keeps of a condition its whole line, as the service wrote it, so that is what it is matched by.
  const left = resultsOf(detail, acceptanceConditions(detail.revision.acceptance)).rows.flatMap(row => row.unseenOut ? [row.unseenOut] : []);
  const last = left.sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  return last ? last.words || wordless : null;
}
