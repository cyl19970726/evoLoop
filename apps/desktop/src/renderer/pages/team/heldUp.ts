/** What 成员 says of the two lists of 协作 in one line (canvas board 124): the same names, and the same counts, as over the lists themselves. */
import { tasksIn, type Item } from "../../../shared/steps";
import { counted } from "../goals/look";

export interface HeldUp {
  /** Something is held up, as far as is known for sure. */
  red: boolean;
  /** A list with nothing in it is not here. `count`: null where who stands still at no Task is all there is in it, as over the list. */
  parts: Array<{ name: string; count: string | null }>;
  /** Said where there is no list to name. */
  alone: string | null;
}
/** `unread`: the open work could not be read. `missing`: who took it up was not all read. `more`: there are open Tasks that were not read. Null: there is nothing to say. */
export function heldUp({ long, fine }: { long: readonly Item[]; fine: readonly Item[] }, { unread, missing, more }: { unread: boolean; missing: boolean; more: boolean }): HeldUp | null {
  if (unread) return { red: false, parts: [], alone: "有没有耽搁没读到" };
  const parts = ([["耽搁了", long], ["没耽搁", fine]] as const).flatMap(([name, items]) => items.length ? [{ name, count: listCount(items, atLeast(more, missing)) }] : []);
  if (parts.length) return { red: long.length > 0 && !missing, parts, alone: null };
  return missing ? { red: false, parts, alone: "有没有耽搁没读全" } : null;
}
/** Of either of the two lists: with who took them up not all read some stand in the wrong one, so that it can be fewer as well. */
export const atLeast = (more: boolean, missing: boolean): boolean => more && !missing;
/** Over a list: how many Tasks it has; null for none. */
export const listCount = (items: readonly Item[], least: boolean): string | null => { const count = tasksIn(items); return count > 0 ? counted(count, least) : null; };
