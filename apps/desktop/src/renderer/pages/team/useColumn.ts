/** What is opened beside a list: shut with Escape, with the keyboard back at the line it was opened from, and in the list's place where there is no room for both. */
import { useCallback, useEffect, useRef } from "react";
import { useTrack } from "./Track";

/** With less than this beside the sidebar, it takes the place of the list instead of standing beside it. */
const besideFrom = 940;
/** What a line of the list has to carry, to be found again: `data-opens`. */
export function useColumn(one: string | null, onShut: () => void): { body: (element: HTMLElement | null) => void; beside: boolean; shut: () => void } {
  const [body, width] = useTrack(), left = useRef<{ one: string | null; beside: boolean } | null>(null), beside = !width || width >= besideFrom;
  const shut = useCallback(() => { left.current = { one, beside }; onShut(); }, [one, beside, onShut]);
  useEffect(() => {
    if (!one) return;
    const key = (event: KeyboardEvent) => {
      // What is written in, or stands over the page, has its own use for it.
      if (event.key !== "Escape" || event.defaultPrevented || (event.target as HTMLElement).closest("input, textarea, [role=menu], [role=dialog], [role=alertdialog]")) return;
      event.preventDefault(); shut();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [one, shut]);
  useEffect(() => {
    if (one || !left.current) return;
    const { one: line, beside: stayed } = left.current;
    // The list that made room for it is drawn anew, from its top: the line may be further down.
    if (line && document.activeElement === document.body) document.querySelector<HTMLElement>(`[data-opens="${CSS.escape(line)}"]`)?.focus({ preventScroll: stayed });
    left.current = null;
  }, [one]);
  return { body, beside, shut };
}
