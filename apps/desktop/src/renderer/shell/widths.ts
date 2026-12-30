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

/** The widest the side may be in a window this wide: less than its most where the two beside it would else go under theirs. Where they cannot both
 * be kept anyway, it is as wide as it was left. */
export const sideRoom = (window: number): number => window - 2 * paneLeast >= sideLeast ? Math.min(sideMost, window - 2 * paneLeast) : sideMost;
export const sideShown = (kept: number | null, window: number): number => Math.max(sideLeast, Math.min(sideRoom(window), kept ?? sideUsual));
/** Whether the conversation and the right side fit beside each other. */
export const bothFit = (side: number | null, window: number): boolean => window - sideShown(side, window) >= 2 * paneLeast;

const none: Widths = { side: null, chat: null };
const held = new Map<string, Widths>(), asked = new Set<string>(), listeners = new Set<() => void>();
const put = (spaceId: string, next: Widths) => { held.set(spaceId, next); listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

function load(spaceId: string) {
  if (asked.has(spaceId)) return;
  asked.add(spaceId);
  void ask("place.read", { spaceId, page: "widths" }).then(reply => {
    if (!reply.ok) { asked.delete(spaceId); return; }
    // Dragged while it was being read: what the person just did stands.
    if (held.has(spaceId)) return;
    try {
      const kept = JSON.parse(reply.value.text ?? "") as Partial<Widths>;
      put(spaceId, { side: number(kept.side), chat: number(kept.chat) });
    } catch { /* Nothing written, or nothing that can be understood. */ }
  });
}

/** The widths, what changes them while a line is dragged, and what writes them down once it is let go. */
export function useWidths(): [Widths, (more: Partial<Widths>) => void, () => void] {
  const { id: spaceId } = useSpace();
  const widths = useSyncExternalStore(subscribe, () => held.get(spaceId) ?? none);
  useEffect(() => load(spaceId), [spaceId]);
  const change = useCallback((more: Partial<Widths>) => put(spaceId, { ...held.get(spaceId) ?? none, ...more }), [spaceId]);
  const save = useCallback(() => void ask("place.write", { spaceId, page: "widths", text: JSON.stringify(held.get(spaceId) ?? none) }), [spaceId]);
  return [widths, change, save];
}

const resized = (changed: () => void) => { window.addEventListener("resize", changed); return () => window.removeEventListener("resize", changed); };
/** Something told by the window's width, drawn again only when what is told changes. */
export const useOfWindow = <T extends number | boolean>(tell: (width: number) => T): T => useSyncExternalStore(resized, () => tell(window.innerWidth));
