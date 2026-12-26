/**
 * An SVG file as the service gives it, made ready to be shown as a picture (in an `<img>`, where nothing in it runs): the size it is drawn at,
 * and the namespace an `<img>` insists on.
 */
export interface Vector { text: string; w: number; h: number }
/** For one that states no size, its viewBox is drawn this long on the longer side. */
const unsized = 480;
const rootTag = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i;

const length = (value: string | undefined): number | null => {
  const found = /^\s*(\d+\.?\d*|\.\d+)\s*(px)?\s*$/i.exec(value ?? "");
  return found && Number(found[1]) > 0 ? Number(found[1]) : null;
};

export function svgPicture(text: string): Vector {
  // Comments can hold what looks like the root; blanked, not removed, so places stay where they are.
  const found = rootTag.exec(text.replace(/<!--[\s\S]*?-->/g, comment => " ".repeat(comment.length)));
  if (!found) return { text, w: 300, h: 150 };
  const tag = found[0], attribute = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(1).find(value => value !== undefined);
  const width = length(attribute("width")), height = length(attribute("height"));
  const box = attribute("viewBox")?.trim().split(/[\s,]+/).map(Number), boxed = box?.length === 4 && box[2]! > 0 && box[3]! > 0 ? { w: box[2]!, h: box[3]! } : null;
  const size = width && height ? [width, height]
    : !boxed ? [width ?? 300, height ?? 150]
    : width ? [width, width * boxed.h / boxed.w] : height ? [height * boxed.w / boxed.h, height]
    : [boxed.w * unsized / Math.max(boxed.w, boxed.h), boxed.h * unsized / Math.max(boxed.w, boxed.h)];
  let declared = "";
  if (!/\sxmlns\s*=/i.test(tag)) declared += ` xmlns="http://www.w3.org/2000/svg"`;
  if (/\sxlink:/i.test(text) && !/\sxmlns:xlink\s*=/i.test(tag)) declared += ` xmlns:xlink="http://www.w3.org/1999/xlink"`;
  const at = found.index + 4;
  return { text: declared ? text.slice(0, at) + declared + text.slice(at) : text, w: Math.round(size[0]!), h: Math.round(size[1]!) };
}
