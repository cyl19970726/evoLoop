/** Two rows of one's own Sessions can go by one name, such as one carried over to another company while the first is still going. */
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { engineNames } from "../pages/agent/who";

/**
 * What is written after the name of each row that shares it with another: its company where no other of them is of it, else its model where no other of
 * that company has it, else nothing. A row alone under its name has nothing written.
 */
export function toldApart(rows: ReadonlyArray<Pick<OwnSession, "id" | "title" | "model">>): Map<string, string> {
  return new Map(rows.flatMap((row): Array<[string, string]> => {
    const others = rows.filter(other => other.id !== row.id && other.title === row.title), ofOne = others.filter(other => other.model.runtime === row.model.runtime);
    if (!others.length) return [];
    if (!ofOne.length) return [[row.id, engineNames[row.model.runtime]]];
    return ofOne.some(other => other.model.name === row.model.name) ? [] : [[row.id, row.model.name]];
  }));
}

/** Titles that start the same for this long cannot be told apart in a narrow column. */
const alike = 8;
const word = /[A-Za-z0-9_]/;
/**
 * Sessions that have no short name yet go by their first words, and several can begin alike: what they share is left off ("…番茄钟网页"). The same
 * words throughout, or one that is all beginning, is left as it is.
 */
export function shortened(rows: ReadonlyArray<Pick<OwnSession, "id" | "title">>): Map<string, string> {
  return new Map(rows.flatMap((row): Array<[string, string]> => {
    let shared = 0;
    for (const other of rows) {
      if (other.title === row.title) continue;
      let at = 0;
      while (at < row.title.length && row.title[at] === other.title[at]) at += 1;
      shared = Math.max(shared, at);
    }
    if (shared < alike) return [];
    // Not in the middle of a word, nor of a pair that makes one character.
    while (shared && (word.test(row.title[shared] ?? "") && word.test(row.title[shared - 1]!) || /[\uD800-\uDBFF]/.test(row.title[shared - 1]!))) shared -= 1;
    const rest = row.title.slice(shared).trim();
    return shared >= alike && rest ? [[row.id, `…${rest}`]] : [];
  }));
}

/** What a row says on the way over: all that was said to it first, under its name where that name is not how those words begin. */
export function onTheWay({ title, firstWords }: Pick<OwnSession, "title" | "firstWords">): string {
  if (!firstWords) return title;
  return firstWords.trim().startsWith(title.replace(/…$/, "")) ? firstWords : `${title}\n${firstWords}`;
}
