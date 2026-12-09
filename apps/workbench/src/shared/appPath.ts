// Pure address helpers, kept apart from the history so renderers and tests can use them without a browser.

/** True for a path the workbench renders itself (never /api or static assets). */
export function isAppPath(path: string): boolean {
  const pathname = path.split(/[?#]/)[0] ?? "";
  return pathname === "/" || pathname === "/ui" || /^\/p\/[^/?#]+(?:\/|$)/.test(pathname);
}

/** `#/p/…` (the stored form of older links) or `/p/…` → `/p/…`; anything else (external, /api, `#anchor`) → null. */
export function appPath(href: string): string | null {
  const path = href.startsWith("#/") ? href.slice(1) : href;
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  return isAppPath(path) ? path : null;
}

/**
 * A link to the workbench itself: this machine's own loopback (a pilot named another local port), or the address the page was opened at now (#219: behind the Hub the
 * workbench has the Hub's address, and a delivery's deep link names it). Compared as a whole origin, so a look-alike host is not the page's own address.
 */
export function ownWorkbenchAddress(url: URL, currentOrigin: string | undefined = typeof window === "undefined" ? undefined : window.location.origin): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || (!!currentOrigin && url.origin === currentOrigin);
}
