import { acceptanceConditions } from "@evoloop/contracts";
import type { Facts } from "../task/model";
import { resultsOf } from "../task/results";

/** Said of one left unlooked at with no words of it. */
const wordless = "有一条没看成";

/**
 * What the Task's page draws the yellow dot by, as resultsOf has it: how many conditions of the delivery that stands, and of the one last said so
 * its number, how many conditions there are, and the words, "" where none were written. Null: no dot.
 */
export function unseenOf(detail: Facts): { count: number; number: number; of: number; words: string } | null {
  // A record keeps of a condition its whole line, as the service wrote it, so that is what it is matched by.
  const conditions = acceptanceConditions(detail.revision.acceptance);
  const dots = resultsOf(detail, conditions).rows.flatMap((row, index) => row.dot ? [{ ...row.dot, number: index + 1 }] : []);
  const last = dots.sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  return last ? { count: dots.length, number: last.number, of: conditions.length, words: last.words } : null;
}

/** The words of it alone; null: nothing is left unlooked at. */
export function uncheckedOut(detail: Facts): string | null {
  const unseen = unseenOf(detail);
  return unseen ? unseen.words || wordless : null;
}
