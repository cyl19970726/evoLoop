// 今日简报 on 今天. A brief is a document of the kind `brief`, written by the organisation; this page only reads it. The first screen shows the brief's own
// outline (todayPresentation.briefDigest): its headings, the first point under each and how many points each has. A day without a brief says so and
// points at the latest one; an older brief is never shown as today's. Reading one brief in full is BriefReader.tsx (`/overview?brief=<文档>`).
import * as React from "react";
import { Button, Chip, Icon, IconTile, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { date, href } from "../../shared/ui/shared";
import { briefHref, useBriefBody, useBriefShelf } from "./briefReads";
import { briefDigest, briefRestText, briefRows, daysAgoText, shortDate, shortWhen, type BriefEntry } from "./todayPresentation";

const muted = "text-caption text-muted-foreground";
const link = "rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";
// The card as drawn: 6px above and below the rows and 18px to the sides on a wide screen (TodayE .brief), 2px and 14px on a phone (MobileE).
const card = "flex min-w-0 flex-col rounded-xl border border-border bg-raised shadow-card px-3.5 py-0.5 compact:px-[18px] compact:py-1.5";
const dashed = "flex min-w-0 items-center gap-3.5 rounded-xl border border-dashed border-line-strong px-4 py-3.5 compact:px-[18px]";

/** The title line. A phone draws the card without one: there the title is for a screen reader only, and 读全文 is the card's last line. */
function Head({ id, aside }: { id: string; aside?: React.ReactNode }) {
  return <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 max-compact:contents">
    <h2 id={id} className="text-figure font-semibold text-foreground max-compact:sr-only">今日简报</h2><span className="max-compact:hidden">{aside}</span>
  </div>;
}

/** The outline of one brief: a row per section, the first point of each, and how many points it has. */
function BriefOutline({ projectId, entry, active, fullHref, written }: { projectId: string; entry: BriefEntry; active: boolean; fullHref: string; written: string | undefined }) {
  const read = useBriefBody(projectId, entry.id, active);
  const revision = read.data?.current;
  const digest = React.useMemo(() => revision && revision.format === "markdown" ? briefDigest(revision.body) : null, [revision]);
  if (read.isError && !read.data) return <div className={dashed} role="status">
    <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">这份简报这次没有读到（{errorText(read.error)}）。读取失败不代表没有内容。</p>
    <Button size="compact" variant="ghost" onClick={() => void read.refetch()}>重试</Button>
    {/* A phone has no title line: the full text stays one tap away here too. */}
    <a className={cn(link, "shrink-0 text-label compact:hidden")} href={fullHref} title={written} data-brief-full-phone="">读全文</a>
  </div>;
  if (!revision) return <div className={card} role="status"><p className={cn(muted, "m-0 py-3")}>正在读取简报…</p></div>;
  if (!digest) return <div className={dashed}>
    <IconTile icon={<Icon name="document" size={20} />} tone="blue" size={36} />
    <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">这份简报是 {revision.format === "html" ? "HTML" : "其他格式"}的原件，不在这里摘要。</p>
    <a className={cn(link, "text-small")} href={href(projectId, "document", entry.id)}>在文档里打开</a>
  </div>;
  const rows = briefRows(digest);
  const rest = briefRestText(digest);
  if (!rows.length) return <div className={dashed}>
    <Icon name="tray" size={44} filled={false} className="shrink-0 text-idle" />
    <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">这份简报没有正文。</p>
  </div>;
  return <div className={card} data-brief-outline={entry.id}>
    {/* Each row is one line of reading, as the drawing's: 16px (15px on a phone) in the regular weight, 60px high (64px on a phone). The brief's own
        words are kept: the section's heading in the secondary colour leads, its first point follows; the count of points is the chip at the end. */}
    <ul className="m-0 flex list-none flex-col p-0">{rows.map(row => <li key={row.key} data-brief-row="" className="flex min-h-16 items-center gap-3 border-t border-border py-2 first:border-t-0 compact:min-h-[3.75rem] compact:gap-3.5">
      {/* The drawing draws the team figure in a brief row plain, without the faint fill it carries elsewhere. */}
      <IconTile icon={<Icon name={row.icon} size={20} filled={row.icon !== "team"} />} tone={row.tone} size={36} />
      <span data-brief-text="" className="line-clamp-2 min-w-0 flex-1 text-figure leading-(--leading-body) text-foreground [overflow-wrap:anywhere] compact:text-body">
        {row.text ? <><span className="text-text-secondary">{row.title}</span>{"　"}{row.text}</> : row.title}</span>
      {row.count !== null && <Chip tone={row.tone} className="font-numeric tabular-nums" aria-label={`这一节有 ${row.count} 条`}>{row.count} 条</Chip>}
    </li>)}</ul>
    {/* What the rows leave out; on a phone also the way to the whole brief, since its card has no title line. */}
    <p className={cn(muted, "m-0 flex min-h-10 flex-wrap items-center gap-x-1 border-t border-border py-2 compact:min-h-0", !rest && "compact:hidden")} data-brief-rest="">
      {rest && <span>{rest}。</span>}
      <a className={cn(link, "text-label compact:hidden")} href={fullHref} title={written} data-brief-full-phone="">读全文</a></p>
  </div>;
}

/**
 * 今日简报: the outline of the brief of the reader's own day. No brief today: said so, with the latest one (which day, how long ago). A list that
 * could not be read is said as unread, never as "no brief".
 */
export function TodayBrief({ projectId, active }: { projectId: string; active: boolean }) {
  const { shelf, read, todayKey } = useBriefShelf(projectId, active);
  const today = shelf?.today ?? null;
  const latest = shelf?.latest ?? null;
  // When the brief was written: not on the drawing's title line, so it is the title of 读全文; the brief itself says it at its top.
  const written = today?.updatedAt ? `写于 ${shortWhen(today.updatedAt, todayKey)}（${date(today.updatedAt)}）` : undefined;
  return <section aria-labelledby="today-brief" data-today-block="brief" className="flex min-w-0 flex-col gap-2.5">
    <Head id="today-brief" aside={today ? <a className={cn(link, "text-label")} href={briefHref(projectId, today.id)} title={written} data-brief-full="">读全文</a> : undefined} />
    {today ? <BriefOutline projectId={projectId} entry={today} active={active} fullHref={briefHref(projectId, today.id)} written={written} />
      : read.isError && !shelf ? <div className={dashed} role="status">
        <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">简报这次没有读到（{errorText(read.error)}）。读取失败不代表今天没有简报。</p>
        <Button size="compact" variant="ghost" onClick={() => void read.refetch()}>重试</Button>
      </div>
        : !shelf ? <div className={card} role="status"><p className={cn(muted, "m-0 py-3")}>正在读取简报…</p></div>
          : <div className={dashed} data-brief-none="">
            <Icon name="tray" size={44} filled={false} className="shrink-0 text-idle" />
            <p className="m-0 min-w-0 flex-1 text-small text-text-secondary">今天（{shortDate(todayKey)}）还没有简报。
              {latest?.dayKey ? `最近一份是 ${shortDate(latest.dayKey)} 的，${daysAgoText(latest.dayKey, todayKey)}。` : shelf.earlier.length ? "" : "这个项目还没有简报。"}</p>
            {latest && <a className={cn(link, "shrink-0 text-small")} href={briefHref(projectId, latest.id)} data-brief-latest="">读最近一份</a>}
          </div>}
  </section>;
}
