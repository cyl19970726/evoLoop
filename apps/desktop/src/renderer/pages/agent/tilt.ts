/** While words are written in the box, 环环 on the strip above it leans to look, and sits up again two seconds after the last of them (board 145). */
const still = new WeakMap<HTMLElement, number>();
export function tilt(box: Element): void {
  const buddy = box.closest("[data-chat]")?.querySelector<HTMLElement>("[data-buddy]");
  if (!buddy) return;
  buddy.dataset.looking = "";
  clearTimeout(still.get(buddy));
  still.set(buddy, window.setTimeout(() => delete buddy.dataset.looking, 2_000));
}
