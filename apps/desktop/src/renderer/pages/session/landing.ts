/** The box goes down from where the first words were written to the foot of the session's page, once (board 145, 发出第一句). */
let from: { top: number; at: number } | null = null;
/** Longer than this after the words were sent, the page is come to some other way. */
const fresh = 3_000;

/** Where 环环's block begins on the new-session page, as the words are sent from there. */
export const leaving = (block: Element | null): void => { from = block && { top: block.getBoundingClientRect().top, at: Date.now() }; };
/** The page that is come to is where the box comes down to: it stands there at once, without fading in, so the same box and 环环 are seen all the way. */
export const lands = (): boolean => !!from && Date.now() - from.at <= fresh && !matchMedia("(prefers-reduced-motion: reduce)").matches;
/** 环环's small jump. */
export const hop: Keyframe[] = [{ transform: "none" }, { transform: "translateY(-9px)", offset: 0.4 }, { transform: "scale(1.08,.9)", offset: 0.75 }, { transform: "none" }];

/** Moves the strip of `page` and the box under it down from there. Nothing moves where less motion is asked for. */
export function land(page: HTMLElement | null): void {
  const was = from, strip = page?.querySelector("[data-dock]");
  if (!page || !strip) return;
  from = null;
  if (!was || Date.now() - was.at > fresh || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const by = was.top - strip.getBoundingClientRect().top;
  if (Math.abs(by) < 1) return;
  for (const part of [strip, page.querySelector("form:has([data-composer])")]) part?.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: 300, easing: "cubic-bezier(.2,0,0,1)" });
  strip.querySelector(".buddy")?.animate(hop, { duration: 300, delay: 300, easing: "cubic-bezier(.2,0,0,1)" });
}
