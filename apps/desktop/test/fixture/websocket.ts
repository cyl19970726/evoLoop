/** The service's side of a WebSocket, as far as tunnels and terminals use one: binary and text frames both ways, and closing with a code. */
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export interface ServerSide {
  send(bytes: Uint8Array): void; say(words: object): void; close(code?: number): void;
  onData(take: (bytes: Buffer) => void): void; onText(take: (words: any) => void): void; onClose(done: () => void): void;
}

export function accept(request: IncomingMessage, socket: Duplex): ServerSide {
  const key = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
  let held = Buffer.alloc(0), take: (bytes: Buffer) => void = () => {}, words: (words: any) => void = () => {}, closed: () => void = () => {};
  const frame = (opcode: number, payload: Uint8Array) => {
    const long = payload.length > 65_535 ? 8 : payload.length > 125 ? 2 : 0, head = Buffer.alloc(2 + long);
    head[0] = 0x80 | opcode;
    head[1] = long === 8 ? 127 : long === 2 ? 126 : payload.length;
    if (long === 2) head.writeUInt16BE(payload.length, 2); else if (long === 8) head.writeBigUInt64BE(BigInt(payload.length), 2);
    if (!socket.destroyed && socket.writable) socket.write(Buffer.concat([head, payload]));
  };
  socket.on("data", chunk => {
    held = Buffer.concat([held, chunk]);
    for (;;) {
      if (held.length < 2) return;
      const short = held[1]! & 0x7f, long = short === 127 ? 8 : short === 126 ? 2 : 0, start = 2 + long + 4;
      if (held.length < start) return;
      const length = long === 8 ? Number(held.readBigUInt64BE(2)) : long === 2 ? held.readUInt16BE(2) : short;
      if (held.length < start + length) return;
      const mask = held.subarray(start - 4, start), opcode = held[0]! & 0x0f, payload = Buffer.from(held.subarray(start, start + length)).map((byte, at) => byte ^ mask[at % 4]!);
      held = held.subarray(start + length);
      if (opcode === 8) { frame(8, payload); socket.end(); } else if (opcode === 1) words(JSON.parse(Buffer.from(payload).toString())); else if (opcode === 2 || opcode === 0) take(Buffer.from(payload));
    }
  });
  socket.on("error", () => socket.destroy());
  socket.on("close", () => closed());
  return { send: bytes => frame(2, bytes), say: message => frame(1, Buffer.from(JSON.stringify(message))),
    close: (code = 1000) => { frame(8, Buffer.from([code >> 8, code & 0xff])); socket.end(); },
    onData: next => { take = next; }, onText: next => { words = next; }, onClose: done => { closed = done; } };
}
