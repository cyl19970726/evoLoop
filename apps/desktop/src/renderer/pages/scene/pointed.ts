/** What goes with the words for each of the four places a person can point at. */
import type { SceneRange } from "@evoloop/contracts/scene";
import type { Pointed } from "../../../shared/pointed";
import type { DiffLine } from "./diff";

export const rangeNames: Record<SceneRange, string> = { turn: "本轮改动", uncommitted: "还没提交的", branch: "这条分支的" };
const quoteLimit = 4000, labelLimit = 60;

/** Whole lines up to the limit, and how many were left out. */
function quoted(lines: readonly string[]): string {
  let size = 0, count = 0;
  while (count < lines.length && size + lines[count]!.length + 1 <= quoteLimit - 40) size += lines[count++]!.length + 1;
  if (count === lines.length) return lines.join("\n");
  const some = count ? lines.slice(0, count).join("\n") : lines[0]!.slice(0, quoteLimit - 40);
  return `${some}\n…（太长，一共 ${lines.length} 行，只带了前面的）`;
}
/** The end of a label says which lines, so it is the name that is cut. */
function labelled(name: string, rest: string): string {
  const room = labelLimit - rest.length;
  return (name.length <= room ? name : `…${name.slice(name.length - room + 1)}`) + rest;
}
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const span = (from: number, to: number) => from === to ? `第 ${from} 行` : `第 ${from}–${to} 行`;

export function pointedFromDiff(path: string, picked: readonly DiffLine[], range: SceneRange): Pointed {
  const lines = picked.filter(line => line.kind !== "hunk" && line.kind !== "meta");
  const now = lines.flatMap(line => line.now ?? []), old = lines.flatMap(line => line.old ?? []), removed = lines.some(line => line.kind === "del");
  const after = now.length ? span(now[0]!, now.at(-1)!) : null, before = old.length ? span(old[0]!, old.at(-1)!) : null;
  return {
    kind: "changes",
    label: labelled(nameOf(path), after ? `，${after}` : `，改前${before}`),
    where: [path, ...after ? [`改后${after}`] : [], ...removed || !after ? [`改前${before}`] : [], `看的是：${rangeNames[range]}`],
    quote: quoted(lines.map(line => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`)),
  };
}
export function pointedFromFile(path: string, from: number, texts: readonly string[]): Pointed {
  const lines = span(from, from + texts.length - 1);
  return { kind: "file", label: labelled(nameOf(path), `，${lines}`), where: [path, lines], quote: quoted(texts) };
}
/** `source`: a command, or a terminal's name. */
export function pointedFromTerminal(source: string, text: string): Pointed {
  const lines = text.replace(/\n+$/, "").split("\n");
  return { kind: "terminal", label: labelled(source, `的输出，${lines.length} 行`), where: [source], quote: quoted(lines) };
}
export interface PickedElement { selector: string; text: string; rect: { x: number; y: number; width: number; height: number } }
export function pointedFromElement(url: string, width: number, element: PickedElement): Pointed {
  const last = element.selector.split(/\s*>\s*|\s+/).at(-1) || element.selector, words = element.text.trim().replace(/\s+/g, " ");
  return {
    kind: "preview",
    label: last.length <= labelLimit ? last : `${last.slice(0, labelLimit - 1)}…`,
    where: [url, `画面宽 ${Math.round(width)}`, `元素 ${element.selector}`, `大小 ${Math.round(element.rect.width)} × ${Math.round(element.rect.height)}`],
    quote: quoted([words]),
  };
}
export const samePointed = (a: Pointed | null, b: Pointed | null): boolean =>
  a === b || !!a && !!b && a.kind === b.kind && a.label === b.label && a.quote === b.quote && a.where.join("\n") === b.where.join("\n");
