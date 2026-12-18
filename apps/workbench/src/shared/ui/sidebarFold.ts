// The left sidebar folds to its icon strip while a page reads beside its conversation on a window narrower than 1600 (agent-chat canvas
// row 6, ReaderStates 5): the page claims the fold and releases it when its reading column closes. Expanding the sidebar by hand during a
// fold is remembered on this device, and the sidebar is not folded for reading again.
import { createContext, useContext, useEffect } from "react";

export interface SidebarFold { claim(): () => void }
export const SidebarFoldContext = createContext<SidebarFold | null>(null);

/** Folds the left sidebar while `on` (no-op where the shell has no sidebar). */
export function useSidebarFold(on: boolean): void {
  const fold = useContext(SidebarFoldContext);
  useEffect(() => on && fold ? fold.claim() : undefined, [on, fold]);
}
