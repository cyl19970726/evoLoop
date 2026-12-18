// The words of the agent page's conversation flow. The native source describes tools, plans and notices in English
// for the agent (“Read file src/a.ts”, “Plan”, “Context compacted”); the page says the same thing in Chinese and
// only claims what the entries prove. Pure functions, tested in session-conversation-presentation.test.ts.
import type { SessionResult } from "@evoloop/contracts/session-observation";
import type { WorkspaceAuthor, WorkspaceEntry, WorkspaceRecord, WorkspaceState, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import { actorText } from "../../shared/actorPresentation";

/**
 * Who wrote an entry, as the page says it. The service labels a person by their actor ID and an agent by its own
 * title: a person is said as every page says who recorded something (actorText: an account name, 未登记名称的身份,
 * 自动执行方), an agent by the name the page gives it (`agentName`, agentDisplayName), never by a generated title.
 */
export function entryAuthorText(author: WorkspaceAuthor, agentName: string, me?: string): string {
  if (author.kind === "actor") return actorText(author.id ?? author.label, me);
  if (author.kind === "session") return agentName;
  return author.label.trim() || "发送者未确认";
}

export const entryStateLabel: Record<WorkspaceState, string> = {
  pending: "待处理", running: "进行中", completed: "已完成", failed: "失败", interrupted: "已中断", declined: "已拒绝", unknown: "状态未确认",
};
const failedStates: readonly WorkspaceState[] = ["failed", "interrupted", "declined"];
export const isFailedEntry = (entry: { state: WorkspaceState }) => failedStates.includes(entry.state);

const toolNames: Record<string, string> = {
  Command: "执行命令", "Read file": "读取文件", "List files": "列出文件", Search: "搜索", "Web search": "网页搜索",
  "File change": "修改文件", "Agent collaboration": "智能体协作", "Tool result": "工具结果", Tool: "工具",
  // The names Claude's own tools carry.
  Bash: "执行命令", Read: "读取文件", Glob: "列出文件", Grep: "搜索", Edit: "修改文件", Write: "写入文件", MultiEdit: "修改文件", NotebookEdit: "修改笔记本",
  WebSearch: "网页搜索", WebFetch: "读取网页", TodoWrite: "更新待办",
};
/** A tool's name in Chinese; names the native source does not translate (an MCP server/tool) stay as they are. */
export function toolLabel(name: string): string {
  return toolNames[name] ?? name;
}

/** One step's line: what the tool did, in Chinese, with paths and MCP names kept as they are. */
export function toolStepText(entry: Pick<WorkspaceTool, "name" | "summary" | "nativeKind">): string {
  const summary = entry.summary.trim();
  const rewrite: Array<[RegExp, (rest: string) => string]> = [
    [/^Read file\s*(.*)$/, rest => rest ? `读取 ${rest}` : "读取文件"],
    [/^List files(?: in)?\s*(.*)$/, rest => rest ? `列出 ${rest}` : "列出文件"],
    [/^Search(?: in)?\s*(.*)$/, rest => rest ? `搜索 ${rest}` : "搜索"],
    [/^Changed\s+(.*)$/, rest => `修改 ${rest}`],
  ];
  if (!summary || summary === entry.name) return toolLabel(entry.name);
  // A command made of several actions is listed as “Read file a, Search in b”.
  const parts = summary.split(/,\s(?=Read file|List files|Search|Command)/);
  const words = parts.map(part => {
    for (const [pattern, say] of rewrite) { const match = pattern.exec(part.trim()); if (match) return say(match[1] ?? ""); }
    return toolNames[part.trim()] ?? part.trim();
  });
  // A tool of no known kind (a project or MCP tool) keeps its own name in front of what it reports.
  return toolKind(entry) === "other" && !toolNames[entry.name] ? `${entry.name}：${words.join("，")}` : words.join("，");
}

export type ToolKind = "command" | "read" | "list" | "search" | "change" | "web" | "other";
/** What kind of step a tool call is, from the name and native kind the record gives. */
export function toolKind(entry: Pick<WorkspaceTool, "name" | "nativeKind">): ToolKind {
  if (entry.name === "Read file" || entry.name === "Read") return "read";
  if (entry.name === "List files" || entry.name === "Glob") return "list";
  if (entry.name === "Search" || entry.name === "Grep") return "search";
  if (entry.nativeKind === "fileChange" || entry.name === "File change" || ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(entry.name)) return "change";
  if (entry.nativeKind === "webSearch" || entry.name === "Web search" || entry.name === "WebSearch" || entry.name === "WebFetch") return "web";
  if (entry.nativeKind === "commandExecution" || entry.name === "Command" || entry.name === "Bash") return "command";
  return "other";
}
/**
 * A step as the activity card's row reads it: the verb, and the path or command it worked on in monospace when the record names one.
 * Several actions of one kind ("Read file a, Read file b") share the verb; mixed actions, or a step that names no target, keep the
 * whole line (toolStepText) as the verb. A command's own text is not in the record's summary, so a command row has no target.
 */
export function toolStepParts(entry: Pick<WorkspaceTool, "name" | "summary" | "nativeKind">): { kind: ToolKind; verb: string; target: string | null } {
  const kind = toolKind(entry);
  const text = toolStepText(entry);
  const summary = entry.summary.trim();
  const parts = summary.split(/,\s(?=Read file|List files|Search|Command)/).map(part => part.trim());
  const patterns: Array<[RegExp, string]> = [[/^Read file\s+(.+)$/, "读取"], [/^List files(?: in)?\s+(.+)$/, "列出"], [/^Search(?: in)?\s+(.+)$/, "搜索"], [/^Changed\s+(.+)$/, "修改"]];
  const read = parts.map(part => { for (const [pattern, verb] of patterns) { const match = pattern.exec(part); if (match) return { verb, target: match[1]!.trim() }; } return null; });
  if (summary && read.every(Boolean) && new Set(read.map(item => item!.verb)).size === 1)
    return { kind, verb: read[0]!.verb, target: read.map(item => item!.target).join(", ") };
  return { kind, verb: text, target: null };
}

const kindPhrase: Record<ToolKind, (count: number) => string> = {
  command: count => `执行了 ${count} 个指令`, read: count => `读了 ${count} 个文件`, list: count => `列出 ${count} 次目录`,
  search: count => `搜索 ${count} 次`, change: count => `改了 ${count} 处文件`, web: count => `网页搜索 ${count} 次`,
  other: count => `用了 ${count} 个别的工具`,
};

/** The one muted line a folded tool group shows, for example 执行了 5 个指令、读了 3 个文件. */
export function toolGroupSummary(entries: readonly Pick<WorkspaceTool, "name" | "nativeKind">[]): string {
  const counts = new Map<ToolKind, number>();
  for (const entry of entries) counts.set(toolKind(entry), (counts.get(toolKind(entry)) ?? 0) + 1);
  const order: ToolKind[] = ["command", "read", "list", "search", "change", "web", "other"];
  return order.filter(kind => counts.has(kind)).map(kind => kindPhrase[kind](counts.get(kind)!)).join("、") || "没有工具活动";
}

/** After the summary: still running (only when the connection is live) and failures. */
export function toolGroupStatus(entries: readonly Pick<WorkspaceTool, "state" | "freshness">[]): string {
  const running = entries.some(entry => entry.state === "running" && entry.freshness === "live");
  const unconfirmed = entries.some(entry => entry.state === "running" && entry.freshness !== "live");
  const failures = entries.filter(isFailedEntry).length;
  const unknown = entries.filter(entry => entry.state === "unknown").length;
  const pending = entries.filter(entry => entry.state === "pending").length;
  return [running && "，正在进行", unconfirmed && "，上次进行中的一项当前待核对", failures > 0 && `，${failures} 项失败或中断`,
    unknown > 0 && `，${unknown} 项结果未确认`, pending > 0 && `，${pending} 项待处理`].filter(Boolean).join("");
}

/**
 * How a tool row is drawn: the one mapping from the entry's state to the step state the UI shows. Completed alone is a check; failed (and
 * interrupted, declined) is an X; running is a spinner only while the read is live; a running tool of an old read is stale, one whose result
 * was never recorded is unknown, one not started is pending. None of the last three is ever drawn as a success.
 */
export function toolStepKind(entry: Pick<WorkspaceTool, "state" | "freshness">): "completed" | "failed" | "running" | "unknown" | "pending" | "stale" {
  if (isFailedEntry(entry)) return "failed";
  if (entry.state === "running") return entry.freshness === "live" ? "running" : "stale";
  if (entry.state === "unknown") return "unknown";
  if (entry.state === "pending") return "pending";
  return "completed";
}

/**
 * Items of an owned-native-history trace page: an item still "inProgress" on a page whose Turn has ended (completed, failed, interrupted) was never
 * given its result by the source, so it is shown as unconfirmed, not as in progress. Same rule as settleEndedTools, for the activity feed's trace.
 */
export function settleTraceItems<T extends { status: string | null }>(items: readonly T[], turnStatus: string | null | undefined): T[] {
  if (!turnStatus || !["completed", "failed", "interrupted"].includes(turnStatus)) return [...items];
  return items.map(item => item.status !== null && ["inProgress", "in_progress", "running"].includes(item.status) ? { ...item, status: "unconfirmed" } : item);
}

/** A step's state on the right of its row; a running step from an older read is not presented as running. */
export function toolStepState(entry: Pick<WorkspaceTool, "state" | "freshness" | "durationMs">): string {
  const state = entry.state === "running" && entry.freshness !== "live" ? "上次进行中，当前待核对"
    : entry.state === "unknown" ? "结果未确认（没有记下它的结果）" : entryStateLabel[entry.state];
  const time = toolDuration(entry.durationMs);
  return time ? `${state} · ${time}` : state;
}

/** "12.345 秒" is not how a person says it: 0.4 秒, 1.2 秒, 38 秒, 4 分 12 秒, 1 小时 5 分. */
export function plainDuration(durationMs: number | null | undefined): string | undefined {
  if (durationMs === null || durationMs === undefined || !(durationMs > 0)) return undefined;
  const seconds = durationMs / 1000;
  if (seconds < 10) return `${Math.round(seconds * 10) / 10} 秒`;
  if (seconds < 60) return `${Math.round(seconds)} 秒`;
  const minutes = Math.floor(seconds / 60), rest = Math.round(seconds - minutes * 60);
  if (minutes < 60) return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`;
  const hours = Math.floor(minutes / 60), left = minutes - hours * 60;
  if (hours >= 24) return "超过 1 天";
  return left ? `${hours} 小时 ${left} 分` : `${hours} 小时`;
}

export const toolDuration = (durationMs: number | null): string | undefined => plainDuration(durationMs);

/** Codex commonly supplies a bold Markdown heading on its own line. Preserve text with no explicit heading as prose. */
export function reasoningTextParts(source: string): { title: string | null; body: string } {
  const match = /^(?:\*\*(.+?)\*\*|#{1,6}[ \t]+(.+?))[ \t]*(?:\r?\n|$)/.exec(source.trimStart());
  return match ? { title: (match[1] ?? match[2])!, body: source.trimStart().slice(match[0].length).trim() } : { title: null, body: source };
}

/** Folded, a group keeps in sight what must not be folded: every failure, the step running now, the step being read. */
export function pinnedToolIds(entries: readonly Pick<WorkspaceTool, "id" | "state" | "freshness">[], selectedId: string | null = null): Set<string> {
  const pinned = new Set(entries.filter(isFailedEntry).map(entry => entry.id));
  const running = [...entries].reverse().find(entry => entry.state === "running" && entry.freshness === "live");
  if (running) pinned.add(running.id);
  if (selectedId && entries.some(entry => entry.id === selectedId)) pinned.add(selectedId);
  return pinned;
}

const noticeLabels: Record<string, string> = {
  Plan: "执行计划", Image: "看了图片", "Image generation": "生成图片", "Subagent activity": "子智能体活动", Wait: "等待",
  "未核对的原生输入": "这条输入的来源还在核对", "Context compacted": "上下文已压缩", "Review started": "开始审查", "Review ended": "审查结束", "Unsupported native item": "暂不支持显示的原生条目",
};
/** A record's heading (a plan, a notice from the native source) in Chinese. */
export function recordLabel(label: string): string {
  return noticeLabels[label] ?? label;
}

const detailReasons: Record<string, string> = {
  "Native source did not provide original tool evidence.": "来源没有提供原始工具详情。",
  "Original detail is unsupported for this native tool kind.": "这类工具暂不支持读取原始详情。",
};
export function toolDetailReason(reason: string | null): string {
  return reason ? detailReasons[reason] ?? "来源没有提供原始工具详情。" : "来源没有提供原始工具详情。";
}

export type TodoStatus = "done" | "active" | "todo";
/** The structured plan the native source writes as “1. [inProgress] 步骤”: its steps, or null when the body is not one. */
export function planSteps(body: string): Array<{ text: string; status: TodoStatus }> | null {
  const steps: Array<{ text: string; status: TodoStatus }> = [];
  for (const line of body.split("\n")) {
    const match = /^\d+\.\s\[(pending|inProgress|completed|unknown)\]\s(.+)$/.exec(line.trim());
    if (match) steps.push({ text: match[2]!, status: match[1] === "completed" ? "done" : match[1] === "inProgress" ? "active" : "todo" });
  }
  return steps.length ? steps : null;
}
/** The explanation above a plan's steps, if any. */
export function planExplanation(body: string): string {
  return body.split("\n").filter(line => !/^\d+\.\s\[(pending|inProgress|completed|unknown)\]\s/.test(line.trim())).join("\n").trim();
}

/** The latest plan entry of the given Turn, for the checklist above the composer. */
export function latestPlan(entries: readonly WorkspaceEntry[], turnId: string | null): WorkspaceRecord | null {
  const plans = entries.filter((entry): entry is WorkspaceRecord => entry.kind === "plan" && (!turnId || entry.turnId === turnId));
  return plans.at(-1) ?? null;
}

/** 1 分 04 秒, 45 秒, 2 小时 3 分, 超过 1 天 (a clock past a day says no more: the start was missed, not a day of work); unknown or negative time says nothing. */
export function elapsedText(startedAt: string | null, now: number): string | null {
  if (!startedAt) return null;
  const seconds = Math.floor((now - Date.parse(startedAt)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${String(seconds % 60).padStart(2, "0")} 秒`;
  if (minutes >= 24 * 60) return "超过 1 天";
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** The live status line: what the running turn does now, from its running tool or its latest public text. */
export function liveStatusText(currentTool: Pick<WorkspaceTool, "name" | "summary" | "nativeKind"> | null, replying: boolean): string {
  if (!currentTool) return replying ? "正在回复" : "正在处理";
  const kind = toolKind(currentTool);
  if (kind === "other") return `正在使用 ${toolLabel(currentTool.name)}`;
  if (kind === "command" && currentTool.name !== "Command") return `正在执行 ${currentTool.name}`;
  const text = toolStepText(currentTool);
  // A command's own words (pnpm test:e2e) read after 执行, not glued to 正在.
  return /^[\u4e00-\u9fff]/.test(text) ? `正在${text}` : `正在执行 ${text}`;
}

/** A delivery the business-node read found, as the turn summary needs it (Task 13518ac6). */
export interface DeliveryFact { taskId: string; deliveryId: string; number: number; label: string; at: string }
export interface TurnSummaryLine {
  produced: string; delivered?: string; next?: string;
  /** The delivery this turn made, from the records: lets the line link to it. */
  delivery?: DeliveryFact;
  /** A work turn that ended with no delivery of its Task inside it, said as such. */
  noDelivery?: true;
  /** The turn did not end well: the line then carries ways forward (让它接着做, 问它为什么, 看失败的那一步). */
  ended?: "failed" | "interrupted";
  /** The first step of the turn that failed, for 看失败的那一步. */
  failedStep?: string;
}

/**
 * The line that closes a finished turn: what its tools did, a delivery the records tie to its task within the turn,
 * and who moves next when the records say so (a failure, an interruption, an unanswered question). Nothing is
 * claimed for a turn still running or of unknown outcome. Keyed by the id of the turn's last entry.
 */
export function turnSummaries(entries: readonly WorkspaceEntry[], turns: readonly WorkspaceTurn[], results: readonly SessionResult[],
  waitingTurnIds: ReadonlySet<string> = new Set(), deliveries: readonly DeliveryFact[] | null = null): Map<string, TurnSummaryLine> {
  const lines = new Map<string, TurnSummaryLine>();
  for (const turn of turns) {
    if (!["completed", "failed", "interrupted"].includes(turn.state)) continue;
    const own = entries.filter(entry => entry.turnId === turn.id);
    const last = own.at(-1);
    if (!last) continue;
    const tools = own.filter((entry): entry is WorkspaceTool => entry.kind === "tool");
    const failures = tools.filter(isFailedEntry).length;
    const produced = tools.length ? `${toolGroupSummary(tools)}${failures ? `，${failures} 项失败或中断` : ""}` : "没有工具活动";
    const taskId = turn.origin?.taskId ?? null;
    // A delivery belongs to this turn only when it was submitted between the turn's start and its end; without both
    // times nothing is claimed (every turn of a task would otherwise "deliver" its latest result).
    const timed = !!taskId && !!turn.startedAt && !!turn.completedAt;
    let delivered: string | undefined, made: DeliveryFact | undefined, noDelivery = false;
    if (deliveries !== null) {
      // The business nodes were read: a work turn (one a Run started) says what it delivered, or that it delivered nothing; a reply turn says neither.
      if (turn.origin?.kind === "run" && timed) {
        made = deliveries.filter(item => item.taskId === taskId && item.at >= turn.startedAt! && item.at <= turn.completedAt!).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
        if (made) delivered = `交付了第 ${made.number} 份（${made.label}）`; else { noDelivery = true; delivered = "这一轮没有交付"; }
      }
    } else if (timed) {
      // Not read (or the read failed): the weaker reading from the results on the page, and no claim that nothing was delivered.
      const result = results.filter(item => item.taskId === taskId && item.submittedAt >= turn.startedAt! && item.submittedAt <= turn.completedAt!)
        .sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)).at(-1);
      if (result) delivered = `交付了「${result.taskTitle}」`;
    }
    const delivers = made !== undefined || (deliveries === null && delivered !== undefined);
    const next = waitingTurnIds.has(turn.id) ? "下一步等你回答"
      : turn.state === "failed" ? "这一轮失败，等你核对"
        : turn.state === "interrupted" ? "这一轮已中断，等你决定是否继续"
          : delivers ? "下一步等验收者核对交付与使用" : undefined;
    const failedStep = tools.find(isFailedEntry)?.id;
    lines.set(last.id, { produced, ...(turn.state !== "completed" ? { ended: turn.state as "failed" | "interrupted" } : {}), ...(failedStep ? { failedStep } : {}), ...(delivered ? { delivered } : {}), ...(made ? { delivery: made } : {}), ...(noDelivery ? { noDelivery: true as const } : {}), ...(next ? { next } : {}) });
  }
  return lines;
}

