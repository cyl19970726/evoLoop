// 对账摘要 and 阶段与验收容量 under the table view (tasks.md 表格视图): phase counts with the next responsibility,
// the project-wide list of open work, and which agents can still take acceptance work.
import type React from "react";
import { useQueries } from "@tanstack/react-query";
import type { LeaderWorkPage, LeaderWorkTask } from "@evoloop/contracts/work-index";
import type { AcceptanceOverviewView } from "@evoloop/contracts/acceptance-relay";
import { Badge, Button, CollapsibleRow, StatusTag, cn } from "@evoloop/ui";
import { api, errorText } from "../../shared/api";
import { agentDisplayName, agentNameCollisions, agentNameIsGenerated } from "../../shared/agentNamePresentation";
import { agentNameKey, readAgent } from "../../shared/agentRead";
import { currentStageText, leaderWorkItemPresentation, loadLeaderWorkStatuses } from "../../shared/leaderWorkLoad";
import { queryKeys, useProjectQuery } from "../../shared/query";
import { capabilityGapText } from "../../shared/capabilityPresentation";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { taskPhaseTone } from "./taskListPresentation";
import { tableOrigin } from "./taskOrigin";
import { phaseOrder, phaseStatus } from "../../shared/taskStatus";
import { timingDate, timingDuration, timingStageLabel } from "../../shared/taskTiming";
import { href } from "../../shared/ui/shared";
import type { WorkTaskStatus } from "../../shared/workStatusPresentation";
import { sessionHref } from "../sessions";
import { nameOnly, workItemNextStep, type NameRead } from "../../shared/workPresentation";

/** Phase counts across the project's open work, in the order that needs a decision first. */
export function PhaseCounts({ counts, label = "对账阶段计数", selected = "", onSelect }: {
  counts: Record<string, number> | undefined; label?: string; selected?: string; onSelect?: (phase: string) => void;
}) {
  if (!counts) return null;
  const shown = phaseOrder.filter(phase => counts[phase]);
  // With onSelect every count is a button that narrows the list to that phase (pressed = chosen; press again to clear). The pressed
  // look is the one every selected item has: a neutral background and weight 600, no capsule.
  const button = (key: string, content: React.ReactNode) => onSelect
    ? <Button key={key} size="compact" variant="ghost" aria-pressed={selected === key} data-phase={key} onClick={() => onSelect(selected === key ? "" : key)}
      className={cn("h-auto px-2 py-0.5 font-normal text-text-secondary", selected === key && "bg-accent font-semibold text-foreground hover:bg-accent")}>{content}</Button>
    : <span key={key}>{content}</span>;
  return <div className="flex flex-wrap items-center gap-1" aria-label={label} role="group">
    {shown.map(phase => button(phase, <StatusTag tone={phaseStatus[phase].tone} indicatorTone={taskPhaseTone(phase)} label={phaseStatus[phase].label} detail={String(counts[phase])} className={selected === phase ? "font-semibold" : ""} />))}
    {!!counts.review_acknowledged && button("review_acknowledged", <Badge className={selected === "review_acknowledged" ? "font-semibold" : ""}>Leader 已核对 {counts.review_acknowledged}</Badge>)}
    {!!counts.review_deferred && button("review_deferred", <Badge className={selected === "review_deferred" ? "font-semibold" : ""}>Leader 已暂缓 {counts.review_deferred}</Badge>)}
    {!shown.length && <span className="text-label text-muted-foreground">当前没有未关闭的工作。</span>}
  </div>;
}

/**
 * The name of an agent a row names: `name` as the agent pages say it, or why it is not read; null while reading.
 * `short` is its short identifier, given only when another agent named by these rows has the same name.
 */
export interface AgentNameState { name: string | null; problem: string | null; describesKind?: boolean; short?: string }

/**
 * Display names of the agents named by rows, as the agent pages say them (agentDisplayName): a registered name, or for
 * a generated title its role and kind (`describesKind`). Agents whose names collide get their short identifier as
 * secondary text, as the agent directory does (agentNameCollisions); otherwise it never shows. Failures stay visible.
 */
export function useAgentNames(projectId: string, keys: readonly string[]) {
  const unique = [...new Set(keys)];
  const reads = useQueries({ queries: unique.map(key => ({
    queryKey: queryKeys.project(projectId, ...agentNameKey(key)),
    queryFn: ({ signal }: { signal: AbortSignal }) => readAgent(projectId, key, signal),
    retry: false,
  })) });
  const collisions = agentNameCollisions(reads.flatMap(read => read.data ? [read.data] : []));
  return Object.fromEntries(unique.map((key, index) => {
    const read = reads[index]!;
    const short = collisions.get(key);
    return [key, read.error ? { name: null, problem: errorText(read.error) } : read.data
      ? { name: agentDisplayName(read.data), problem: null, describesKind: agentNameIsGenerated(read.data), ...short ? { short } : {} }
      : { name: null, problem: null }];
  })) as Record<string, AgentNameState>;
}

