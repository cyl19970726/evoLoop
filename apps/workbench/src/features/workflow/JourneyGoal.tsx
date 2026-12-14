// The goal card of 目标与里程碑 as the canvas draws it (Journey.dc.html): the due date in amber, the goal in one line, 展开目标全文, the path of its
// milestones (Waypoints) with the counts under it, then the cards of what is still missing. The goal's management (revise, propose a milestone, its
// revisions, identifiers) lives inside 展开目标全文; nothing else takes a block of its own.
import type { Goal, GoalRevision } from "@evoloop/contracts";
import { Waypoints, cn } from "@evoloop/ui";
import { api } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { isRoleOwnerId } from "../../shared/ownerRole";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { RoleName } from "../../shared/ui/RecordName";
import { href } from "../../shared/ui/shared";
import { dayNumber, type JourneyMilestone } from "../stages";
import { GoalGaps } from "./JourneyGoalGaps";
import { GoalCreateForm, GoalReviseForm, StageProposeForm, goalFieldLabels } from "./JourneyForms";
import { Disclosure, RevisionHistory, link, muted } from "./journeyParts";
import { goalDeadlineDate, milestonePath } from "./journeyPresentation";

/** The goal's own words without the date it opens with, up to the first full stop: the card's one line. */
export function goalShort(outcome: string): string {
  const text = outcome.trim();
  const deadline = goalDeadlineDate(text);
  return ((deadline ? text.replace(/^(?:到|截至)\s*\d{4}-\d{2}-\d{2}[，、。\s]*/u, "") : text).split(/[:：。]|\.(?=\s|$)/u, 1)[0] ?? "").trim();
}

export function GoalCard({ context, active, goal, paused, today, milestones, projectionError }: {
  context: MutationContext; active: boolean; goal: Goal; paused: string | null; today: string | undefined;
  milestones: JourneyMilestone[] | null; projectionError: boolean;
}) {
  const projectId = context.projectId;
  const deadline = goalDeadlineDate(goal.outcome.trim());
  const finish = dayNumber(deadline), currentDay = dayNumber(today);
  const days = finish !== null && currentDay !== null ? finish - currentDay : null;
  const count = (group: JourneyMilestone["group"]) => milestones?.filter(row => row.group === group).length ?? 0;
  const achieved = count("achieved"), awaitingReview = count("review"), working = count("working"), other = count("other");
  const when = finish !== null && deadline
    ? <><time dateTime={deadline}>{deadline.slice(5)}</time> 到期{days !== null && `，${days === 0 ? "今天到期" : days > 0 ? `还有 ${days} 天` : `已过期 ${-days} 天`}`}</> : "到期日未登记";
  return <section aria-label="目标" className="flex flex-col gap-5 rounded-xl border border-border bg-raised px-5 py-5 shadow-card compact:px-6" data-goal={goal.id}>
    <div className="flex flex-col gap-1.5">
      <span className={cn("text-caption font-medium", finish !== null ? "text-warning" : "text-muted-foreground")}>目标 · {when}</span>
      <h2 className="m-0 text-heading font-semibold leading-(--leading-tight) text-foreground [overflow-wrap:anywhere]">{goalShort(goal.outcome) || "目标尚未登记"}</h2>
      <Disclosure summary="展开目标全文">
        <div className="flex flex-col gap-3">
          <p className="m-0 whitespace-pre-wrap text-small text-foreground [overflow-wrap:anywhere]" data-goal-outcome="">{goal.outcome}</p>
          <p className="m-0 text-small text-text-secondary">第 {goal.version} 版 · 谁会使用：{goal.consumer} · 承接：{isRoleOwnerId(goal.owner) ? <RoleName projectId={projectId} roleId={goal.owner} /> : goal.owner}</p>
          <div className="flex flex-col gap-2">{(["constraints", "authority", "scope"] as const).map(key => <div key={key} className="flex flex-col gap-0.5">
            <p className={cn(muted, "m-0")}>{goalFieldLabels[key]}</p><p className="m-0 whitespace-pre-wrap text-small text-foreground [overflow-wrap:anywhere]">{goal[key]}</p></div>)}</div>
          <Disclosure summary="修订目标"><GoalReviseForm key={goal.id} context={context} goal={goal} paused={paused} /></Disclosure>
          <Disclosure summary="为这个目标提出里程碑"><StageProposeForm key={goal.id} context={context} goal={goal} paused={paused} /></Disclosure>
          <RevisionHistory projectId={projectId} summary="目标改动记录" queryKey={["goal", goal.id, "revisions", goal.version]}
            read={async () => (await api().goalRevisions(projectId, goal.id)).map((revision: GoalRevision) => ({
              key: String(revision.version), title: `第 ${revision.version} 版`, body: [revision.outcome, `谁会使用：${revision.consumer}`, `约束：${revision.constraints}`, `授权：${revision.authority}`, `范围：${revision.scope}`],
              reason: revision.reason, createdAt: revision.createdAt, actorId: revision.actorId,
            }))} />
          <FullIdentifiers rows={[{ label: "目标", value: goal.id }, { label: "记录者", value: goal.actorId }, { label: "承接责任者原文", value: goal.owner, text: true }]} />
        </div>
      </Disclosure>
    </div>
    {projectionError && milestones && <p className={cn(muted, "m-0")}>进度为上次读回的记录，当前待核对。</p>}
    {milestones && <div data-goal-progress="" className="flex flex-col gap-2.5">
      {milestones.length > 0 && <Waypoints minPointWidth="8rem" {...milestonePath(milestones)} />}
      <p className="m-0 flex flex-wrap gap-x-3 gap-y-1 text-label text-muted-foreground">
        <span>{achieved} 个达成</span><span>{awaitingReview} 个等你回看</span><span>{working} 个在做</span>{other > 0 && <span>{other} 个其他状态</span>}
      </p>
    </div>}
    <GoalGaps projectId={projectId} active={active} milestones={milestones} projectionError={projectionError} />
  </section>;
}

