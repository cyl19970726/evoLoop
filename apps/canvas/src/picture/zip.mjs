// A .zip written by hand: names in UTF-8, each file deflated. Enough for taking a canvas along.
import { deflateRawSync } from "node:zlib";

const table = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
/** @param {Buffer} body */
export function crc(body) { let c = 0xffffffff; for (const byte of body) c = table[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** @param {Array<{ name: string, body: Buffer | string }>} files */
export function zip(files) {
  const parts = /** @type {Buffer[]} */ ([]), list = /** @type {Buffer[]} */ ([]);
  let at = 0;
  for (const file of files) {
    const name = Buffer.from(file.name), body = Buffer.from(file.body), small = deflateRawSync(body), head = Buffer.alloc(30);
    // 0x0800: the name is UTF-8. The date is the first one the format has: the same canvas gives the same bytes.
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8); head.writeUInt16LE(0, 10); head.writeUInt16LE(0x21, 12);
    head.writeUInt32LE(crc(body), 14); head.writeUInt32LE(small.length, 18); head.writeUInt32LE(body.length, 22); head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); head.copy(entry, 6, 4, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, name, small); list.push(entry, name);
    at += head.length + name.length + small.length;
  }
  const names = Buffer.concat(list), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(names.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, names, end]);
}
