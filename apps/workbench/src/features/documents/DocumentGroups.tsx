// 文档 with no document open, as the canvas draws it (Documents.dc.html): the two documents read every day as cards beside a card for 今天's
// daily report; every other document under the Task that holds it, the Tasks under their milestones, one row each with its tag and what it holds,
// a row opening into the card of its documents (what it is, its title, the acceptance result, who wrote it and when); then the documents no
// Task holds. The reads and the grouping are documentGroupModel.ts; this file only draws them.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import type { ConsumerObservation, DocumentRevision } from "@evoloop/contracts";
import { taskVisualSide } from "@evoloop/contracts";
import type { LeaderWorkDocument, LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { ChevronRight } from "lucide-react";
import { Button, Chip, ErrorState, LoadingState, cardSurface, cn, toneColor } from "@evoloop/ui";
import { api, errorText } from "../../shared/api";
import { dutyName, plainNames } from "../../shared/actorNames";
import { appendLeaderWorkPage } from "../../shared/leaderWorkLoad";
import { currentPath, onNavigate, replaceQuietly } from "../../shared/navigation";
import { fixedContent, projectQueryOptions, useProjectQuery } from "../../shared/query";
import { href } from "../../shared/routes";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { splitMarkdown } from "../../shared/ui/markdownContent";
import { pageCount, pageHeading, pageLink, pageMuted, pagePanel, pageRow, pageSection } from "../../shared/ui/pageBlocks";
import { journeyMilestones, useStageProjection } from "../stages";
import {
  milestoneSections, readDocumentGroups, withCitedReports, sectionTone, shortTime, taskDocumentSummary, taskDocuments,
  type DocumentGroups as Groups, type Entry, type MilestoneSection, type TaskRow,
} from "./documentGroupModel";
import { revisionPublication } from "./documentPresentation";
import { documentListOrigin, taskLinkFrom } from "./taskLinks";
import { useOriginal } from "./useOriginal";

const tagSlot = "flex-[0_0_4rem]";
const resultTone = { used: "green", failed: "waiting", notUsed: "waiting" } as const;

/** Every Task with its stage and tag, closed ones included, as 目标与里程碑 reads them; a later page that fails keeps what was read. */
async function readWork(projectId: string, signal: AbortSignal) {
  const client = api();
  let page = await client.leaderWork(projectId, "tasks", undefined, true, signal) as LeaderWorkPage<LeaderWorkTask>;
  const seen = new Set<string>();
  for (let pages = 1; page.nextCursor && pages < 20 && !seen.has(page.nextCursor); pages++) {
    seen.add(page.nextCursor);
    try {
      const next = await client.leaderWork(projectId, "tasks", page.nextCursor, true, signal) as LeaderWorkPage<LeaderWorkTask>;
      page = appendLeaderWorkPage(page, next);
    } catch (cause) {
      if (signal.aborted) throw cause;
      break;
    }
  }
  return new Map(page.items.filter(item => item.kind === "task").map(item => [item.taskId, item]));
}

/** The three reads behind the page: the documents and whom they belong to, every Task, and the milestones. The header counts from the first. */
export function useDocumentOverview(projectId: string) {
  const groups = useProjectQuery(projectId, ["documents", "by-task"], signal =>
    readDocumentGroups(cursor => api().leaderWork(projectId, "documents", cursor, false, signal)));
  const work = useProjectQuery(projectId, ["documents", "work"], signal => readWork(projectId, signal));
  const projection = useStageProjection(projectId);
  return { groups, work, projection, reread: () => { void groups.refetch(); void work.refetch(); void projection.refetch(); } };
}
export type DocumentOverview = ReturnType<typeof useDocumentOverview>;

/** The opening of a revision: its first two sentences of running text. */
function opening(body: string, format: "html" | "markdown") {
  const template = document.createElement("template");
  template.innerHTML = format === "html" ? body : splitMarkdown(body).filter(part => part.kind === "html").map(part => part.value).join(" ");
  template.content.querySelectorAll("script, style, title, head, h1, h2, h3, h4, h5, h6").forEach(node => node.remove());
  const blocks = [...template.content.querySelectorAll("p,li")].filter(node => !node.querySelector("p,li"));
  const text = (blocks.length ? blocks.map(node => node.textContent).join(" ") : template.content.textContent ?? "").replace(/\s+/g, " ").trim();
  const sentences = new Intl.Segmenter("zh-CN", { granularity: "sentence" }).segment(text);
  return plainNames([...sentences].slice(0, 2).map(item => item.segment).join("").trim());
}

/** One fixed revision, read once and shared with the reading page (same key). */
const revisionRead = (projectId: string, documentId: string, revisionId: string) =>
  projectQueryOptions(projectId, [fixedContent, documentId, revisionId, "revision"], async (): Promise<DocumentRevision> => {
    const value = await api().documentRevision(projectId, documentId, revisionId);
    if (value.projectId !== projectId || value.documentId !== documentId || value.id !== revisionId) throw new Error("文档响应与所选修订不符");
    return value;
  });
const useRevision = (projectId: string, documentId: string, revisionId: string) => useQuery(revisionRead(projectId, documentId, revisionId));

function PublishedRevisionDate({ projectId, documentId, revisionId }: { projectId: string; documentId: string; revisionId: string }) {
  const revision = useRevision(projectId, documentId, revisionId);
  const createdAt = revision.data?.createdAt;
  return <span className="text-label text-text-secondary">{createdAt
    ? <>正式发布的是 <time dateTime={createdAt}>{shortTime(createdAt, Date.now())}</time> 的一版。</>
    : revision.isPending ? "正在读取已发布版本的日期…" : "暂时读不到已发布版本的日期。"}</span>;
}

function DailyCard({ projectId, doc }: { projectId: string; doc: LeaderWorkDocument }) {
  const revision = useRevision(projectId, doc.documentId, doc.currentRevisionId);
  const rev = revision.data;
  const original = useOriginal(projectId, doc.documentId, doc.currentRevisionId, !!rev && rev.body === null);
  const body = rev?.body ?? (original.data?.status === "available" ? original.data.body : null);
  const summary = useMemo(() => body && rev ? opening(body, rev.format) : null, [body, rev]);
  const stamp = new Date(doc.dates.currentRevisionAt);
  const fresh = stamp.toDateString() === new Date().toDateString();
  const day = `${String(stamp.getMonth() + 1).padStart(2, "0")}-${String(stamp.getDate()).padStart(2, "0")}`;
  const clock = `${String(stamp.getHours()).padStart(2, "0")}:${String(stamp.getMinutes()).padStart(2, "0")}`;
  const published = doc.adoptedRevisionId === doc.currentRevisionId;
  const olderPublished = published ? null : doc.adoptedRevisionId;
  const publication = published ? "这一版已发布" : olderPublished ? "这一版是草稿，还没发布" : "草稿，这份文档还没发布过";
  return <article data-daily-card={doc.title} aria-label={doc.title}
    className={cn(cardSurface, "relative flex min-w-0 flex-[1_1_18.75rem] flex-col gap-1.5 px-4.5 py-4 hover:border-line-strong")}>
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-body font-semibold">{doc.title}</span>
      <Chip tone={fresh ? "green" : "waiting"} data-daily-fresh={fresh ? "" : undefined}><time dateTime={doc.dates.currentRevisionAt}>{fresh ? `今天 ${clock} 的一版` : "今天还没有新的一版"}</time></Chip>
      <Chip tone={published ? "green" : "waiting"}>{publication}</Chip>
    </span>
    <span className="text-label text-text-secondary [overflow-wrap:anywhere]">
      {!fresh && <span>最新是 {day} {clock} 的一版。</span>}
      <span>{summary || (revision.isFetching || original.isFetching ? "正在读取这一版的开头…" : "暂时读不到这一版的开头。")}</span>
    </span>
    {olderPublished && <PublishedRevisionDate projectId={projectId} documentId={doc.documentId} revisionId={olderPublished} />}
    <span className="mt-auto flex flex-wrap gap-x-4 gap-y-1 text-label">
      <a className={cn(pageLink, "after:absolute after:inset-0")} href={href(projectId, "document", doc.documentId, doc.currentRevisionId)}>
        {published ? "读全文" : "读这一版草稿"}
      </a>
      {olderPublished && <a className={cn(pageLink, "relative")} href={href(projectId, "document", doc.documentId, olderPublished)}>读已发布的那一版</a>}
    </span>
  </article>;
}

function DailySection({ projectId, daily }: { projectId: string; daily: Groups["daily"] }) {
  return <section aria-labelledby="documents-daily" className={pageSection} data-documents-block="daily">
    <h2 id="documents-daily" className={pageHeading}>每天读的</h2>
    <div className="flex flex-wrap items-stretch gap-3">
      {daily.map(({ label, doc }) => doc ? <DailyCard key={label} projectId={projectId} doc={doc} />
        : <div key={label} className={cn(cardSurface, "flex min-w-0 flex-[1_1_18.75rem] flex-col gap-1.5 px-4.5 py-4")}>
          <span className="text-body font-semibold">{label}</span>
          <span className="text-label text-text-secondary">还没有这一份文档。</span>
        </div>)}
      <a href={href(projectId, "overview")} data-daily-card="today"
        className="group flex min-w-0 flex-[1_1_18.75rem] flex-col gap-1.5 rounded-lg border border-dashed border-line-strong bg-muted px-4.5 py-4 text-foreground outline-none hover:border-primary focus-visible:shadow-[var(--focus-ring)]">
        <span className="text-body font-semibold">今天的工作日报</span>
        <span className="text-label text-text-secondary">不是一份文档，是今天页本身：要你决定的事、今天的任务、过去 24 小时。往日的日报在今天页左栏按日期存档。</span>
        <span className="mt-auto text-label text-primary group-hover:underline">去今天页</span>
      </a>
    </div>
  </section>;
}

/** The task the address opens (`?task=`), kept in step with back and forward. */
function useOpenTask(): [string | null, (taskId: string | null) => void] {
  const read = () => new URLSearchParams(currentPath().split("?")[1] ?? "").get("task");
  const [open, setOpen] = useState<string | null>(read);
  useEffect(() => onNavigate(() => { if (currentPath().split("?")[0].endsWith("/documents")) setOpen(read()); }), []);
  const choose = (taskId: string | null) => {
    setOpen(taskId);
    const [path, query = ""] = currentPath().split("?");
    const params = new URLSearchParams(query);
    if (taskId) params.set("task", taskId); else params.delete("task");
    const rest = params.toString();
    replaceQuietly(`${path}${rest ? `?${rest}` : ""}`);
  };
  return [open, choose];
}

interface Ctx { projectId: string; actorId: string; openTask: string | null; choose(taskId: string | null): void; now: number; documents: ReadonlyMap<string, LeaderWorkDocument> }

/** The Task's record (its acceptances and deliveries) and its documents with the reports those cite: one read per Task, shared by its row and its card. */
function useTaskEntries(ctx: Ctx, row: TaskRow) {
  const detail = useProjectQuery(ctx.projectId, ["documents", "task-detail", row.taskId], () => api().task(ctx.projectId, row.taskId));
  const entries = useMemo(() => withCitedReports(row.entries, { taskId: row.taskId, title: row.title, state: row.entries[0]!.ref.state }, detail.data, ctx.documents),
    [row, detail.data, ctx.documents]);
  return { detail, entries };
}

/** The tag before a row: a fixed slot, so the titles of one panel line up. */
function Tag({ tag }: { tag: TaskRow["tag"] }) {
  return <span className={tagSlot}><Chip tone={tag.tone} data-task-tag="">{tag.label}</Chip></span>;
}

function TaskLine({ ctx, row }: { ctx: Ctx; row: TaskRow }) {
  const { entries } = useTaskEntries(ctx, row);
  const from = documentListOrigin(ctx.projectId, ctx.actorId);
  return <li data-document-task={row.taskId} className={cn(pageRow, "flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2.75")}>
    <Tag tag={row.tag} />
    <a href={taskLinkFrom(ctx.projectId, row.taskId, from)} className={cn(pageLink, "min-w-0 flex-[999_1_26.25rem] font-medium [overflow-wrap:anywhere]")}>{row.title}</a>
    <Button variant="link" aria-expanded={false} onClick={() => ctx.choose(row.taskId)} data-task-documents-toggle=""
      className="min-w-0 flex-[1_1_13.75rem] justify-start whitespace-normal text-left text-caption text-muted-foreground hover:text-foreground">
      <span className="min-w-0 [overflow-wrap:anywhere]">{taskDocumentSummary(entries)}</span><ChevronRight aria-hidden="true" className="size-3.5" />
    </Button>
  </li>;
}

/** Which acceptance a report records: the latest observation of this Task that cites it, read from the Task. */
function resultOf(observations: readonly ConsumerObservation[] | undefined, documentId: string) {
  const cited = (observations ?? []).filter(item => `${item.evidence}\n${item.reason}`.includes(documentId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return cited ? { label: cited.result === "used" ? "通过" : "没通过", tone: resultTone[cited.result] } : null;
}

function DocumentLine({ ctx, entry, label, result, revision }: {
  ctx: Ctx; entry: Entry; label: string; result: { label: string; tone: "green" | "waiting" } | null; revision: { data?: DocumentRevision; isPending: boolean };
}) {
  const { doc, ref } = entry;
  const rev = revision.data;
  const name = rev ? dutyName(rev.author, ctx.actorId) ?? "作者未记录" : revision.isPending ? "" : "作者未读到";
  const edits = (rev?.revisionNumber ?? 0) - 1;
  const by = ref.relations.includes("content") && edits > 0 ? `${name} · 改过 ${edits} 次` : `${name}${name ? " · " : ""}${shortTime(rev?.createdAt ?? doc.dates.currentRevisionAt, ctx.now)}`;
  return <li data-task-document={doc.documentId} className={cn(pageRow, "flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-label")}>
    <span className="flex-[0_0_6.5rem] text-muted-foreground">{label}</span>
    <a href={href(ctx.projectId, "document", doc.documentId, ref.reportRevisionId ?? undefined)} className={cn(pageLink, "min-w-0 flex-[999_1_20rem] [overflow-wrap:anywhere]")}>{doc.title}</a>
    <span className="flex-[0_0_4rem]">{result && <Chip tone={result.tone} data-document-result="">{result.label}</Chip>}</span>
    <span className="min-w-0 flex-[1_1_12.5rem] text-muted-foreground [overflow-wrap:anywhere]">{by}</span>
  </li>;
}

/** One open Task as the card of its documents (the canvas's 展开卡). */
function TaskCard({ ctx, row }: { ctx: Ctx; row: TaskRow }) {
  const from = documentListOrigin(ctx.projectId, ctx.actorId);
  const { detail, entries } = useTaskEntries(ctx, row);
  const reads = useQueries({ queries: entries.map(entry => revisionRead(ctx.projectId, entry.doc.documentId, entry.ref.reportRevisionId ?? entry.doc.currentRevisionId)) });
  const read = new Map(entries.map((entry, index) => [entry.doc.documentId, reads[index]!]));
  const docs = taskDocuments(entries, id => {
    const rev = read.get(id)?.data;
    return rev ? rev.assetsManifest.some(asset => taskVisualSide(asset) !== null) || undefined : undefined;
  });
  return <article aria-label={row.title} data-task-card={row.taskId}
    className={cn(pagePanel, "flex flex-col gap-2.5 border-line-strong py-3.5")}>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      <Tag tag={row.tag} />
      <a href={taskLinkFrom(ctx.projectId, row.taskId, from)} className={cn(pageLink, "min-w-0 flex-[999_1_26.25rem] text-figure font-medium [overflow-wrap:anywhere]")}>{row.title}</a>
      <Button variant="link" aria-expanded onClick={() => ctx.choose(null)} className="text-caption text-muted-foreground hover:text-foreground">
        {entries.length} 份文档 · 收起<ChevronRight aria-hidden="true" className="size-3.5 rotate-90" />
      </Button>
    </div>
    <ul className="m-0 flex list-none flex-col p-0">{docs.map(({ entry, label }) => <DocumentLine key={entry.doc.documentId} ctx={ctx} entry={entry} label={label}
      result={entry.ref.relations.includes("observation") ? resultOf(detail.data?.observations, entry.doc.documentId) : null}
      revision={read.get(entry.doc.documentId)!} />)}</ul>
    {detail.error && <p className={cn(pageMuted, "m-0")}>验收结果暂未读到：{errorText(detail.error)}</p>}
    <FullIdentifiers summary="排查信息" rows={[{ label: "任务", value: row.taskId },
      ...docs.flatMap(({ entry, label }) => [{ label: `${label} · 文档`, value: entry.doc.documentId }, { label: `${label} · 修订`, value: entry.ref.reportRevisionId ?? entry.doc.currentRevisionId },
        { label: `${label} · 作者`, value: read.get(entry.doc.documentId)?.data?.author ?? null }])]} />
  </article>;
}

/** Rows of Tasks in one panel, the open Task drawn as its card between them (the panels split around it). */
function TaskRows({ ctx, rows, label }: { ctx: Ctx; rows: readonly TaskRow[]; label: string }) {
  const parts: ReactNode[] = [];
  let run: TaskRow[] = [];
  const flush = () => {
    if (run.length) parts.push(<ul key={`run-${parts.length}`} aria-label={label} className={cn(pagePanel, "m-0 flex list-none flex-col py-1")}>
      {run.map(row => <TaskLine key={row.taskId} ctx={ctx} row={row} />)}</ul>);
    run = [];
  };
  for (const row of rows) {
    if (row.taskId === ctx.openTask) { flush(); parts.push(<TaskCard key={row.taskId} ctx={ctx} row={row} />); }
    else run.push(row);
  }
  flush();
  return <>{parts}</>;
}

const dueText = (due: string | null) => due ? `${due.slice(5)} 到期` : "到期日未定";

function SectionHeading({ ctx, section, onFold }: { ctx: Ctx; section: MilestoneSection; onFold(): void }) {
  const tone = sectionTone[section.group];
  const color = section.group === "none" || section.group === "other" ? undefined : toneColor(tone);
  return <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
    <h3 className="m-0 text-label font-semibold text-muted-foreground" style={{ color }} data-milestone-heading={section.stageId ?? "none"}>
      {section.stageId ? <a href={`${href(ctx.projectId, "journey")}?stage=${encodeURIComponent(section.stageId)}`} className="rounded-sm outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]" style={{ color: "inherit" }}>{section.name}</a> : section.name}
      {section.stageId && <> · {dueText(section.due)}{section.status && ` · ${section.status}`}</>}
    </h3>
    <Button variant="link" onClick={onFold} className="text-caption text-muted-foreground hover:text-foreground">收起</Button>
  </div>;
}

function OpenSection({ ctx, section, onFold }: { ctx: Ctx; section: MilestoneSection; onFold(): void }) {
  const holdsOpen = section.closed.some(row => row.taskId === ctx.openTask);
  const [showClosed, setShowClosed] = useState(holdsOpen);
  useEffect(() => { if (holdsOpen) setShowClosed(true); }, [holdsOpen]);
  return <div className="flex flex-col gap-3" data-milestone-section={section.stageId ?? "none"}>
    <SectionHeading ctx={ctx} section={section} onFold={onFold} />
    {section.open.length > 0 ? <TaskRows ctx={ctx} rows={section.open} label={`${section.name}：没关的任务`} />
      : <p className={cn(pageMuted, "m-0")}>这个里程碑下有文档的任务都已关闭。</p>}
    {section.closed.length > 0 && <>
      <Button variant="link" aria-expanded={showClosed} onClick={() => setShowClosed(value => !value)} className="self-start text-label text-muted-foreground hover:text-foreground" data-closed-toggle="">
        <ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform motion-reduce:transition-none", showClosed && "rotate-90")} />
        {section.stageId ? `这个里程碑已关闭的 ${section.closed.length} 项任务` : `已关闭的 ${section.closed.length} 项任务`}
      </Button>
      {showClosed && <TaskRows ctx={ctx} rows={section.closed} label={`${section.name}：已关闭的任务`} />}
    </>}
  </div>;
}

/** A folded milestone (or all the reached ones together) as one row of the summary panel. */
interface Folded { key: string; sections: MilestoneSection[] }

function FoldedRow({ ctx, folded, onOpen }: { ctx: Ctx; folded: Folded; onOpen(): void }) {
  const [first] = folded.sections;
  const many = folded.sections.length > 1;
  const tasks = folded.sections.reduce((sum, section) => sum + section.open.length + section.closed.length, 0);
  const tone = sectionTone[first!.group];
  const name = many ? `已达成的 ${folded.sections.length} 个里程碑` : first!.name;
  return <li data-milestone-row={many ? "achieved" : first!.stageId ?? "none"} className={cn(pageRow, "flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2.75")}>
    {!many && first!.stageId
      ? <a href={`${href(ctx.projectId, "journey")}?stage=${encodeURIComponent(first!.stageId)}`} className={cn(pageLink, "min-w-0 flex-[999_1_22.5rem] font-medium [overflow-wrap:anywhere]")}>{name}</a>
      : <span className="min-w-0 flex-[999_1_22.5rem] font-medium text-foreground">{name}</span>}
    <span className="flex-[0_0_5.75rem]">{first!.stageId && (many ? "已达成" : first!.status) && <Chip tone={tone}>{many ? "已达成" : first!.status}</Chip>}</span>
    <Button variant="link" aria-expanded={false} onClick={onOpen} className="min-w-0 flex-[1_1_13.75rem] justify-start whitespace-normal text-left text-caption text-muted-foreground hover:text-foreground">
      <span className="min-w-0 [overflow-wrap:anywhere]">{first!.stageId ? `${tasks} 项任务的文档` : `${tasks} 项任务的文档，多是定时任务`}</span><ChevronRight aria-hidden="true" className="size-3.5" />
    </Button>
  </li>;
}

function TaskSection({ ctx, sections, attached }: { ctx: Ctx; sections: MilestoneSection[]; attached: number }) {
  // Open on first draw: the milestones in work (else the first), and whichever holds the Task the address opens.
  const [opened, setOpened] = useState<Set<string>>(() => {
    const working = sections.filter(section => section.group === "working").map(section => section.key);
    return new Set(working.length ? working : sections.slice(0, 1).map(section => section.key));
  });
  const holder = sections.find(section => [...section.open, ...section.closed].some(row => row.taskId === ctx.openTask))?.key;
  useEffect(() => { if (holder !== undefined) setOpened(current => current.has(holder) ? current : new Set([...current, holder])); }, [holder]);
  const set = (keys: string[], open: boolean) => setOpened(current => { const next = new Set(current); for (const key of keys) open ? next.add(key) : next.delete(key); return next; });
  // In list order: an opened milestone is its own block; folded ones in a row run share one panel, the reached ones as a single row.
  const blocks: ReactNode[] = [];
  let folded: Folded[] = [];
  const flush = () => {
    if (folded.length) blocks.push(<ul key={`folded-${blocks.length}`} aria-label="其余里程碑" className={cn(pagePanel, "m-0 flex list-none flex-col py-1")}>
      {folded.map(item => <FoldedRow key={item.key} ctx={ctx} folded={item} onOpen={() => set(item.sections.map(section => section.key), true)} />)}</ul>);
    folded = [];
  };
  for (const section of sections) {
    if (opened.has(section.key)) { flush(); blocks.push(<OpenSection key={section.key} ctx={ctx} section={section} onFold={() => set([section.key], false)} />); continue; }
    const last = folded.at(-1);
    if (section.group === "achieved" && last?.sections[0]?.group === "achieved") last.sections.push(section);
    else folded.push({ key: section.key, sections: [section] });
  }
  flush();
  return <section aria-labelledby="documents-by-task" className={pageSection} data-documents-block="by-task">
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      <h2 id="documents-by-task" className={pageHeading}>按任务看<span className={pageCount}> · {attached} 份</span></h2>
      <span className={pageMuted}>按里程碑分段，没关的任务在前；点一项任务看它的正文、图和每次验收报告</span>
    </div>
    {sections.length ? blocks : <p className="m-0 text-small text-text-secondary">还没有挂在任务下的文档。</p>}
  </section>;
}

function LooseLine({ ctx, doc }: { ctx: Ctx; doc: LeaderWorkDocument }) {
  const revision = useRevision(ctx.projectId, doc.documentId, doc.currentRevisionId);
  const name = revision.data ? dutyName(revision.data.author, ctx.actorId) ?? "作者未记录" : "";
  const publication = revisionPublication(doc);
  return <li data-loose-document={doc.documentId} className={cn(pageRow, "flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-label")}>
    <a href={href(ctx.projectId, "document", doc.documentId)} className={cn(pageLink, "min-w-0 flex-[999_1_26.25rem] [overflow-wrap:anywhere]")}>{doc.title}</a>
    <span className="flex-[0_0_4rem]"><Chip tone={publication.tone === "done" ? "green" : publication.tone === "waiting" ? "waiting" : "idle"}>{publication.label}</Chip></span>
    <span className="min-w-0 flex-[1_1_12.5rem] text-muted-foreground">{name}{name && " · "}{shortTime(doc.dates.currentRevisionAt, ctx.now)}</span>
  </li>;
}

function LooseSection({ ctx, docs }: { ctx: Ctx; docs: readonly LeaderWorkDocument[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? docs : docs.slice(0, 4);
  return <section aria-labelledby="documents-loose" className={pageSection} data-documents-block="loose">
    <h2 id="documents-loose" className={pageHeading}>不属于任何任务的<span className={pageCount}> · {docs.length} 份</span></h2>
    {docs.length ? <ul aria-label="不属于任何任务的文档" className={cn(pagePanel, "m-0 flex list-none flex-col py-1")}>
      {shown.map(doc => <LooseLine key={doc.documentId} ctx={ctx} doc={doc} />)}</ul>
      : <p className="m-0 text-small text-text-secondary">其余文档都挂在任务下。</p>}
    {docs.length > 4 && <Button variant="link" aria-expanded={all} onClick={() => setAll(value => !value)} className="self-start text-label text-muted-foreground hover:text-foreground">
      <ChevronRight aria-hidden="true" className={cn("size-3.5", all && "rotate-90")} />{all ? "收起" : `还有 ${docs.length - 4} 份`}</Button>}
  </section>;
}

export function DocumentGroups({ projectId, actorId, overview }: { projectId: string; actorId: string; overview: DocumentOverview }) {
  const { groups: read, work, projection } = overview;
  const [openTask, choose] = useOpenTask();
  const now = Date.now();
  const milestones = useMemo(() => projection.data ? journeyMilestones(projection.data, new Map()) : [], [projection.data]);
  const sections = useMemo(() => read.data ? milestoneSections(read.data.tasks, work.data ?? null, milestones) : [],
    [read.data, work.data, milestones]);
  const documents = useMemo(() => new Map(read.data ? [...read.data.daily.flatMap(item => item.doc ? [item.doc] : []), ...read.data.unassigned,
    ...read.data.tasks.flatMap(group => group.entries.map(entry => entry.doc))].map(doc => [doc.documentId, doc]) : []), [read.data]);
  if (read.error) return <ErrorState title="文档目录没有读全" happened={errorText(read.error)} next="重新读取后可以查看文档归属。"
    action={<Button onClick={() => void read.refetch()}>重试</Button>} />;
  // The milestones wait for the work read (or its failure), so the sections do not reshuffle under the reader.
  if (!read.data || work.isPending || projection.isPending) return <LoadingState label="正在读取文档目录" lines={5} />;
  const ctx: Ctx = { projectId, actorId, openTask, choose, now, documents };
  return <>
    <DailySection projectId={projectId} daily={read.data.daily} />
    {(work.error || projection.error) && <p role="status" className={cn(pageMuted, "m-0")}>
      {work.error ? `任务状态暂未读到（${errorText(work.error)}），下面的标签和里程碑按文档目录里的记录写。` : `里程碑暂未读到（${errorText(projection.error)}）。`}</p>}
    <TaskSection key={sections.length} ctx={ctx} sections={sections} attached={read.data.attached} />
    <LooseSection ctx={ctx} docs={read.data.unassigned} />
  </>;
}
