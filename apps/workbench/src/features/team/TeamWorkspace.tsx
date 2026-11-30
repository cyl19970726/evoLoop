// 团队: the shell's navigation picks the view (团队 › 职责、复盘、分工讨论; 运行与接入 from the account menu). The app passes the section the
// page was opened for, so a page mounted late or kept hidden never takes another address's view. 职责 and 运行与接入
// fill the inner rail and the right column themselves, and so does 分工讨论.
import { OrganizationReviewList } from "./OrganizationReviewList";
import type { MutationContext } from "../../shared/ActionForm";
import { DiscussionPanel } from "../discussions";
import { RolesView } from "../roles";
import { ExecutionView } from "../runtime";
import { SectionBoundary } from "../../shared/ui/SectionBoundary";
import { teamViewOf, type TeamSection } from "./teamPresentation";

const titles = {
  reviews: { label: "组织复盘", detail: "每轮复盘是一份完整文档。报告已保存不等于建议已采纳。" },
  discussions: { label: "分工讨论", detail: "分工提议、接受、转交与取代。具体智能体在“团队”空间的目录里。" },
} as const;

export function TeamWorkspace({ context, refresh, section, sessionId }: { context: MutationContext; refresh: number; section: TeamSection; sessionId?: string }) {
  const view = teamViewOf(section);
  if (view === "roles") return <RolesView context={context} refresh={refresh} />;
  if (view === "execution") return <ExecutionView context={context} refresh={refresh} sessionId={sessionId} />;
  const current = titles[view];
  return <div data-ui="" className="team-workspace mx-auto flex w-full max-w-[1180px] flex-col gap-5 px-4 py-5 compact:px-8 compact:py-7">
    <header className="min-w-0">
      <h1 className="text-title font-semibold text-foreground" tabIndex={-1}>{current.label}</h1>
      <p className="mt-1 text-small text-text-secondary">{current.detail}</p>
    </header>
    {view === "reviews" ? <OrganizationReviewList context={context} refresh={refresh} />
      : <SectionBoundary label={current.label}><DiscussionPanel context={context} refresh={refresh} /></SectionBoundary>}
  </div>;
}
