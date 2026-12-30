/**
 * Whether a port of the service's machine answers with a web page, asked over the same tunnel the preview uses and without showing anything: what a
 * database says, or a server a test started, is not one. Nor is the list of files a static server makes up where a folder has no page of its own: it
 * is not what was built, and the preview does not open itself on it. Its own redirects are followed, never to another port or machine.
 */
import { request, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { isLocalName } from "./preview-proxy";

/** A server that has to build its first page takes a while. */
const patience = 15_000;

function once(socket: Duplex, port: number, path: string): Promise<IncomingMessage> {
  return new Promise((done, failed) => {
    // No agent: the request goes down the connection it is given.
    const asked = request({ createConnection: () => socket as Socket, path, headers: { host: `localhost:${port}`, accept: "text/html,*/*;q=0.8", connection: "close" } }, done);
    asked.on("error", failed);
    socket.once("close", () => failed(new Error("closed")));
    asked.end();
  });
}

/**
 * How such a list starts, as each server writes it: Python's http.server, http-server and nginx and Apache, Express's serve-index, serve, and Go's
 * file server, which gives no title and is all links from the top. A page of one's own that only calls itself an index is not caught.
 */
const listing = [
  /<title>\s*(Directory listing for \/|Index of \/|listing directory \/|Files within [^<]*(\/|&#47;)\s*<\/title>)/i,
  /^\s*(<!doctype html>\s*)?(<meta[^>]*>\s*)*<pre>\s*(<a href="|<\/pre>\s*$)/i,
];
/** A title stands near the top; no further than this is read for it, and no longer: a slow page is a page. */
const head = 4096, soon = 1_000;

async function listsFiles(answer: IncomingMessage): Promise<boolean> {
  let start = "";
  const enough = setTimeout(() => answer.destroy(), soon);
  try {
    for await (const part of answer) {
      start += (part as Buffer).toString("latin1");
      if (start.length >= head || /<\/title>|<\/head>|<\/pre>/i.test(start)) break;
    }
  } catch { /* cut off: judged by what came */ }
  clearTimeout(enough);
  return listing.some(made => made.test(start.slice(0, head)));
}

export async function answersPage(tunnel: () => Promise<Duplex>, port: number, path: string, ms = patience): Promise<boolean> {
  let socket: Duplex | null = null, late = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const asked = (async () => {
    // What follows "#" is the page's own, and not asked of a server.
    for (let at = path.split("#")[0] || "/", followed = 0; followed <= 3; followed += 1) {
      socket = await tunnel();
      // A connection reset after its answer has been read, or given up on, has nobody else listening: an error of a stream with none ends the process.
      socket.on("error", () => undefined);
      if (late) { socket.destroy(); return false; }
      const answer = await once(socket, port, at), status = answer.statusCode ?? 0, to = answer.headers.location;
      if (status >= 300 && status < 400 && to) {
        socket.destroy();
        const next = new URL(to, `http://localhost:${port}${at}`);
        if (next.protocol !== "http:" || !isLocalName(next.hostname) || Number(next.port || 80) !== port) return false;
        at = next.pathname + next.search;
        continue;
      }
      const page = status >= 200 && status < 300 && /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(answer.headers["content-type"] ?? "")
        && !await listsFiles(answer);
      socket.destroy();
      return page;
    }
    return false;
  })().catch(() => false);
  try { return await Promise.race([asked, new Promise<boolean>(done => { timer = setTimeout(() => done(false), ms); })]); }
  finally { late = true; clearTimeout(timer); (socket as Duplex | null)?.destroy(); }
}
