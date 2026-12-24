/** What the rest of the main process asks of the preview views. Electron is behind it (main/preview.ts), so that the rest is checked without it. */
import type { PickedElement, PreviewRect, PreviewState, PreviewStill } from "../shared/preview";

export interface PreviewHost {
  /** Puts the view of one session's server over `rect`; `width` null: as wide as the rectangle. */
  show(spaceId: string, sessionId: string, input: { port: number; rect: PreviewRect; width: number | null }): void;
  hide(spaceId: string, sessionId: string): void;
  go(spaceId: string, sessionId: string, input: { port: number; path: string }): void;
  back(spaceId: string, sessionId: string): void;
  reload(spaceId: string, sessionId: string): void;
  /** A picture of the view, which stays until it is hidden. Null: there is nothing to take one of. */
  still(spaceId: string, sessionId: string): Promise<PreviewStill | null>;
  at(spaceId: string, sessionId: string, point: { x: number; y: number }): Promise<PickedElement | null>;
  live(spaceId: string, sessionId: string): void;
  watch(spaceId: string, sessionId: string, listener: (state: PreviewState) => void): () => void;
  /** A project left: its views, and what they hold in memory, go. */
  drop(spaceId: string): void;
}