/** The project-wide reconciliation list: every open task in phase order, with its next action. */
export function LeaderOverview({ projectId, page, statuses, roleNames, actorId }: {
  projectId: string; page: LeaderWorkPage<LeaderWorkTask>; statuses: Record<string, WorkTaskStatus>; roleNames: Record<string, string | undefined>;
  actorId?: string | undefined;
}) {
  // Rows the ordinary list has not loaded still need their source status before their title is trusted.
  const missing = page.items.map(item => item.taskId).filter(id => !statuses[id]);
  const extra = useProjectQuery(projectId, ["tasks", "leader-row-status", missing.join(",")], () =>
    loadLeaderWorkStatuses(missing, async ids => (await api().workStatuses(projectId, ids)).items), { enabled: missing.length > 0 });
  const allStatuses = { ...statuses, ...Object.fromEntries((extra.data?.statuses ?? []).map(status => [status.taskId, status])) };
  const keys = page.items.map(item => item.responsible.kind === "session" && item.responsible.id
    ? `${item.assignment?.targetKind === "external" ? "external" : "owned"}:${item.responsible.id}` : null).filter((key): key is string => !!key);
  const names = useAgentNames(projectId, keys);
  const visible = [...page.items].sort((a, b) => phaseOrder.indexOf(a.phase) - phaseOrder.indexOf(b.phase));
  const unnamed = Object.values(names).filter(value => value.problem).length;
  return <section aria-label="全项目的 Leader 对账" data-leader-overview="" className="flex flex-col gap-3">
    <p className="text-caption text-muted-foreground">{page.observedAt ? `读于 ${new Date(page.observedAt).toLocaleString("zh-CN")}` : "尚未读回"} · 变更序号 {page.changeSequence}
      {page.partial ? " · 服务只返回了部分工作，结果不完整" : ""}{page.nextCursor ? ` · 只读到前 ${page.items.length} 项（共 ${page.total} 项）` : ""}</p>
    {extra.isFetching && <p role="status" className="text-caption text-muted-foreground">正在核对 Leader 行的来源与责任名称…</p>}
    {extra.error && <p role="status" className="text-caption text-muted-foreground">Leader 行来源状态暂不可读：{errorText(extra.error)}。未读回的行只显示待核对。</p>}
    {!!extra.data?.missing.length && <p role="status" className="text-caption text-muted-foreground">Leader 行来源状态仅读回 {extra.data.statuses.length}/{missing.length} 项；未读回的行不用原始标题推定来源。</p>}
    {unnamed > 0 && <p role="status" className="text-caption text-muted-foreground">{unnamed} 个智能体的名称暂不可读；名称待核对，入口仍保留。</p>}
    {visible.length ? <ol className="flex flex-col divide-y divide-border">{visible.map(item => {
      const key = item.responsible.kind === "session" && item.responsible.id
        ? `${item.assignment?.targetKind === "external" ? "external" : "owned"}:${item.responsible.id}` : null;
      const presentation = leaderWorkItemPresentation(item, allStatuses[item.taskId],
        item.responsible.kind === "role" ? roleNames[item.responsible.id ?? ""] : undefined,
        key ? names[key]?.name ?? undefined : undefined, !!(key && names[key]?.describesKind));
      const status = phaseStatus[item.phase];
      return <li key={item.taskId} className="flex flex-col gap-1 py-2.5">
        <div className="flex flex-wrap items-center gap-2"><StatusTag tone={status.tone} indicatorTone={taskPhaseTone(item.phase)} label={status.label} />
          <a className="font-medium text-foreground hover:underline" href={href(projectId, "task", item.taskId)}>{presentation.title}</a>
          <span className="ml-auto text-caption text-muted-foreground">第 {item.version} 版</span></div>
        <p className="text-label text-text-secondary">{workItemNextStep(item)}</p>
        <p className="text-caption text-muted-foreground">{presentation.responsibility}{key && names[key]?.short ? ` · 标识 ${names[key]!.short}` : ""}
          {key && <> · <a className="text-primary hover:underline" href={sessionHref(projectId, key, actorId ? tableOrigin(projectId, actorId, undefined, { id: item.taskId, title: presentation.title }) : null)}>打开智能体</a></>}
          {item.plan?.priority ? ` · P${item.plan.priority}` : ""}{item.dependencies.length ? ` · ${item.dependencies.length} 项依赖` : ""}
          {item.plan?.dueAt ? ` · 截止 ${new Date(item.plan.dueAt).toLocaleString("zh-CN")}` : " · 截止未设置"}</p>
        <p className="text-caption text-muted-foreground">创建 {timingDate(item.timing?.createdAt)} · 当前阶段 {item.timing ? currentStageText(item.timing.current.stage, item.phase, timingStageLabel[item.timing.current.stage]) : "未知"} · 已历时 {timingDuration(item.timing?.current.elapsedMs)}</p>
        {item.review && <p className="text-caption text-muted-foreground">Leader {item.review.decision === "deferred" ? "已暂缓" : "已核对"}：{item.review.reason} · {new Date(item.review.at).toLocaleString("zh-CN")}</p>}
      </li>;
    })}</ol> : <p className="text-label text-muted-foreground">当前没有未关闭的工作。</p>}
    <p className="text-caption text-muted-foreground">按当前任务版本、分派、运行、交付、使用记录、依据复核和依赖得出；运行结束不等于验收。</p>
  </section>;
}

