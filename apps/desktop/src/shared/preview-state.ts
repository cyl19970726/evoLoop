/** How a preview's page stands, and what is told from it. Apart from preview.ts, which brings the schema library: the pages take their values from here. */

/**
 * Not a port: the files of the session's working directory, which the service hands out as they lie (`scene/page/tunnel`), shown where no server
 * of the session's is. In the view they have a name of their own, which leads nowhere else.
 */
export const FILES = 0;
export const filesHost = "page.localhost";
/** Whether an address is of the files: their name with no port. With one it is a name of this computer like any other. */
export const ofFiles = (url: URL): boolean => url.hostname.toLowerCase() === filesHost && !url.port;

export interface PreviewState {
  port: number | null; path: string; title: string; state: "loading" | "ready" | "failed";
  /** Why it failed, or what the page tried that is not done here. */
  message: string | null;
  /** An address outside that the page asked to go to: it is opened in the person's own browser only when they say so. */
  external: string | null;
  /** When the last load of the page began, by this computer's clock. Null: none has been. */
  loadedAt: number | null;
  /** The page of the files that a load now begun is on its way to, known before `path` says it: a link followed in the page. */
  going?: string | null;
  /** When the person last clicked or typed in a page of this view, by the same clock. Null: never. */
  usedAt: number | null;
  /** When a key was last pressed in the page that stands here. Null: none has been, and nothing typed would be lost by leaving it. */
  typedAt: number | null;
  /** They clicked or typed and the page then went elsewhere: it stands where they took it. */
  wandered: boolean;
}
export const noPreview: PreviewState = { port: null, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: null, usedAt: null, typedAt: null, wandered: false };

/** What is said of a page that no longer answers: it is read again only when the person asks, for that ends its process. */
export const stuckPage = "页面没有响应。点刷新会停掉它重开。";
/** Input of a view that is a click or typing: the pointer going over a page, or scrolling it, is not. */
export const byHand = (type: string): boolean => type === "mouseDown" || type === "keyDown" || type === "rawKeyDown" || type === "touchStart" || type === "gestureTap";
/** Of those, typing: what it leaves in a page is lost when the page is left. */
export const typing = (type: string): boolean => type === "keyDown" || type === "rawKeyDown";
/** The page asked for is the one the view shows: the client asking by itself leaves it, so that its place is kept. */
export const alreadyThere = (state: PreviewState, port: number, path: string): boolean => state.state !== "failed" && state.port === port
  // A file is one page wherever in it they are; a server may show something else at every address.
  && (port === FILES ? state.path.replace(/[?#].*$/, "") : state.path) === path;
