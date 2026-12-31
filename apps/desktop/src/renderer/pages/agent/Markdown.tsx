/**
 * An agent's words. Parsed by markdown-it with raw HTML off and turned into React elements: nothing is ever put in as markup.
 * The text is cut into its top blocks and each is drawn by its own memo, so a text that grows only redraws the block being written.
 */
import { createContext, createElement, memo, useContext, useEffect, useState, type ReactNode } from "react";
import MarkdownIt, { type StateInline } from "markdown-it";
import { FileText } from "lucide-react";
import { ask } from "../../data/store";
import { localAddress } from "../scene/address";
import { CopiedIcon, useCopied } from "./Bar";
import { Changed, OpenFile, OpenLinked } from "./context";
import { fromRoot, linkedFile, namedFile } from "./files";

// Line breaks are kept: agents write one thought a line.
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
// Only a whole address becomes a link; no bare domain or e-mail is guessed into one.
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false, fuzzyIP: false });

/** Could this destination (and optional title) be finished by writing more at the end? */
function unfinishedDestination({ md: { helpers } }: StateInline, tail: string): boolean {
  const rest = tail.trimStart();
  if (!rest) return true;
  if (rest.includes("`")) return false;
  // Markdown-it allows up to 32 nested parentheses in a destination.
  const padded = rest + (rest.startsWith("<") ? ">>" : ")".repeat(32));
  const destination = helpers.parseLinkDestination(padded, 0, padded.length);
  if (!destination.ok) return false;
  const after = rest.slice(destination.pos);
  if (!after.trim()) return true;
  if (!/^\s+["'(]/.test(after)) return false;
  const title = after.trimStart(), close = title[0] === "(" ? ")" : title[0]!;
  const finished = title + close + close;
  const parsed = helpers.parseLinkTitle(finished, 0, finished.length);
  return parsed.ok && !title.slice(parsed.pos).trim();
}

// Only the last inline text can contain a link the writer is still finishing. Reuse the usual inline rules in it, with one fallback after `link`.
markdown.core.ruler.after("inline", "streaming_link", state => {
  if (!state.env.streaming) return;
  const tail = state.tokens.findLast(token => token.nesting === 0);
  if (tail?.type !== "inline") return;
  tail.children = [];
  state.md.inline.parse(tail.content, state.md, { ...state.env, streamingLink: true }, tail.children);
});
markdown.inline.ruler.after("link", "streaming_link", (state, silent) => {
  const { src, pos, posMax, md } = state;
  if (!state.env.streamingLink || silent || state.linkLevel || src[pos] !== "[" || src[pos - 1] === "!") return false;
  const end = md.helpers.parseLinkLabel(state, pos, true);
  if (end < 0 || src[end + 1] !== "(" || !unfinishedDestination(state, src.slice(end + 2, posMax))) return false;
  // The label is parsed as in a link, but has no href and draws as a span.
  state.push("link_open", "span", 1);
  state.pos = pos + 1;
  state.posMax = end;
  state.linkLevel++;
  md.inline.tokenize(state);
  state.linkLevel--;
  state.push("link_close", "span", -1);
  state.pos = state.posMax = posMax;
  return true;
});

type Token = ReturnType<typeof markdown.parse>[number];

const fileName = (src: string): string => { const last = src.split("/").at(-1) ?? ""; try { return decodeURIComponent(last); } catch { return last; } };

/** A paragraph that only places pictures which are shown under the message anyway. */
const onlyPictures = (inline: Token | undefined, shown: ReadonlySet<string>): boolean => !!inline?.children?.some(child => child.type === "image") &&
  inline.children.every(child => child.type === "softbreak" || child.type === "text" && !child.content.trim() || child.type === "image" && shown.has(fileName(String(child.attrGet("src") ?? ""))));

/** Where each link of the words leads, in order: what can be pressed in them. */
export const linksIn = (source: string): string[] => markdown.parse(source, {}).flatMap(token => token.children ?? [])
  .flatMap(child => child.type === "link_open" ? [String(child.attrGet("href") ?? "")] : []);

/** Where the words may give an address: each link, and each run of code, which is how an address of this machine is often written. */
export const addressesWritten = (source: string): string[] => markdown.parse(source, {}).flatMap(token => token.children ?? [])
  .flatMap(child => child.type === "link_open" ? [String(child.attrGet("href") ?? "")]
    : child.type === "code_inline" ? [child.content.trim().replace(/^(?=(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d)/, "http://")] : []);

/** What the author wrote for each picture the words place. */
export const captionsOf = (source: string): ReadonlyMap<string, string> => new Map(markdown.parse(source, {}).flatMap(token => token.children ?? [])
  .flatMap(child => child.type === "image" && child.content.trim() ? [[fileName(String(child.attrGet("src") ?? "")), child.content.trim()] as const] : []));

/** The address of every picture the words place. */
export const picturesNamed = (source: string): string[] => markdown.parse(source, {}).flatMap(token => token.children ?? [])
  .flatMap(child => child.type === "image" ? [String(child.attrGet("src") ?? "")] : []);

/** The source of each top block, in order; those that only place `shown` pictures are left out. */
export function blocksOf(source: string, shown: ReadonlySet<string> = new Set()): string[] {
  const lines = source.split("\n"), ranges: Array<[number, number]> = [];
  let depth = 0;
  const tokens = markdown.parse(source, {});
  for (const [index, token] of tokens.entries()) {
    if (depth === 0 && token.map && token.nesting >= 0 && !(token.type === "paragraph_open" && onlyPictures(tokens[index + 1], shown))) ranges.push(token.map);
    depth += token.nesting;
  }
  return ranges.map(([from, to]) => lines.slice(from, to).join("\n"));
}

const openable = (href: string): boolean => /^(https?:|mailto:)/i.test(href);

/** Where the page has a right half with a preview, an address of this machine is shown there. Elsewhere it is a link like any other. */
export const OpenLocal = createContext<((address: { port: number; path: string }) => void) | null>(null);

/** Words that open a file on the right: seen for what they are before the pointer is on them. The mark is not read out, nor copied. */
export function FileButton({ onClick, className = "", children }: { onClick: () => void; className?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`inline max-w-full select-text rounded-sm text-left underline underline-offset-4 ${className}`}>
      <FileText size={16} aria-hidden="true" className="mr-1 inline select-none align-[-1px]" />{children}
    </button>
  );
}

/** Where the page opens addresses in the person's browser some other way than asking for it itself. */
export const OpenOutside = createContext<((url: string) => void) | null>(null);

export function Link({ href, children }: { href: string; children: ReactNode }) {
  const [shut, setShut] = useState(false);
  const here = useContext(OpenLocal), address = here && localAddress(href), openFile = useContext(OpenFile), changed = useContext(Changed), outside = useContext(OpenOutside);
  const linked = useContext(OpenLinked), full = href.startsWith("/"), need = linked?.need;
  useEffect(() => { if (full) need?.(); }, [full, need]);
  if (!openable(href)) {
    const open = full ? linked?.open : linked?.openChanged ?? openFile;
    const path = full ? fromRoot(href, linked?.root ?? null) : linkedFile(href, changed);
    return open && path ? <FileButton onClick={() => open(path)}>{children}</FileButton> : <span>{children}</span>;
  }
  const open = () => address ? here!(address) : outside ? outside(href) : void ask("external.open", { url: href }).then(reply => setShut(!reply.ok));
  return <>
    <a href={href} className="underline underline-offset-4" onClick={event => { event.preventDefault(); open(); }}>{children}</a>
    {shut && <span role="alert" className="text-label text-destructive">（打不开：只打开 https 链接）</span>}
  </>;
}

/** Words in backticks. Those that name a file changed here open it, where there is somewhere to open it. */
function Code({ words }: { words: string }) {
  const openFile = useContext(OpenFile), changed = useContext(Changed), path = openFile && namedFile(words, changed);
  const code = <code className={codeClass}>{words}</code>;
  return path ? <FileButton onClick={() => openFile(path)}>{code}</FileButton> : code;
}
const codeClass = "rounded-sm bg-selected px-[5px] py-px font-mono text-label";

// Question fields only format code spans. Options can sit inside buttons, so code here cannot open files.
const codeSpans = new MarkdownIt("zero").enable("backticks");
const slashesBeforeBacktick = /\\+(?=`)/y;
codeSpans.inline.ruler.before("backticks", "escape_backtick", (state, silent) => {
  if (state.src[state.pos] !== "\\") return false;
  slashesBeforeBacktick.lastIndex = state.pos;
  const slashes = slashesBeforeBacktick.exec(state.src)?.[0].length;
  if (!slashes) return false;
  const escaped = slashes % 2 === 1;
  if (!silent) state.pending += "\\".repeat(Math.floor(slashes / 2)) + (escaped ? "`" : "");
  state.pos += slashes + Number(escaped);
  return true;
});
const codeTokens = (source: string) => codeSpans.parseInline(source, {})[0]?.children ?? [];

export function InlineCode({ source }: { source: string }) {
  return <>{codeTokens(source).map((token, index) => token.type === "code_inline"
    ? <code key={index} className={codeClass}>{token.content}</code> : token.content)}</>;
}

export const plainCodeText = (source: string): string => codeTokens(source).map(token => token.content).join("");

function CodeBlock({ code, language }: { code: string; language: string }) {
  const [copied, copy] = useCopied();
  return (
    <figure className="group/code overflow-hidden rounded-lg border border-border bg-field">
      <figcaption className="flex h-8 items-center gap-2 border-b border-border px-3 text-caption text-muted-foreground">
        <span className="min-w-0 flex-1 truncate font-mono">{language}</span>
        <button type="button" onClick={() => copy(null, code)} className="flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-text-secondary hover:bg-selected hover:text-foreground">
          <CopiedIcon done={copied} size={16} />{copied === null ? "复制" : copied ? "已复制" : "没复制成"}
        </button>
      </figcaption>
      <pre className="max-h-[420px] select-text overflow-auto px-3 py-2.5 font-mono text-caption leading-6" tabIndex={0}><code>{code}</code></pre>
    </figure>
  );
}

/** What is too wide is dragged sideways, by a bar that is there all the time: the one of the system hides until it is used, and nobody would know there is more. */
const dragged = "overflow-x-auto [&::-webkit-scrollbar]:h-2.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:border-2 [&::-webkit-scrollbar-thumb]:border-solid [&::-webkit-scrollbar-thumb]:border-transparent [&::-webkit-scrollbar-thumb]:bg-figure-rest [&::-webkit-scrollbar-thumb]:bg-clip-content";

const blockClass: Record<string, string> = {
  p: "", h1: "text-body font-semibold", h2: "text-body font-semibold", h3: "font-semibold", h4: "font-semibold", h5: "font-semibold", h6: "font-semibold",
  ul: "flex list-disc flex-col gap-1 pl-5", ol: "flex list-decimal flex-col gap-1 pl-5", li: "pl-0.5 marker:text-muted-foreground [&>ul]:mt-1 [&>ol]:mt-1",
  blockquote: "border-l-2 border-line-strong pl-3 text-text-secondary",
  table: "w-full text-label", thead: "bg-field", th: "border-b border-border px-3 py-1.5 text-left font-semibold", td: "border-b border-border px-3 py-1.5 align-top",
};

/** About how wide words stand on one line, in the size of the letters around them. */
const wide = (words: string): number => [...words].reduce((sum, letter) => sum + (letter < "\u0250" ? .6 : 1), 0);
/**
 * How the words of a cell may break, by how many they are. A few, a number, and one name stand on one line: the column is then as wide as they
 * are. More go on below, eight characters to a line at the least; a word is cut in two only where it is long, as a path is.
 */
function cellClass(cell: Token | undefined): string {
  const words = (cell?.children ?? []).map(child => child.content).join("");
  const longest = Math.max(...words.split(/[^\u0021-\u024f]+/).map(wide));
  if (wide(words) <= Math.max(8, Math.min(12, longest))) return "whitespace-nowrap";
  return longest > 12 ? "min-w-[calc(12em+1.5rem)]" : "min-w-[calc(8em+1.5rem)] [overflow-wrap:break-word]";
}

/** Where a picture can be shown in its place, the page says how; elsewhere only its name is written. */
export const PlaceImage = createContext<((src: string, alt: string) => ReactNode) | null>(null);
function Image({ src, alt }: { src: string; alt: string }) {
  const place = useContext(PlaceImage);
  if (place) return place(src, alt);
  // The picture itself is shown under the message, from what the service kept; here is where it was named.
  return <span className="text-text-secondary">图：{alt || "图片"}</span>;
}

/** The inline tokens of one line of text. */
function inline(tokens: Token[]): ReactNode[] {
  const stack: Array<{ tag: string; href: string; link: boolean; children: ReactNode[] }> = [{ tag: "", href: "", link: false, children: [] }];
  const put = (node: ReactNode) => stack.at(-1)!.children.push(node);
  tokens.forEach((token, index) => {
    if (token.nesting === 1) stack.push({ tag: token.tag, href: String(token.attrGet("href") ?? ""), link: token.type === "link_open", children: [] });
    else if (token.nesting === -1) {
      const made = stack.pop();
      if (made) put(made.tag === "a" ? <Link key={index} href={made.href}>{made.children}</Link> : createElement(made.tag, { key: index }, ...made.children));
    } else if (token.type === "code_inline") put(stack.some(open => open.link) ? <code key={index} className={codeClass}>{token.content}</code> : <Code key={index} words={token.content} />);
    else if (token.type === "softbreak" || token.type === "hardbreak") put(<br key={index} />);
    else if (token.type === "image") put(<Image key={index} src={String(token.attrGet("src") ?? "")} alt={token.content} />);
    else put(token.content);
  });
  return stack[0]!.children;
}

/** The elements of one block's tokens. */
function elements(tokens: Token[]): ReactNode[] {
  const stack: Array<{ tag: string; hidden: boolean; start?: number; cell?: string; children: ReactNode[] }> = [{ tag: "", hidden: false, children: [] }];
  const put = (node: ReactNode) => stack.at(-1)!.children.push(node);
  tokens.forEach((token, index) => {
    if (token.nesting === 1) stack.push({ tag: token.tag, hidden: token.hidden, ...token.attrGet("start") ? { start: Number(token.attrGet("start")) } : {}, ...token.tag === "th" || token.tag === "td" ? { cell: cellClass(tokens[index + 1]) } : {}, children: [] });
    else if (token.nesting === -1) {
      const made = stack.pop();
      if (!made) return;
      if (made.hidden) { made.children.forEach(put); return; }
      const element = createElement(made.tag, { key: index, className: made.cell ? `${blockClass[made.tag]} ${made.cell}` : blockClass[made.tag] || undefined, start: made.start }, ...made.children);
      put(made.tag === "table" ? <div key={index} className={`rounded-lg border border-border ${dragged}`} tabIndex={0}>{element}</div> : element);
    } else if (token.type === "inline") put(<span key={index}>{inline(token.children ?? [])}</span>);
    else if (token.type === "fence" || token.type === "code_block") put(<CodeBlock key={index} code={token.content.replace(/\n$/, "")} language={token.info.trim().split(/\s+/)[0] ?? ""} />);
    else if (token.type === "hr") put(<hr key={index} className="border-t border-border" />);
    else put(token.content);
  });
  return stack[0]!.children;
}

const Block = memo(function Block({ source, streaming }: { source: string; streaming: boolean }) {
  return <>{elements(markdown.parse(source, { streaming }))}</>;
});

export const Markdown = memo(function Markdown({ source, pictures, streaming = false }: { source: string; /** Names of the pictures shown with this message. */ pictures?: ReadonlySet<string>; streaming?: boolean }) {
  const blocks = blocksOf(source, pictures), last = blocks.at(-1);
  const writing = streaming && last !== undefined && source.trimEnd().endsWith(last.trimEnd());
  return (
    <div className="flex min-w-0 select-text flex-col gap-3 [overflow-wrap:anywhere]">
      {blocks.map((block, index) => <Block key={index} source={block} streaming={writing && index === blocks.length - 1} />)}
    </div>
  );
});