/** Which agents can still take acceptance work. Idle is not the same as able to accept. */
export function CapacitySummary({ projectId, overview, error, actorId }: {
  projectId: string; overview: AcceptanceOverviewView | null | undefined; error: string; actorId?: string | undefined;
}) {
  const capacity = Array.isArray(overview?.capacity) ? overview!.capacity : [];
  const names = useAgentNames(projectId, capacity.map(item => `owned:${item.sessionId}`));
  if (error) return <p role="status" className="text-label text-muted-foreground">容量暂未读回：{error}</p>;
  if (!overview) return <p role="status" className="text-label text-muted-foreground">正在读取阶段与容量…</p>;
  const ready = capacity.filter(item => item.readyForAcceptance).length;
  const idle = capacity.filter(item => item.persistedWorkIdle).length;
  const missing = capacity.filter(item => item.missingCapabilities.length > 0).length;
  return <section aria-label="阶段与验收容量" data-capacity="" className="flex flex-col gap-3">
    <h3 className="text-label font-semibold text-foreground">哪些阶段可以并行，谁还能接工作</h3>
    <PhaseCounts counts={overview.work?.counts} label="阶段计数" />
    <p className="text-label text-text-secondary">{capacity.length} 个智能体 · {ready} 个可接新验收 · {idle} 个已登记工作已清 · {missing} 个有能力缺项</p>
    {capacity.length ? <ul className="flex flex-col divide-y divide-border">{capacity.map(item => {
      const read = names[`owned:${item.sessionId}`];
      // While the name is being read nothing is concluded; a name the service generated is said by role and kind.
      const nameRead: NameRead = read?.name ? { state: "named", name: read.name }
        : read?.problem ? { state: "failed" } : { state: "reading" };
      const name = nameOnly("智能体", nameRead);
      return <li key={item.sessionId} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-label">
        <a className="font-medium text-foreground hover:underline" href={sessionHref(projectId, `owned:${item.sessionId}`, actorId ? tableOrigin(projectId, actorId) : null)}>{item.isLeader ? "Leader" : name}</a>
        <span className="text-caption text-muted-foreground">{item.tenure === "temporary" ? "临时" : "常驻"} · {item.persistedWorkIdle ? "已登记工作已清" : "仍在工作"} · 验收 {item.openAcceptance} · 消息 {item.pendingMessages} · 队列 {item.queueEntries}</span>
        {item.missingCapabilities.length > 0 && <FullIdentifiers rows={[{ label: "缺项原文", value: item.missingCapabilities.join("、"), text: true }]} />}
        <span className="text-caption">{item.readyForAcceptance ? "可接验收" : item.missingCapabilities.length ? `缺：${item.missingCapabilities.map(capabilityGapText).join("、")}` : "不可接验收"}</span>
      </li>;
    })}</ul> : <p className="text-label text-muted-foreground">当前没有可读取的智能体。</p>}
    <p className="text-caption text-muted-foreground">容量只说明已登记的工作已清；执行配置和消息授权仍按缺项单独核对。这里不会自动创建授权。</p>
  </section>;
}

/** The folded line for 排班: how many agents, how many are still working. */
export function teamSummary(overview: AcceptanceOverviewView | null | undefined, error: string): string {
  if (error) return "团队现在：暂未读回；谁还能接工作";
  if (!overview) return "团队现在：正在读取；谁还能接工作";
  const capacity = Array.isArray(overview.capacity) ? overview.capacity : [];
  const working = capacity.filter(item => !item.persistedWorkIdle).length;
  return `团队现在：${capacity.length} 个智能体，${working ? `${working} 个在跑` : "没有在跑的"}；谁还能接工作`;
}

export function ReconciliationDetails({ projectId, page, statuses, roleNames, error, actorId }: {
  projectId: string; page: LeaderWorkPage<LeaderWorkTask> | null; statuses: Record<string, WorkTaskStatus>; roleNames: Record<string, string | undefined>; error: string;
  actorId?: string | undefined;
}) {
  const overview = useProjectQuery(projectId, ["tasks", "acceptance-overview"], () => api().acceptanceOverview(projectId));
  // 排班用的那一块 (who can take more work) starts folded into one line saying the team as it is now; opened, it is unchanged.
  return <div className="flex flex-col gap-4">
    <CollapsibleRow summary={<span data-team-summary="">{teamSummary(overview.data, overview.error ? errorText(overview.error) : "")}</span>}>
      <CapacitySummary projectId={projectId} overview={overview.data} error={overview.error ? errorText(overview.error) : ""} actorId={actorId} />
    </CollapsibleRow>
    {page ? <CollapsibleRow summary={`查看全项目的 Leader 对账 · ${page.items.length} 项未关闭工作`}>
      <LeaderOverview projectId={projectId} page={page} statuses={statuses} roleNames={roleNames} actorId={actorId} />
    </CollapsibleRow> : error ? <p role="status" className="text-label text-muted-foreground">Leader 对账暂未读回：{error}</p> : null}
  </div>;
}
