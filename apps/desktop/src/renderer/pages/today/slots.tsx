/**
 * A card answered or released here stays where it stood, as one line in the room it had, so that nothing moves under the pointer. It goes
 * below, with the others, after two seconds and once the pointer has left it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check } from "lucide-react";

const stays = 2_000;
/** What stays of it among what was done today. */
export interface Below { question: string; answer: string }
interface Pin { line: string; below: Below; height: number; index: number; doneAt: number | null; told: boolean }
export interface Slots {
  /** Pressed: from now on this card keeps its place, even if what it is about is gone before the answer comes. */
  press(id: string, line: string, below: Below): void;
  /** It was done: the line takes the card's place. */
  done(id: string): void;
  /** Nothing was taken. `line`: what to say in its place if the card is gone all the same; none when nothing is to be said. */
  failed(id: string, line: string | null): void;
  pin(id: string): Pin | undefined;
  pinned(): string[];
  /** The wrapper each card stands in: its height is what the line keeps. */
  slot(id: string): (element: HTMLElement | null) => void;
  /** The ids as they are to stand: one that was pressed stays where it was, the others fill the rest. */
  order(ids: string[]): string[];
  leave(id: string): void;
}

/** `present`: the ids there still is something about; one that is not, after a press, was done. `known`: they have been read. */
export function useSlots(present: ReadonlySet<string>, known: boolean, onDone: (id: string, below: Below) => void): Slots {
  const pins = useRef(new Map<string, Pin>()), left = useRef(new Set<string>()), elements = useRef(new Map<string, HTMLElement>()), shown = useRef<string[]>([]);
  const there = useRef(present);
  there.current = present;
  const [, setVersion] = useState(0), redraw = () => setVersion(value => value + 1);
  if (known) {
    // A later stop of the same agent is a new card.
    for (const id of left.current) if (!present.has(id)) left.current.delete(id);
    for (const [id, pin] of pins.current) if (!present.has(id) && pin.doneAt === null) pin.doneAt = Date.now();
  }
  useEffect(() => {
    for (const [id, pin] of pins.current) if (pin.doneAt !== null && !pin.told) { pin.told = true; onDone(id, pin.below); }
  });
  return {
    press(id, line, below) {
      const at = shown.current.indexOf(id);
      pins.current.set(id, { line, below, height: elements.current.get(id)?.offsetHeight ?? 0, index: Math.max(0, at), doneAt: null, told: false });
      redraw();
    },
    done(id) { const pin = pins.current.get(id); if (pin && pin.doneAt === null) { pin.doneAt = Date.now(); redraw(); } },
    failed(id, line) {
      const pin = pins.current.get(id);
      if (!pin) return;
      if (there.current.has(id) || line === null) pins.current.delete(id);
      else Object.assign(pin, { line, told: true });
      redraw();
    },
    pin: id => pins.current.get(id),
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
