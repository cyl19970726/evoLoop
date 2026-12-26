/** What the rest of the main process asks of the web-format Documents' views. Electron is behind it (main/webdoc.ts). */
import type { PreviewRect, PreviewStill } from "../shared/preview";
import type { WebdocState } from "../shared/webdoc";
import type { WebdocRead } from "./webdoc-source";

export interface WebdocKey { spaceId: string; documentId: string; revisionId: string }

export interface WebdocHost {
  /** Puts the view of one fixed revision over `rect`; `read` is called only when what it shows is not here yet. */
  show(of: WebdocKey, place: { rect: PreviewRect; zoom: number }, read: () => Promise<WebdocRead>): void;
  hide(of: WebdocKey): void;
  /** One that failed is tried again; `show` alone does not, or every change of its frame would read it all anew. */
  retry(of: WebdocKey): void;
  /** A picture of the view, which stays until it is hidden. Null: there is nothing to take one of. */
  still(of: WebdocKey): Promise<PreviewStill | null>;
  watch(of: WebdocKey, listener: (state: WebdocState) => void): () => void;
  /** A project left: its views, and what they hold in memory, go. */
  drop(spaceId: string): void;
}
