// Brings something in the conversation to the middle of the part of the conversation you can see. On a phone the page scrolls as a whole
// and cards sit above the conversation, so the middle of the window can be under them; scrollIntoView aims at the window. This scrolls only
// the conversation's own list, and aims at its visible part, below the 32px fade at its top.

const fade = 32;

export function placeInView(target: Element, options: { reduced?: boolean } = {}): void {
  const list = target.closest<HTMLElement>(".session-conversation-scroll");
  if (!list) { target.scrollIntoView({ block: "center", behavior: options.reduced ? "auto" : "smooth" }); return; }
  const frame = list.getBoundingClientRect();
  const top = Math.max(frame.top, 0) + fade;
  const bottom = Math.min(frame.bottom, window.innerHeight);
  const box = target.getBoundingClientRect();
  // Taller than what can be seen: its start goes just under the fade, so its first line is read first.
  const delta = box.height > bottom - top ? box.top - top : box.top + box.height / 2 - (top + bottom) / 2;
  list.scrollBy({ top: delta, behavior: options.reduced ? "auto" : "smooth" });
}
