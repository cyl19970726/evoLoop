// One brief read in the center of 今天 (`/overview?brief=<文档>`), opened from the inner rail or from 读全文. Loaded on demand: it brings the Markdown reader.
import * as React from "react";
import { Button, Icon, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { useRevisionOrigin } from "../../shared/useRevisionOrigin";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { date, href } from "../../shared/ui/shared";
import { briefHref, useBriefBody, useBriefShelf } from "./briefReads";
import { dayLabel, shortDate, weekdayOf } from "./todayPresentation";
import { readingWidth } from "../../shared/ui/pageBlocks";

const muted = "text-caption text-muted-foreground";
const link = "rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
const dashed = "flex min-w-0 items-center gap-3.5 rounded-xl border border-dashed border-line-strong px-4 py-3.5 compact:px-[18px]";

/** One brief read in the center of 今天: its day, who wrote the current revision and when, the text, and the way to the document itself. */
export default function BriefReader({ projectId, documentId, active }: { projectId: string; documentId: string; active: boolean }) {
  const { shelf, todayKey } = useBriefShelf(projectId, active);
  const read = useBriefBody(projectId, documentId, active);
  const detail = read.data;
  const revision = detail?.current;
  const origin = useRevisionOrigin(projectId, { actorId: revision?.author, reason: revision?.reason });
  const heading = React.useRef<HTMLHeadingElement>(null);
  // A different brief starts at its top.
  React.useEffect(() => { if (active) window.scrollTo(0, 0); }, [documentId, active]);
  const entry = shelf ? [shelf.today, ...shelf.earlier].find(item => item?.id === documentId) ?? null : null;
  const dayKey = entry?.dayKey ?? null;
  const all = shelf ? [...shelf.today ? [shelf.today] : [], ...shelf.earlier] : [];
  const at = all.findIndex(item => item.id === documentId);
  const newer = at > 0 ? all[at - 1] : null, older = at >= 0 && at < all.length - 1 ? all[at + 1] : null;
  const wrongKind = detail && detail.document.kind !== "brief";
  return <article data-ui="" data-brief-reader={documentId} className={cn(readingWidth, "flex flex-col gap-4 px-4 pb-3 pt-3.5 compact:px-8 compact:pb-11 compact:pt-7 desktop:px-11")}>
    <a href={href(projectId, "overview")} className={cn(link, "flex w-fit items-center gap-1 text-small")}><Icon name="arrow-right" size={14} className="rotate-180" />回到今天</a>
    <header className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
        <h1 ref={heading} tabIndex={-1} className="m-0 text-title font-semibold text-foreground outline-none">{detail?.document.title ?? (read.isError ? "简报暂不可读" : "正在读取简报…")}</h1>
        {dayKey && <span className="font-numeric text-title font-medium tabular-nums text-running">{shortDate(dayKey)}</span>}
        {dayKey && <span className={muted}>{dayLabel(dayKey, todayKey) === shortDate(dayKey) ? weekdayOf(dayKey) : `${dayLabel(dayKey, todayKey)} · ${weekdayOf(dayKey)}`}</span>}
      </div>
      {revision && <p className={cn(muted, "m-0")}>当前修订 · {date(revision.createdAt)} · {origin.author}</p>}
      {wrongKind && <p className="m-0 text-small text-warning" role="status">这份文档的类型不是简报，这里照原文显示。</p>}
    </header>
    {read.isError && !detail && <div className={dashed} role="status">
      <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">这份简报这次没有读到（{errorText(read.error)}）。</p>
      <Button size="compact" variant="ghost" onClick={() => void read.refetch()}>重试</Button>
    </div>}
    {!detail && !read.isError && <p className={muted} role="status">正在读取正文…</p>}
    {revision && (revision.body !== null && revision.format === "markdown"
      ? <MarkdownBody source={revision.body} identity={`brief-${revision.id}`} projectId={projectId} omitLeadingTitle={detail!.document.title} refLinks />
      : <p className="m-0 text-small text-text-secondary">这份原件是 {revision.format === "html" ? "HTML" : "其他格式"}，在文档页里阅读。</p>)}
    <footer className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border pt-3 text-small">
      <a className={link} href={href(projectId, "document", documentId)}>在文档里打开（修订、关联任务）</a>
      <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {older && <a className={link} href={briefHref(projectId, older.id)} data-brief-older="">上一份{older.dayKey ? ` ${shortDate(older.dayKey)}` : ""}</a>}
        {newer && <a className={link} href={newer.dayKey === todayKey ? href(projectId, "overview") : briefHref(projectId, newer.id)} data-brief-newer="">
          {newer.dayKey === todayKey ? "今天" : `下一份${newer.dayKey ? ` ${shortDate(newer.dayKey)}` : ""}`}</a>}
      </span>
    </footer>
  </article>;
}
