import * as React from "react";
import { useEffect, useState } from "react";
import type { Goal, Stage } from "@evoloop/contracts";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import { api, errorText } from "../../shared/api";
import type { MutationContext } from "../../shared/ActionForm";
import { date, href } from "../../shared/ui/shared";
import { ResponsibleName } from "../../shared/ui/RecordName";
import { readerNextText } from "../../shared/workPresentation";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import { appendLeaderWorkPage, loadLeaderWorkStatuses } from "../../shared/leaderWorkLoad";
import type { WorkTaskStatus } from "../../shared/workStatusPresentation";
import { readOutcome, type ProjectOutcome } from "./contextPresentation";
import { OrganisationLine, OutcomeBlock } from "./OverviewTop";
import { feedbackCandidates, longestStall, organisationParts, organisationText, priorityLimit, stalledTasks } from "./overviewFirstScreen";
import { TodayBrief } from "./TodayBrief";
import { StalledList, WaitingList } from "./WaitingList";
import type { ReceiptFacts } from "../settings";
import { MilestoneBoard } from "../stages";

interface ContextSnapshot {
  scope: string; goals: Goal[]; stages: Stage[]; goalProblem: string; workProblem: string;
  rows: LeaderWorkTask[]; counts?: Record<string, number>; statuses: Record<string, WorkTaskStatus>; complete: boolean; goalsComplete: boolean;
  outcomes: ProjectOutcome[]; useReadCount: number; useCandidateCount: number; useFailures: number; observedAt: string;
  goalObservedAt?: string; workObservedAt?: string; useObservedAt?: string;
  retainedGoals?: boolean; retainedWork?: boolean; retainedUse?: boolean;
}
export function ProjectContext({ context, receipts, refresh, active, onReading, flowGlance, footer }: { context: MutationContext; receipts: readonly ReceiptFacts[]; refresh: number; active: boolean; onReading?: (reading: boolean) => void; flowGlance?: React.ReactNode;
  /** The page's own line about when it was read, set under the line about the goals and evidence. */
  footer?: React.ReactNode }) {
  // The phone drawing (MobileE) goes from 等你处理的 straight to 里程碑: there 结果是否有效 comes after the table. Placed in the document, not moved by CSS,
  // so reading order and screen order stay one.
  const phone = !useMediaQuery("(min-width: 760px)");
  const { token, projectId } = context;
  const actorId = context.principal.actorId;
  const scope = `${projectId}:${token}`;
  const [snapshot, setSnapshot] = useState<ContextSnapshot | null>(null);
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!active) return;
    let current = true; setReading(true);
    const client = api(token);
    void (async () => {
      const value: ContextSnapshot = { scope, goals: [], stages: [], goalProblem: "", workProblem: "", rows: [], statuses: {}, complete: false,
        goalsComplete: false, outcomes: [], useReadCount: 0, useCandidateCount: 0, useFailures: 0, observedAt: new Date().toISOString() };
      await Promise.allSettled([
        (async () => {
          try {
            let cursor: string | undefined; const seen = new Set<string>();
            for (let n = 0; n < 10; n++) {
              const page = await client.goals(projectId, cursor);
              if (!current) return;
              if (page.items.some(goal => goal.projectId !== projectId)) throw new Error("目标响应不属于当前项目");
              if (page.items.length > 50 || value.goals.length + page.items.length > 500 || page.items.some(goal => value.goals.some(known => known.id === goal.id))) throw new Error("目标分页重复或超出读取范围");
              value.goals.push(...page.items);
              if (!page.nextCursor) { value.goalsComplete = true; break; }
              if (seen.has(page.nextCursor)) throw new Error("目标分页游标重复");
              seen.add(page.nextCursor); cursor = page.nextCursor;
            }
            // Kept only once it is known to be this project's list: an answer of another shape is a failed read, never something the page draws from.
            const stages = await client.stages(projectId);
            if (!Array.isArray(stages)) throw new Error("里程碑响应不完整");
            if (stages.some(stage => stage.projectId !== projectId)) throw new Error("里程碑响应不属于当前项目");
            value.stages = stages;
          } catch (cause) { value.goalProblem = errorText(cause); }
        })(),
        (async () => {
          try {
            let page = await client.leaderWork(projectId, "tasks", undefined, true) as LeaderWorkPage<LeaderWorkTask>;
            value.counts = page.counts;
            const seen = new Set<string>();
            while (current && page.nextCursor && page.items.length < 500) {
              if (seen.has(page.nextCursor)) throw new Error("工作分页游标重复");
              seen.add(page.nextCursor);
              page = appendLeaderWorkPage(page, await client.leaderWork(projectId, "tasks", page.nextCursor, true) as LeaderWorkPage<LeaderWorkTask>);
            }
            if (!current) return;
            value.rows = page.items;
            value.complete = !page.nextCursor && !page.partial;
            const kinds = await loadLeaderWorkStatuses(page.items.map(row => row.taskId), async ids => (await client.workStatuses(projectId, ids)).items);
            value.statuses = Object.fromEntries(kinds.statuses.map(item => [item.taskId, item]));
            if (kinds.missing.length) value.workProblem = "部分工作的来源分类未读全";
            // The three most recently registered feedbacks: by the work index's own feedback time per Task, not by the Task revision's time.
            const candidates = feedbackCandidates(page.items.filter(row => value.statuses[row.taskId]?.cognition === false && row.delivery?.observationResult));
            value.useCandidateCount = candidates.length;
            // A candidate whose detail cannot be read still counts as a failed read; keep reading until three are in hand or the candidates run out (at most 12).
            for (let start = 0; current && start < Math.min(12, candidates.length) && value.outcomes.length < priorityLimit; start += 3) {
              const batch = candidates.slice(start, Math.min(start + 3, 12));
              const reads = await Promise.allSettled(batch.map(async row => {
                const detail = await client.task(projectId, row.taskId);
                if (detail.task.projectId !== projectId) throw new Error("使用来源不属于当前项目");
                const outcome = readOutcome(row, detail);
                if (!outcome) throw new Error("使用来源已变化，需重新核对");
                return outcome;
              }));
              for (const read of reads) { value.useReadCount++; if (read.status === "fulfilled") value.outcomes.push(read.value); else value.useFailures++; }
            }
            value.outcomes.sort((a, b) => Date.parse(b.observation.createdAt) - Date.parse(a.observation.createdAt));
          } catch (cause) { value.workProblem = errorText(cause); }
        })(),
      ]);
      value.observedAt = new Date().toISOString();
      if (!value.goalProblem) value.goalObservedAt = value.observedAt;
      if (!value.workProblem) value.workObservedAt = value.observedAt;
      if (!value.workProblem && !value.useFailures) value.useObservedAt = value.observedAt;
      if (current) setSnapshot(previous => {
        if (previous?.scope !== scope) return value;
        if (value.goalProblem) {
          value.goals = previous.goals; value.stages = previous.stages;
          value.goalsComplete = previous.goalsComplete;
          value.goalObservedAt = previous.goalObservedAt; value.retainedGoals = true;
        }
        if (value.workProblem && !value.rows.length) {
          value.rows = previous.rows; value.statuses = previous.statuses; value.counts = previous.counts;
          value.complete = previous.complete;
          value.workObservedAt = previous.workObservedAt; value.retainedWork = true;
        }
        if ((value.workProblem || value.useFailures) && !value.outcomes.length && previous.outcomes.length) {
          value.outcomes = previous.outcomes;
          value.useObservedAt = previous.useObservedAt; value.retainedUse = true;
        }
        return value;
      });
    })().finally(() => { if (current) setReading(false); });
    return () => { current = false; };
  }, [token, projectId, scope, refresh, active]);
  useEffect(() => { onReading?.(reading); }, [reading, onReading]);
  const value = snapshot?.scope === scope ? snapshot : null;
  const muted = "text-caption text-muted-foreground";
  const problem = "rounded-lg bg-warning-soft px-3 py-2 text-caption text-text-secondary";
  const deliverables = React.useMemo(() => new Map((value?.stages ?? []).map(stage => [stage.id, stage.deliverable])), [value?.stages]);
  const now = Date.now();
  const stalled = value ? stalledTasks(value.rows, now) : [];
  // These are delivery facts for the named reader. The personal action count only includes things they can act on.
  const related = value?.rows.flatMap(item => {
    const reader = item.reader;
    if ((reader?.kind !== "purpose-unspecified" && reader?.kind !== "missing-question") || reader.consumer !== actorId) return [];
    return [{ item, reader }];
  }) ?? [];
  const outcomeState = !value ? "reading" as const : (value.workProblem || value.useFailures) && !value.outcomes.length ? "failed" as const : "ready" as const;
  const outcome = <>
    <OutcomeBlock projectId={projectId} outcomes={value?.outcomes ?? []} state={outcomeState} />
    {value?.retainedUse && <p className={problem}>结果是否有效显示的是上次核对的反馈，读于 {value.useObservedAt ? date(value.useObservedAt) : "上次读取"}；本次尚未确认它仍是当前交付。</p>}
  </>;
  return <section data-ui="" className="project-context flex flex-col gap-3.5 compact:gap-6.5" aria-label="今天：简报、等你处理的、结果与里程碑" aria-busy={reading}>
    <TodayBrief projectId={projectId} active={active} />
    <WaitingList context={context} enabled={active && !!actorId} receipts={receipts} />
    {related.length > 0 && <section aria-labelledby="today-related-deliveries" className="flex min-w-0 flex-col gap-1" data-today-block="related-deliveries">
      <h2 id="today-related-deliveries" className="text-small font-semibold text-foreground compact:text-figure">与你有关的交付</h2>
      {value?.retainedWork && <p className={muted}>上次读回 · 当前待核对</p>}
      <ul className="m-0 flex list-none flex-col p-0">{related.map(({ item, reader }) => <li key={item.taskId}
        className="flex min-w-0 flex-col gap-0.5 border-t border-border py-2.5 [overflow-wrap:anywhere]">
        <a className="w-fit max-w-full text-label font-medium text-primary hover:underline" href={href(projectId, "task", item.taskId)}>{item.title}</a>
        <span className={muted}>{readerNextText(reader)} · <ResponsibleName projectId={projectId} item={item} /></span>
        <span className="line-clamp-2 whitespace-pre-wrap text-caption text-text-secondary">{reader.requirement}</span>
      </li>)}</ul>
    </section>}
    <StalledList projectId={projectId} stalled={stalled} failed={!!value?.workProblem && !value.rows.length} />
    {!phone && outcome}
    <MilestoneBoard projectId={projectId} active={active} goals={value ? value.goals : null} goalsComplete={value?.goalsComplete} goalProblem={value?.goalProblem || undefined} deliverables={deliverables} />
    {value?.goalProblem && <div className={problem} role="status">目标与里程碑读取未完成，已读工作仍可查看。<details><summary className="cursor-pointer">读取原因</summary>{value.goalProblem}</details></div>}
    {value?.retainedGoals && <p className={problem}>目标保留上次读回的，读于 {value.goalObservedAt ? date(value.goalObservedAt) : "上次读取"}，本次未能确认最新状态。</p>}
    {phone && outcome}
    <OrganisationLine projectId={projectId} parts={value ? organisationParts(value.counts, longestStall(value.rows, now)) : null} text={value ? organisationText(value.counts, longestStall(value.rows, now)) : "组织自己在处理：正在读取"}>{flowGlance}</OrganisationLine>
    <div className="flex flex-col gap-1">
      <p className={muted}>{value ? `目标与证据读于 ${date(value.observedAt)}${reading ? " · 正在重新核对" : ""}` : "目标与使用证据尚未读回"}。各来源分别读取，完整依据在原对象中查阅。</p>
      {footer}
    </div>
  </section>;
}
