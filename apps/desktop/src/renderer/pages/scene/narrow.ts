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

/** `has`: the page has a right side. `working`: whether it is at it, null while that is not known. `asked`: what it has stopped to ask the person,
 * by id. `filled`: the right side was left filling the page, so it is what stays up. */
export function useSides(has: boolean, working: boolean | null, asked: readonly string[], filled: boolean): Sides {
  const narrow = useSyncExternalStore(subscribe, () => matchMedia(query).matches) && has;
  const [picked, front] = useState<boolean | null>(null);
  // Widened, what was picked is forgotten: narrowed again it is as for the first time.
  if (!narrow && picked !== null) front(null);
  const aside = narrow && (picked ?? filled);
  const [unseen, setUnseen] = useState(false);
  const was = useRef(working), seen = useRef(new Set(asked)), ids = asked.join();
  // It stops, or asks something not asked before, while another tab is up: what it said has not been seen.
  useEffect(() => {
    const news = ids.split(",").filter(id => id && !seen.current.has(id));
    for (const id of news) seen.current.add(id);
    if (aside && (was.current && working === false || news.length > 0)) setUnseen(true);
    was.current = working;
  }, [working, ids, aside]);
  useEffect(() => { if (!aside) setUnseen(false); }, [aside]);
  return { narrow, aside, front, unseen };
}

/** `leftForChat`: the person turns to the conversation, so a right side that filled the page does not fill it again once widened. */
export const tabbed = (sides: Sides, leftForChat: () => void): Tabbed | undefined =>
  sides.narrow ? { chat: !sides.aside, unseen: sides.unseen, toChat: () => { sides.front(false); leftForChat(); } } : undefined;
/** The part of the conversation the row of tabs, and what a tab shows, lie over: its height less the box under it. */
export const chatArea = (sides: Pick<Sides, "narrow" | "aside">): string => !sides.narrow ? "" : `[anchor-name:--chat-area] pt-[42px]${sides.aside ? " invisible" : ""}`;
/** The right side narrowed, over that part: the row of tabs, and what the tab shows. With the conversation up, what a tab had put up is only unseen
 * there, as large as it was, and presses go through to what is under it. */
export const overChat = (aside: boolean): string =>
  // Drawn also while what it is anchored to is not: left to itself, what is anchored to something unseen is not painted either.
  `absolute [position-anchor:--chat-area] [position-visibility:always] top-[anchor(top)] right-[anchor(right)] bottom-[anchor(bottom)] left-[anchor(left)] ${aside ? "bg-background" : "pointer-events-none"}`;
