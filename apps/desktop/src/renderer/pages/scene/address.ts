/** A file of the working directory, by its path from there, as the preview's server of files has it; and back. */
import { FILES, filesHost } from "../../../shared/preview-state";

export const filePath = (path: string): string => new URL(`http://${filesHost}/${path.split("/").map(part => part.replace(/[%?#]/g, encodeURIComponent)).join("/")}`).pathname;
export function fileShown(path: string): string {
  const bare = path.replace(/[?#].*$/, "").slice(1);
  try { return decodeURIComponent(bare); } catch { return bare; }
}

/** The file the server of files gives for a page's path: a directory's is its index.html. */
export function fileAt(path: string): string {
  const shown = fileShown(path);
  return !shown || shown.endsWith("/") ? `${shown}index.html` : shown;
}

/** What is typed into the preview's address bar: a path of the server that is shown, or another port of the service's machine. */
export function readAddress(value: string, port: number): { port: number; path: string } | null {
  const text = value.trim().replace(/^https?:\/\//i, "");
  if (!text) return null;
  // Looking at a file: what is not said to be a port of this machine, or another machine's by how it begins, is a file's name.
  if (port === FILES && !/^https?:\/\//i.test(value.trim()) && !/^(?:(?:localhost|127\.0\.0\.1)(?=[:/]|$)|:?\d{1,5}(?=[/?]|$))/i.test(text)) return { port, path: filePath(text.replace(/^\/+/, "")) };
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
