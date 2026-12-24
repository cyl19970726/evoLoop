/** Colours for a file's words. The library is fetched when the first file that wants it is shown, and big files are left plain. */

export interface Span { text: string; cls: string | null }
export const highlightLimits = { chars: 200_000, lines: 5000, line: 2000 };

const languages: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", css: "css", scss: "scss", less: "less", html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml", md: "markdown", py: "python",
  go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", rb: "ruby", php: "php",
  sh: "bash", bash: "bash", zsh: "bash", yml: "yaml", yaml: "yaml", toml: "ini", ini: "ini", sql: "sql", graphql: "graphql", lua: "lua", r: "r",
};
export function languageOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1), dot = name.lastIndexOf(".");
  return dot < 0 ? null : languages[name.slice(dot + 1).toLowerCase()] ?? null;
}
/** Too much to colour without the page standing still. */
export const tooBig = (text: string): boolean => {
  if (text.length > highlightLimits.chars) return true;
  const lines = text.split("\n");
  return lines.length > highlightLimits.lines || lines.some(line => line.length > highlightLimits.line);
};

const entities: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#x27;": "'" };
/**
 * The library's HTML as words and class names, line by line: nothing of it is ever put into the page as HTML. A span that runs over several lines
 * is closed and opened again with each.
 */
export function toLines(html: string): Span[][] {
  const lines: Span[][] = [[]], open: string[] = [];
  const put = (text: string) => {
    const line = lines.at(-1)!, cls = open.at(-1) ?? null, last = line.at(-1);
    if (last && last.cls === cls) last.text += text; else line.push({ text, cls });
  };
  for (const [token, cls] of html.matchAll(/<span class="([^"]*)">|<\/span>|&(?:amp|lt|gt|quot|#x27);|\n|[^<&\n]+|[<&]/g)) {
    if (cls !== undefined) open.push(cls);
    else if (token === "</span>") open.pop();
    else if (token === "\n") lines.push([]);
    else put(entities[token] ?? token);
  }
  return lines;
}

/** Null: shown plain. */
export async function highlight(path: string, text: string): Promise<Span[][] | null> {
  const language = languageOf(path);
  if (!language || tooBig(text)) return null;
  const { default: hljs } = await import("highlight.js/lib/common");
  return hljs.getLanguage(language) ? toLines(hljs.highlight(text, { language, ignoreIllegals: true }).value) : null;
}
