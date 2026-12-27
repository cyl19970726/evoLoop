/** What a web-format Document is made of, read from the service, and what its own address answers with. No Electron here. */
import type { WebdocLack } from "../shared/webdoc";
import { projectPath, ServiceError, UnreachableError } from "./api";

export const webdocScheme = "evoloop-webdoc";

export type ReadOriginal = <T>(path: string) => Promise<T>;
export interface Webdoc {
  /** The path of the page itself among the Document's files. */
  entry: string;
  files: Map<string, { type: string; bytes: Uint8Array | string }>;
}
export type WebdocRead = Webdoc | { problem: string; offline: boolean };

interface Revision { entrypoint: string | null; format: string; payloadRef: string | null; assetsManifest: Array<{ path: string; mediaType: string; blobId: string }> }
type Original = { revision: Revision } & ({ status: "available"; body: string; assets: Array<{ path: string; mediaType: string; base64: string }> } | { status: "unavailable"; reason: string });

const forbidden = "你没有看这份文档的权限。";
const unreadable = { problem: "这份文档的原件读不到。", offline: false };
const offline = { problem: "现在连不上服务，连上以后自己读。", offline: true };
/** Connected, and no answer in time; or the service could not do it just now. Neither says anything about the Document. */
const unfinished = { problem: "这份文档这次没读完，再试一次。", offline: false };
const later = { problem: "服务现在读不出这份文档，过一会儿再试。", offline: false };
const reasons: Record<string, string> = { forbidden, bundle_too_large: "这份文档超过 16 MB，这里打不开。" };

/** One attribute of a start tag, parted by HTML's own white space and no other: a no-break space or a vertical tab is part of a name or a value. */
const attribute = /[\t\n\f\r /]*([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]*)))?/y;
/** Whether the tag that goes on at `at` says, in its first `rel`, that it is a stylesheet. */
function isSheet(html: string, at: number): boolean {
  attribute.lastIndex = at;
  for (let found = attribute.exec(html); found; found = attribute.exec(html)) {
    if (found[1]!.toLowerCase() === "rel") return (found[2] ?? found[3] ?? found[4] ?? "").toLowerCase().split(/[\t\n\f\r ]+/).includes("stylesheet");
  }
  return false;
}
/**
 * A `dns-prefetch` link has a name looked up whatever the policy, the headers and the proxy say (tried in Electron), and a frame written out in
 * `srcdoc` would hold such a link where it cannot be seen from here. An attribute written twice counts the first time only, so what each
 * `<link>` is for is said again in front of what it says itself, and every frame is emptied: a link and a frame can only come from these very
 * letters. No tag is renamed, so the page is put together as it was written.
 */
const quiet = (html: string): string => html.replace(/<(link|iframe)(?=[\t\n\f\r />])/gi, (found: string, name: string, at: number) =>
  `${found} ${name.toLowerCase() === "iframe" ? 'srcdoc=""' : isSheet(html, at + found.length) ? 'rel="stylesheet"' : 'rel="off"'}`);
const page = (entrypoint: string | null, body: string): Webdoc => {
  const entry = entrypoint ?? "index.html";
  return { entry, files: new Map([[entry, { type: "text/html; charset=utf-8", bytes: quiet(body) }]]) };
};
const add = (doc: Webdoc, path: string, type: string, base64: string) => {
  // It goes in a header, which takes plain characters only.
  if (path !== doc.entry) doc.files.set(path, { type: /^[\x20-\x7e]+$/.test(type) ? type : "application/octet-stream", bytes: Buffer.from(base64, "base64") });
};
/** The service says this one file cannot be had; anything else it says is about just now. */
const lost = (error: unknown) => error instanceof ServiceError && (error.status === 404 || error.code === "ORIGINAL_UNAVAILABLE");

/**
 * The whole original at once; with one file of it unreadable the service gives none, so then each is asked for by itself. A file that cannot be had
 * is left out, and said only if the Document asks for it. A 401 is thrown. `online`: whether the service is being reached, when an answer fails to
 * come.
 */
