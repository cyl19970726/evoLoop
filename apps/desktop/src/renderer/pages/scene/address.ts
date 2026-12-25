/** What is typed into the preview's address bar: a path of the server that is shown, or another port of the service's machine. */
export function readAddress(value: string, port: number): { port: number; path: string } | null {
  const text = value.trim().replace(/^https?:\/\//i, "");
  if (!text) return null;
  if (text.startsWith("/")) return { port, path: text };
  const match = /^(?:(?:localhost|127\.0\.0\.1):?|:)?(\d{1,5})(\/.*|\?.*)?$/i.exec(text);
  if (match) {
    const next = Number(match[1]);
    return next > 0 && next < 65536 ? { port: next, path: !match[2] ? "/" : match[2].startsWith("/") ? match[2] : `/${match[2]}` } : null;
  }
  if (/^(?:localhost|127\.0\.0\.1)(\/.*)?$/i.test(text)) return { port, path: text.slice(text.indexOf("/") < 0 ? text.length : text.indexOf("/")) || "/" };
  // Another machine is not to be had here.
  return /^[^/:?]+\.[^/]*(?:\/|$)|^[^/]+:\d+/.test(text) ? null : { port, path: `/${text}` };
}

/** A link in a chat to a development server of the service's machine, as the preview shows it. Any other link is the browser's. */
export function localAddress(href: string): { port: number; path: string } | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  // Over plain http alone: that is what the preview's way out carries for a name of this machine.
  if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(url.hostname)) return null;
  const port = Number(url.port || 80);
  return port > 0 ? { port, path: url.pathname + url.search + url.hash } : null;
}
