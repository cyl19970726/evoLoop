// Brings something in the conversation to the middle of the part of the conversation you can see. On a phone the page scrolls as a whole
// and cards sit above the conversation, so the middle of the window can be under them; scrollIntoView aims at the window. This scrolls only
// the conversation's own list, and aims at its visible part, below the 32px fade at its top.
//
// A smooth move is a trip: while it runs, the list can change size under it (回到最新内容 appears once the end is left, the 现在 card folds),
// and the conversation's own resize handling would put the reader back where they were. The list asks `travelling` first and, during a
// trip, calls `reaim` instead. When the trip ends (scrollend, or 1.2s at the latest) the target is checked once more and, if it is not
// where it should be, put there without animation, so the result holds whatever cut the motion short.
//
// The list is told when a move starts and when it ends (`placing`, `placed`). Its scroll events cannot say so: the move itself resizes the
// list, and events that come with a resize are not taken as reading. Without it the list still believed the reader was at the end, and the
// next change of size (a notice at the top of the page) pulled them back down, away from what they had just been taken to.

/** A move to something in the conversation starts: the reader is leaving wherever the list thought they were. */
export const placing = "conversation-placing";
/** The move is over (arrived, or the reader took over): where the list stands now is the reading place. */
export const placed = "conversation-placed";

const fade = 32;
const tripLimit = 1200;

const trips = new WeakMap<HTMLElement, { target: Element; timer: number; done: () => void; drop: () => void }>();
const readerInput = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

function visibleBand(list: HTMLElement) {
  const frame = list.getBoundingClientRect();
  return { top: Math.max(frame.top, 0) + fade, bottom: Math.min(frame.bottom, window.innerHeight) };
}

function aim(list: HTMLElement, target: Element, behavior: ScrollBehavior) {
  const { top, bottom } = visibleBand(list);
  const box = target.getBoundingClientRect();
  // Taller than what can be seen: its start goes just under the fade, so its first line is read first.
  const delta = box.height > bottom - top ? box.top - top : box.top + box.height / 2 - (top + bottom) / 2;
  if (Math.abs(delta) >= 1) list.scrollBy({ top: delta, behavior });
}

/** Whether the target is where placeInView puts it: inside the visible part of the list (its start, when it is taller than that part). */
export function inView(target: Element): boolean {
  const list = target.closest<HTMLElement>(".session-conversation-scroll");
  const box = target.getBoundingClientRect();
  const { top, bottom } = list ? visibleBand(list) : { top: 0, bottom: window.innerHeight };
  return box.height > bottom - top ? Math.abs(box.top - top) < 4 : box.top >= top - 2 && box.bottom <= bottom + 2;
}

function finish(list: HTMLElement) {
  const trip = trips.get(list);
  if (!trip) return;
  trips.delete(list);
  window.clearTimeout(trip.timer);
  list.removeEventListener("scrollend", trip.done);
  for (const name of readerInput) list.removeEventListener(name, trip.drop);
  if (trip.target.isConnected && !inView(trip.target)) aim(list, trip.target, "auto");
  list.dispatchEvent(new Event(placed));
}

/** The reader takes over (wheel, touch, keys, a press): the trip ends where it is, with no correction. */
function drop(list: HTMLElement) {
  const trip = trips.get(list);
  if (!trip) return;
  trips.delete(list);
  window.clearTimeout(trip.timer);
  list.removeEventListener("scrollend", trip.done);
  for (const name of readerInput) list.removeEventListener(name, trip.drop);
  list.dispatchEvent(new Event(placed));
}

export function placeInView(target: Element, options: { reduced?: boolean } = {}): void {
  const list = target.closest<HTMLElement>(".session-conversation-scroll");
  if (!list) { target.scrollIntoView({ block: "center", behavior: options.reduced ? "auto" : "smooth" }); return; }
  finish(list);
  list.dispatchEvent(new Event(placing));
  if (options.reduced) { aim(list, target, "auto"); list.dispatchEvent(new Event(placed)); return; }
  const done = () => finish(list);
  const leave = () => drop(list);
  trips.set(list, { target, done, drop: leave, timer: window.setTimeout(done, tripLimit) });
  list.addEventListener("scrollend", done);
  for (const name of readerInput) list.addEventListener(name, leave, { passive: true });
  aim(list, target, "smooth");
}

/** The list is on its way to something: its resize handling must not put the old reading place back. */
export function travelling(list: HTMLElement): boolean {
  return trips.has(list);
}

/** The list changed size during a trip: aim again from where it is now. */
export function reaim(list: HTMLElement): void {
  const trip = trips.get(list);
  if (trip?.target.isConnected) aim(list, trip.target, "smooth");
}
