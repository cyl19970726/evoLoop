/**
 * A native view (the preview, a drawing) lies over everything the page draws. Whatever is about to float there asks for it first:
 *   const release = await coverPreview();  // a still picture is in its place now
 *   ...open the dialog or menu; on close: release()
 */
import { useCallback, useEffect, useRef, useState } from "react";

interface View { away(): Promise<void>; back(): void }
let view: View | null = null, holders = 0, going: Promise<void> = Promise.resolve();

export function registerView(next: View): () => void {
  view = next;
  if (holders) going = next.away();
  return () => { if (view === next) view = null; };
}
export async function coverPreview(): Promise<() => void> {
  holders += 1;
  if (holders === 1) going = view?.away() ?? Promise.resolve();
  let released = false;
  const release = () => { if (released) return; released = true; holders -= 1; if (!holders) view?.back(); };
  await going;
  return release;
}
export const isCovered = (): boolean => holders > 0;
/** When what was just asked to be drawn is on the screen. */
export const drawn = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/** Puts the view away while a dialog or an enlarged picture anywhere in the application is open, or `covered` says something lies over it. */
export function useUnderDialogs(covered = false): void {
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    // A question marked `data-held` has put the view away itself (the preview's, before it opens an address outside).
    const look = () => setFloating(!!document.querySelector("[role=dialog]:not([data-held]),[role=alertdialog]"));
    // They are put at the end of the body and taken from it.
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true });
    look();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!covered && !floating) return;
    const holding = coverPreview();
    return () => { void holding.then(release => release()); };
  }, [covered, floating]);
}

/**
 * Whether something that floats over the page is open. Asked to open, the view is put away first, so that it is never seen lying on top; it
 * comes back after the thing is closed. Asked twice before it has opened, it holds the view once.
 */
export function useFloating(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  const held = useRef<Promise<() => void> | null>(null);
  const drop = useCallback(() => { void held.current?.then(release => release()); held.current = null; }, []);
  const change = useCallback((next: boolean) => {
    if (!next) return setOpen(false);
    held.current ??= coverPreview();
    void held.current.then(() => { if (held.current) setOpen(true); });
  }, []);
  useEffect(() => { if (!open) drop(); }, [open, drop]);
  useEffect(() => drop, [drop]);
  return [open, change];
}
