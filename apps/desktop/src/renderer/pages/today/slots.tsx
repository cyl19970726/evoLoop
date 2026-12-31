/**
 * A card answered or released here stays where it stood, as one line in the room it had, so that nothing moves under the pointer. It goes
 * to 今天定过的, with the others, once the person has left the cards (held.ts) and two seconds after it was done.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Minus } from "lucide-react";
import { InlineCode } from "../agent/Markdown";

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
  /** The keyboard goes to the card standing there. */
  focus(id: string): void;
  /** The ids as they are to stand: one that was pressed stays where it was, the others fill the rest. */
  order(ids: string[]): string[];
  leave(id: string): void;
}

/**
 * `present`: the ids there still is something about. `known`: they have been read. One that is pressed and leaves `present` gives its place to
 * a line, which says what `read` shows and not what was pressed: somebody else may have got there first, or it was taken back. One that comes
 * back unconfirmed is a card again, and what was remembered of its going is taken back (`onBack`). `replaced`: a newer one of the same thing
 * is there, so one that nothing says was done leaves no line.
 */
export function useSlots(present: ReadonlySet<string>, known: boolean, read: (id: string, pressed: Below) => Seen, onDone: (id: string, below: Below) => void, onBack: (id: string) => void, replaced: (id: string) => boolean = () => false): Slots {
  const pins = useRef(new Map<string, Pin>()), left = useRef(new Set<string>()), elements = useRef(new Map<string, HTMLElement>()), shown = useRef<string[]>([]);
  // Pressed, and given way to a newer one before the answer came.
  const dropped = useRef(new Map<string, Below>());
  const there = useRef(present);
  there.current = present;
  const [, setVersion] = useState(0), redraw = () => setVersion(value => value + 1);
  if (known) {
    // A later stop of the same agent is a new card.
    for (const id of left.current) if (!present.has(id)) left.current.delete(id);
    for (const [id, pin] of pins.current) if (!pin.confirmed) {
      if (present.has(id)) { pin.doneAt = null; pin.seen = unseen; continue; }
      // What shows it may be read a moment after it is gone.
      if (pin.seen === unseen) pin.seen = read(id, pin.below);
      if (pin.seen === unseen && replaced(id)) { pins.current.delete(id); dropped.current.set(id, pin.below); continue; }
      pin.doneAt ??= Date.now();
    }
  }
  useEffect(() => {
    for (const [id, pin] of pins.current) {
      const below = pin.confirmed ? pin.below : pin.seen.below;
      if (below && !pin.told) { pin.told = true; onDone(id, below); }
      else if (!below && pin.told) { pin.told = false; onBack(id); }
    }
  });
  return {
    press(id, line, below) {
      const at = shown.current.indexOf(id);
      pins.current.set(id, { line, below, height: elements.current.get(id)?.offsetHeight ?? 0, index: Math.max(0, at), doneAt: null, confirmed: false, seen: unseen, told: false });
      redraw();
    },
    done(id) {
      const pin = pins.current.get(id), late = dropped.current.get(id);
      if (pin && !pin.confirmed) { pin.confirmed = true; pin.doneAt ??= Date.now(); redraw(); }
      else if (late) { dropped.current.delete(id); onDone(id, late); redraw(); }
    },
    failed(id, refused) {
      if (!pins.current.has(id)) return;
      if (there.current.has(id) || !refused) pins.current.delete(id);
      redraw();
    },
    pin: id => pins.current.get(id),
    line: id => { const pin = pins.current.get(id); return !pin ? "" : pin.confirmed ? pin.line : pin.seen.line; },
    pinned: () => [...pins.current.keys()],
    slot: id => element => { if (element) elements.current.set(id, element); else elements.current.delete(id); },
    focus: id => elements.current.get(id)?.querySelector<HTMLElement>("section")?.focus(),
    order(ids) {
      const all = ids.filter(id => !left.current.has(id) && !pins.current.has(id));
      for (const [id, pin] of [...pins.current].sort((a, b) => a[1].index - b[1].index)) all.splice(pin.index, 0, id);
      return shown.current = all;
    },
    leave(id) { pins.current.delete(id); if (there.current.has(id)) left.current.add(id); redraw(); },
  };
}

/** The line in a card's place. `about`: which thing it was, where the line does not say that itself. `code`: format question and answer code spans. */
export function Line({ about, children, height, code }: { about?: string | undefined; children: string; height?: number; code: boolean }) {
  return (
    <div data-kept="" tabIndex={-1} style={{ minHeight: height }} className="rounded-lg border border-border px-3 py-2 -outline-offset-2">
      <p role="status" className="appear flex items-center gap-2.5">
        {/* Gone with nothing to say it was done: no tick. */}
        {children === unseen.line ? <Minus size={16} aria-hidden="true" className="flex-none text-muted-foreground" /> : <Check size={16} aria-hidden="true" className="flex-none text-(--role-green)" />}
        <span className="flex min-w-0 flex-1 font-semibold">
          {about && <><span className="min-w-0 truncate">{code ? <InlineCode source={about} /> : about}</span><span className="flex-none">：</span></>}
          <span className={about ? "max-w-[60%] flex-none truncate" : "min-w-0 truncate"}>{code ? <InlineCode source={children} /> : children}</span>
        </span>
      </p>
    </div>
  );
}

/** The line of one done here. It calls `onLeave` when it may go: not while the person is among the cards. */
export function Kept({ about, line, height, doneAt, held, onLeave, code }: { about?: string | undefined; line: string; height: number; doneAt: number; held: boolean; onLeave: () => void; code: boolean }) {
  const leave = useRef(onLeave);
  useLayoutEffect(() => { leave.current = onLeave; });
  useEffect(() => {
    if (held) return undefined;
    const timer = setTimeout(() => leave.current(), Math.max(0, doneAt + stays - Date.now()));
    return () => clearTimeout(timer);
  }, [doneAt, held]);
  return <Line about={about} height={height} code={code}>{line}</Line>;
}

/**
 * Where one card stands. While the person is among the cards it keeps the height it has, whatever becomes of what is in it: a longer text
 * scrolls inside, and what has just been said stays in view (agent.css). The keyboard that was in the card stays with the line after it.
 */
export function Place({ held, register, children }: { held: boolean; register: (element: HTMLElement | null) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null), focused = useRef(false);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    if (!held) setHeight(null);
    // Held as it is, read or not: what comes later is seen inside it.
    else if (height === null && element.offsetHeight) setHeight(element.offsetHeight);
    if (focused.current && document.activeElement === document.body) element.querySelector<HTMLElement>("[data-kept]")?.focus({ preventScroll: true });
  });
  // The wrapper is registered anew with each drawing: `register` is a new function each time.
  const place = useRef(register);
  useLayoutEffect(() => { place.current = register; place.current(box.current); });
  const ref = useCallback((element: HTMLDivElement | null) => {
    box.current = element;
    if (!element) return place.current(null);
    // What the person opens in a card is theirs to see.
    const opened = () => setHeight(null);
    element.addEventListener("toggle", opened, true);
    return () => { element.removeEventListener("toggle", opened, true); place.current(null); };
  }, []);
  const locked = held && height !== null;
  return (
    <div ref={ref} data-locked={locked ? "" : undefined} style={locked ? { height } : undefined} className={`flex min-w-0 flex-col [&>*]:flex-1 ${locked ? "overflow-y-auto" : ""}`}
      onFocusCapture={() => { focused.current = true; }}
      onBlurCapture={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focused.current = false; }}>
      {children}
    </div>
  );
}
