// A document a reply links to, as a card under the reply (ChatReader, ReaderStates 6): its title, 实例里的文档 · 第 N 版, and 在旁边打开 ›, or
// ✓ 在右边开着 while it is the tab on show. Only where the page has a reading column; elsewhere the link in the text is the way in.
import { useMemo } from "react";
import { Check, ChevronRight, FileText } from "lucide-react";
import { Button, cn } from "@evoloop/ui";
import type { DocumentDetail } from "@evoloop/contracts";
import { api } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { useReader, type ReaderItem } from "../../shared/ui/readerContext";
import { replyArtifacts } from "./readerModel";

export function ReplyGiven({ body, projectId }: { body: string; projectId: string }) {
  const reader = useReader();
  const documents = useMemo(() => reader ? replyArtifacts(body, projectId).filter(item => item.kind === "document") : [], [reader, body, projectId]);
  if (!reader || documents.length === 0) return null;
  return <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0" data-reply-given="">
    {documents.map(item => <li key={item.key}><DocumentCard item={item as Extract<ReaderItem, { kind: "document" }>} projectId={projectId} /></li>)}
  </ul>;
}

function DocumentCard({ item, projectId }: { item: Extract<ReaderItem, { kind: "document" }>; projectId: string }) {
  const reader = useReader()!;
  const detail = useProjectQuery<DocumentDetail>(projectId, ["documents", item.documentId, "detail"], () => api().document(projectId, item.documentId));
  const title = detail.data?.document.title ?? item.title;
  const pinned = item.revisionId && detail.data ? detail.data.current.id === item.revisionId ? detail.data.current : detail.data.adopted?.id === item.revisionId ? detail.data.adopted : null : null;
  const number = (pinned ?? (item.revisionId ? null : detail.data?.current))?.revisionNumber;
  const showing = reader.showing(item.key);
  return <Button variant="row" onClick={() => reader.open({ ...item, title })} aria-label={`${title}：${showing ? "在右边开着" : "在旁边打开"}`} data-given-card={item.documentId} data-showing={showing ? "" : undefined}
    className={cn("group/card flex items-center gap-3 rounded-lg border px-3.5 py-2.5 text-foreground transition-[border-color,background-color,box-shadow] duration-(--duration-fast)",
      showing ? "border-primary bg-accent/40 shadow-[inset_0_0_0_1px_var(--primary)]" : "border-border bg-raised hover:border-line-strong hover:bg-selected")}>
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary"><FileText size={16} aria-hidden="true" /></span>
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-small font-semibold">{title}</span>
      <span className="truncate text-caption text-text-secondary">实例里的文档{number ? ` · 第 ${number} 版` : ""}</span>
    </span>
    {showing ? <span className="flex shrink-0 items-center gap-1 text-label text-done"><Check size={14} aria-hidden="true" />在右边开着</span>
      : <span className="flex shrink-0 items-center gap-0.5 text-label text-primary">在旁边打开<ChevronRight size={14} aria-hidden="true" className="transition-transform duration-(--duration-fast) group-hover/card:translate-x-0.5" /></span>}
  </Button>;
}
