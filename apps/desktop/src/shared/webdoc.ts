/** A Document in web format: a view the main process draws over the page, of the Document's own files and nothing else. */
import { z } from "zod";

export const webdocZoom = z.number().min(0.25).max(3);

export interface WebdocState {
  state: "loading" | "ready" | "failed";
  /** Why it is not shown. */
  message: string | null;
  /** It failed only because the service could not be asked: asked for again once it can be. */
  offline: boolean;
  /** What the Document asked for and did not get: a file of its own that is not here, or one from outside, which is never asked for. */
  missing: WebdocLack[];
}
/** `picture`: an image was wanted there. Told by whoever asked for it, not by the ending of its name. */
export interface WebdocLack { path: string; picture: boolean }
export const noWebdoc: WebdocState = { state: "loading", message: null, offline: false, missing: [] };
