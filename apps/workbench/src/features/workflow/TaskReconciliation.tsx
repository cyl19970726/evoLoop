// 排班 at the end of the task list (tasks.md 列表页): which agents can still take acceptance work, folded into one line saying the team as it
// is now; and the agent names the list's rows show.
import type React from "react";
import { useQueries } from "@tanstack/react-query";
import type { AcceptanceOverviewView } from "@evoloop/contracts/acceptance-relay";
import { Badge, Button, StatusTag, cn } from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { agentDisplayName, agentNameCollisions, agentNameIsGenerated } from "../../shared/agentNamePresentation";
import { agentNameKey, readAgent } from "../../shared/agentRead";
import { queryKeys } from "../../shared/query";
import { capabilityGapText } from "../../shared/capabilityPresentation";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { taskPhaseTone } from "./taskListPresentation";
import { tableOrigin } from "./taskOrigin";
import { phaseOrder, phaseStatus } from "../../shared/taskStatus";
import { sessionHref } from "../sessions";
import { nameOnly, type NameRead } from "../../shared/workPresentation";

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

/** The folded line for 排班: how many agents, how many still hold registered work (which is not the same as running: a held agent holds work and runs nothing). */
export function teamSummary(overview: AcceptanceOverviewView | null | undefined, error: string): string {
  if (error) return "团队现在：暂未读回；谁还能接工作";
  if (!overview) return "团队现在：正在读取；谁还能接工作";
  const capacity = Array.isArray(overview.capacity) ? overview.capacity : [];
  const working = capacity.filter(item => !item.persistedWorkIdle).length;
  return `团队现在：${capacity.length} 个智能体，${working ? `${working} 个手上有活` : "手上都没活"}；谁还能接工作`;
}
