// In-app addresses are paths: `/p/{project}/…`, `/` for the project list and `/ui` for the component samples.
// Links written before path URLs used `#/p/{project}/…`; they are still stored in documents, deliveries and
// messages. appPath() turns either form into a path, the app redirects such hashes on load and on hashchange,
// and in-app link clicks become history navigation so the page (and its in-memory login) is never reloaded.
import { createBrowserHistory, createMemoryHistory, type RouterHistory } from "@tanstack/react-router";

export { appPath, isAppPath } from "./appPath";
import { appPath, isAppPath } from "./appPath";

let history: RouterHistory | undefined;
let quiet = 0;
const beforeNavigateListeners = new Set<(path: string) => void>();

/**
 * Called just before `navigate()` leaves for `path` (not for `replaceQuietly`/`pushQuietly`, which are already a
 * page's own view-state rewrite, never a reader "leaving"). For a page with its own delayed address sync (a search
 * box debounced into the address, say): flush it here if `path`'s pathname is some other page, so a click within
 * that delay does not lose what was typed — but do nothing if `path` is this page's own (the delayed sync calling
 * `navigate()` on itself is not a reason to intervene in its own write).
 */
export function onBeforeNavigate(listener: (path: string) => void): () => void {
  beforeNavigateListeners.add(listener);
  return () => beforeNavigateListeners.delete(listener);
}

/** The one history the router and every page share. Tests without a window get an in-memory one. */
export function appHistory(): RouterHistory {
  history ??= typeof window === "undefined" ? createMemoryHistory({ initialEntries: ["/"] }) : createBrowserHistory();
  return history;
}

/** Current in-app location as `pathname + search` (what route parsers read). */
export function currentPath(): string {
  const { pathname, search } = appHistory().location;
  return `${pathname}${search}`;
}

/** Open an in-app address; old `#/p/…` links are accepted. Returns false when already there. */
export function navigate(href: string, options: { replace?: boolean } = {}): boolean {
  const path = appPath(href) ?? href;
  if (path === currentPath()) return false;
  for (const listener of [...beforeNavigateListeners]) listener(path);
  if (path === currentPath()) return false; // a listener's own replaceAddressNow already landed here
  if (options.replace) appHistory().replace(path);
  else appHistory().push(path);
  return true;
}

/**
 * Rewrites the CURRENT entry's address in the browser's own history immediately, keeping its `history.state`
 * exactly as it is (the router keeps its own index and key there). For an `onBeforeNavigate` listener's own flush,
 * ahead of the navigation it is reacting to: `appHistory().replace()` goes through this library's own microtask
 * batching (createBrowserHistory, @tanstack/history) — a replace immediately followed by a push in the same
 * microtask collapses into one real `pushState`, so the browser's own history (what Back and a native link read,
 * unlike the router's in-memory position, which every push or replace updates synchronously) never sees the
 * replace at all. Calling the browser's `history.replaceState` directly, the same way code outside this router
 * would, has no such batching, so it reaches the real entry before the push that follows it.
 */
export function replaceAddressNow(href: string): void {
  if (typeof window === "undefined") { replaceQuietly(href); return; }
  const path = appPath(href) ?? href;
  if (path === currentPath()) return;
  window.history.replaceState(window.history.state, "", path);
}

/** Rewrite the address bar for view state already on screen (filters, open item) without telling pages. */
export function replaceQuietly(href: string): void {
  const path = appPath(href) ?? href;
  if (path === currentPath()) return;
  quiet += 1;
  try { appHistory().replace(path, appHistory().location.state, { ignoreBlocker: true }); }
  finally { quiet -= 1; }
}

/** Like replaceQuietly, but adds a history entry: for a view-state change the reader should be able to step Back out of (a chosen phase). */
export function pushQuietly(href: string): void {
  const path = appPath(href) ?? href;
  if (path === currentPath()) return;
  quiet += 1;
  try { appHistory().push(path, appHistory().location.state, { ignoreBlocker: true }); }
  finally { quiet -= 1; }
}

/** Called after every navigation a page did not make quietly (links, back/forward, redirects). */
export function onNavigate(listener: () => void): () => void {
  return appHistory().subscribe(() => { if (!quiet) listener(); });
}

/**
 * Called after every change of the address, quiet view-state rewrites included (a list's filter, search or selected
 * row). For what follows the address itself, such as the shell remembering where each space was left; pages that
 * react to navigation use onNavigate.
 */
export function onAddressChange(listener: () => void): () => void {
  return appHistory().subscribe(listener);
}

/** A `#/…` address (old link, pasted URL, browser-read) becomes the matching path. */
export function redirectLegacyHash(): boolean {
  if (typeof window === "undefined" || !window.location.hash.startsWith("#/")) return false;
  const path = appPath(window.location.hash);
  if (!path) return false;
  appHistory().replace(path, undefined, { ignoreBlocker: true });
  return true;
}

/** In-app link clicks navigate without reloading; modified clicks, new tabs, downloads and other origins are left alone. */
export function installLinkNavigation(target: Document = document): () => void {
  const onClick = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!(anchor instanceof HTMLAnchorElement) || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
    const raw = anchor.getAttribute("href") ?? "";
    let path = raw.startsWith("#/") ? appPath(raw) : null;
    if (!path && !raw.startsWith("#")) {
      const url = new URL(anchor.href);
      if (url.origin === window.location.origin && isAppPath(url.pathname)) path = `${url.pathname}${url.search}${url.hash}`;
    }
    if (!path) return;
    event.preventDefault();
    navigate(path);
  };
  const onHashChange = () => { redirectLegacyHash(); };
  target.addEventListener("click", onClick);
  window.addEventListener("hashchange", onHashChange);
  return () => { target.removeEventListener("click", onClick); window.removeEventListener("hashchange", onHashChange); };
}

/** A location object for helpers written against `{ path }`: reading gives the current path, assigning navigates. */
export const appLocation = {
  get path(): string { return currentPath(); },
  set path(value: string) { navigate(value); },
};
