/**
 * What the side remembers on this computer, for each Space: whether the Sessions put aside are shown (canvas board 127), and up to when each
 * Session has been seen (board 124). The side and a Session's page share the one copy.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { ask, useSpace } from "../data/hooks";
import { readSide, type Side } from "../../shared/replied";
import { useInFront } from "./useInFront";

/** `read`: what this computer had is in it. Until then changes wait, so that none of them writes over what was there. */
interface Held { side: Side; read: boolean; changes: Change[] }
/** Gives back what it was given where there is nothing to change. */
type Change = (side: Side) => Side;

const nothing: Held = { side: { keptOpen: false, seen: null }, read: false, changes: [] };
const held = new Map<string, Held>(), asked = new Set<string>(), listeners = new Set<() => void>();
const of = (spaceId: string) => held.get(spaceId) ?? nothing;
const put = (spaceId: string, next: Held) => { held.set(spaceId, next); listeners.forEach(listener => listener()); };
const write = (spaceId: string, side: Side) =>
  void ask("place.write", { spaceId, page: "side", text: JSON.stringify(side.seen ? side : { keptOpen: side.keptOpen }) });
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function load(spaceId: string) {
  if (asked.has(spaceId)) return;
  asked.add(spaceId);
  void ask("place.read", { spaceId, page: "side" }).then(reply => {
    // Not read: whoever needs it next asks again.
    if (!reply.ok) { asked.delete(spaceId); return; }
    const { changes } = of(spaceId), side = changes.reduce((now, change) => change(now), readSide(reply.value.text));
    put(spaceId, { side, read: true, changes: [] });
    if (changes.length) write(spaceId, side);
  });
}

export function useSide(): { side: Side; read: boolean; change: (step: Change) => void } {
  const { id: spaceId } = useSpace();
  const now = useSyncExternalStore(subscribe, () => of(spaceId));
  useEffect(() => load(spaceId), [spaceId]);
  const change = useCallback((step: Change) => {
    const before = of(spaceId), side = step(before.side);
    if (side === before.side) return;
    put(spaceId, { side, read: before.read, changes: before.read ? [] : [...before.changes, step] });
    if (before.read) write(spaceId, side);
  }, [spaceId]);
  return { side: now.side, read: now.read, change };
}

/** What is on screen of this Session has been seen: while the window is in front, up to `upTo`. */
export function useSeen(id: string, upTo: string | null): void {
  const { side, change } = useSide(), front = useInFront();
  const counting = !!side.seen, known = side.seen?.[id];
  useEffect(() => {
    if (!front || !counting || !upTo || known && Date.parse(known) >= Date.parse(upTo)) return;
    change(now => now.seen ? { ...now, seen: { ...now.seen, [id]: upTo } } : now);
  }, [front, counting, upTo, known, id, change]);
}
