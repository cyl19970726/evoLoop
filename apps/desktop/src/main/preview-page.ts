/** What a session's preview view does with its page, kept apart from Electron so that it can be tried without one. */
import type { PreviewState } from "../shared/preview";
import { ofFiles, typing } from "../shared/preview";

/** The path to load when `port` is to be shown, or null: what stands there is left. `asked`: the port last asked of this view, null before the first. */
export function toLoad(asked: number | null, state: Pick<PreviewState, "port" | "path">, port: number): string | null {
  if (asked === port) return null;
  if (state.port !== port) return "/";
  // A view given up is opened where it was. One that stands on that port without having been asked for it went there itself: loading over it
  // would lose what is typed into it.
  return asked === null ? state.path : null;
}

/** When a key was last pressed in the page that stands in the view: a page typed into is not turned elsewhere by itself (session/useOpens.ts). */
export function watchTyping(contents: { on(event: string, listener: (...args: any[]) => void): unknown }, say: (more: Pick<PreviewState, "typedAt">) => void): void {
  contents.on("input-event", (_event, input: { type: string }) => { if (typing(input.type)) say({ typedAt: Date.now() }); });
  // Another page stands here now, or none: what was typed went with the one before. A move within the page is not another one, nor is a
  // download or an answer with nothing, which leave it.
  contents.on("did-navigate", () => say({ typedAt: null }));
  contents.on("did-fail-load", (_event, code: number, _description, _url, isMainFrame: boolean) => { if (isMainFrame && code !== -3) say({ typedAt: null }); });
  contents.on("render-process-gone", () => say({ typedAt: null }));
}

/** When the load of what stands there began, by this computer's clock: what changed from then on may not be in it. */
export function watchLoading(contents: { on(event: string, listener: (...args: any[]) => void): unknown }, now: () => number = Date.now): () => number {
  let began = now();
  contents.on("did-start-navigation", (details: { isMainFrame: boolean; isSameDocument: boolean }) => { if (details.isMainFrame && !details.isSameDocument) began = now(); });
  return () => began;
}

/**
 * A load of a page of this machine begins: said with when it did, which stays the load's time once it is done. A file shown is read as it is being
 * loaded, to be told later from what it has become (pages/scene/Preview.tsx). `loading` is watchLoading's, attached before this.
 */
export function watchStart(contents: { on(event: string, listener: (...args: any[]) => void): unknown }, loading: () => number, local: (url: string) => URL | null,
  say: (more: Pick<PreviewState, "state" | "loadedAt" | "message" | "external" | "going">) => void): void {
  contents.on("did-start-navigation", (details: { isMainFrame: boolean; isSameDocument: boolean; url: string }) => {
    const to = details.isMainFrame && !details.isSameDocument ? local(details.url) : null;
    // Where it stands is left as it was until it gets there: going elsewhere is told by the difference.
    if (to) say({ state: "loading", loadedAt: loading(), message: null, external: null, going: ofFiles(to) ? to.pathname + to.search : null });
  });
}
