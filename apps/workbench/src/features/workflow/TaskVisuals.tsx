import { useQueries } from "@tanstack/react-query";
import { taskVisualPrototype, taskVisualSide, type DocumentRevision, type TaskDetail } from "@evoloop/contracts";
import { api } from "../../shared/api";
import { fixedContent, queryKeys } from "../../shared/query";
import { imagePreview } from "../../shared/ui/imagePreview";
import { date, href } from "../../shared/ui/shared";
import { pageSection, pageSubheading } from "../../shared/ui/pageBlocks";
import { cn } from "@evoloop/ui";
import { useOriginal, usePreparedHtml } from "../documents";
import type { DocumentRead } from "./taskDocuments";

// The cards of 现在和目标 (the canvas drawing of 任务): each picture 220px high on its own card, the current one framed in the page's line and the target
// one in the accent, with one line under it saying which it is and where it comes from. The card opens the document the picture is fixed in.
const sideOrder = { current: 0, target: 1, other: 2 } as const;
const sideWord = { current: "现在", target: "目标", other: "附图" } as const;
const card = "flex min-w-0 flex-1 basis-75 flex-col gap-2 rounded-md text-foreground no-underline outline-none focus-visible:shadow-[var(--focus-ring)] [&:hover_[data-visual-frame]]:border-line-strong";
const frame = (side: keyof typeof sideOrder) => cn("flex h-55 min-w-0 items-center justify-center overflow-hidden rounded-md border p-1.5 text-label",
  side === "target" ? "border-primary/50 bg-primary/10 text-primary" : "border-border bg-background text-muted-foreground");

function fileName(path: string) {
  return path.split("/").at(-1)?.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim() || path;
}

function Figures({ projectId, revision }: { projectId: string; revision: DocumentRevision }) {
  const read = useOriginal(projectId, revision.documentId, revision.id);
  const original = read.data?.status === "available" ? read.data : null;
  const prototype = usePreparedHtml(taskVisualPrototype(revision) ? original : null);
  const link = href(projectId, "document", revision.documentId, revision.id);
  if (!original) return <p className="m-0 text-label text-muted-foreground">{read.isPending ? "正在读取附图…" : "附图原件暂不可读"}</p>;
  const images = original.assets.filter(asset => asset.mediaType.startsWith("image/")).map(asset => {
    const meta = revision.assetsManifest.find(item => item.path === asset.path);
    return { asset, side: (meta && taskVisualSide(meta)) ?? "other" as const };
  }).sort((a, b) => sideOrder[a.side] - sideOrder[b.side]);
  return <>{images.map(({ asset, side }) => {
    const label = side === "current" ? "当前截图" : side === "target" ? "目标图" : "附图（用途未标明）";
    const preview = imagePreview(asset.mediaType, asset.base64);
    return <a key={asset.path} href={link} className={card} data-visual-side={side} title="打开这张图所在的文档，看大图">
      <span data-visual-frame="" className={frame(side)}>
        {preview ? <img alt={label} className="max-h-full max-w-full rounded-sm object-contain" src={`data:${preview.mediaType};base64,${asset.base64}`} />
          : <span>{label}暂无法预览</span>}</span>
      <span className="text-label [overflow-wrap:anywhere]"><strong className="font-semibold">{sideWord[side]}</strong>{" "}
        <span className="text-text-secondary">{label} · {fileName(asset.path)} · {date(revision.createdAt)} 登记</span></span>
    </a>;
  })}{prototype && <a href={link} className={card} data-visual-side="prototype">
    <span data-visual-frame="" className={frame("target")}>
      {prototype.failed ? <span>原型暂无法预览</span> : <iframe title="目标原型" sandbox="" referrerPolicy="no-referrer" srcDoc={prototype.html} className="pointer-events-none size-full rounded-sm border-0 bg-background" />}</span>
    <span className="text-label"><strong className="font-semibold">目标</strong> <span className="text-text-secondary">目标原型 · {date(revision.createdAt)} 登记</span></span>
  </a>}</>;
}

/** Pinned material wins even after its document publishes a different version. */
export function TaskVisuals({ projectId, detail, reads }: { projectId: string; detail: TaskDetail; reads: Record<string, DocumentRead> }) {
  const pinned = new Map(detail.basis?.members.map(member => [member.documentId, member.revisionId]));
  pinned.set(detail.task.contentDocumentId, detail.task.contentRevisionId);
  for (const ref of detail.revision.visualEvidence?.documents ?? []) pinned.set(ref.documentId, ref.revisionId);
  const evidence = detail.revision.visualEvidence;
  const ids = evidence?.affectsInterface ? evidence.documents.map(ref => ref.documentId)
    : [...new Set([...pinned.keys(), ...detail.links.map(link => link.documentId)])];
  let pending = false, failed = false;
  const known: DocumentRevision[] = [];
  const missing: Array<{ documentId: string; revisionId: string }> = [];
  for (const id of ids) {
    const read = reads[id];
    const chosen = pinned.get(id);
    const record = read?.data;
    if (!record && !chosen) {
      if (read?.isPending) pending = true;
      else failed = true;
      continue;
    }
    const meta = chosen ? [record?.current, record?.adopted].find(rev => rev?.id === chosen) : record?.adopted ?? record?.current;
    if (meta) known.push(meta);
    else if (chosen) missing.push({ documentId: id, revisionId: chosen });
  }
  const fetched = useQueries({ queries: missing.map(({ documentId, revisionId }) => ({
    queryKey: queryKeys.project(projectId, fixedContent, documentId, revisionId, "revision"),
    queryFn: async () => {
      const value = await api().documentRevision(projectId, documentId, revisionId);
      if (value?.id !== revisionId || value.documentId !== documentId || value.projectId !== projectId) throw new Error("附图修订与任务不符");
      return value;
    }, staleTime: Infinity, retry: false,
  })) });
  for (const read of fetched) {
    if (read.data) known.push(read.data);
    if (read.isPending) pending = true;
    if (read.isError) failed = true;
  }
  const visuals = known.filter(rev => taskVisualPrototype(rev) || rev.assetsManifest?.some(a => a.mediaType.startsWith("image/")));
  const note = failed ? "部分关联材料暂不可读" : pending ? "正在核对关联材料…" : !visuals.length ? "这项任务没有附图" : null;
  return <section aria-labelledby="task-visuals-heading" className={pageSection}>
    <h2 id="task-visuals-heading" className={pageSubheading}>现在和目标</h2>
    <div className="flex min-w-0 flex-wrap gap-3" data-task-visuals="">
      {visuals.map(rev => <Figures key={rev.id} projectId={projectId} revision={rev} />)}
    </div>
    {note && <p className="m-0 text-label text-text-secondary" data-task-visuals-note="">{note}</p>}
  </section>;
}
