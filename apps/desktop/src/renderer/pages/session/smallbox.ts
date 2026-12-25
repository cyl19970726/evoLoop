/**
 * One place takes what is said about a pick: the small box by it while that stands on its tab, otherwise the chat's box. Pressing into the chat's box
 * with the small one empty puts the small one away for this pick; with words in it, it stays and the chat's box says its own.
 */
import { useCallback, useState } from "react";
import type { Pointed } from "../../../shared/pointed";

export function useSmallBox(pointed: Pointed | null) {
  const [standing, setStanding] = useState(0);
  const boxed = useCallback((stands: boolean) => setStanding(now => now + (stands ? 1 : -1)), []);
  const [written, wrote] = useState(false);
  // The pick whose small box was put away: the same lines picked again are another pick, and have their box.
  const [left, setLeft] = useState<Pointed | null>(null);
  const small = standing > 0;
  return { boxed, wrote, away: !!pointed && left === pointed, small, leave: () => { if (small && !written) setLeft(pointed); } };
}
