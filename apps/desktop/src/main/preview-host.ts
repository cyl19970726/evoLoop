/** What the rest of the main process asks of the preview views. Electron is behind it (main/preview.ts), so that the rest is checked without it. */
import type { PickedElement, PreviewRect, PreviewState, PreviewStill } from "../shared/preview";

/** A page of a development server: `path` with what follows it. */
export interface PreviewPage { secure: boolean; port: number; path: string }

export interface PreviewHost {
  /** Puts the view of one session's server over `rect`; `width` null: as wide as the rectangle. */
  show(spaceId: string, sessionId: string, input: { port: number; rect: PreviewRect; width: number | null }): void;
  hide(spaceId: string, sessionId: string): void;
  /** Put the keyboard back into the view that held it before search, once that view is visible again. */
  restoreSearchFocus(id: number): void;
  go(spaceId: string, sessionId: string, input: { port: number; path: string; keep?: boolean }): void;
  /** Whether that address of the session's answers with a web page; nothing is shown (main/preview-probe.ts). */
  probe(spaceId: string, sessionId: string, input: { port: number; path: string }): Promise<boolean>;
  back(spaceId: string, sessionId: string): void;
  reload(spaceId: string, sessionId: string, input?: { itself?: boolean }): void;
  /** A picture of the view, which stays until it is hidden. Null: there is nothing to take one of. */
  still(spaceId: string, sessionId: string): Promise<PreviewStill | null>;
  at(spaceId: string, sessionId: string, point: { x: number; y: number }): Promise<PickedElement | null>;
  live(spaceId: string, sessionId: string): void;
  /** The page on show, once it came. Null while another is on its way, and after one failed. */
  page(spaceId: string, sessionId: string): PreviewPage | null;
  watch(spaceId: string, sessionId: string, listener: (state: PreviewState) => void): () => void;
  /** A project left: its views, and what they hold in memory, go. */
  drop(spaceId: string): void;
}
