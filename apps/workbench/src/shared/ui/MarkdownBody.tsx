// Task, document, knowledge and message bodies share one non-executing Markdown view (architecture.md 过程文档表格与
// 完整阅读): markdown-it with raw HTML and images off and links checked against an allow-list (markdownContent.ts);
// Mermaid is drawn by the library in strict mode and shown as a static SVG inside a sandboxed iframe with its own CSP.
// Type and spacing come from readingProse, on design tokens only.
import { lazy, Suspense, useEffect, useMemo, useState, type MouseEvent } from "react";
import { cn } from "@evoloop/ui";
import { useRefAnswers } from "../refLinks";
import { markdownRefKeys, maxDiagramLength, splitMarkdown } from "./markdownContent";
import { onCodeClick } from "./codeBlock";
import { documentKey, documentLink, useReader } from "./readerContext";
import { bandTables, readingBase, readingProse } from "./readingProse";

// A ```html block in a reply (对话与确认, ChatDone): loaded only where a reply has one.
const HtmlPage = lazy(() => import("./HtmlPage").then(module => ({ default: module.HtmlPage })));

function Diagram({ source, id }: { source: string; id: string }) {
  const [rendered, setRendered] = useState<{ html: string; height: number } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setRendered(null); setError(false);
    void import("mermaid").then(async ({ default: mermaid }) => {
      mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral", maxTextSize: maxDiagramLength,
        flowchart: { htmlLabels: false } });
      const result = await mermaid.render(`evoloop-${id.replace(/[^a-z0-9]/gi, "")}`, source);
      if (!active) return;
      const document = new DOMParser().parseFromString(result.svg, "image/svg+xml");
      const svg = document.documentElement;
      const viewBox = svg.getAttribute("viewBox")?.split(/\s+/).map(Number) ?? [];
      const intrinsicWidth = viewBox.length === 4 && Number.isFinite(viewBox[2]) && viewBox[2]! > 0 ? viewBox[2]! : null;
      const intrinsicHeight = viewBox.length === 4 && Number.isFinite(viewBox[3]) && viewBox[3]! > 0 ? viewBox[3]! : null;
      const width = intrinsicWidth === null ? 640 : Math.min(20000, Math.max(240, intrinsicWidth));
      // The SVG is drawn at `width`, which can enlarge narrow diagrams. Size the
      // frame to that rendered height so its final arrow and node remain on page.
      const height = intrinsicWidth !== null && intrinsicHeight !== null
        ? Math.ceil(intrinsicHeight * width / intrinsicWidth + 32) : 420;
      const csp = "default-src 'none'; script-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'";
      setRendered({ html: `<!doctype html><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><style>body{margin:0;padding:12px;overflow:auto}svg{width:${width}px!important;height:auto;max-width:none!important}</style>${result.svg}`, height });
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [source, id]);
  return <div className="markdown-diagram my-4 max-w-full overflow-hidden rounded-lg border border-border" role="group" aria-label="静态流程图，可横向滚动">
    {rendered ? <iframe title="静态 Mermaid 图" sandbox="" referrerPolicy="no-referrer" srcDoc={rendered.html} className="block w-full border-0" style={{ height: rendered.height }} />
      : <p role="status" className="!my-0 px-3 py-2 text-small text-text-secondary">{error ? "图表无法安全渲染，请阅读下方原文。" : "正在渲染图表…"}</p>}
    <details className="border-t border-border px-3 py-2 text-small">
      <summary className="w-fit cursor-pointer text-primary hover:underline">查看图表原文</summary>
      <pre className="whitespace-pre-wrap">{source}</pre>
    </details>
  </div>;
}

/**
 * One Markdown text. `className` adjusts the type for the place it is read in (a smaller size in a side list); the
 * `markdown-body` class stays as the hook the document outline and tests find headings by. The page keeps its only
 * h1: the text's headings start at `topHeading` (2 right under the page title, one more under each section heading).
 */
export function MarkdownBody({ source, identity, omitLeadingTitle, projectId, className, topHeading = 2, linkify = false, refLinks = false, readableIds = false, formatText, htmlPages = false, tables = "grid" }: {
  source: string; identity: string; omitLeadingTitle?: string; projectId?: string; className?: string; topHeading?: 2 | 3 | 4 | 5;
  /** Chat text: a complete http(s) address becomes a link. Documents keep their written links only. */
  linkify?: boolean;
  /** 正文里的编号成链接 (Task a910ee96): ids, `#12` and `PR #12` that name one object of this project become links to it. */
  refLinks?: boolean;
  /** Task summaries display the resolved name while retaining the original link. */
  readableIds?: boolean;
  formatText?: (text: string) => string;
  /** An agent's reply: a ```html block is shown as a sandboxed page with 预览 / 源码, and a link to a file as a small card. */
  htmlPages?: boolean;
  /** "band" on the agent page (its replies and the reading column), as the chat drawings draw a table; "grid" elsewhere. */
  tables?: "grid" | "band";
}) {
  const keys = useMemo(() => refLinks ? markdownRefKeys(source, projectId) : [], [refLinks, source, projectId]);
  const refs = useRefAnswers(projectId, keys, refLinks);
  const answered = keys.map(key => refs(key) ? key : "").join("|");
  const parts = useMemo(() => splitMarkdown(source, { omitLeadingTitle, projectId, topHeading, linkify, readableIds, ...(formatText && { formatText }), ...(htmlPages && { htmlPages }), ...(refLinks && answered.replaceAll("|", "") ? { refs } : {}) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `refs` reads the store; `answered` says when its answers changed
    [source, omitLeadingTitle, projectId, topHeading, linkify, refLinks, readableIds, answered, formatText, htmlPages]);
  // Beside a conversation with a reading column, a link to a document of this project opens it there (a modified click still follows the link).
  const reader = useReader();
  const click = (event: MouseEvent<HTMLDivElement>) => {
    onCodeClick(event);
    if (!reader || !projectId || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
    const link = documentLink(anchor?.getAttribute("href"), projectId);
    if (!anchor || !link) return;
    event.preventDefault();
    reader.open({ kind: "document", key: documentKey(link.documentId, link.revisionId), title: anchor.textContent?.trim() || "文档", ...link });
  };
  return <div onClick={click} className={cn("markdown-body min-w-0 [overflow-wrap:anywhere] [&>:first-child>:first-child]:mt-0", tables === "band" ? cn(readingBase, bandTables) : readingProse, className)}>
    {parts.map((part, index) => part.kind === "diagram"
      ? <Diagram key={`${identity}:${index}`} source={part.value} id={`${identity}-${index}`} />
      : part.kind === "page"
      ? <Suspense key={`${identity}:${index}`} fallback={<p role="status" className="!my-2 text-small text-text-secondary">正在打开网页预览…</p>}><HtmlPage source={part.value} /></Suspense>
      : <div key={`${identity}:${index}`} dangerouslySetInnerHTML={{ __html: part.value }} />)}
  </div>;
}
