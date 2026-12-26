/** Where each of the words in this chat stands, for the bubbles: what went into a Turn that was running, and the place in line of what waits. */
import { createContext, useRef } from "react";
import type { ChatView } from "../../../shared/bridge";
import { interjected, placesInLine } from "./where";

export interface Standings { landed: ReadonlySet<string>; places: ReadonlyMap<string, number | null> }
const none: Standings = { landed: new Set(), places: new Map() };
/** Nothing provided: nothing is said to have gone in, and what waits says only that it waits. */
export const Standing = createContext<Standings>(none);

const same = (a: Standings, b: Standings): boolean => a.landed.size === b.landed.size && a.places.size === b.places.size
  && [...a.landed].every(id => b.landed.has(id)) && [...a.places].every(([id, place]) => b.places.get(id) === place);

/** The same object while nothing changes, so that bubbles are not drawn again for the words being written below them. */
export function useStandings(view: ChatView | null | undefined, placed: ReadonlySet<string>): Standings {
  const before = useRef(none);
  const next = view ? { landed: interjected(view.segments), places: placesInLine(view, placed) } : none;
  if (!same(before.current, next)) before.current = next;
  return before.current;
}
