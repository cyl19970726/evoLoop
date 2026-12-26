/** A picture the person asked to keep, written into their downloads folder. The page's word for what it is is not taken: the bytes are looked at. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export const saveLimit = 20 * 1024 * 1024;
export type ImageKind = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/svg+xml";
/** The endings a saved file of each kind may have; the first is the one given to a name that has none of them. */
const endings: Record<ImageKind, string[]> = { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/gif": [".gif"], "image/webp": [".webp"], "image/svg+xml": [".svg"] };
/** A name is kept this short in bytes: the file system takes 255, and a number may be put in. */
const nameBytes = 200;

/** SVG is text: a root element `<svg`, after at most what may stand before it. */
function svgText(bytes: Uint8Array): boolean {
  let text = new TextDecoder().decode(bytes.subarray(0, 64 * 1024));
  for (;;) {
    const rest = text.replace(/^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>)/i, "");
    if (rest === text) return /^<svg[\s/>]/.test(text);
    text = rest;
  }
}

export function imageKind(bytes: Uint8Array): ImageKind | null {
  const at = (start: number, ...expected: number[]) => expected.every((byte, index) => bytes[start + index] === byte);
  const word = (start: number, text: string) => at(start, ...[...text].map(letter => letter.charCodeAt(0)));
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (word(0, "GIF87a") || word(0, "GIF89a")) return "image/gif";
  if (word(0, "RIFF") && word(8, "WEBP")) return "image/webp";
  return svgText(bytes) ? "image/svg+xml" : null;
}

/** The last part of the name, without what cannot be seen or would hide or run the file, ending as its kind ends. */
export function savedName(name: string, kind: ImageKind): string {
  const clean = (name.split(/[/\\]/).at(-1) ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff:]/g, "").trim().replace(/^[.\s]+/, "");
  const ending = endings[kind].find(end => clean.toLowerCase().endsWith(end));
  let stem = ending ? clean.slice(0, -ending.length) : clean;
  const end = ending ? clean.slice(-ending.length) : endings[kind][0]!, size = (text: string) => Buffer.byteLength(text, "utf8");
  while (size(stem) + size(end) > nameBytes) stem = [...stem].slice(0, -1).join("");
  return `${stem.replace(/[.\s]+$/, "") || "图片"}${end}`;
}

export function numbered(name: string, n: number): string {
  if (!n) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

export class NotSaved extends Error {
  constructor(readonly code: "TOO_LARGE" | "NOT_AN_IMAGE" | "NAME_TAKEN") { super(code); }
}

/** Writes it under the first name not taken, and gives that name. A file already there is never written over. */
export async function saveInto(folder: string, name: string, bytes: Uint8Array): Promise<string> {
  if (bytes.length > saveLimit) throw new NotSaved("TOO_LARGE");
  const kind = imageKind(bytes);
  if (!kind) throw new NotSaved("NOT_AN_IMAGE");
  const wanted = savedName(name, kind);
  for (let n = 0; n < 1000; n += 1) {
    const written = numbered(wanted, n);
    // `wx`: fails when something is there, a link included.
    try { await writeFile(join(folder, written), bytes, { flag: "wx" }); return written; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  throw new NotSaved("NAME_TAKEN");
}
