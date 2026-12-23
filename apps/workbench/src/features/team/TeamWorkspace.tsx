// 团队: the shell's navigation picks the view (团队 › 职责、复盘; 运行与接入 from the account menu). The app passes the section the
// page was opened for, so a page mounted late or kept hidden never takes another address's view. 职责 and 运行与接入
// fill the inner rail and the right column themselves, and so does 分工讨论. 分工讨论 is part of 复盘 since step 6 (docs/frontend/core-layout-design.md):
// the 复盘 page has two views, 组织复盘 and 分工讨论, each at its own address (`/reviews`, `/discussions`), and both highlight 复盘 in the rail.
import { Button, cn, segmentChosenClass, segmentClass, segmentedTrack } from "@evoloop/ui";
import { href } from "../../shared/ui/shared";
import { OrganizationReviewList } from "./OrganizationReviewList";
import type { MutationContext } from "../../shared/ActionForm";
import { DiscussionPanel } from "../discussions";
import { RolesView } from "../roles";
import { ExecutionView } from "../runtime";
import { SectionBoundary } from "../../shared/ui/SectionBoundary";
import { teamViewOf, type TeamSection } from "./teamPresentation";
import { pageWidth } from "../../shared/ui/pageBlocks";

const titles = {
  reviews: { label: "组织复盘", detail: "每轮复盘是一份完整文档。报告已保存不等于建议已采纳。" },
  discussions: { label: "分工讨论", detail: "分工提议、接受、转交与取代。具体智能体在“团队”空间的目录里。" },
} as const;

export function TeamWorkspace({ context, refresh, section, sessionId }: { context: MutationContext; refresh: number; section: TeamSection; sessionId?: string }) {
  const view = teamViewOf(section);
  if (view === "roles") return <RolesView context={context} refresh={refresh} />;
  if (view === "execution") return <ExecutionView context={context} refresh={refresh} sessionId={sessionId} />;
  const current = titles[view];
  const views = [["reviews", "组织复盘"], ["discussions", "分工讨论"]] as const;
  return <div data-ui="" className={cn(pageWidth, "team-workspace flex flex-col gap-5 px-4 py-5 compact:px-8 compact:py-7")}>
    <header className="flex min-w-0 flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="m-0 text-title font-semibold text-foreground" tabIndex={-1}>{current.label}</h1>
        <p className="m-0 mt-1 text-small text-text-secondary">{current.detail}</p>
      </div>
      {/* The two views of 复盘, drawn as the shared segmented control. They are links, so each keeps its own address and the browser's back button works
          between them; the chosen one is said by aria-current. */}
      <nav aria-label="复盘的视图" className={segmentedTrack("panel")} data-review-views="">
        {views.map(([id, label]) => <Button key={id} asChild variant="ghost" size="inline" data-chosen={view === id ? "" : undefined}
          className={cn(segmentClass, "min-w-[84px] justify-center", view === id && segmentChosenClass)}>
          <a href={href(context.projectId, id)} aria-current={view === id ? "page" : undefined}>{label}</a></Button>)}
      </nav>
    </header>
    {view === "reviews" ? <OrganizationReviewList context={context} refresh={refresh} />
      : <SectionBoundary label={current.label}><DiscussionPanel context={context} refresh={refresh} /></SectionBoundary>}
  </div>;
}
