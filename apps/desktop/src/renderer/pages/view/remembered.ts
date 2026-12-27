/**
 * What the right half remembers until the window is closed: which pictures have been looked at (so the strip under one can show the others small
 * without reading them, which would have the service keep each), and which side of a document or a vector picture was last on show.
 */
import { useState, useSyncExternalStore } from "react";

export type Seen = { mediaId: string } | { svg: string };
const seen = new Map<string, Seen>(), listeners = new Set<() => void>();
let version = 0;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** `key`: the Session and the path. */
export const lookedAt = (sessionId: string, path: string) => `${sessionId}\n${path}`;

export function remember(key: string, what: Seen): void {
  const before = seen.get(key);
  if (before && ("mediaId" in what ? "mediaId" in before && before.mediaId === what.mediaId : "svg" in before && before.svg === what.svg)) return;
  seen.set(key, what);
  version += 1;
  listeners.forEach(listener => listener());
}
export function useRemembered(): (key: string) => Seen | undefined {
  useSyncExternalStore(subscribe, () => version);
  return key => seen.get(key);
}

export type Side = "page" | "source";
const sides = new Map<string, Side>();
/** The side on show for one file; `first` when it has not been chosen. */
export function useSide(key: string, first: Side): [Side, (side: Side) => void] {
  const [, redraw] = useState(0);
  return [sides.get(key) ?? first, side => { sides.set(key, side); redraw(value => value + 1); }];
}
