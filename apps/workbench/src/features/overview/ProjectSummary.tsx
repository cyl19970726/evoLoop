import * as React from "react";
import { useLayoutEffect, useRef } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { Button, Icon, cn } from "@evoloop/ui";
import type { MutationContext } from "../../shared/ActionForm";
import { currentPath, onBeforeNavigate } from "../../shared/navigation";
import { inboxKeys } from "../workflow";

import { ProjectContext } from "./ProjectContext";
import { LatestReviewLink } from "./OverviewTop";
import { useBriefParam, useTodayKey } from "./briefReads";
import { dotDate, weekdayOf } from "./todayPresentation";
import type { ReceiptFacts } from "../settings";
import { pageWidth } from "../../shared/ui/pageBlocks";

// The first key part (after the project) of the reads 重新读取 starts that this page shows: the briefs, the list 等你处理的 (not the 30 s poll of the
// runtime holds), the latest review and the milestones ("journey", features/stages/stagesRead.ts).
const rereadScopes = new Set<unknown>(["today", "overview", "journey", inboxKeys.acceptance("")[0], inboxKeys.impacts[0], inboxKeys.decisions("")[0]]);

const BriefReader = React.lazy(() => import("./BriefReader"));

/**
 * 今天 (`/overview`): the current daily report. `?brief=<文档>` opens a saved brief without losing the reading position.
 * 重新读取 rereads everything the page shows and nothing else: the list 等你处理的, the briefs, the latest review and the milestones (`rereadScopes`,
 * which also light the button), and the 调度动态, the runtime holds, the names in the rows and 团队现在; pages kept behind this one do not read again
 * for it. The page gives the right column nothing, so the frame draws none (canvas board 外壳 · 今天页): 定时任务 are on 日程, the queues on 运行与接入.
 */