export async function readWebdoc(read: ReadOriginal, projectId: string, documentId: string, revisionId: string, online: () => boolean = () => false): Promise<WebdocRead> {
  const base = projectPath(projectId, `/documents/${documentId}/revisions/${revisionId}`);
  try {
    const original = await read<Original>(`${base}/original`), { revision } = original;
    if (revision.format !== "html") return { problem: "这份文档不是网页格式。", offline: false };
    if (original.status === "available") {
      const doc = page(revision.entrypoint, original.body);
      for (const asset of original.assets) add(doc, asset.path, asset.mediaType, asset.base64);
      return doc;
    }
    const why = reasons[original.reason];
    if (why) return { problem: why, offline: false };
    if (!revision.payloadRef) return unreadable;
    let body = "", cursor: string | null = null;
    // 16 MiB at most, in pieces of 8 KiB.
    for (let pieces = 0; ; pieces++) {
      if (pieces > 2048) return unreadable;
      const part: { body: string; nextCursor: string | null } = await read(`${base}/body?limit=8192${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      body += part.body; cursor = part.nextCursor;
      if (cursor === null) break;
    }
    const doc = page(revision.entrypoint, body);
    for (const asset of revision.assetsManifest) {
      try { add(doc, asset.path, asset.mediaType, (await read<{ base64: string }>(`${base}/assets/${asset.blobId}`)).base64); }
      catch (error) { if (!lost(error)) throw error; }
    }
    return doc;
  } catch (error) {
    if (error instanceof UnreachableError) return online() ? unfinished : offline;
    if (!(error instanceof ServiceError)) return unreadable;
    if (error.status === 401) throw error;
    if (error.status === 403) return { problem: forbidden, offline: false };
    if (error.status === 404) return { problem: "服务上找不到这份文档。", offline: false };
    return error.code === "ORIGINAL_UNAVAILABLE" ? unreadable : later;
  }
}

/** Nothing runs, nothing is sent, nothing is framed, and only the Document's own files are drawn from. */
const policy = ["default-src 'none'", "script-src 'none'", "script-src-attr 'none'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self' data:", "media-src 'self' data:",
  "connect-src 'none'", "form-action 'none'", "frame-src 'none'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "sandbox allow-same-origin"].join("; ");
const picture = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const placeholder = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120"><rect x="1" y="1" width="318" height="118" rx="8" fill="#f4f4f5" stroke="#d4d4d8" stroke-width="2" stroke-dasharray="6 5"/>'
  + '<text x="160" y="66" text-anchor="middle" font-family="-apple-system, sans-serif" font-size="16" fill="#52525b">这张图没读到</text></svg>';

/** `lacking`: what the Document asked for and is not here. */
export interface WebdocAnswer { status: number; headers: Record<string, string>; body: Uint8Array | string; lacking?: WebdocLack }

/** By name only: nothing on this computer's disk is looked at. */
export function answerWebdoc(doc: Webdoc, url: string, method: string, accept = ""): WebdocAnswer {
  const headers = (type: string) => ({ "Content-Type": type, "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff", "X-DNS-Prefetch-Control": "off", "Referrer-Policy": "no-referrer" });
  const nothing = { status: 404, headers: headers("text/plain; charset=utf-8"), body: "not found" };
  if (method !== "GET") return nothing;
  let path: string;
  try { path = decodeURIComponent(new URL(url).pathname).slice(1); } catch { return nothing; }
  const file = doc.files.get(path);
  if (file) return { status: 200, headers: headers(file.type), body: file.bytes };
  // The browser asks for an icon by itself.
  if (path === "favicon.ico") return nothing;
  return picture.test(path) || accept.startsWith("image/") ? { status: 200, headers: headers("image/svg+xml"), body: placeholder, lacking: { path, picture: true } }
    : { ...nothing, lacking: { path, picture: false } };
}

/**
 * A picture, stylesheet, font or sound from outside is stopped before anything asks for it: the console is where that is said. One written
 * without a scheme (`//host/…`) takes the view's own, and is outside all the same.
 */
export const blockedFrom = (message: string): WebdocLack | null => {
  const said = /^Loading (?:the )?(image|stylesheet|font|media(?: from)?) +'((?:https?|evoloop-webdoc):[^']+)' violates/.exec(message);
  return said && { path: said[2]!.replace(`${webdocScheme}:`, ""), picture: said[1] === "image" };
};

/** What may be asked for from inside the view: its own address, and what is written out in the Document itself. */
export const allowedFrom = (own: string, url: string): boolean => url === own || url.startsWith(`${own}/`) || url.startsWith("data:");

/**
 * A browser's zoom lays a page out again in the narrower width it leaves, so a Document whose pictures shrink to their column, as a packed canvas
 * does, shows them no larger when zoomed in. With this the page keeps the width it has at 100% and is magnified as a whole, scrolled sideways too.
 */
export const zoomStyle = (zoom: number): string | null => zoom <= 1 ? null : `html { width: calc(100% * ${zoom}) !important; }`;
