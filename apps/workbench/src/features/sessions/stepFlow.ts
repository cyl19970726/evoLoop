// How the steps of a round read (drawing ChatSteps, list items 25–35): a command written once with how many times it ran, each kind of step with its
// own one-line point (exit code and time, +added −removed, what was searched), a tool call named in words, and a thought as one line between the
// steps it sits between. Pure functions, tested in step-flow.test.ts; nothing here reads the network or the DOM.
import type { WorkspaceEntry, WorkspaceReasoning, WorkspaceTool, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import { isFailedEntry, plainDuration, reasoningTextParts, toolKind, toolStepKind, toolStepParts, type ToolKind } from "./conversationPresentation";

/**
 * Fields the service adds to a step and a Turn with the second batch of the chat work (steps, files, searches, failure reasons). All optional: an
 * older service sends none of them, and a reader who may not open a step's details gets none either. The page says only what is there.
 */
export interface ToolExtras {
  files?: ReadonlyArray<{ path: string; kind?: string | null; movedTo?: string | null; added?: number | null; removed?: number | null; diff?: string | null }> | undefined;
  filesTruncated?: boolean | undefined;
  changeTotals?: { files: number; added: number; removed: number } | null | undefined;
  search?: { action?: string | null; query?: string | null; queries?: readonly string[] | null; url?: string | null; pattern?: string | null } | null | undefined;
  outputTail?: string | null | undefined;
  outputTruncated?: boolean | undefined;
}
export type ToolWithExtras = WorkspaceTool & ToolExtras;
export const extrasOf = (entry: WorkspaceTool): ToolWithExtras => entry as ToolWithExtras;

export interface TurnExtras {
  failure?: { category?: string | null; summary?: string | null; message?: string | null; httpStatus?: number | null; providerCode?: string | null } | null | undefined;
  changes?: { files: number; added: number; removed: number; truncated?: boolean; complete?: boolean } | null | undefined;
}
export const turnExtrasOf = (turn: WorkspaceTurn | undefined): TurnExtras => (turn ?? {}) as TurnExtras;

export { plainDuration } from "./conversationPresentation";

const count = (value: number | null | undefined) => typeof value === "number" && Number.isFinite(value) ? value : null;

/** The +added −removed of a step that changed files, from the totals the service sums or from the files it lists; null when neither says. */
export function changeCounts(entry: WorkspaceTool): { added: number; removed: number; files: number } | null {
  const extras = extrasOf(entry);
  const totals = extras.changeTotals;
  if (totals && count(totals.added) !== null && count(totals.removed) !== null) return { added: totals.added, removed: totals.removed, files: count(totals.files) ?? extras.files?.length ?? 0 };
  if (extras.files?.length && extras.files.some(file => count(file.added) !== null || count(file.removed) !== null))
    return { added: extras.files.reduce((sum, file) => sum + (count(file.added) ?? 0), 0), removed: extras.files.reduce((sum, file) => sum + (count(file.removed) ?? 0), 0), files: extras.files.length };
  return null;
}

/** What a search step searched for, when the service kept it: the words, else the pattern, else the address (without its query string). */
export function searchWords(entry: WorkspaceTool): string | null {
  const search = extrasOf(entry).search;
  if (!search) return null;
  const words = search.query?.trim() || search.queries?.map(item => item.trim()).filter(Boolean).join("、") || search.pattern?.trim() || search.url?.trim();
  return words || null;
}

const lastLines = (text: string, lines: number) => text.replace(/\s+$/, "").split("\n").slice(-lines).join("\n");
/** The newest lines a running command has printed, for the row that is running now; empty when none came through. */
export function runningTail(entry: WorkspaceTool, lines = 3): string {
  const tail = extrasOf(entry).outputTail;
  return tail ? lastLines(tail, lines) : "";
}

/** An MCP or project tool's own name ("evoloop/work_show", "mcp__evoloop__work_show") as words: the tool, and the server it belongs to. */
export function plainToolName(name: string): { title: string; server: string | null } {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const [server, tool] = mcp ? [mcp[1]!, mcp[2]!] : name.includes("/") ? [name.slice(0, name.indexOf("/")), name.slice(name.indexOf("/") + 1)] : [null, name];
  const spaced = tool.replace(/[_\-.]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim();
  return { title: spaced || name, server };
}

// The everyday tools in words (list item 28): what the tool's own name says it does to what. A name none of these fit keeps "调用" and its spaced name.
const toolNouns: Array<[RegExp, string]> = [
  [/^(work|task|tasks|issue|issues|ticket|tickets|todo)$/, "任务"], [/^(doc|docs|document|documents|page|pages|note|notes)$/, "文档"],
  [/^(message|messages|msg|chat|reply|replies|mail|email)$/, "消息"], [/^(session|sessions|agent|agents)$/, "智能体"], [/^(file|files|path)$/, "文件"],
  [/^(pr|prs|pull|pullrequest|pull_request)$/, "拉取请求"], [/^(comment|comments)$/, "评论"], [/^(web|url|site|webpage|browser)$/, "网页"],
  [/^(schedule|schedules|calendar|event|events)$/, "日程"], [/^(goal|goals|milestone|milestones|stage|stages)$/, "目标"],
  [/^(knowledge|wiki|memory|memories)$/, "知识"], [/^(repo|repos|repository)$/, "仓库"], [/^(commit|commits)$/, "提交"], [/^(branch|branches)$/, "分支"],
  [/^(image|images|picture|screenshot)$/, "图片"], [/^(user|users|member|members|person|people)$/, "人"], [/^(decision|decisions|question|questions)$/, "决定"],
];
const toolVerbs: Array<[RegExp, string]> = [
  [/^(show|get|read|view|fetch|open|describe|detail|details|inspect|lookup|look)$/, "查"], [/^(list|ls|all|browse)$/, "列出"],
  [/^(search|find|query|grep|lookup)$/, "搜"], [/^(create|add|new|make|open_new|register)$/, "新建"], [/^(update|edit|set|patch|change|modify|rename|move)$/, "改"],
  [/^(send|post|reply|notify|say|tell|publish)$/, "发"], [/^(delete|remove|rm|close|archive|cancel)$/, "删"], [/^(write|save|put|upload)$/, "写入"],
  [/^(run|exec|execute|start|trigger|invoke)$/, "运行"], [/^(answer|accept|approve|resolve)$/, "回答"],
];
/** A tool's name as a plain verb and noun ("work_show" → 查任务, "send_message" → 发消息), or null when the name says nothing this knows. */
export function toolVerb(name: string): string | null {
  const { title } = plainToolName(name);
  const words = title.toLowerCase().split(/\s+/).filter(Boolean);
  const verb = words.map(word => toolVerbs.find(([pattern]) => pattern.test(word))?.[1]).find(Boolean);
  const noun = words.map(word => toolNouns.find(([pattern]) => pattern.test(word))?.[1]).find(Boolean);
  if (verb && noun) return `${verb}${noun}`;
  if (noun === "网页" && !verb) return "看网页";
  if (verb === "搜" && !noun) return "搜索";
  return null;
}

/** What a tool call was asked, in words: an id-like argument as "任务 #1042" (the noun the tool works on), else its arguments as one line. */
export function callAsked(name: string, input: string | null | undefined): string | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const noun = (toolVerb(name) ?? "").replace(/^(查|列出|搜|新建|改|发|删|写入|运行|回答|看)/, "");
  const idKey = Object.keys(record).find(key => /^(id|taskId|task_id|number|ref|key|documentId|document_id|messageId|message_id|issue|pr)$/i.test(key));
  const id = idKey ? record[idKey] : undefined;
  if ((typeof id === "string" || typeof id === "number") && String(id).trim()) {
    const text = String(id).trim();
    const shown = /^\d+$/.test(text) ? `#${text}` : text.length > 16 ? `${text.slice(0, 8)}…` : text;
    return noun ? `${noun} ${shown}` : shown;
  }
  const query = ["query", "q", "keyword", "keywords", "text", "url", "path"].map(key => record[key]).find((value): value is string => typeof value === "string" && !!value.trim());
  return query ? `「${query.trim().slice(0, 80)}」` : null;
}

/** One row of the step list: one step, or the same step run several times in a row. */
export interface StepCluster {
  key: string;
  /** The steps it stands for, in order; one when nothing repeated. */
  entries: WorkspaceTool[];
  kind: ToolKind;
}

const sameWork = (a: WorkspaceTool, b: WorkspaceTool): boolean => {
  const left = toolStepParts(a), right = toolStepParts(b);
  return a.name === b.name && a.nativeKind === b.nativeKind && left.verb === right.verb && left.target === right.target
    && (a.preview ?? "") === (b.preview ?? "") && a.commandStart === b.commandStart && (searchWords(a) ?? "") === (searchWords(b) ?? "");
};
/** A step that is over and went well: only those merge (a failure, a step still running and one not confirmed each keep their own row). */
const mergeable = (entry: WorkspaceTool) => toolStepKind(entry) === "completed" && !isFailedEntry(entry) && (entry.exitCode === null || entry.exitCode === 0);

/** Steps in a row that did the same thing with the same result become one row; everything else keeps its own. A thought between two steps keeps them apart (`breakBefore`). */
export function stepClusters(entries: readonly WorkspaceTool[], breakBefore: ReadonlySet<string> = new Set()): StepCluster[] {
  const clusters: StepCluster[] = [];
  for (const entry of entries) {
    const last = clusters.at(-1);
    if (last && !breakBefore.has(entry.id) && mergeable(entry) && mergeable(last.entries[0]!) && sameWork(last.entries[0]!, entry)) { last.entries.push(entry); continue; }
    clusters.push({ key: entry.id, entries: [entry], kind: toolKind(entry) });
  }
  return clusters;
}

/** Whether a repeated cluster ended well and how long the runs took together: "全过 · 共 4 分 12 秒". */
export function clusterTail(cluster: StepCluster): string {
  const total = cluster.entries.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
  const time = plainDuration(total);
  return ["全过", time ? `共 ${time}` : null].filter(Boolean).join(" · ");
}

/**
 * The one point a step's row makes at its right end (drawing ChatSteps 1): a command its exit code and time, an edit what it added and removed,
 * a search how many results or nothing more, a tool call its time. A failed step leads with its exit code. Empty when the record says nothing.
 */
export function stepPoint(entry: WorkspaceTool): { text: string; added?: number; removed?: number } {
  const kind = toolKind(entry), time = plainDuration(entry.durationMs);
  const failed = isFailedEntry(entry);
  const exit = entry.exitCode !== null && (failed || entry.exitCode !== 0) ? `退出码 ${entry.exitCode}` : null;
  if (kind === "change") {
    const counts = changeCounts(entry);
    if (counts) return { text: time ?? "", added: counts.added, removed: counts.removed };
  }
  return { text: [exit, time].filter(Boolean).join(" · ") };
}

/** A step's words: what it did, with the point of it in front where the record gives one (what was searched for, how many files an edit touched). */
export function stepWords(entry: WorkspaceTool, mayReadOriginal: boolean): { verb: string; target: string | null; title: string } {
  const kind = toolKind(entry);
  const parts = toolStepParts(entry);
  if (kind === "web" || kind === "search") {
    const words = searchWords(entry);
    if (words) return { verb: kind === "web" ? "搜了" : "搜索", target: kind === "web" ? `「${words}」` : words, title: `${kind === "web" ? "搜了" : "搜索"}${words}` };
  }
  if (kind === "change") {
    const files = extrasOf(entry).files;
    if (files?.length) {
      const first = files[0]!.path.split("/").at(-1) ?? files[0]!.path;
      const target = files.length > 1 ? `${files.length} 个文件 · ${first} 等` : first;
      return { verb: "改了", target, title: `改了${target}` };
    }
  }
  if (kind === "other") {
    const { title, server } = plainToolName(entry.name);
    const plain = toolVerb(entry.name);
    if (plain) return { verb: plain, target: null, title: `${plain}${server ? `（${server} · ${title}）` : `（${title}）`}` };
    if (entry.name !== title || server) return { verb: "调用", target: title, title: `调用 ${title}${server ? `（${server}）` : ""}` };
  }
  void mayReadOriginal;
  return { verb: parts.verb, target: parts.target, title: parts.target ? `${parts.verb} ${parts.target}` : parts.verb };
}

/** A thought as one line between steps: how long it took when the records give both ends, and what it was about. Null when there is nothing to read. */
export interface ThoughtLine { id: string; seconds: number | null; label: string; body: string; running: boolean; entries: WorkspaceReasoning[] }

const firstSentence = (text: string): string => {
  const line = text.split("\n").map(item => item.trim()).find(Boolean) ?? "";
  const cut = line.search(/[。！？]|[.!?](\s|$)/);
  const sentence = cut > 0 ? line.slice(0, cut + 1) : line;
  return sentence.length > 48 ? `${sentence.slice(0, 47)}…` : sentence;
};

/**
 * Entries of one thought (the consecutive reasoning records) as the line it shows. `nextAt` is when the next thing happened: with the thought's own
 * start it gives the time spent. A thought nobody can read (encrypted, omitted, nothing in it) is not a line at all, so it takes no room.
 */
export function thoughtLine(entries: readonly WorkspaceReasoning[], nextAt: string | null): ThoughtLine | null {
  const readable = entries.filter(entry => entry.readable && entry.body.trim());
  const running = entries.some(entry => entry.state === "running" && entry.freshness === "live");
  if (!readable.length && !running) return null;
  const first = readable[0];
  const { title, body } = first ? reasoningTextParts(first.body) : { title: null, body: "" };
  const label = (title ?? firstSentence(body)).replace(/^[#*\s]+|[*\s]+$/g, "");
  const start = Date.parse(entries[0]!.occurredAt ?? ""), end = Date.parse(nextAt ?? "");
  const seconds = Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.max(1, Math.round((end - start) / 1000)) : null;
  return { id: entries[0]!.id, seconds, label, body: readable.map(entry => entry.body).join("\n\n"), running, entries: [...entries] };
}

export type FlowItem = { kind: "step"; cluster: StepCluster } | { kind: "thought"; thought: ThoughtLine };

/**
 * The steps and the thoughts between them in the order the records give them. `thoughts` holds the reasoning that came right before a step (keyed by that
 * step's id). A thought has the time of the step that follows it as its end.
 */
export function flowItems(entries: readonly WorkspaceTool[], thoughts: ReadonlyMap<string, readonly WorkspaceReasoning[]>): FlowItem[] {
  const items: FlowItem[] = [];
  const done = new Set<string>();
  for (const cluster of stepClusters(entries, new Set(thoughts.keys()))) {
    const before = thoughts.get(cluster.entries[0]!.id);
    if (before?.length && !done.has(before[0]!.id)) {
      done.add(before[0]!.id);
      const line = thoughtLine(before, cluster.entries[0]!.occurredAt);
      if (line) items.push({ kind: "thought", thought: line });
    }
    items.push({ kind: "step", cluster });
  }
  return items;
}

/** A reasoning group standing on its own (no step after it): its line, ended by the entry after it when there is one. */
export const lonelyThought = (entries: readonly WorkspaceReasoning[], next: WorkspaceEntry | undefined): ThoughtLine | null => thoughtLine(entries, next?.occurredAt ?? null);
