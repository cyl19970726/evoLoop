/** 预览: a native view of a development server of the service's machine, drawn by the main process over the page. */
import { z } from "zod";

const size = z.number().min(0).max(20_000);
/** Where the frame for it stands, in the page's own CSS pixels. */
export const previewRect = z.strictObject({ x: z.number().min(-20_000).max(20_000), y: z.number().min(-20_000).max(20_000), width: size, height: size });
export const previewPort = z.number().int().min(1).max(65535);
/**
 * Not a port: the files of the session's working directory, which the service hands out as they lie (`scene/page/tunnel`), shown where no server
 * of the session's is. In the view they have a name of their own, which leads nowhere else.
 */
export const FILES = 0;
export const filesHost = "page.localhost";
/** Whether an address is of the files: their name with no port. With one it is a name of this computer like any other. */
export const ofFiles = (url: URL): boolean => url.hostname.toLowerCase() === filesHost && !url.port;
/** A port, or FILES. */
export const previewAt = z.union([z.literal(FILES), previewPort]);
/** A path of the server that is shown: it can name no other one. */
export const previewPath = z.string().max(4000).regex(/^\/[^\u0000-\u001f\u007f\\]*$/);
export type PreviewRect = z.infer<typeof previewRect>;

export interface PreviewState {
  port: number | null; path: string; title: string; state: "loading" | "ready" | "failed";
  /** Why it failed, or what the page tried that is not done here. */
  message: string | null;
  /** An address outside that the page asked to go to: it is opened in the person's own browser only when they say so. */
  external: string | null;
  /** When the page was last loaded, by this computer's clock. Null: none has been. */
  loadedAt: number | null;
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

/** `ask`: nothing was opened; this session has to be asked first. */
export type PreviewOutside = "ask" | "opened";

/** A picture of the view; `width` and `height` are the page's own CSS pixels, which `at` is asked in. */
export interface PreviewStill { image: string; width: number; height: number }
export interface PickedElement { selector: string; text: string; rect: { x: number; y: number; width: number; height: number } }
