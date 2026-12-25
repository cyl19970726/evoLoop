/**
 * One place takes what is said about a pick: the small box by it while that stands on its tab, otherwise the chat's box. Pressing into the chat's box
 * with the small one empty puts the small one away for this pick; with words in it, it stays and the chat's box says its own.
 */
import { useCallback, useState } from "react";
import type { Pointed } from "../../../shared/pointed";
import { useDraft } from "../../data/hooks";
import { sayKey } from "../scene/SayBox";

export function useSmallBox(sessionId: string, pointed: Pointed | null) {
  const [words] = useDraft(sayKey(sessionId));
  const [standing, setStanding] = useState(0);
  const boxed = useCallback((stands: boolean) => setStanding(now => now + (stands ? 1 : -1)), []);
  // The pick whose small box was put away: the same lines picked again are another pick, and have their box.
  const [left, setLeft] = useState<Pointed | null>(null);
  const small = standing > 0;
  return { boxed, away: !!pointed && left === pointed, small, leave: () => { if (small && !words.trim()) setLeft(pointed); } };
}
