// J / K for the decision cards (对话与确认 drawing). Kept apart from the card so a page can listen without loading the card's chunk.
import { useEffect } from "react";

/**
 * J / K between the cards of a list, as in the drawing: they work anywhere on the page except while typing, and move the focus ring to the
 * next or previous card (scrolling it into view). The number keys answer the card that has the focus; that is the card's own handler.
 */
export function useDecisionKeys(container: { readonly current: HTMLElement | null }, active: boolean) {
  useEffect(() => {
    if (!active) return;
    function onKey(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key !== "j" && key !== "k") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      const cards = [...container.current?.querySelectorAll<HTMLElement>("[data-decision-card]") ?? []].filter(card => card.offsetParent !== null);
      if (!cards.length) return;
      const at = cards.findIndex(card => card.contains(document.activeElement));
      const next = at < 0 ? 0 : Math.min(cards.length - 1, Math.max(0, at + (key === "j" ? 1 : -1)));
      event.preventDefault();
      cards[next]!.focus({ preventScroll: true });
      cards[next]!.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [container, active]);
}
