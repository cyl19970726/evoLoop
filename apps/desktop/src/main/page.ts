import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { protocol, type Session } from "electron";
import { webdocScheme } from "./webdoc-source";

/** The application's own pages, from the package on disk, under an origin of their own: `file:` would give every local file the same rights. */
export const pageScheme = "evoloop-desktop";
export const pageOrigin = `${pageScheme}://app`;
export const pageAddress = `${pageOrigin}/index.html`;

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

/** The page talks to nobody: every read and write goes through the main process. */
const policy = (nonce: string) => ["default-src 'none'", "script-src 'self'", `style-src 'self' 'nonce-${nonce}'`, "img-src 'self' data: blob:", "font-src 'self'", "media-src 'self' blob:",
  "connect-src 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join("; ");

/** Before the application is ready. */
export function declareScheme(): void {
  // Only one call of this is taken: every scheme of ours is named here.
  protocol.registerSchemesAsPrivileged([{ scheme: pageScheme, privileges: { standard: true, secure: true, codeCache: true } },
    { scheme: webdocScheme, privileges: { standard: true, secure: true, stream: true } }]);
}
export function servePages(session: Session, root: string, written: (html: string) => string): void {
  session.protocol.handle(pageScheme, async request => {
    const url = new URL(request.url), missing = () => new Response("not found", { status: 404 });
    if (request.method !== "GET" || url.host !== "app") return missing();
    const file = normalize(join(root, decodeURIComponent(url.pathname)));
    const type = types[extname(file)];
    if (!file.startsWith(root + sep) || !type) return missing();
    try {
      let body: Uint8Array | string = await readFile(file);
      const nonce = randomBytes(16).toString("base64");
      if (extname(file) === ".html") body = written(body.toString().replaceAll("__NONCE__", nonce));
      return new Response(body as BodyInit, { headers: { "Content-Type": type, "Content-Security-Policy": policy(nonce), "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache" } });
    } catch { return missing(); }
  });
}
