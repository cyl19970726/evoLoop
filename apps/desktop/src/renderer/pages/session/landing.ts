/** The box goes down from where the first words were written to the foot of the session's page, once (board 145, 发出第一句). */
let from: { top: number; at: number } | null = null;
/** Longer than this after the words were sent, the page is come to some other way. */
const fresh = 3_000;

/** Where the strip stands on the new-session page, as the words are sent from there. */
export const leaving = (strip: Element | null): void => { from = strip && { top: strip.getBoundingClientRect().top, at: Date.now() }; };
/** Moves `foot`, the strip and the box under it, down from there. Nothing moves where less motion is asked for. */
export function land(foot: HTMLElement | null): void {
  const was = from;
  if (!foot) return;
  from = null;
  if (!was || Date.now() - was.at > fresh || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const by = was.top - foot.getBoundingClientRect().top;
  if (Math.abs(by) < 1) return;
  foot.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 300, easing: "cubic-bezier(.2,0,0,1)" });
  foot.querySelector(".buddy")?.animate([{ transform: "none" }, { transform: "translateY(-9px)", offset: 0.4 }, { transform: "scale(1.08,.9)", offset: 0.75 }, { transform: "none" }], { duration: 300, delay: 300, easing: "cubic-bezier(.2,0,0,1)" });
}
