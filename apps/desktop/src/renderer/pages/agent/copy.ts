/**
 * "复制": two readings of what is drawn go on the clipboard, one with its headings, bold, lists, tables and code, and one of clean words. The pages
 * may ask for no permission (main/main.ts refuses them all), so it goes by the way that needs none: the copy of a press, filled here.
 */

/** A piece of what is drawn: words, or an element with what is in it. */
export type Part = string | { tag: string; attrs?: Record<string, string>; children: Part[] };

/** What says something of its own is kept; every other element is only layout and gives way to what is in it. */
const kept = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "strong", "em", "s", "del", "code", "pre", "br", "hr", "ul", "ol", "li", "blockquote",
  "table", "thead", "tbody", "tr", "th", "td", "a"]);
/** Not words of the message: the head of a block of code with its button, marks, and what is only for the eye or only for the reader of screens. */
const dropped = (tag: string, attrs: Record<string, string>): boolean => tag === "figcaption" || tag === "svg" || attrs["aria-hidden"] === "true" ||
  attrs.role === "alert" || attrs.role === "status" || !!attrs.class?.split(" ").includes("sr-only");
const onTheWeb = /^https?:/i, goes = /^(https?:|mailto:)/i;

/** What the two readings are made of: the message's own words and shape, with no classes, buttons or addresses of this computer. */
export function cleaned(parts: readonly Part[]): Part[] {
  return parts.flatMap((part): Part[] => {
    if (typeof part === "string") return part ? [part] : [];
    const { tag, attrs = {} } = part;
    if (dropped(tag, attrs)) return [];
    // A picture from the web stays one; one kept on this computer is only what it is called.
    if (tag === "img") return onTheWeb.test(attrs.src ?? "") ? [{ tag, attrs: { src: attrs.src!, alt: attrs.alt ?? "" }, children: [] }] : attrs.alt ? [attrs.alt] : [];
    const children = cleaned(part.children);
    if (!kept.has(tag) || tag === "a" && !goes.test(attrs.href ?? "")) return children;
    return [{ tag, attrs: tag === "a" ? { href: attrs.href! } : tag === "ol" && attrs.start ? { start: attrs.start } : {}, children }];
  });
}

const escaped = (words: string): string => words.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const open = new Set(["br", "hr", "img"]);

export function asHtml(parts: readonly Part[]): string {
  return parts.map(part => {
    if (typeof part === "string") return escaped(part);
    const attrs = Object.entries(part.attrs ?? {}).map(([name, value]) => ` ${name}="${escaped(value).replace(/"/g, "&quot;")}"`).join("");
    return `<${part.tag}${attrs}>${open.has(part.tag) ? "" : `${asHtml(part.children)}</${part.tag}>`}`;
  }).join("");
}

/** Each on lines of its own, with a line between it and what is around it. */
const blocks = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "p", "pre", "ul", "ol", "blockquote", "table", "hr"]);

export function asText(parts: readonly Part[]): string {
  const said: string[] = [];
  // Items cut out of their list stand under one another, not apart.
  let line = "", loose = false;
  const end = () => { if (line) { said.push(line); loose = false; } line = ""; };
  for (const part of parts) {
    if (typeof part === "string") line += part;
    else if (part.tag === "br") line += "\n";
    else if (part.tag === "img") line += part.attrs?.alt ?? "";
    else if (part.tag === "li") { end(); const next = item(part, "• "); if (loose) said.push(`${said.pop()}\n${next}`); else said.push(next); loose = true; continue; }
    else if (part.tag === "ul" || part.tag === "ol") { end(); said.push(list(part)); }
    else if (part.tag === "table") { end(); said.push(rows(part).map(row => row.children.map(cell => asText([cell])).join("\t")).join("\n")); }
    else if (part.tag === "pre") { end(); said.push(words(part)); }
    else if (part.tag === "hr") { end(); said.push("———"); }
    else if (blocks.has(part.tag)) { end(); said.push(asText(part.children)); }
    else { line += asText(part.children); continue; }
    loose = false;
  }
  end();
  return said.filter(Boolean).join("\n\n");
}

type Element = Extract<Part, object>;
const elements = (part: Element): Element[] => part.children.filter((child): child is Element => typeof child !== "string");
const rows = (table: Element): Element[] => elements(table).flatMap(child => child.tag === "tr" ? [child] : rows(child));
const words = (part: Part): string => typeof part === "string" ? part : part.tag === "br" ? "\n" : part.children.map(words).join("");
const list = (part: Element): string => {
  const first = Number(part.attrs?.start ?? 1);
  return elements(part).map((child, index) => item(child, part.tag === "ol" ? `${first + index}. ` : "• ")).join("\n");
};
/** One item: its words after its mark, a list inside it under it and set in. */
const item = (part: Element, mark: string): string => {
  const inner = part.children.filter((child): child is Element => typeof child !== "string" && (child.tag === "ul" || child.tag === "ol"));
  const own = asText(part.children.filter(child => !inner.includes(child as Element)));
  return [`${mark}${own}`, ...inner.map(child => list(child).replace(/^/gm, "  "))].join("\n");
};

// ---- What is drawn, and the clipboard --------------------------------------------------------------------------------------------------------

const attrsOf = (element: globalThis.Element): Record<string, string> => Object.fromEntries([...element.attributes].map(attribute => [attribute.name, attribute.value]));

/** What is drawn under a node, as parts. */
export function partsOf(node: Node): Part[] {
  return [...node.childNodes].flatMap((child): Part[] => {
    if (child.nodeType === 3) return [child.textContent ?? ""];
    if (child.nodeType !== 1) return [];
    const element = child as globalThis.Element;
    return [{ tag: element.tagName.toLowerCase(), attrs: attrsOf(element), children: partsOf(element) }];
  });
}

/** Words shape that stays with a piece cut out of them; the list or table itself only where the piece is of its items or rows. */
const inlines = new Set(["strong", "em", "s", "del", "code", "pre", "a", "h1", "h2", "h3", "h4", "h5", "h6"]);
const holders = new Set(["ul", "ol", "table", "thead", "tbody", "tr"]);

/** What is marked, with what gives it its shape up to `within`. */
export function partsOfMarked(marked: Range, within: globalThis.Element): Part[] {
  let parts = partsOf(marked.cloneContents());
  for (let node: Node | null = marked.commonAncestorContainer; node && node !== within; node = node.parentNode) {
    if (node.nodeType !== 1) continue;
    const element = node as globalThis.Element, tag = element.tagName.toLowerCase();
    if (inlines.has(tag) || node === marked.commonAncestorContainer && holders.has(tag)) parts = [{ tag, attrs: attrsOf(element), children: parts }];
  }
  return parts;
}

/** The two readings, on the clipboard. False: the system did not take them. `html` null: clean words only. */
export function copyTwo(html: string | null, text: string): boolean {
  const fill = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    if (html !== null) event.clipboardData?.setData("text/html", html);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener("copy", fill, { capture: true });
  try { return document.execCommand("copy"); } finally { document.removeEventListener("copy", fill, { capture: true }); }
}