/** Token count for display; null stays unknown, never zero. */
const tokenCount = (value: number | null | undefined): string | null => typeof value === "number" ? value.toLocaleString("zh-CN") : null;
/** One Turn's reasoning tokens as the native source reported them. */
export function turnReasoningTokensText(usage: WorkspaceTurn["usage"]): string {
  if (!usage) return "推理 token：原生未报告";
  if (usage.complete === false) return "推理 token 未知（没有观察到这一轮的起点，读数不完整）";
  const reasoning = tokenCount(usage.reasoningOutputTokens), output = tokenCount(usage.outputTokens);
  const source = usage.source === "claude-result" ? "Claude 结果用量" : "Codex 用量事件";
  return `推理 token ${reasoning ?? "原生未报告"}${output ? ` / 输出 ${output}` : ""}（${source}）`;
}
/** A short, stable label for the Turn a reasoning group belongs to. */
export function turnLabel(turnId: string | null, startedAt: string | null | undefined): string {
  if (!turnId) return "回合未标明";
  const time = startedAt ? new Date(startedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) : null;
  return `回合 ${turnId.slice(0, 8)}${time ? ` · ${time} 开始` : ""}`;
}
export const reasoningSourceLabel: Record<"summary" | "raw" | "thinking" | "none", string> = {
  summary: "推理摘要", raw: "原生推理文字", thinking: "思考内容", none: "不可显示",
};

/**
 * 最近读过的文件 (the drawing's AgentE, last rows of 它能用的资料): the files the tool steps already read back in this conversation say they read, newest
 * first, each once, at most `limit`. Only what this conversation's read shows: it is not the agent's whole history, so the panel says 这段对话里.
 */
export function recentReadFiles(entries: readonly WorkspaceEntry[], limit = 3): { path: string; at: string | null }[] {
  const seen = new Set<string>();
  const files: { path: string; at: string | null }[] = [];
  for (const entry of [...entries].reverse()) {
    if (entry.kind !== "tool" || entry.state === "failed") continue;
    const parts = toolStepParts(entry);
    if (parts.verb !== "读取" || !parts.target) continue;
    for (const path of parts.target.split(", ").map(item => item.trim()).filter(Boolean)) {
      if (seen.has(path)) continue;
      seen.add(path);
      files.push({ path, at: entry.occurredAt });
      if (files.length >= limit) return files;
    }
  }
  return files;
}
