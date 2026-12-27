/**
 * An SVG file as the service gives it, made ready to be shown as a picture (in an `<img>`, where nothing in it runs): the size it is drawn at,
 * written on its root where it states none (so it has a size of its own), and the namespace an `<img>` insists on. Only what is shown is
 * changed; a copy that is kept is the file as it is.
 */
export interface Vector { text: string; w: number; h: number }
/** For one that states no size, its viewBox is drawn this long on the longer side. */
const unsized = 480;
// Tried at the first `<svg` only: tried at each in turn, a file of many that never close takes seconds.
const rootTag = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/iy;

const length = (value: string | undefined): number | null => {
  const found = /^\s*(\d+\.?\d*|\.\d+)\s*(px)?\s*$/i.exec(value ?? "");
  return found && Number(found[1]) > 0 ? Number(found[1]) : null;
};

export function svgPicture(text: string): Vector {
  // Comments can hold what looks like the root; blanked, not removed, so places stay where they are. One that never closes runs to the end.
  const bare = text.replace(/<!--[\s\S]*?(?:-->|$)/g, comment => " ".repeat(comment.length)), at = bare.search(/<svg\b/i);
  rootTag.lastIndex = Math.max(at, 0);
  const found = at < 0 ? null : rootTag.exec(bare);
  if (!found) return { text, w: 300, h: 150 };
  const tag = found[0], attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find(value => value !== undefined);
  const width = length(attribute("width")), height = length(attribute("height"));
  const box = attribute("viewBox")?.trim().split(/[\s,]+/).map(Number), boxed = box?.length === 4 && box[2]! > 0 && box[3]! > 0 ? { w: box[2]!, h: box[3]! } : null;
  const size = width && height ? [width, height]
    : !boxed ? [width ?? 300, height ?? 150]
    : width ? [width, width * boxed.h / boxed.w] : height ? [height * boxed.w / boxed.h, height]
    : [boxed.w * unsized / Math.max(boxed.w, boxed.h), boxed.h * unsized / Math.max(boxed.w, boxed.h)];
  const w = Math.max(1, Math.round(size[0]!)), h = Math.max(1, Math.round(size[1]!));
  // Taken from the text itself: the comments blanked above are of the same length.
  let root = text.slice(found.index, found.index + tag.length), added = "";
  if (!width || !height) {
    root = root.replace(/\s(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    added += ` width="${w}" height="${h}"`;
  }
  if (!/\sxmlns\s*=/i.test(tag)) added += ` xmlns="http://www.w3.org/2000/svg"`;
  if (/\sxlink:/i.test(text) && !/\sxmlns:xlink\s*=/i.test(tag)) added += ` xmlns:xlink="http://www.w3.org/1999/xlink"`;
  return { text: text.slice(0, found.index) + root.slice(0, 4) + added + root.slice(4) + text.slice(found.index + tag.length), w, h };
}
