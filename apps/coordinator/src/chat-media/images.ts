import { execFile } from "node:child_process";
import type { ImageType } from "@evoloop/contracts/session-media";

export interface ImageInfo { type: ImageType; width: number | null; height: number | null }
const be16 = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const be32 = (b: Uint8Array, o: number) => ((b[o]! << 24) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const le16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const ascii = (b: Uint8Array, o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));

/** The image type by file header, never by name or label; dimensions are read from the header when it carries them. */
export function sniffImage(b: Uint8Array): ImageInfo | null {
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a)
    return { type: "image/png", width: be32(b, 16), height: be32(b, 20) };
  if (b.length >= 10 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a"))
    return { type: "image/gif", width: le16(b, 6), height: le16(b, 8) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { type: "image/jpeg", ...jpegSize(b) };
  if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return { type: "image/webp", ...webpSize(b) };
  return null;
}
function jpegSize(b: Uint8Array): { width: number | null; height: number | null } {
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) { o++; continue; }
    const m = b[o + 1]!;
    if (m === 0xff) { o++; continue; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
    const len = be16(b, o + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: be16(b, o + 5), width: be16(b, o + 7) };
    if (len < 2) break;
    o += 2 + len;
  }
  return { width: null, height: null };
}
function webpSize(b: Uint8Array): { width: number | null; height: number | null } {
  const kind = ascii(b, 12, 4);
  if (kind === "VP8X" && b.length >= 30) return { width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
  if (kind === "VP8 " && b.length >= 30) return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
  if (kind === "VP8L" && b.length >= 25 && b[20] === 0x2f) {
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
  }
  return { width: null, height: null };
}

/** Makes `dst` a copy of `src` with its long edge at `edge` pixels. Resolves false when this machine cannot (no `sips`). */
export type Thumbnailer = (src: string, dst: string, edge: number) => Promise<boolean>;
export const sipsThumbnailer: Thumbnailer = (src, dst, edge) => new Promise(resolve => {
  execFile("sips", ["-Z", String(edge), src, "--out", dst], { timeout: 20_000 }, error => resolve(!error));
});
