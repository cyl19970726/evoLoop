// Small parts the blocks of 目标与里程碑 share: a native fold, the revision history read on opening, one review record, how a read stands.
import React from "react";
import type { StageReview } from "@evoloop/contracts";
import { ChevronRight } from "lucide-react";
import { cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { date } from "../../shared/ui/shared";
import { nextChoiceLabel } from "./journeyPresentation";
import { journeyKey } from "./journeyRead";

export const muted = "text-caption text-muted-foreground";
export const link = "rounded-sm outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]";

/** How a read stands: first read, failed with nothing to show, kept from before while checking or after a failure. */
export type ReadState = "loading" | "failed" | "checking" | "stale" | "fresh";
export function readState(query: { isPending: boolean; isError: boolean; data?: unknown; isFetching: boolean }): ReadState {
  if (query.data === undefined) return query.isError ? "failed" : "loading";
  if (query.isError) return "stale";
  return query.isFetching ? "checking" : "fresh";
}

/** A native disclosure: forms inside stay mounted while folded, so an unsent draft still counts when leaving. Its summary is one quiet line. */
export function Disclosure({ summary, children, defaultOpen = false, className, onToggle }: { summary: React.ReactNode; children: React.ReactNode; defaultOpen?: boolean; className?: string; onToggle?(open: boolean): void }) {
  // Open on first draw when asked, then the reader's: a later change of `defaultOpen` (a stage accepted meanwhile) does not fold it away.
  const [open, setOpen] = React.useState(defaultOpen);
  return <details open={open} className={cn("group text-small", className)} onToggle={event => { const now = event.currentTarget.open; setOpen(now); onToggle?.(now); }}>
    <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-sm text-label text-muted-foreground outline-none hover:text-foreground focus-visible:shadow-[var(--focus-ring)] [&::-webkit-details-marker]:hidden">
      <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />{summary}
    </summary>
    <div className="mt-3 pl-5">{children}</div>
  </details>;
}

export interface HistoryItem { key: string; title: string; body: string[]; reason: string; createdAt: string; actorId: string }

/** Revisions are read when the history is opened. */
export function RevisionHistory({ projectId, summary, queryKey, read }: { projectId: string; summary: string; queryKey: unknown[]; read(): Promise<HistoryItem[]> }) {
  const [open, setOpen] = React.useState(false);
  const query = useProjectQuery(projectId, [journeyKey, ...queryKey], read, { enabled: open });
  return <Disclosure summary={summary} onToggle={setOpen}>
    <div className="flex flex-col">
      {query.isPending && open && <p role="status" className={muted}>正在读取修订历史…</p>}
      {query.error && <p className={muted}>修订历史暂不可读取：{errorText(query.error)}。{query.data ? "下面是上次读回的记录。" : ""}</p>}
      {query.data && !query.data.length && <p className={muted}>还没有修订记录。</p>}
      {query.data && <ol className="m-0 flex list-none flex-col p-0">{[...query.data].reverse().map(item => <li key={item.key} className="flex flex-col gap-0.5 border-t border-border py-2.5 first:border-t-0 first:pt-0">
        <p className="m-0 font-medium text-foreground">{item.title}</p>
        {item.body.map(line => <p key={line} className="m-0 text-text-secondary [overflow-wrap:anywhere]">{line}</p>)}
        <p className={cn(muted, "m-0")}>理由：{item.reason} · {date(item.createdAt)}</p>
        <FullIdentifiers rows={[{ label: "记录者", value: item.actorId }]} />
      </li>)}</ol>}
    </div>
  </Disclosure>;
}

export function ReviewItem({ review, standing }: { review: StageReview; standing: string }) {
  const rows: [string, string][] = [["采用", review.adopted], ["推翻或不成立", review.rejected], ["差距与未知", review.gap], ["证据", review.evidence], ["理由", review.reason]];
  return <li id={`review-${review.id}`} className="flex flex-col gap-1.5 border-t border-border py-3 first:border-t-0 first:pt-0" data-review={review.id}>
    <p className="m-0 text-small text-foreground"><span className="font-semibold">{nextChoiceLabel[review.nextChoice]}</span><span className="text-muted-foreground"> · {standing}</span></p>
    {rows.filter(([, text]) => text.trim()).map(([label, text]) => <p key={label} className="m-0 text-small text-text-secondary [overflow-wrap:anywhere]"><span className="text-muted-foreground">{label}　</span>{text}</p>)}
    <p className={cn(muted, "m-0")}>记录于 {date(review.createdAt)}{review.supersedesReviewId ? " · 纠正了一条较早的回看" : ""}</p>
    <FullIdentifiers rows={[{ label: "回看", value: review.id }, { label: "纠正的回看", value: review.supersedesReviewId }, { label: "记录者", value: review.actorId }]} />
  </li>;
}
