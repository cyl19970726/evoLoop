import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { taskVisualPrototype, taskVisualSide, type DocumentRevision, type TaskDetail } from "@evoloop/contracts";
import { api } from "../../shared/api";
import { fixedContent, queryKeys } from "../../shared/query";
import { staticHtml } from "../../shared/ui/OriginalDocumentReader";
import { imagePreview } from "../../shared/ui/imagePreview";
import { href } from "../../shared/ui/shared";
import { useOriginal } from "../documents";
import type { DocumentRead } from "./taskDocuments";

function Figures({ projectId, revision }: { projectId: string; revision: DocumentRevision }) {
  const read = useOriginal(projectId, revision.documentId, revision.id);
  const original = read.data?.status === "available" ? read.data : null;
  const prototype = useMemo(() => original && taskVisualPrototype(revision) ? staticHtml(original) : null, [original, revision]);
  const link = href(projectId, "document", revision.documentId, revision.id);
  if (!original) return <p>{read.isPending ? "正在读取附图…" : "附图原件暂不可读"}</p>;
  return <>{original.assets.filter(asset => asset.mediaType.startsWith("image/")).map(asset => {
    const meta = revision.assetsManifest.find(item => item.path === asset.path);
    const side = meta && taskVisualSide(meta);
    const label = side === "current" ? "当前截图" : side === "target" ? "目标图" : "附图（用途未标明）";
    const preview = imagePreview(asset.mediaType, asset.base64);
    return <figure key={asset.path} className="min-w-0 space-y-1">
      <figcaption><a className="text-primary hover:underline" href={link}>{label}</a></figcaption>
      {preview ? <img alt={label} className="max-h-28 max-w-full sm:max-h-44 rounded-sm object-contain object-left" src={`data:${preview.mediaType};base64,${asset.base64}`} />
        : <span>图片暂无法预览</span>}
    </figure>;
  })}{prototype && <figure className="min-w-0 space-y-1">
    <figcaption><a className="text-primary hover:underline" href={link}>目标原型</a></figcaption>
    <iframe title="目标原型" sandbox="" referrerPolicy="no-referrer" srcDoc={prototype.html} className="h-28 w-full sm:h-44 rounded-sm border border-border" />
  </figure>}</>;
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
  return <div className="grid min-w-0 grid-cols-2 gap-2 text-label [&>:only-child]:col-span-full" data-task-visuals="">
    {visuals.map(rev => <Figures key={rev.id} projectId={projectId} revision={rev} />)}
    {failed ? <p>部分关联材料暂不可读</p> : pending ? <p>正在核对关联材料…</p> : !visuals.length && <p>这项任务没有附图</p>}
  </div>;
}
