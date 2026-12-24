/** A TCP connection to a port of the service's machine, carried over a WebSocket of the service: binary frames are the bytes. */
import { Duplex } from "node:stream";
import type { WebSocket } from "ws";

/** The service takes no frame over 1 MB. */
const piece = 64 * 1024;
/** What Node's HTTP client asks of a socket, and a stream has no use for. */
const still = { setKeepAlive() { return this; }, setNoDelay() { return this; }, setTimeout() { return this; }, ref() { return this; }, unref() { return this; } };

/**
 * Rejects when the service does not give the connection: nothing listens there, or it is not this session's. What is not read here is not taken
 * off the network either, so that a server is held back by a page that does not read, instead of this application filling with it.
 */
export function duplexOver(socket: WebSocket): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    let open = false;
    const stream = new Duplex({
      // As a socket of node's: the far end's end is ours too. A connection a server has closed while idle would otherwise be kept and used again.
      allowHalfOpen: false,
      read() { if (socket.isPaused) socket.resume(); },
      write(chunk: Buffer, _encoding, done) {
        for (let at = 0; at < chunk.length || at === 0; at += piece) socket.send(chunk.subarray(at, at + piece), at + piece >= chunk.length ? error => done(error ?? undefined) : undefined);
      },
      final(done) { socket.close(1000); done(); },
      // A paused socket would not hear the other side's answer to a close.
      destroy(error, done) { socket.terminate(); done(error); },
    });
    socket.on("open", () => { open = true; resolve(Object.assign(stream, still)); });
    socket.on("message", (data: Buffer, binary) => { if (binary && !stream.destroyed && !stream.push(data)) socket.pause(); });
    socket.on("close", () => { if (!open) reject(new Error("not given")); else if (!stream.destroyed) stream.push(null); });
    socket.on("error", () => { if (!open) reject(new Error("not given")); else stream.destroy(new Error("lost")); });
  });
}
