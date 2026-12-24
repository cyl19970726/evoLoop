/**
 * The preview is a native view and lies over everything the page draws. Whatever is about to float there asks for it first:
 *   const release = await coverPreview();  // a still picture is in its place now
 *   ...open the dialog or menu; on close: release()
 */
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
