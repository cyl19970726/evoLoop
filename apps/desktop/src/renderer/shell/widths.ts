/**
 * How wide the side and the conversation were dragged to (canvas board 136), kept on this computer for each Space. Null: never dragged, or put
 * back, and then the side is 248 and the conversation four tenths of what is left.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ask, useSpace } from "../data/hooks";

export const sideLeast = 200, sideUsual = 248, sideMost = 360;
/** Neither the conversation nor the right side goes under this; where the two do not both fit, they are one row of tabs. */
export const paneLeast = 320;

export interface Widths { side: number | null; chat: number | null }

/** How wide the side is in a window this wide. One left wider than usual gives way, as far as usual, to keep the two beside it at theirs; what was
 * left is not forgotten, and comes back with the room. */
export function sideShown(kept: number | null, window: number): number {
  const left = Math.max(sideLeast, Math.min(sideMost, kept ?? sideUsual));
  return left <= sideUsual ? left : Math.max(sideUsual, Math.min(left, window - 2 * paneLeast));
}
/** The widest it can be dragged: where the two beside it fit now, to where they are both at their least, so that dragging it never turns them into
 * a row of tabs. Where they do not fit anyway, as far as usual, which is as far as it would be shown. */
export const sideRoom = (window: number, shown: number): number => window - shown >= 2 * paneLeast ? Math.min(sideMost, window - 2 * paneLeast) : sideUsual;
/** Whether the conversation and the right side fit beside each other. */
export const bothFit = (side: number | null, window: number): boolean => window - sideShown(side, window) >= 2 * paneLeast;

const none: Widths = { side: null, chat: null };
const held = new Map<string, Widths>(), dragged = new Map<string, Partial<Widths>>(), listeners = new Set<() => void>();
/** The reading of what was written, for each Space: whether it was read. One that could not be is asked for again. */
const reading = new Map<string, Promise<boolean>>();
const put = (spaceId: string, next: Widths) => { held.set(spaceId, next); listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

function load(spaceId: string): Promise<boolean> {
  let read = reading.get(spaceId);
  if (!read) reading.set(spaceId, read = ask("place.read", { spaceId, page: "widths" }).then(reply => {
    if (!reply.ok) { reading.delete(spaceId); return false; }
    let kept = none;
    try {
      const written = JSON.parse(reply.value.text ?? "") as Partial<Widths>;
      kept = { side: number(written.side), chat: number(written.chat) };
    } catch { /* Nothing written, or nothing that can be understood. */ }
    // What was dragged while it was being read stands over it.
    put(spaceId, { ...kept, ...dragged.get(spaceId) });
    return true;
  }));
  return read;
}

/** The widths, what changes them while a line is dragged, and what writes them down once it is let go. */
export function useWidths(): [Widths, (more: Partial<Widths>) => void, () => void] {
  const { id: spaceId } = useSpace();
  const widths = useSyncExternalStore(subscribe, () => held.get(spaceId) ?? none);
  useEffect(() => void load(spaceId), [spaceId]);
  const change = useCallback((more: Partial<Widths>) => {
    dragged.set(spaceId, { ...dragged.get(spaceId), ...more });
    put(spaceId, { ...held.get(spaceId) ?? none, ...more });
  }, [spaceId]);
  // Written over only once it has been read: what one line was left at is not lost by dragging the other.
  const save = useCallback(() => void load(spaceId).then(read => { if (read) void ask("place.write", { spaceId, page: "widths", text: JSON.stringify(held.get(spaceId)) }); }), [spaceId]);
  return [widths, change, save];
}

const resized = (changed: () => void) => { window.addEventListener("resize", changed); return () => window.removeEventListener("resize", changed); };
/** Something told by the window's width, drawn again only when what is told changes. */
export const useOfWindow = <T extends number | boolean>(tell: (width: number) => T): T => useSyncExternalStore(resized, () => tell(window.innerWidth));