export function ProjectSummary({ context, receipts, active, flowGlance }: { context: MutationContext; receipts: readonly ReceiptFacts[]; refresh: number; active: boolean; flowGlance?: React.ReactNode }) {
  const { projectId } = context;
  const brief = useBriefParam();
  const todayKey = useTodayKey();
  // The reads of the page that 重新读取 starts, other than this component's own: counted by key, so a background poll never lights the button.
  const onPage = React.useCallback((key: readonly unknown[]) => key[0] === "project" && key[1] === projectId && rereadScopes.has(key[2]), [projectId]);
  const fetching = useIsFetching({ predicate: query => onPage(query.queryKey) }) > 0;
  // 重新读取 rereads what this page shows (the reads named above), not every read of the project: pages that were visited and
  // are kept behind this one do not read again for it. A write still makes every read stale (context.onChanged).
  const client = useQueryClient();
  const rereadPage = () => {
    // Also the rest of what the page shows: the 调度动态 folded in 组织自己在处理 and the runtime holds (both poll on their own, so `fetching` leaves
    // them out), the names in the rows (agents, Tasks, duty titles and colours), and the agent directory of 团队现在 in the inner rail.
    void client.invalidateQueries({ predicate: ({ queryKey: key }) => onPage(key) || (key[0] === "project" && key[1] === projectId
      && (key[2] === "flow-glance" || key[2] === "provider-holds" || key[2] === "session-names" || key[2] === "duties"
        || (key[2] === "name" && key[3] === "task") || (key[2] === "role" && key[4] === "title") || (key[2] === "arrangement" && key[3] === "agents"))) });
  };
  const busy = fetching;
  // Reading a brief starts at its top; coming back, 今天 is where the reader left it (the two share one address path, so the shell keeps one position).
  // A layout effect: the listener is taken off in the same commit that hides the page, before the browser reports the scroll the shorter page causes.
  const place = useRef(0), readingBrief = useRef(false);
  useLayoutEffect(() => {
    // Leaving the page (hidden, or the address is no longer 今天) ends the reading: only a return from a brief to 今天 on this page restores the place.
    if (!active) { readingBrief.current = false; return; }
    if (brief) { readingBrief.current = true; return; }
    if (!/\/overview\/?$/.test(currentPath().split("?")[0] ?? "")) { readingBrief.current = false; return; }
    let openingBrief = false;
    const remember = () => { if (!openingBrief) place.current = window.scrollY; };
    let frame = 0, attempts = 0;
    const cancel = () => cancelAnimationFrame(frame);
    if (readingBrief.current) {
      readingBrief.current = false;
      const to = place.current;
      const restore = () => {
        window.scrollTo(0, to);
        if (Math.abs(window.scrollY - to) > 2 && ++attempts < 120) frame = requestAnimationFrame(restore);
      };
      frame = requestAnimationFrame(restore);
      window.addEventListener("wheel", cancel, { once: true });
      window.addEventListener("touchstart", cancel, { once: true });
    }
    const stop = onBeforeNavigate(path => {
      if (/\/overview\/?\?brief=/.test(path)) {
        // The shorter reader can clamp window scroll before this view's cleanup runs.
        remember();
        openingBrief = true;
      }
    });
    window.addEventListener("scroll", remember, { passive: true });
    return () => {
      stop();
      cancel();
      window.removeEventListener("wheel", cancel);
      window.removeEventListener("touchstart", cancel);
      window.removeEventListener("scroll", remember);
    };
  }, [brief, active]);
  const reload = (phone: boolean) => <Button aria-label="重新读取" title="重新读取" onClick={rereadPage} disabled={busy} {...phone ? { "data-today-reread-phone": "" } : { "data-today-reread": "" }}
    className={phone ? "-ml-3 compact:hidden" : "hidden compact:inline-flex"} variant={phone ? "ghost" : "secondary"}>
    <Icon name="refresh" size={16} spin={busy} /><span>重新读取</span></Button>;
  return <>{brief && <React.Suspense fallback={<p className="px-4 py-5 text-small text-muted-foreground compact:px-8 compact:py-7" role="status">正在打开简报…</p>}><BriefReader projectId={projectId} documentId={brief} active={active} /></React.Suspense>}
  {/* As the drawing TodayE: 28px above, 44px to the sides and below, the content on the common page column (`pageWidth`); 26px between blocks. A phone
      (MobileE) has 14px above and between blocks and 16px to the sides. */}
  <div data-ui="" hidden={!!brief} className={cn(pageWidth, "project-overview flex-col gap-3.5 px-4 pb-3 pt-3.5 compact:gap-6.5 compact:px-8 compact:pb-11 compact:pt-7 desktop:px-11", brief ? "hidden" : "flex")}>
    {/* The day leads: 今天, the date in the narrow numerals, the weekday, and 重新读取 at the right end; nothing else, as drawn. On a phone the top bar
        carries the day (今天 11.10 周二), so the page says it to a screen reader only. */}
    <header className="max-compact:sr-only compact:flex compact:items-end compact:justify-between compact:gap-4">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3.5 gap-y-1.5">
        <h1 className="m-0 font-semibold leading-(--leading-tight) text-foreground outline-none text-display" tabIndex={-1}>今天</h1>
        <span className="font-numeric font-medium leading-(--leading-tight) tabular-nums text-running text-display" data-today-date={todayKey}>{dotDate(todayKey)}</span>
        <span className="text-label text-muted-foreground">{weekdayOf(todayKey)}</span>
      </div>
      {reload(false)}
    </header>
    <ProjectContext context={context} receipts={receipts} active={active && !brief} flowGlance={flowGlance}
      footer={/* Not in the drawing, kept under what it draws: when this page was read, 最新复盘, and on a phone 重新读取 (its top bar has no room). */
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted-foreground" data-today-footer="">
          <LatestReviewLink projectId={projectId} active={active} />{reload(true)}</p>} />

  </div></>;
}
