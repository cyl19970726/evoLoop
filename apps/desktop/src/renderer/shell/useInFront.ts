/**
 * Whether this window is the one in front of the person. The main process says so on the page: hidden or minimised (`data-away`), or behind
 * another window (`data-behind`). Not the page's own focus, which a preview beside the chat takes while the window stays in front.
 */
import { useSyncExternalStore } from "react";

export const inFront = () => !document.documentElement.hasAttribute("data-away") && !document.documentElement.hasAttribute("data-behind");
/** Neither hidden nor minimised: behind another window it may still be looked at. */
export const onScreen = () => !document.documentElement.hasAttribute("data-away");

function subscribe(changed: () => void): () => void {
  const said = new MutationObserver(changed);
  said.observe(document.documentElement, { attributes: true, attributeFilter: ["data-away", "data-behind"] });
  return () => said.disconnect();
}

export const useInFront = (): boolean => useSyncExternalStore(subscribe, inFront);
