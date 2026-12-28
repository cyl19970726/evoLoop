/**
 * Whether a port of the service's machine answers with a web page, asked over the same tunnel the preview uses and without showing anything: what a
 * database says, or a server a test started, is not one. Its own redirects are followed, never to another port or machine.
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
      socket.destroy();
      if (status >= 300 && status < 400 && to) {
        const next = new URL(to, `http://localhost:${port}${at}`);
        if (next.protocol !== "http:" || !isLocalName(next.hostname) || Number(next.port || 80) !== port) return false;
        at = next.pathname + next.search;
        continue;
      }
      return status >= 200 && status < 300 && /^\s*(text\/html|application\/xhtml\+xml)\b/i.test(answer.headers["content-type"] ?? "");
    }
    return false;
  })().catch(() => false);
  try { return await Promise.race([asked, new Promise<boolean>(done => { timer = setTimeout(() => done(false), ms); })]); }
  finally { late = true; clearTimeout(timer); (socket as Duplex | null)?.destroy(); }
}