/**
 * The dashed card at the foot of the page: the project's other goals, each a link to read it here, and 建立一个目标 folded in it. With no goal at all the
 * form is open, since there is nothing else to do on the page.
 */
export function OtherGoals({ context, goals, shown, milestones, paused, complete }: {
  context: MutationContext; goals: readonly Goal[]; shown: Goal | undefined; milestones: JourneyMilestone[] | null; paused: string | null; complete: boolean;
}) {
  const others = goals.filter(goal => goal.id !== shown?.id);
  const journeyHref = href(context.projectId, "journey");
  return <section aria-label="其他目标" className="flex flex-col gap-3 rounded-lg border border-dashed border-line-strong px-4.5 py-4" data-other-goals="">
    {others.map(goal => {
      const owned = milestones?.filter(row => row.stage.goalId === goal.id);
      const awaitingReview = owned?.filter(row => row.group === "review").length ?? 0;
      const achieved = owned?.filter(row => row.group === "achieved").length ?? 0;
      return <div key={goal.id} className="flex flex-wrap items-center gap-x-5 gap-y-2" data-other-goal={goal.id}>
        <div className="flex min-w-0 flex-[999_1_30rem] flex-col gap-0.5">
          <span className={muted}>{shown ? "另一个目标" : "目标"}{goalDeadlineDate(goal.outcome.trim()) ? ` · ${goalDeadlineDate(goal.outcome.trim())!.slice(5)} 到期` : ""}</span>
          <span className="text-figure font-medium text-foreground [overflow-wrap:anywhere]">{goalShort(goal.outcome) || "目标尚未登记"}</span>
          {owned && <span className={muted}>{owned.length} 个里程碑 · <span className={awaitingReview ? "text-warning" : undefined}>{awaitingReview} 个等你回看</span> · {achieved} 个已达成</span>}
        </div>
        <a className={cn(link, "font-medium text-primary")} href={`${journeyHref}?goal=${goal.id}`}>看这个目标</a>
      </div>;
    })}
    <Disclosure summary={goals.length ? "建立一个目标" : complete ? "还没有目标：建立一个目标" : "已读范围内没有目标：建立一个目标"} defaultOpen={!goals.length}>
      {!goals.length && <p className={cn(muted, "m-0 mb-3")}>先写下想达成的结果、谁会使用成果和授权范围，再提出里程碑。这里不会自动创建示例数据。</p>}
      <GoalCreateForm context={context} paused={paused} />
    </Disclosure>
  </section>;
}
