/** Which files the viewer looks at, and where a picture named inside a document is. */
import { external } from "../task/place";

export const isRaster = (path: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(path);
export const isPicture = (path: string): boolean => isRaster(path) || /\.svg$/i.test(path);
export const isDocument = (path: string): boolean => /\.(md|markdown)$/i.test(path);
export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** `address`: somewhere else, never read. `outside`: not a path below the Session's own folder. */
export type Beside = { path: string } | { address: true } | { outside: true };
export function beside(document: string, src: string): Beside {
  if (external(src)) return { address: true };
  const bare = src.replace(/[?#].*$/s, "");
  let written = bare;
  try { written = decodeURIComponent(bare); } catch { /* a bare % is a % */ }
  if (!written || written.startsWith("/") || written.startsWith("~")) return { outside: true };
  const folder = folderOf(document), parts = folder ? folder.split("/") : [];
  for (const part of written.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (!parts.length) return { outside: true };
    else parts.pop();
  }
  return parts.length ? { path: parts.join("/") } : { outside: true };
}

/** The pictures of one folder, as the tree lists it. */
export const picturesIn = (folder: string, entries: ReadonlyArray<{ name: string; kind: "file" | "directory" }>): string[] =>
  entries.flatMap(entry => entry.kind === "file" && isPicture(entry.name) ? [folder ? `${folder}/${entry.name}` : entry.name] : []);

/** The block of settings between `---` lines at the head. A rule there, with a blank line or no `key:` after it, is left alone. */
export const withoutSettings = (text: string): string =>
  text.replace(/^\uFEFF?---[ \t]*\r?\n(?=[^\s:#][^:\r\n]*:)[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/, "");
