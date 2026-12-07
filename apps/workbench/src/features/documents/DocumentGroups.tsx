import { useMemo } from "react";
import type { LeaderWorkDocument } from "@evoloop/contracts/work-index";
import { Button, ErrorState, LoadingState, StatusTag } from "@evoloop/ui";
import { api, errorText } from "../../shared/api";
import { actorText } from "../../shared/actorPresentation";
import { fixedContent, useProjectQuery } from "../../shared/query";
import { href } from "../../shared/routes";
import { splitMarkdown } from "../../shared/ui/markdownContent";
import { readDocumentGroups, usageLabel } from "./documentGroupModel";
import { lifecycleLabel, lifecycleTone, taskStateLabel } from "./documentPresentation";
import { useOriginal } from "./useOriginal";

function opening(body: string, format: "html" | "markdown") {
  const template = document.createElement("template");
  template.innerHTML = format === "html" ? body : splitMarkdown(body).filter(part => part.kind === "html").map(part => part.value).join(" ");
  template.content.querySelectorAll("script, style, title, head, h1, h2, h3, h4, h5, h6").forEach(node => node.remove());
  const blocks = [...template.content.querySelectorAll("p,li")].filter(node => !node.querySelector("p,li"));
  const text = (blocks.length ? blocks.map(node => node.textContent).join(" ") : template.content.textContent ?? "").replace(/\s+/g, " ").trim();
  const sentences = new Intl.Segmenter("zh-CN", { granularity: "sentence" }).segment(text);
  return [...sentences].slice(0, 2).map(item => item.segment).join("").trim();
}

function DailyCard({ projectId, label, doc }: { projectId: string; label: string; doc: LeaderWorkDocument }) {
  const revision = useProjectQuery(projectId, [fixedContent, doc.documentId, doc.currentRevisionId, "revision"], async () => {
    const value = await api().documentRevision(projectId, doc.documentId, doc.currentRevisionId);
    if (value.projectId !== projectId || value.documentId !== doc.documentId || value.id !== doc.currentRevisionId)
      throw new Error("文档响应与所选修订不符");
    return value;
  });
  const rev = revision.data;
  const original = useOriginal(projectId, doc.documentId, doc.currentRevisionId, !!rev && rev.body === null);
  const body = rev?.body ?? (original.data?.status === "available" ? original.data.body : null);
  const summary = useMemo(() => body && rev ? opening(body, rev.format) : null, [body, rev]);
  const timeZone = rev?.organizationReview?.timeZone;
  const day = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone });
  const stamp = new Date(doc.dates.currentRevisionAt);
  const fresh = day.format(stamp) === day.format(new Date());
  return <article className="min-w-0 rounded-lg border border-border bg-raised p-4">
    <h3 className="text-heading font-semibold">{label}</h3>
    <p className="mt-1 text-caption text-muted-foreground">{fresh ? "" : "今天还没有新的一版，最新是"}
      <time dateTime={doc.dates.currentRevisionAt}>{stamp.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone })}</time></p>
    <p className="mt-3 text-small text-text-secondary [overflow-wrap:anywhere]">{summary ||
      (revision.isFetching || original.isFetching ? "正在读取正文…" : "暂时读不到正文摘要")}</p>
    <a href={href(projectId, "document", doc.documentId, doc.currentRevisionId)} aria-label={`读全文 · ${label}`}
      className="mt-3 inline-block text-label font-medium text-primary hover:underline">读全文 →</a>
  </article>;
}

function DocumentRow({ projectId, doc, label, revision }: { projectId: string; doc: LeaderWorkDocument; label: string; revision?: string | null }) {
  return <li className="flex items-baseline gap-3 border-t border-border px-3 py-2.5 text-small">
    <div className="min-w-0 flex-1">
      <a className="text-primary hover:underline [overflow-wrap:anywhere]" href={href(projectId, "document", doc.documentId, revision ?? undefined)}>{doc.title}</a>
      <span className="ml-2 text-caption text-muted-foreground">{label}</span>
    </div>
    <StatusTag tone={lifecycleTone[doc.status]} label={lifecycleLabel[doc.status]} />
  </li>;
}

export function DocumentGroups({ projectId }: { projectId: string }) {
  const read = useProjectQuery(projectId, ["documents", "by-task"], signal =>
    readDocumentGroups(cursor => api().leaderWork(projectId, "documents", cursor, false, signal)));
  if (read.error) return <ErrorState title="文档目录没有读全" happened={errorText(read.error)} next="重新读取后可以查看文档归属。"
    action={<Button onClick={() => void read.refetch()}>重试</Button>} />;
  if (!read.data) return <LoadingState label="正在读取文档目录" lines={5} />;
  const { daily, stages, unassigned } = read.data;
  return <div className="flex flex-col gap-6">
    <section aria-label="每天读的"><h2 className="mb-2 text-heading font-semibold">每天读的</h2>
      <div className="grid gap-3 md:grid-cols-2">{daily.map(({ label, doc }) => doc
        ? <DailyCard key={label} projectId={projectId} label={label} doc={doc} />
        : <p key={label} className="rounded-lg border border-border p-4 text-small">{label} · 还没有这一份文档</p>)}</div></section>
    <section aria-label="按任务看"><h2 className="mb-2 text-heading font-semibold">按任务看</h2>
      {!stages.length && <p className="text-small text-muted-foreground">还没有与任务关联的文档。</p>}
      {stages.map(stage => <div key={stage.id} className="mb-4">
        <h3 className="mb-1.5 text-label font-medium text-text-secondary">{stage.title}</h3>
        <div className="divide-y divide-border rounded-lg border border-border">{stage.tasks.map(({ task, entries }) =>
          <details key={task.taskId} className="px-3 py-2.5">
            <summary className="cursor-pointer text-small font-medium [overflow-wrap:anywhere]">{task.title}
              <span className="ml-2 inline-block text-caption font-normal text-muted-foreground">{taskStateLabel[task.state]} · {entries.length} 份文档</span></summary>
            <ul className="mt-2">{entries.map(entry => <DocumentRow key={entry.doc.documentId} projectId={projectId} doc={entry.doc}
              label={usageLabel(entry)} revision={entry.ref.reportRevisionId} />)}</ul>
          </details>)}</div></div>)}</section>
    <section aria-label="不属于任何任务的"><h2 className="mb-2 text-heading font-semibold">不属于任何任务的</h2>
      {unassigned.length ? <ul>{unassigned.map(doc => <DocumentRow key={doc.documentId} projectId={projectId} doc={doc} label={`作者 · ${actorText(doc.author)}`} />)}</ul>
        : <p className="text-small text-muted-foreground">其余文档都有对应任务。</p>}</section>
  </div>;
}
