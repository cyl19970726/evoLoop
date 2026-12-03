// The lower blocks of 今天 (docs/frontend/pages/overview.md): 结果是否有效, the one line 组织自己在处理 and the 最新复盘 link of the header. 今日简报 is
// TodayBrief.tsx and 等你处理的 is WaitingList.tsx.
import * as React from "react";
import { type ReactNode } from "react";
import { Icon, IconTile, type IconName, type Tone } from "@evoloop/ui";
import { api } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { date, href } from "../../shared/ui/shared";
import { latestReview, type OrganisationParts, outcomeWho, priorityLimit, useResultText } from "./overviewFirstScreen";
import type { ProjectOutcome } from "./contextPresentation";

const muted = "text-caption text-muted-foreground";

/** What each recorded use looks like: used is a green check, a failed use the red warning, not used a grey ring. */
const resultLook: Record<keyof typeof useResultText, { icon: IconName; tone: Tone }> = {
  used: { icon: "check", tone: "green" }, failed: { icon: "warning", tone: "blocked" }, notUsed: { icon: "circle", tone: "idle" },
};

/** 结果是否有效: the latest recorded use of the current deliveries, three at most; each row says whose use it was and what they found. */
export function OutcomeBlock({ projectId, outcomes, state }: { projectId: string; outcomes: ProjectOutcome[]; state: "reading" | "failed" | "ready" }) {
  const rows = outcomes.slice(0, priorityLimit);
  if (!rows.length) return <section aria-labelledby="today-outcome" data-overview-block="outcome" data-today-block="outcome"
    className="flex min-w-0 items-center gap-3.5 rounded-xl border border-dashed border-line-strong px-4 py-3.5 compact:px-[18px]">
    <Icon name="tray" size={44} filled={false} className="shrink-0 text-idle" />
    <div className="min-w-0 flex-1">
      <h2 id="today-outcome" className="text-figure font-semibold text-foreground">结果是否有效</h2>
      {state === "reading" ? <p className={`m-0 mt-0.5 ${muted}`} role="status">正在读取…</p>
        : state === "failed" ? <p className={`m-0 mt-0.5 ${muted}`} role="status">这一栏读不到：使用反馈的来源没有读全，读取失败不代表没有使用。</p>
          : <p className="m-0 mt-0.5 text-small text-text-secondary">最近没有使用反馈。亲自用过一项交付后，结论会出现在这里。</p>}
    </div>
  </section>;
  return <section aria-labelledby="today-outcome" data-overview-block="outcome" data-today-block="outcome" className="flex min-w-0 flex-col gap-1">
    <h2 id="today-outcome" className="text-figure font-semibold text-foreground">结果是否有效</h2>
    <ul aria-label="结果是否有效" className="m-0 flex list-none flex-col p-0">{rows.map(item => {
      const result = item.observation.result as keyof typeof useResultText;
      const look = resultLook[result] ?? resultLook.notUsed;
      return <li key={item.delivery.id} data-outcome-row={result} className="border-t border-border first:border-t-0">
        <a href={`${href(projectId, "task", item.taskId)}?tab=delivery`} className="group -mx-3 flex min-h-14 items-center gap-3.5 rounded-row px-3 py-2 outline-none transition-colors duration-150 hover:bg-selected focus-visible:shadow-[var(--focus-ring)] motion-reduce:transition-none">
          <IconTile icon={<Icon name={look.icon} size={20} />} tone={look.tone} size={36} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-figure text-foreground [overflow-wrap:anywhere]">{item.title}</span>
            <span className={`${muted} [overflow-wrap:anywhere]`}>{outcomeWho(item.observation.observerKind, item.observation.observer, item.observation.result)}</span>
          </span>
          <span className={`${muted} shrink-0 whitespace-nowrap`}>{date(item.observation.createdAt)}</span>
        </a></li>;
    })}</ul>
  </section>;
}

/**
 * One line about what the organisation handles itself; it opens to the 调度动态 (where it is stuck now, the latest events). Folded by default. Not in
 * the drawing, so it is set under the 里程碑 table in the drawing's small type (12px, muted). The whole line is the summary: a click anywhere on it
 * that is not one of its counts opens or closes it, and a count opens the Task list at that phase. The chevron is 14px to see and 44px to tap: its
 * reach stops 8px past the chevron, which is the gap before the words, so it never lies over a count.
 */
export function OrganisationLine({ text, parts, projectId, children }: { text: string; parts?: OrganisationParts | null; projectId?: string; children: ReactNode }) {
  return <details className="group border-t border-border text-caption" data-overview-block="organisation">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-muted-foreground outline-none hover:text-text-secondary focus-visible:shadow-[var(--focus-ring)] [&::-webkit-details-marker]:hidden">
      <span data-organisation-toggle="" aria-hidden="true" className="relative inline-flex shrink-0 after:absolute after:-inset-y-[15px] after:-left-[22px] after:-right-2 after:content-['']">
        <Icon name="chevron-right" size={14} className="transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" /></span>
      {parts && projectId
        // A phone under 340px wrapped this line right between a phase's word and its own number ("受阻" / "1"):
        // whitespace-nowrap keeps each pair on one line, the same way tail's "（最久 N 天）" already does below.
        ? <span><span data-organisation-label="">组织自己在处理：</span>{parts.parts.map((part, index) => <React.Fragment key={part.phase}>{index > 0 && " · "}
          {part.count > 0
            ? <a href={`/p/${projectId}/work?phase=${encodeURIComponent(part.phase)}`} data-organisation-phase={part.phase} className="whitespace-nowrap rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]">{part.label} {part.count}</a>
            : <span className="whitespace-nowrap">{part.label} {part.count}</span>}</React.Fragment>)}<span data-organisation-tail="" className="whitespace-nowrap">{parts.tail}</span></span>
        : <span data-organisation-label="">{text}</span>}</summary>
    <div className="mb-2 text-small">{children}</div>
  </details>;
}

/**
 * 最新复盘 in the header: opens the newest 组织复盘 document itself. When none can be read it opens the list of 复盘 (never a guess).
 */
export function LatestReviewLink({ projectId, active }: { projectId: string; active: boolean }) {
  const read = useProjectQuery(projectId, ["overview", "latest-review"], async signal => {
    const items = []; let cursor: string | undefined;
    for (let page = 0; page < 4; page++) {
      const result = await api().documents(projectId, cursor, "organization_review", undefined, signal);
      if (result.items.some(item => item.projectId !== projectId || item.kind !== "organization_review")) throw new Error("复盘列表返回了其他范围的文档");
      items.push(...result.items);
      if (!result.nextCursor) return { latest: latestReview(items), whole: true };
      cursor = result.nextCursor;
    }
    return { latest: latestReview(items), whole: false };
  }, { enabled: active, retry: false });
  const latest = read.data?.latest;
  const to = latest && read.data?.whole ? href(projectId, "document", latest.id) : `/p/${projectId}/documents?kind=organization_review`;
  return <a href={to} data-overview-latest-review="" className="rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]">最新复盘</a>;
}
