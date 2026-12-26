/** The place in line of each message in this chat that waits, for the bubbles: a bubble has only its own message to go by. */
import { createContext, useRef } from "react";
import type { ChatView } from "../../../shared/bridge";
import { placesInLine } from "./where";

type Places = ReadonlyMap<string, number | null>;
const none: Places = new Map();
/** Nothing provided: what waits says only that it waits. */
export const Standing = createContext<Places>(none);

const same = (a: Places, b: Places): boolean => a.size === b.size && [...a].every(([id, place]) => b.get(id) === place);

/** The same object while no place changes, so that bubbles are not drawn again for the words being written below them. */
export function usePlaces(view: ChatView | null | undefined, placed: ReadonlySet<string>): Places {
  const before = useRef(none);
  const next = view ? placesInLine(view, placed) : none;
  if (!same(before.current, next)) before.current = next;
  return before.current;
}
