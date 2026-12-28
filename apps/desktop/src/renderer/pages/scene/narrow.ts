/** Narrowed, the conversation and the right side are one row of tabs, one at a time, with the box under whichever is up (canvas board NarrowKept). */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

/** Under this the 248 of the column at the left leaves no room for 320 of conversation and 400 beside it. Read at once, not measured after the
 * page is drawn: a page that was narrow all along is not one that has just turned to a tab. */
const query = "(width < 968px)";
function subscribe(changed: () => void): () => void {
  const media = matchMedia(query);
  media.addEventListener("change", changed);
  return () => media.removeEventListener("change", changed);
}

/** The row of tabs as the right side draws it: whether the conversation is the one up, whether it has said something unseen, and the way to it. */
export interface Tabbed { chat: boolean; unseen: boolean; toChat(): void }
export interface Sides {
  narrow: boolean;
  /** Narrow, and a tab of the right side is up over the conversation. */
  aside: boolean;
  /** Narrowed: up go the tabs of the right side, or the conversation. */
  front(aside: boolean): void;
  unseen: boolean;
}

/** `has`: the page has a right side. `working`: whether it is at it, null while that is not known. `filled`: the right side was left filling the
 * page, so it is what stays up. */
export function useSides(has: boolean, working: boolean | null, filled: boolean): Sides {
  const narrow = useSyncExternalStore(subscribe, () => matchMedia(query).matches) && has;
  const [picked, front] = useState<boolean | null>(null);
  // Widened, what was picked is forgotten: narrowed again it is as for the first time.
  if (!narrow && picked !== null) front(null);
  const aside = narrow && (picked ?? filled);
  const [unseen, setUnseen] = useState(false);
  const was = useRef(working);
  // It stops while another tab is up: what it said has not been seen.
  useEffect(() => {
    if (was.current && working === false && aside) setUnseen(true);
    was.current = working;
  }, [working, aside]);
  useEffect(() => { if (!aside) setUnseen(false); }, [aside]);
  return { narrow, aside, front, unseen };
}

export const tabbed = (sides: Sides): Tabbed | undefined =>
  sides.narrow ? { chat: !sides.aside, unseen: sides.unseen, toChat: () => sides.front(false) } : undefined;
/** The part of the conversation the row of tabs, and what a tab shows, lie over: its height less the box under it. */
export const chatArea = (sides: Pick<Sides, "narrow" | "aside">): string => !sides.narrow ? "" : `[anchor-name:--chat-area] pt-[42px]${sides.aside ? " invisible" : ""}`;
/** The right side narrowed: the row of tabs alone, or with what the tab shows, over that part. */
export const overChat = (aside: boolean): string =>
  // Drawn also while what it is anchored to is not: left to itself, what is anchored to something unseen is not painted either.
  `absolute bg-background [position-anchor:--chat-area] [position-visibility:always] top-[anchor(top)] right-[anchor(right)] left-[anchor(left)] ${aside ? "bottom-[anchor(bottom)]" : "h-[42px]"}`;
