// What a step shows when it is opened (drawing ChatSteps 2–4): a command written once with its exit code and time before its output, an edit as the
// files it touched with red and green lines, a tool call as what it was asked and what it gave back with the raw data put away. A thought is one
// line that opens on click (ChatSteps 5). The tool's printed output keeps the three views of list item 3 and gains a wrap switch and a copy (23).
import { useState, type ReactNode } from "react";
import { Brain, Code2 } from "lucide-react";
import type { WorkspaceReasoning, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { Button, CollapsibleRow, Icon, Segmented, SegmentedItem, cn } from "@evoloop/ui";
import { textKey, useReader } from "../../shared/ui/readerContext";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { bandTables, readingBase } from "../../shared/ui/readingProse";
import { isFailedEntry, toolKind } from "./conversationPresentation";
import { callAsked, extrasOf, plainDuration, plainToolName, searchWords, toolVerb, type ThoughtLine } from "./stepFlow";

const lineAction = "text-caption";
const prose = cn(readingBase, bandTables, "text-small text-text-secondary");

/** A thought's one line: the brain, how long it took (when known) and what it was about. */
export function thoughtWords(thought: ThoughtLine, nowMs: number): string {
  const seconds = thought.running && thought.seconds === null
    ? Math.max(1, Math.round((nowMs - Date.parse(thought.entries[0]?.occurredAt ?? "")) / 1000)) : thought.seconds;
  const time = seconds !== null && Number.isFinite(seconds) ? plainDuration(seconds * 1000) : null;
  const head = thought.running ? `正在想${time ? ` ${time}` : ""}` : time ? `想了 ${time}` : "想了一下";
  return thought.label ? `${head} · ${thought.label}` : head;
}

/** What a thought said, opened: the text as the source gave it. */
export function ThoughtBody({ thought, projectId }: { thought: ThoughtLine; projectId: string }) {
  return <div className="flex min-w-0 flex-col gap-2 border-l-2 border-border pl-3" data-thought-body="">
    {thought.entries.filter(entry => entry.readable && entry.body.trim()).map(entry => <div key={entry.id} className={prose}>
      <MarkdownBody tables="band" source={entry.body} identity={`workspace-reasoning-${entry.id}`} projectId={projectId} topHeading={4} />
    </div>)}
  </div>;
}

/** A thought that stands alone (no step after it in its group): one line, open on click. */
export function ThoughtLineView({ thought, projectId, nowMs, entryId }: { thought: ThoughtLine; projectId: string; nowMs: number; entryId: string }) {
  return <article aria-label="思考过程" className="workspace-reasoning min-w-0 pl-[38px] text-small" data-workspace-entry={entryId} data-thought="">
    <CollapsibleRow summary={<span className="inline-flex min-w-0 items-center gap-2 text-text-secondary"><Brain aria-hidden="true" className="size-3.5 shrink-0" /><span className="min-w-0 truncate">{thoughtWords(thought, nowMs)}</span></span>}>
      <ThoughtBody thought={thought} projectId={projectId} />
    </CollapsibleRow>
  </article>;
}

export const ThoughtIcon = () => <Brain aria-hidden="true" className="size-4" />;

const LONG = 3200;
const TAIL_LINES = 40;
const TAIL_CHARS = 1200;

/** What a step printed, in the views a person looks for: what went wrong, everything it printed, and (when the command is not shown above) the command. */
export function ToolDetailTabs({ detail, failed, withCommand = true, onAsk, title }: {
  detail: NonNullable<WorkspaceTool["detail"]>; failed: boolean; withCommand?: boolean; onAsk?: ((text: string) => void) | undefined;
  /** What the step was (its command), for the tab a whole output opens as in the reading column. */
  title?: string | undefined;
}) {
  const reader = useReader();
  const output = detail.output ?? "";
  // The service's own error text when it gave one, else the end of the output (where a failing command says why).
  const errorText = detail.error?.trim() || (failed ? output.trim().split("\n").slice(-30).join("\n") : "");
  const tabs = [
    ...(errorText ? [{ id: "error", label: "错误", text: errorText }] : []),
    ...(output ? [{ id: "output", label: "全部输出", text: output }] : []),
    ...(withCommand && detail.input ? [{ id: "input", label: "它运行的命令", text: detail.input }] : []),
  ];
  const [tab, setTab] = useState(tabs[0]?.id ?? "");
  const [copied, setCopied] = useState(false);
  const [all, setAll] = useState(false);
  const [wrap, setWrap] = useState(true);
  const current = tabs.find(item => item.id === tab) ?? tabs[0];
  if (!current) return null;
  // A long output opens at its end (where a command says how it went), with how much came before one click away; the whole of it is there on request.
  const lines = current.text.split("\n");
  const long = current.text.length > LONG || lines.length > TAIL_LINES;
  const tail = long && !all ? lines.slice(-TAIL_LINES).join("\n").slice(-TAIL_CHARS) : current.text;
  const hidden = long && !all ? Math.max(0, lines.length - tail.split("\n").length) : 0;
  const copy = async () => {
    try { await navigator.clipboard.writeText(current.text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* the text stays selectable */ }
  };
  return <div className="flex min-w-0 flex-col gap-2" data-tool-detail="">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {tabs.length > 1 ? <Segmented role="tablist" aria-label="这一步的内容" ground="card">
        {tabs.map(item => <SegmentedItem key={item.id} role="tab" selected={item.id === current.id} onClick={() => setTab(item.id)} className="px-2.5 text-label" data-detail-tab={item.id}>{item.label}</SegmentedItem>)}
      </Segmented> : <span className="text-label font-medium text-text-secondary">{current.label}</span>}
      <span className="flex items-center gap-1">
        <Button variant="ghost" size="compact" aria-pressed={wrap} onClick={() => setWrap(value => !value)} data-detail-wrap="">{wrap ? "不换行" : "自动换行"}</Button>
        <Button variant="ghost" size="compact" onClick={() => void copy()} data-detail-copy="">{copied ? "已复制" : "复制"}</Button>
        {reader && current.id === "output" && <Button variant="ghost" size="compact" data-detail-reader=""
          onClick={() => reader.open({ kind: "output", key: textKey("output", current.text), title: `${(title ?? "").split("\n")[0]!.slice(0, 80) || "这一步"} 的全部输出`, text: current.text })}>
          <Icon name="panel-right" size={14} />在右边开全部</Button>}
        {current.id === "error" && onAsk && <Button variant="secondary" size="compact" onClick={() => onAsk(`这一步出错了：\n\n${current.text.slice(0, 3000)}\n\n请看一下是什么原因，该怎么办。`)} data-detail-ask="">把这段错误发给它</Button>}
      </span>
    </div>
    {long && !all && <Button variant="link" className={cn(lineAction, "self-start font-mono")} aria-expanded={false} onClick={() => setAll(true)} data-output-before="">{hidden > 0 ? `… 前 ${hidden} 行 · 展开` : "… 前面还有内容 · 展开"}</Button>}
    <pre key={current.id} className={cn("max-h-[42vh] animate-in fade-in-0 overflow-auto rounded-md bg-muted p-3 font-mono text-caption text-foreground duration-150 motion-reduce:animate-none",
      wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")}>{tail}</pre>
    {long && all && <Button variant="link" className={lineAction} aria-expanded onClick={() => setAll(false)}>只看最后几行</Button>}
  </div>;
}

/** The chips under a command: its exit code and how long it took. */
function Chips({ entry }: { entry: WorkspaceTool }) {
  const time = plainDuration(entry.durationMs);
  const exit = entry.exitCode;
  return <span className="flex flex-wrap items-center gap-2 text-caption tabular-nums">
    {exit !== null && <span data-exit-chip={exit === 0 ? "ok" : "bad"} className={cn("rounded-sm px-1.5 py-0.5", exit === 0 ? "bg-done-soft text-done" : "bg-danger-soft text-destructive")}>退出码 {exit}</span>}
    {time && <span className="text-muted-foreground">{time}</span>}
  </span>;
}

function CommandDetail({ entry, detail, onAsk }: { entry: WorkspaceTool; detail: NonNullable<WorkspaceTool["detail"]>; onAsk?: ((text: string) => void) | undefined }) {
  return <div className="flex min-w-0 flex-col gap-2" data-command-detail="">
    <div className="flex min-w-0 items-start justify-between gap-3">
      {detail.input ? <code className="min-w-0 whitespace-pre-wrap font-mono text-caption text-foreground [overflow-wrap:anywhere]" data-command-line=""><span className="text-muted-foreground">$ </span>{detail.input}</code> : <span />}
      <Chips entry={entry} />
    </div>
    <ToolDetailTabs detail={detail} failed={isFailedEntry(entry)} withCommand={false} onAsk={onAsk} title={detail.input ?? entry.summary} />
  </div>;
}

/** One file an edit touched, with what could be told of its change. */
export interface FileChange { path: string; kind: string | null; movedTo: string | null; added: number | null; removed: number | null; diff: string | null }

const diffCounts = (diff: string) => {
  let added = 0, removed = 0;
  for (const line of diff.split("\n")) { if (line.startsWith("+") && !line.startsWith("+++")) added++; else if (line.startsWith("-") && !line.startsWith("---")) removed++; }
  return { added, removed };
};

/** What a step's recorded input holds in the shape of a list of files (path + diff), tolerating the few shapes the native sources write. */
function recordedFiles(raw: string | null | undefined): FileChange[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" && Array.isArray((parsed as { changes?: unknown }).changes) ? (parsed as { changes: unknown[] }).changes : [];
    return list.flatMap(item => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const path = [record.path, record.file, record.filePath, record.file_path].find((value): value is string => typeof value === "string");
      if (!path) return [];
      const diff = [record.diff, record.patch, record.unified_diff].find((value): value is string => typeof value === "string") ?? null;
      const counts = diff ? diffCounts(diff) : null;
      return [{ path, kind: typeof record.kind === "string" ? record.kind : typeof record.type === "string" ? record.type : null, movedTo: typeof record.movePath === "string" ? record.movePath : null,
        added: counts?.added ?? null, removed: counts?.removed ?? null, diff }];
    });
  } catch { return []; }
}

/**
 * The files of an edit step: the list the service gives (with the counts it summed), and for each the lines of its change from the service when it
 * sent them, else from the step's recorded input when that holds them. A step the service listed nothing for shows what its input holds, if anything.
 */
export function fileChangesOf(entry: WorkspaceTool): FileChange[] {
  const listed = extrasOf(entry).files;
  const recorded = recordedFiles(entry.detail?.input);
  if (!listed?.length) return recorded;
  const byPath = new Map(recorded.map(file => [file.path, file]));
  // A file outside the project folder, or one whose name looks like a secret, comes without a path: it is counted, not named.
  return listed.map((file, index) => ({ path: file.path ?? `不显示路径的文件 ${index + 1}`, kind: file.kind ?? null, movedTo: file.movedTo ?? null, added: file.added ?? null, removed: file.removed ?? null,
    diff: file.diff ?? (file.path ? byPath.get(file.path)?.diff : null) ?? null }));
}

const squares = (added: number, removed: number) => {
  const total = added + removed;
  if (!total) return [];
  const green = Math.round(added / total * 5);
  return Array.from({ length: 5 }, (_, index) => index < green ? "bg-done" : "bg-destructive");
};

function DiffLines({ diff }: { diff: string }) {
  const [all, setAll] = useState(false);
  const lines = diff.split("\n");
  const shown = all ? lines : lines.slice(0, 160);
  return <div className="min-w-0">
    <pre className="max-h-[50vh] overflow-auto rounded-md bg-muted py-1 font-mono text-caption" data-diff="">
      {shown.map((line, index) => <span key={index} className={cn("block whitespace-pre px-3", line.startsWith("+") && !line.startsWith("+++") ? "bg-done-soft text-foreground"
        : line.startsWith("-") && !line.startsWith("---") ? "bg-danger-soft text-foreground" : line.startsWith("@@") ? "text-muted-foreground" : "text-text-secondary")}>{line || " "}</span>)}
    </pre>
    {lines.length > 160 && <Button variant="link" className={lineAction} aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? "收起" : `看全部 ${lines.length} 行`}</Button>}
  </div>;
}

function FileRow({ file }: { file: FileChange }) {
  const counts = file.added !== null || file.removed !== null ? { added: file.added ?? 0, removed: file.removed ?? 0 } : file.diff ? diffCounts(file.diff) : null;
  const name = file.path.split("/").at(-1) ?? file.path;
  const dir = file.path.slice(0, file.path.length - name.length);
  const marks = counts ? squares(counts.added, counts.removed) : [];
  const summary = <span className="flex min-w-0 flex-1 items-center gap-2" data-file-row={file.path}>
    <span className="min-w-0 truncate font-mono text-caption" title={file.path}><span className="text-muted-foreground">{dir}</span><span className="text-foreground">{name}</span>{file.movedTo ? ` → ${file.movedTo}` : ""}</span>
    {file.kind && file.kind !== "update" && file.kind !== "modify" && <span className="shrink-0 text-caption text-muted-foreground">{file.kind === "add" || file.kind === "create" ? "新建" : file.kind === "delete" ? "删除" : file.kind}</span>}
    {counts && <span className="ml-auto flex shrink-0 items-center gap-2 text-caption tabular-nums"><span className="text-done">+{counts.added}</span><span className="text-destructive">−{counts.removed}</span>
      <span aria-hidden="true" className="flex gap-0.5">{marks.map((tone, index) => <span key={index} className={cn("size-1.5 rounded-sm", tone)} />)}</span></span>}
  </span>;
  return file.diff ? <CollapsibleRow summary={summary}><DiffLines diff={file.diff} /></CollapsibleRow>
    : <div className="flex items-center gap-2 py-1 pl-5">{summary}</div>;
}

function ChangeDetail({ entry, detail, files, onAsk }: { entry: WorkspaceTool; detail: NonNullable<WorkspaceTool["detail"]>; files: FileChange[]; onAsk?: ((text: string) => void) | undefined }) {
  const truncated = extrasOf(entry).filesTruncated;
  const reader = useReader();
  const diffs = files.filter((file): file is FileChange & { diff: string } => !!file.diff).map(file => ({ path: file.path, diff: file.diff }));
  return <div className="flex min-w-0 flex-col gap-2" data-change-detail="">
    {reader && diffs.length > 0 && <Button variant="ghost" size="compact" className="self-end" data-change-reader=""
      onClick={() => reader.open({ kind: "diff", key: textKey("diff", diffs.map(file => file.path + file.diff).join("\n")), title: `改动 · ${diffs.length} 个文件`, files: diffs })}>
      <Icon name="panel-right" size={14} />在右边看改动</Button>}
    <ul className="m-0 flex list-none flex-col gap-0.5 p-0">{files.map(file => <li key={file.path} className="min-w-0"><FileRow file={file} /></li>)}</ul>
    {truncated && <p className="text-caption text-muted-foreground">文件太多，只列了前面一部分。</p>}
    {(detail.error || isFailedEntry(entry)) && <ToolDetailTabs detail={detail} failed={isFailedEntry(entry)} withCommand={false} onAsk={onAsk} />}
  </div>;
}

/** One line of what a recorded input or output holds: `key: value` pairs of a JSON object, the first line of anything else. */
export function oneLine(text: string | null | undefined, max = 140): string {
  const raw = (text ?? "").trim();
  if (!raw) return "";
  let said = raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      said = Object.entries(parsed as Record<string, unknown>).filter(([, value]) => value !== null && value !== "" && typeof value !== "object")
        .map(([key, value]) => `${key}：${String(value)}`).join("，") || raw;
    } else if (Array.isArray(parsed)) said = `${parsed.length} 项`;
    else if (typeof parsed === "string") said = parsed;
  } catch { /* plain text */ }
  const line = said.replace(/\s+/g, " ");
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function CallDetail({ entry, detail, onAsk }: { entry: WorkspaceTool; detail: NonNullable<WorkspaceTool["detail"]>; onAsk?: ((text: string) => void) | undefined }) {
  const { title, server } = plainToolName(entry.name);
  const web = toolKind(entry) === "web";
  const asked = web ? searchWords(entry) ?? oneLine(detail.input) : callAsked(entry.name, detail.input) ?? oneLine(detail.input);
  const got = oneLine(detail.output);
  const failed = isFailedEntry(entry);
  const [raw, setRaw] = useState(false);
  // Drawing ChatSteps 4: what it did in words, the tool's own name small beside it, whether it worked; then what it was asked and what it got, one line
  // each; the raw data behind 看原始数据.
  return <div className="flex min-w-0 flex-col gap-2.5" data-call-detail="">
    <p className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-label">
      <strong className="font-semibold text-foreground" data-call-title="">{web ? "网页搜索" : toolVerb(entry.name) ?? title}</strong>
      <span className="font-mono text-caption text-muted-foreground">{[server, title].filter(Boolean).join(" · ")}</span>
      <span className={cn("ml-auto rounded-sm px-1.5 text-caption", failed ? "bg-danger-soft text-destructive" : "bg-done-soft text-done")}>{failed ? "失败" : "成功"}</span>
    </p>
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-label">
      {asked && <><dt className="text-text-secondary">问的是</dt><dd className="m-0 min-w-0 text-foreground [overflow-wrap:anywhere]" data-call-asked="">{asked}</dd></>}
      {got && <><dt className="text-text-secondary">拿到</dt><dd className="m-0 min-w-0 text-foreground [overflow-wrap:anywhere]" data-call-got="">{got}</dd></>}
    </dl>
    <Button variant="secondary" size="compact" className="self-start gap-1.5" aria-expanded={raw} onClick={() => setRaw(value => !value)} data-call-raw="">
      <Code2 aria-hidden="true" className="size-3.5" />{raw ? "收起原始数据" : "看原始数据"}
    </Button>
    {raw && <ToolDetailTabs detail={detail} failed={failed} onAsk={onAsk} />}
  </div>;
}

/** A step's opened body, drawn by what kind of step it is. */
export function StepDetail({ entry, detail, onAsk }: { entry: WorkspaceTool; detail: NonNullable<WorkspaceTool["detail"]>; onAsk?: ((text: string) => void) | undefined }) {
  const kind = toolKind(entry);
  if (kind === "command") return <CommandDetail entry={entry} detail={detail} onAsk={onAsk} />;
  if (kind === "change") {
    const files = fileChangesOf(entry);
    if (files.length) return <ChangeDetail entry={entry} detail={detail} files={files} onAsk={onAsk} />;
  }
  if (kind === "other" || kind === "web") return <CallDetail entry={entry} detail={detail} onAsk={onAsk} />;
  return <ToolDetailTabs detail={detail} failed={isFailedEntry(entry)} onAsk={onAsk} />;
}

/** The newest lines a running command has printed, under its row. */
export function RunningTail({ text }: { text: string }): ReactNode {
  return <pre data-running-tail="" className="m-0 max-h-20 overflow-hidden whitespace-pre-wrap rounded-md bg-muted px-3 py-2 font-mono text-caption text-text-secondary [overflow-wrap:anywhere]">{text}</pre>;
}

export type { WorkspaceReasoning };
