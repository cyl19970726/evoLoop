/** A TCP connection to a port of the service's machine, carried over a WebSocket of the service: binary frames are the bytes. */
import { Duplex } from "node:stream";

const piece = 64 * 1024, highWater = 1024 * 1024;
/** What Node's HTTP client asks of a socket, and a stream has no use for. */
const still = { setKeepAlive() { return this; }, setNoDelay() { return this; }, setTimeout() { return this; }, ref() { return this; }, unref() { return this; } };

/** Rejects when the service does not give the connection: nothing listens there, or it is not this session's. */
export function duplexOver(socket: WebSocket): Promise<Duplex> {
  socket.binaryType = "arraybuffer";
  return new Promise((resolve, reject) => {
    let open = false;
    const stream = new Duplex({
      read() { /* what comes is pushed as it comes */ },
      write(chunk: Buffer, _encoding, done) {
        for (let at = 0; at < chunk.length; at += piece) socket.send(new Uint8Array(chunk.subarray(at, at + piece)));
        const drained = () => { if (socket.bufferedAmount > highWater && socket.readyState === socket.OPEN) setTimeout(drained, 10); else done(); };
        drained();
      },
      final(done) { socket.close(1000); done(); },
      destroy(error, done) { socket.close(); done(error); },
    });
    socket.addEventListener("open", () => { open = true; resolve(Object.assign(stream, still)); });
    socket.addEventListener("message", event => { if (typeof event.data !== "string" && !stream.destroyed) stream.push(Buffer.from(event.data as ArrayBuffer)); });
    socket.addEventListener("close", () => { if (!open) reject(new Error("not given")); else if (!stream.destroyed) stream.push(null); });
    socket.addEventListener("error", () => { if (!open) reject(new Error("not given")); else stream.destroy(new Error("lost")); });
  });
}
