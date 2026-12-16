/** The document tab of the reading column, loaded on first use: it carries the document page's HTML reader. */
import { useEffect, useRef, useState } from "react";
import { FileText, ListTree } from "lucide-react";
import { Button, cn } from "@evoloop/ui";
import type { DocumentDetail, DocumentRevision } from "@evoloop/contracts";
import { api } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { ShortTime } from "../../shared/ui/ShortTime";
import type { ReaderItem } from "../../shared/ui/readerContext";
import { HtmlReport, useOriginal, usePreparedHtml } from "../documents";
import { SubHead, readingWidth } from "./readerParts";

/** A document of the instance: its current (or the linked) version, drawn like the document page, with an outline of its headings. */
export function DocumentTab({ projectId, item, wide }: { projectId: string; item: Extract<ReaderItem, { kind: "document" }>; wide: boolean }) {
  const detail = useProjectQuery<DocumentDetail>(projectId, ["documents", item.documentId, "detail"], () => api().document(projectId, item.documentId), { enabled: !item.revisionId });
  const pinned = useProjectQuery<DocumentRevision>(projectId, ["documents", item.documentId, "revision", item.revisionId ?? ""],
    () => api().documentRevision(projectId, item.documentId, item.revisionId!), { enabled: !!item.revisionId });
  const revision = item.revisionId ? pinned.data : detail.data?.current;
  const title = detail.data?.document.title ?? item.title;
  const html = revision?.format === "html";
  const original = useOriginal(projectId, item.documentId, revision?.id ?? "", !!revision && (html || revision.body === null));
  const available = original.data?.status === "available" ? original.data : null;
  const report = usePreparedHtml(html ? available : null, true);
  const source = revision && !html ? revision.body ?? available?.body ?? null : null;
  const failed = item.revisionId ? pinned.isError : detail.isError;
  const scroller = useRef<HTMLDivElement | null>(null);
  const [outline, setOutline] = useState<Array<{ id: number; text: string; level: number }>>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  useEffect(() => {
    const node = scroller.current;
    if (!node || !source) { setOutline([]); return; }
    const frame = window.requestAnimationFrame(() => setOutline([...node.querySelectorAll<HTMLElement>(".markdown-body [data-source-level]")]
      .filter(heading => Number(heading.dataset.sourceLevel) <= 3).map((heading, id) => ({ id, text: heading.textContent ?? "", level: Number(heading.dataset.sourceLevel) }))));
    return () => window.cancelAnimationFrame(frame);
  }, [source]);
  const jump = (id: number) => {
    const heading = scroller.current?.querySelectorAll<HTMLElement>(".markdown-body [data-source-level]")[id];
    heading?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setOutlineOpen(false);
  };
  return <>
    <SubHead>
      <FileText size={14} aria-hidden="true" className="text-primary" />
      <span className="font-medium text-foreground">实例里的文档</span>
      {revision && <span className="min-w-0 truncate" data-reader-doc-meta="">{revision.author} 写于 <ShortTime at={revision.createdAt} />{revision.revisionNumber ? ` · 第 ${revision.revisionNumber} 版` : ""}</span>}
      {outline.length > 1 && <Button variant="ghost" size="compact" className="ml-auto" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(value => !value)} data-reader-outline=""><ListTree aria-hidden="true" />目录</Button>}
    </SubHead>
    {outlineOpen && <nav aria-label="目录" className="absolute right-4 top-24 z-20 max-h-[60%] w-64 overflow-y-auto rounded-lg border border-border bg-raised p-1.5 shadow-(--shadow-popover) animate-in fade-in-0 zoom-in-95 duration-(--duration-fast)">
      {outline.map(entry => <Button key={entry.id} variant="row" className={cn("px-2 py-1.5 text-small", entry.level === 3 && "pl-5")} onClick={() => jump(entry.id)}>{entry.text}</Button>)}
    </nav>}
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-8 py-6" data-reader-scroll="">
      <article className={readingWidth(wide)} data-reader-document={item.documentId}>
        <h2 className="mb-3 text-title font-semibold leading-(--leading-tight)">{title}</h2>
        {failed ? <p className="text-small text-destructive">这份文档没有读回来。<a className="text-primary hover:underline" href={`/p/${encodeURIComponent(projectId)}/documents/${item.documentId}`}>在文档页打开</a></p>
          : html ? <HtmlReport query={original} prepared={report} />
            : source !== null ? <MarkdownBody tables="band" source={source} identity={`reader-${item.key}`} projectId={projectId} topHeading={3} omitLeadingTitle={title} linkify refLinks />
              : <div className="flex flex-col gap-2.5" aria-label="正在读取文档" role="status">{[92, 78, 85, 60].map(width => <span key={width} className="h-3.5 animate-pulse rounded-sm bg-field motion-reduce:animate-none" style={{ width: `${width}%` }} />)}</div>}
      </article>
    </div>
  </>;
}
