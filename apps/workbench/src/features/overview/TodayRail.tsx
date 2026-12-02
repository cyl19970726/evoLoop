// The inner rail of 今天 (docs/frontend/core-layout-design.md 每个区域回答什么): 今天 itself, then the briefs by day, then the way to every brief.
// 今天 has one page, so the rail lists no sections; what it lists is the briefs, read once and shared with the page (TodayBrief.tsx).
import type * as React from "react";
import { Icon, cn, railGroupTitle, type IconName } from "@evoloop/ui";
import { href } from "../../shared/ui/shared";
import { allBriefsHref, briefHref, useBriefParam, useBriefShelf } from "./briefReads";
import { dayLabel, railBriefLimit, shortDate } from "./todayPresentation";

function Entry({ to, icon, label, end, current, onNavigate, count }: { to: string; icon: IconName; label: string; end?: string | undefined; current: boolean; onNavigate(): void; count?: React.ReactNode }) {
  return <a href={to} onClick={onNavigate} aria-current={current ? "page" : undefined}
    className={cn("selected-mark flex h-9.5 items-center gap-2.5 rounded-md px-2.5 text-text-secondary outline-none hover:bg-selected hover:text-foreground focus-visible:shadow-[var(--focus-ring)]",
      current && "bg-accent font-semibold text-foreground hover:bg-accent")}>
    <Icon name={icon} size={20} filled={current} className="shrink-0" />
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {count}
    {end && <span className="shrink-0 font-numeric text-small font-medium tabular-nums text-muted-foreground">{end}</span>}
  </a>;
}

export interface TodayRailProps {
  projectId: string;
  /** True on every page of 今天 that is not a brief being read: 今天 itself, a milestone's detail, 结果未知的操作. */
  onToday: boolean;
  onNavigate(): void;
  /** The count 今天 carries, placed on its entry. */
  count?: React.ReactNode;
}

/** 今天, the last few briefs by day, and 更早的简报. A list that could not be read says so; it never reads as "no briefs". */
export function TodayRail({ projectId, onToday, onNavigate, count }: TodayRailProps) {
  const { shelf, more, read, todayKey } = useBriefShelf(projectId);
  const shown = useBriefParam();
  const earlier = shelf?.earlier ?? [];
  const listed = earlier.slice(0, railBriefLimit);
  const todayBrief = shelf?.today ?? null;
  // As the drawing's rail: 8px between the group title and each row (TodayE: rows at 169, 215, 261).
  return <div data-today-rail="" className="flex flex-col gap-2">
    <p className={cn(railGroupTitle, "m-0")}>简报</p>
    <ul className="m-0 flex list-none flex-col gap-2 p-0">
      <li><Entry to={href(projectId, "overview")} icon="today-plain" label="今天" end={shortDate(todayKey)} onNavigate={onNavigate} count={count}
        current={onToday && (!shown || shown === todayBrief?.id)} /></li>
      {listed.map(entry => <li key={entry.id} data-rail-brief={entry.id}>
        <Entry to={briefHref(projectId, entry.id)} icon="document" label={entry.dayKey ? dayLabel(entry.dayKey, todayKey) : entry.title} end={entry.dayKey ? shortDate(entry.dayKey) : undefined}
          current={shown === entry.id} onNavigate={onNavigate} /></li>)}
      {(earlier.length > listed.length || more) && <li><Entry to={allBriefsHref(projectId)} icon="history" label="更早的简报" current={false} onNavigate={onNavigate} /></li>}
    </ul>
    {!shelf && <p className="m-0 px-2.5 py-1 text-caption text-muted-foreground" role="status">{read.isError ? "简报列表这次没有读到。" : "正在读取简报…"}</p>}
    {shelf && !todayBrief && !earlier.length && <p className="m-0 px-2.5 py-1 text-caption text-muted-foreground">这个项目还没有简报。</p>}
  </div>;
}
