/**
 * A card answered or released here stays where it stood, as one line in the room it had, so that nothing moves under the pointer. It goes
 * below, with the others, after two seconds and once the pointer has left it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check } from "lucide-react";

const stays = 2_000;
/** What stays of it among what was done today. */
export interface Below { question: string; answer: string }
/** What can be said of one that is gone with nothing to say its press did it. `below`: what stays, when what was read shows that much. */
export interface Seen { line: string; below: Below | null }
export const unseen: Seen = { line: "已经不在了", below: null };
interface Pin { line: string; below: Below; height: number; index: number; doneAt: number | null; confirmed: boolean; seen: Seen; told: boolean }
export interface Slots {
  /** Pressed: from now on this card keeps its place, even if what it is about is gone before the answer comes. */
  press(id: string, line: string, below: Below): void;
  /** The service took the press: only now is what was pressed said to be so. */
  done(id: string): void;
  /** Nothing was taken. `refused`: the service turned it down, so a card that is gone still has its place held for what is read. */
  failed(id: string, refused: boolean): void;
  pin(id: string): Pin | undefined;
  /** What the line in a card's place says. */
  line(id: string): string;
  pinned(): string[];
  /** The wrapper each card stands in: its height is what the line keeps. */
  slot(id: string): (element: HTMLElement | null) => void;
  /** The ids as they are to stand: one that was pressed stays where it was, the others fill the rest. */
  order(ids: string[]): string[];
  leave(id: string): void;
}

/**
 * `present`: the ids there still is something about. `known`: they have been read. One that is pressed and leaves `present` gives its place to
 * a line, which says what `read` shows and not what was pressed: somebody else may have got there first, or it was taken back.
 */
export function useSlots(present: ReadonlySet<string>, known: boolean, read: (id: string, pressed: Below) => Seen, onDone: (id: string, below: Below) => void): Slots {
  const pins = useRef(new Map<string, Pin>()), left = useRef(new Set<string>()), elements = useRef(new Map<string, HTMLElement>()), shown = useRef<string[]>([]);
  const there = useRef(present);
  there.current = present;
  const [, setVersion] = useState(0), redraw = () => setVersion(value => value + 1);
  if (known) {
    // A later stop of the same agent is a new card.
    for (const id of left.current) if (!present.has(id)) left.current.delete(id);
    for (const [id, pin] of pins.current) if (!present.has(id) && !pin.confirmed) {
      // What shows it may be read a moment after it is gone.
      if (pin.seen === unseen) pin.seen = read(id, pin.below);
      pin.doneAt ??= Date.now();
    }
  }
  useEffect(() => {
    for (const [id, pin] of pins.current) {
      const below = pin.confirmed ? pin.below : pin.seen.below;
      if (below && !pin.told) { pin.told = true; onDone(id, below); }
    }
  });
  return {
    press(id, line, below) {
      const at = shown.current.indexOf(id);
      pins.current.set(id, { line, below, height: elements.current.get(id)?.offsetHeight ?? 0, index: Math.max(0, at), doneAt: null, confirmed: false, seen: unseen, told: false });
      redraw();
    },
    done(id) { const pin = pins.current.get(id); if (pin && !pin.confirmed) { pin.confirmed = true; pin.doneAt ??= Date.now(); redraw(); } },
    failed(id, refused) {
      if (!pins.current.has(id)) return;
      if (there.current.has(id) || !refused) pins.current.delete(id);
      redraw();
    },
    pin: id => pins.current.get(id),
    line: id => { const pin = pins.current.get(id); return !pin ? "" : pin.confirmed ? pin.line : pin.seen.line; },
    pinned: () => [...pins.current.keys()],
    slot: id => element => { if (element) elements.current.set(id, element); else elements.current.delete(id); },
    order(ids) {
      const all = ids.filter(id => !left.current.has(id) && !pins.current.has(id));
      for (const [id, pin] of [...pins.current].sort((a, b) => a[1].index - b[1].index)) all.splice(pin.index, 0, id);
      return shown.current = all;
    },
    leave(id) { pins.current.delete(id); if (there.current.has(id)) left.current.add(id); redraw(); },
  };
}

/** The line in the card's place. It calls `onLeave` when it may go. */
export function Kept({ line, height, doneAt, onLeave }: { line: string; height: number; doneAt: number; onLeave: () => void }) {
  const box = useRef<HTMLDivElement>(null), leave = useRef(onLeave);
  useLayoutEffect(() => { leave.current = onLeave; });
  useEffect(() => {
    const element = box.current!, go = () => leave.current();
    const timer = setTimeout(() => { if (element.matches(":hover")) element.addEventListener("pointerleave", go, { once: true }); else go(); }, Math.max(0, doneAt + stays - Date.now()));
    return () => { clearTimeout(timer); element.removeEventListener("pointerleave", go); };
  }, [doneAt]);
  return (
    <div ref={box} data-kept="" style={{ minHeight: height }} className="rounded-lg border border-border px-3 py-2">
      <p role="status" className="appear flex items-center gap-2.5"><Check size={14} aria-hidden="true" className="flex-none text-(--role-green)" /><span className="min-w-0 flex-1 truncate font-semibold">{line}</span></p>
    </div>
  );
}
