import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/*
 * The client draws with few sizes (board 134): type 12, 14, 16, 20 and 28; rows and controls 24, 32, 48 and 56 high; corners 2, 6 and 10
 * (and round); icons 16 with a line of 1.5. A new size written into a page fails here.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), "../src/renderer");
const sources = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(name => /\.(tsx?|css)$/.test(name)).sort();

/** What is from 20 to 64 px is a row or a control. Below is a mark or a line, above is a box that holds things. */
const offHeight = (px: number) => px >= 20 && px <= 64 && ![24, 32, 48, 56].includes(px);
/** A tick or a cross inside a ring is part of that mark, not an icon beside words. */
const inRing = new Set(["pages/agent/Tray.tsx", "pages/scene/Work.tsx", "pages/today/Shipped.tsx"]);

const rules: Array<{ says: string; find: RegExp; wrong(found: RegExpExecArray, file: string): boolean }> = [
  { says: "字号只有 12、14、16、20、28：用 text-caption / label / body / heading / title",
    find: /\btext-\[\d+(\.\d+)?(px|rem|em)\]|\btext-(xs|sm|base|lg|xl|[2-9]xl)\b|\b(?:font-size:|fontSize:)\s*["']?(\d+(?:\.\d+)?)/g,
    wrong: found => found[4] === undefined || ![12, 14, 16, 20, 28].includes(Number(found[4])) },
  { says: "高只有 24、32、48、56：h-6、h-8、h-12、h-14",
    find: /(?<![\w-])(?:min-h|h|size)-(\d+(?:\.5)?)(?![\w.\-/\]])/g, wrong: found => offHeight(Number(found[1]) * 4) },
  { says: "高只有 24、32、48、56：不另写像素",
    find: /(?<![\w-])(?:min-h|h|size)-\[(\d+(?:\.\d+)?)px\]/g, wrong: found => offHeight(Number(found[1])) },
  { says: "圆角只有 2、6、10 和全圆：rounded-[2px]、rounded-sm / md、rounded-lg、rounded-full",
    find: /(?<![\w-])rounded(?:-(?:tl|tr|bl|br|t|b|l|r))?(?:-(\[[^\]]*\]|[a-z0-9]+))?(?![\w-])(?=[\s"'`])/g,
    wrong: found => !["[2px]", "sm", "md", "lg", "full", "none"].includes(found[1] ?? "") },
  { says: "行距只用 leading-4、5、6、7、8、9 这些，不另写数", find: /(?<![\w-])leading-[\[(]/g, wrong: () => true },
  { says: "圆角和粗细不绕开上面两条另写", find: /(?<![\w-])(?:rounded(?:-[a-z]+)?-\(|font-\[\d)/g, wrong: () => true },
  { says: "字只用两种粗细：400、600", find: /(?<![\w.-])font-(thin|extralight|light|medium|bold|extrabold|black)\b/g, wrong: () => true },
];

/** An icon's opening tag, whole: an arrow function or a comparison in it does not end it. */
function tagAt(text: string, from: number): string {
  for (let at = from, depth = 0; at < text.length; at++) {
    if (text[at] === "{") depth++;
    else if (text[at] === "}") depth--;
    else if (text[at] === ">" && !depth) return text.slice(from, at + 1);
  }
  return text.slice(from);
}

/** Icons come from lucide-react; each is 16, by `size` or by class, or is left to the class of the button it is in. */
function icons(text: string, file: string): Array<{ index: number; says: string }> {
  const names = [...text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"lucide-react"/g)].flatMap(match => match[1]!.split(",").map(name => name.trim().split(/\s+as\s+/).pop()!))
    .filter(name => /^[A-Z]/.test(name));
  // An icon held in a name of its own is drawn under it.
  names.push("Icon", "WayIcon", "WorkIcon", "LineIcon", "CopiedIcon");
  return [...new Set(names)].flatMap(name => [...text.matchAll(new RegExp(`<${name}(?![\\w.])`, "g"))].flatMap(match => {
    const tag = tagAt(text, match.index);
    // Every number written in `size={…}`, so that neither side of a choice slips by.
    const sizes = [...tag.matchAll(/\bsize=\{([^{}]*)\}/g)].flatMap(found => found[1]!.match(/\d+(?:\.\d+)?/g) ?? []).filter(size => size !== "16" && !(size === "11" && inRing.has(file)));
    const classes = [...tag.matchAll(/(?<![\w-])(?:size|w|h)-(\d+(?:\.5)?|\[\d+(?:\.\d+)?px\])(?![\w.\-/])/g)].map(found => found[1]!).filter(size => size !== "4" && size !== "[16px]");
    return sizes.length || classes.length ? [{ index: match.index, says: `${tag.slice(0, 60)} —— 图标只有一种大小：16` }] : [];
  }));
}

test("the client keeps to its few sizes of type, rows, corners and icons", () => {
  const found: string[] = [];
  for (const name of sources) {
    const file = relative(root, join(root, name)), text = readFileSync(join(root, name), "utf8");
    for (const rule of rules) for (const match of text.matchAll(rule.find)) {
      // A bare `rounded` is a class only where a class list is; in code it is a name like any other.
      if (match[0] === "rounded" && !/["'`][^"'`\n]*$/.test(text.slice(text.lastIndexOf("\n", match.index) + 1, match.index))) continue;
      if (rule.wrong(match as RegExpExecArray, file)) found.push(`${file}:${text.slice(0, match.index).split("\n").length} ${match[0]} —— ${rule.says}`);
    }
    for (const wrong of icons(text, file)) found.push(`${file}:${text.slice(0, wrong.index).split("\n").length} ${wrong.says}`);
  }
  assert.deepEqual(found, []);
});
