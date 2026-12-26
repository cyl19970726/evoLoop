// From one board's file to a page that can be shown. Two kinds: the still one, for the wall, in which nothing runs; and the running one, for playing it
// and for boards whose content their own script makes. The running one belongs in a frame of an origin of its own. Browser and Node.
import { annotate, apply, attr, elements, find, hasHole, parse, props, walk } from "./parse.mjs";

const FONTS = "https://fonts.googleapis.com https://fonts.gstatic.com";
/** Nothing runs, and nothing but pictures, fonts and styles is read. @param {string} from the origin the canvas's own files come from */
export const stillPolicy = from => `default-src 'none'; style-src 'unsafe-inline' ${from} ${FONTS}; font-src ${from} data: ${FONTS}; img-src ${from} data: blob:; media-src ${from} data: blob:`;
/** Its scripts run; they reach only the canvas's own files. @param {string} from @param {string} files where those are */
export const runPolicy = (from, files) => `sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' ${from} ${FONTS}; font-src ${from} data: ${FONTS}; img-src ${from} data: blob:; media-src ${from} data: blob:; connect-src ${files}; form-action 'none'; base-uri ${from}`;

/** Its content is made by a script, or takes another board in. @param {string} html */
export function needsRun(html) {
  const doc = parse(html), inside = html.slice(doc.scope.openEnd, doc.scope.closeStart);
  if (doc.scope.tag !== "x-dc") return find(doc.root, el => el.tag === "script" && !/json|template/.test(attr(el, "type")?.value ?? "") && (!!attr(el, "src")?.value.replace(/.*support\.js$/, "") || !attr(el, "src"))) !== null;
  if (hasHole(inside) || /<(sc-|dc-|x-import)/i.test(inside)) return true;
  return /componentDidMount|requestAnimationFrame|setInterval/.test(logic(html));
}
/** The board's own class. @param {string} html */
export function logic(html) {
  const script = find(parse(html).root, el => el.tag === "script" && !!attr(el, "data-dc-script"));
  return script ? html.slice(script.openEnd, script.closeStart) : "";
}
/** The other boards it takes in. @param {string} html @param {string} file */
export function imports(html, file) {
  const out = [];
  for (const el of walk(parse(html).scope)) if (el.tag === "dc-import") { const name = attr(el, "name")?.value; if (name && !hasHole(name)) out.push(resolve(file, `${name}.dc.html`)); }
  return out;
}
/** A path said in one board, from the top of the canvas. @param {string} file @param {string} said */
export function resolve(file, said) {
  const parts = said.startsWith("/") ? [] : file.split("/").slice(0, -1);
  for (const part of said.replace(/^\//, "").split("/")) if (part === "..") parts.pop(); else if (part && part !== ".") parts.push(part);
  return parts.join("/");
}
/** The size a board asks for itself. @param {string} html */
export function previewSize(html) { const said = props(html).$preview; return said && typeof said === "object" ? { width: Number(said.width) || undefined, height: Number(said.height) || undefined } : null; }

/** A board starts at its corner, whether or not its own style says so; what the board says comes after. */
export const START = "<style>body{margin:0}</style>";
/** Styles and links that belong to the head; `<helmet>` first of all. @param {string} html */
function headOf(html) {
  const doc = parse(html), out = /** @type {string[]} */ ([]);
  const take = (/** @type {import("./parse.mjs").El} */ el) => {
    for (const kid of elements(el)) if (kid.tag === "style" || kid.tag === "link" && /stylesheet|preconnect/i.test(attr(kid, "rel")?.value ?? "")) out.push(html.slice(kid.start, kid.end));
  };
  const head = find(doc.root, el => el.tag === "head"), helmet = find(doc.root, el => el.tag === "helmet");
  if (head) take(head);
  if (helmet) take(helmet);
  return out.join("\n");
}
/** What the wall's frames begin as; `fill` puts a board into it. @param {string} from @param {string} base */
export const stillShell = (from, base) => `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${stillPolicy(from)}"><base href="${base}">${START}</head><body></body></html>`;
/** A board's parts for such a frame. @param {string} html @param {string} [file] marks each element with the file too */
export function stillParts(html, file) {
  const doc = parse(html), body = doc.scope.tag === "body" ? doc.scope : find(doc.root, el => el.tag === "body"), root = find(doc.root, el => el.tag === "html");
  return { head: headOf(html), body: annotate(doc, file), lang: root && attr(root, "lang")?.value || "zh-CN", bodyStyle: body && attr(body, "style")?.value || "", bodyClass: body && attr(body, "class")?.value || "" };
}
/** A whole page on its own, nothing to run: for a picture, for a copy to take along. @param {string} html @param {{ base?: string, title?: string }} [options] */
export function stillPage(html, { base, title = "" } = {}) {
  const part = stillParts(html);
  return `<!doctype html>\n<html lang="${part.lang}">\n<head>\n<meta charset="utf-8">\n<title>${title.replace(/[<&]/g, "")}</title>\n${base ? `<base href="${base}">\n` : ""}${START}\n${part.head}\n</head>\n<body${part.bodyStyle ? ` style="${part.bodyStyle.replace(/"/g, "&quot;")}"` : ""}${part.bodyClass ? ` class="${part.bodyClass}"` : ""}>${part.body.replace(/ data-cv="[^"]*"/g, "")}</body>\n</html>\n`;
}

const inScript = (/** @type {unknown} */ value) => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028|\u2029/g, " ");
/**
 * A board that runs. `sources` holds it and every board it takes in. `mode`: "play" (links and controls work) or "still" (it runs once and sends
 * what came out). @param {{ file: string, sources: Record<string, string>, runtime: string, base: string, mode: "play" | "still", values?: Record<string, unknown>, rings?: string[] }} given
 */
export function runPage({ file, sources, runtime, base, mode, values = {}, rings = [] }) {
  const ringed = rings.length ? `<style>${rings.map(id => `[data-cv="${id}"]`).join(",")}{outline:max(3px,calc(100vw / 240)) solid #e8590c!important;outline-offset:max(2px,calc(100vw / 480))!important}</style>` : "";
  const html = sources[file], doc = parse(html);
  if (doc.scope.tag !== "x-dc") {
    // A page of its own making: as it is, with our ear in front of its scripts.
    const marked = apply(html, [...walk(doc.scope)].filter(el => el.tag !== "script").map(el => ({ start: el.start + 1 + el.name.length, end: el.start + 1 + el.name.length, text: ` data-cv="${el.id}"` })));
    const ear = `<base href="${base}">${START}${ringed}<script>${runtime}\ncanvasPage(${inScript({ mode, file })});</script>`;
    return /<head[^>]*>/i.test(marked) ? marked.replace(/<head[^>]*>/i, whole => whole + ear) : /<html[^>]*>/i.test(marked) ? marked.replace(/<html[^>]*>/i, whole => `${whole}<head>${ear}</head>`) : ear + marked;
  }
  const parts = Object.fromEntries(Object.entries(sources).map(([path, text]) => [path, { html: text, props: props(text) }]));
  const classes = Object.entries(sources).map(([path, text]) => `<script>canvasLogic(${inScript(path)}, function () { ${logic(text) || "class Component extends DCLogic {}"}\nreturn typeof Component === "undefined" ? null : Component; });</script>`).join("\n");
  const heads = Object.values(sources).map(headOf).join("\n"), root = find(doc.root, el => el.tag === "html");
  return `<!doctype html>\n<html lang="${root && attr(root, "lang")?.value || "zh-CN"}">\n<head>\n<meta charset="utf-8">\n<base href="${base}">\n${START}\n${heads}\n${ringed}<script>${runtime}</script>\n</head>\n<body>\n${classes}\n<script>canvasRun(${inScript({ file, parts, mode, values })});</script>\n</body>\n</html>\n`;
}
/** The script of a running board: the reader of the files, then the runtime, closed off from the board's own names. @param {string} source src/board/parse.mjs @param {string} runtime src/board/runtime.js */
export const joinRuntime = (source, runtime) => `(() => {\n${source.replace(/^export (?=(const|function\*?|async|class|let) ?)/gm, "")}\nconst resolvePath = ${resolve.toString()};\n${runtime}\n})();`.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "\\u003c!--");
