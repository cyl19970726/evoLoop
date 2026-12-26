// A .zip written and read by hand: names in UTF-8, each file deflated. Enough for taking a canvas along and getting it back.
import { deflateRawSync, inflateRawSync } from "node:zlib";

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
/** What is in one, by its list at the end. @param {Buffer} body @param {number} [most] bytes in all @returns {Array<{ name: string, body: Buffer }>} */
export function unzip(body, most = 256 * 1024 * 1024) {
  const wrong = () => new Error("这个压缩包读不懂"); let end = body.length - 22; while (end >= 0 && body.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw wrong();
  const out = []; let at = body.readUInt32LE(end + 16), left = most;
  for (let n = body.readUInt16LE(end + 10); n > 0; n--) {
    if (at + 46 > body.length || body.readUInt32LE(at) !== 0x02014b50) throw wrong();
    const how = body.readUInt16LE(at + 10), small = body.readUInt32LE(at + 20), size = body.readUInt32LE(at + 24), long = body.readUInt16LE(at + 28), start = body.readUInt32LE(at + 42), name = body.subarray(at + 46, at + 46 + long).toString("utf8");
    at += 46 + long + body.readUInt16LE(at + 30) + body.readUInt16LE(at + 32);
    if (name.endsWith("/")) continue;
    if ((left -= size) < 0) throw new Error("这个压缩包太大");
    const from = start + 30 + body.readUInt16LE(start + 26) + body.readUInt16LE(start + 28), part = body.subarray(from, from + small);
    if (how !== 0 && how !== 8) throw wrong();
    out.push({ name, body: how ? inflateRawSync(part, { maxOutputLength: Math.max(1, size) }) : Buffer.from(part) });
  }
  return out;
}
