/** Whether this window is the one in front of the person: it has the focus, and is neither hidden nor put away. */
import { useSyncExternalStore } from "react";

export const inFront = () => document.hasFocus() && !document.documentElement.hasAttribute("data-away");

function subscribe(changed: () => void): () => void {
  window.addEventListener("focus", changed);
  window.addEventListener("blur", changed);
  // The main process says so on the page when the window is hidden or minimised.
  const away = new MutationObserver(changed);
  away.observe(document.documentElement, { attributes: true, attributeFilter: ["data-away"] });
  return () => { window.removeEventListener("focus", changed); window.removeEventListener("blur", changed); away.disconnect(); };
}

export const useInFront = (): boolean => useSyncExternalStore(subscribe, inFront);
