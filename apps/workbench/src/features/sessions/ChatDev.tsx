// Developing by talking (agent-chat canvas row 4, ChatDev / ChatFigure): when it says "done", what it changed, where its pull request stands and
// the picture it drew sit right under that reply. The round's changes are a card with each file's lines; a few lines picked become a quote for
// the next message (就这几行说一句). A pull request it names is a card whose checks update by themselves; a failed check opens on its log's tail.
// A page it published shows in a frame of its own origin (no sign-in, no network), at most 560 high.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, ChevronRight, CircleAlert, ExternalLink, FileDiff, GitBranch, GitMerge, LoaderCircle, MessageSquareQuote, RotateCw, ShieldCheck, X } from "lucide-react";
import { Button, IconButton, cn } from "@evoloop/ui";
import type { WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { PullRequestCheck, PullRequestStatus } from "@evoloop/contracts/pull-requests";
import { PAGE_SCROLLING, type PublishedPageRef } from "@evoloop/contracts/published-pages";
import { ApiError } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { useReader, type ReaderItem } from "../../shared/ui/readerContext";
import { chatDevClient } from "./chatMediaClient";
import { SubHead } from "./readerParts";

// ── this round's changes ──
export interface ChangedFile { path: string; added: number; removed: number; patch: string | null; cut: boolean }
interface RoundChanges { files: ChangedFile[]; note: string | null }

/** A diff's lines with their old and new numbers (hunk headers set them; a file header line has none). */
export interface DiffLine { text: string; kind: "add" | "del" | "same" | "hunk" | "meta"; old: number | null; now: number | null }
export function diffLines(patch: string): DiffLine[] {
  let old = 0, now = 0;
  return patch.replace(/\n$/, "").split("\n").flatMap((text): DiffLine[] => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) { old = Number(hunk[1]); now = Number(hunk[2]); return [{ text, kind: "hunk", old: null, now: null }]; }
    if (/^(?:diff --git|index |--- |\+\+\+ |new file|deleted file|similarity|rename )/.test(text)) return [];
    if (text.startsWith("+")) return [{ text: text.slice(1), kind: "add", old: null, now: now++ }];
    if (text.startsWith("-")) return [{ text: text.slice(1), kind: "del", old: old++, now: null }];
    if (text.startsWith("\\")) return [{ text, kind: "meta", old: null, now: null }];
    return [{ text: text.slice(1), kind: "same", old: old++, now: now++ }];
  });
}

/** Five blocks for a file's size of change, green for added and red for removed, as the drawing's bar. */
function ChangeBar({ added, removed }: { added: number; removed: number }) {
  const total = added + removed;
  const green = total ? Math.round(5 * added / total) : 0;
  const red = total ? Math.min(5 - green, Math.max(removed ? 1 : 0, 5 - green)) : 0;
  return <span aria-hidden="true" className="flex gap-0.5">{Array.from({ length: 5 }, (_, index) =>
    <span key={index} className={cn("size-2 rounded-sm", index < green ? "bg-done" : index < green + red ? "bg-destructive" : "bg-line-strong")} />)}</span>;
}

/** Lines of one file shown in the conversation; the rest is in the reading column. */
const inlineLines = 160;

/**
 * The card under the round's last reply. It reads the files when it comes into view (rounds far up the page cost nothing until scrolled to).
 * `summary` is the round's own numbers from the timeline, so the head line is there before any read.
 */
export function TurnChangesCard({ projectId, sessionId, sessionKey, turn }: { projectId: string; sessionId: string; sessionKey: string; turn: WorkspaceTurn }) {
  const reader = useReader();
  const head = turn.diffSummary ? { files: turn.diffSummary.filesChanged, added: turn.diffSummary.added, removed: turn.diffSummary.removed }
    : turn.changes ? { files: turn.changes.files, added: turn.changes.added, removed: turn.changes.removed } : null;
  const box = useRef<HTMLElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const node = box.current;
    if (!node || seen) return;
    if (typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const watch = new IntersectionObserver(found => { if (found.some(entry => entry.isIntersecting)) { setSeen(true); watch.disconnect(); } }, { rootMargin: "200px" });
    watch.observe(node);
    return () => watch.disconnect();
  }, [seen]);
  const client = chatDevClient(projectId);
  const read = useProjectQuery<RoundChanges>(projectId, ["session-turn-diff", sessionId, turn.id, turn.state], async signal => {
    if (turn.diffSummary) {
      const value = await client.turnDiff(sessionId, turn.id, signal);
      if (value.available) return { files: value.diff.files.map(file => ({ path: file.path, added: file.added, removed: file.removed, patch: file.patch, cut: file.patchTruncated })),
        note: value.diff.truncated ? "改动太大，只存了一部分" : !value.diff.complete ? "这一轮还没结束，改动还会变" : null };
      if (!turn.changes) return { files: [], note: value.reason };
    }
    const value = await client.turnChanges(sessionKey, turn.id, signal);
    return { files: value.files.map(file => ({ path: file.movedTo ?? file.path ?? "（工作区外的文件）", added: file.added, removed: file.removed, patch: file.diff ?? null, cut: !!file.diffTruncated })),
      note: "只算它自己改文件的步骤，命令造成的改动不在里面" };
  }, { enabled: seen && !!head, retry: false, staleTime: turn.state === "running" ? 0 : 5 * 60_000 });
  const [open, setOpen] = useState<string | null | undefined>(undefined);
  const files = read.data?.files ?? [];
  // The first file is open from the start (the drawing), until the reader closes it.
  const shownOpen = open === undefined ? files[0]?.path ?? null : open;
  if (!head || head.files === 0) return null;
  const key = `turn-diff:${sessionId}:${turn.id}`;
  const showing = reader?.showing(key) ?? false;
  const openAll = () => reader?.open({ kind: "diff", key, title: "这一轮的改动", files: files.filter(file => file.patch).map(file => ({ path: file.path, diff: file.patch! })) });
  return <section ref={box} aria-label="这一轮的改动" data-turn-changes={turn.id}
    className={cn("mt-2 min-w-0 overflow-hidden rounded-lg border bg-raised transition-colors duration-(--duration-fast)", showing ? "border-primary" : "border-border")}>
    <header className="flex min-h-11 items-center gap-2 border-b border-border px-3.5 py-2">
      <FileDiff size={16} aria-hidden="true" className="shrink-0 text-primary" />
      <span className="shrink-0 text-small font-semibold text-foreground">这一轮改了 {head.files} 个文件</span>
      <span className="shrink-0 font-mono text-caption tabular-nums text-done">+{head.added}</span>
      <span className="shrink-0 font-mono text-caption tabular-nums text-destructive">−{head.removed}</span>
      {reader && files.some(file => file.patch) && <Button variant="link" className="ml-auto h-auto shrink-0 gap-1 text-label" onClick={openAll} data-turn-diff-all="">
        {showing ? <><Check size={14} aria-hidden="true" />在右边开着</> : <><span className="max-sm:hidden">看全部差异</span><span className="sm:hidden">全部</span><ArrowUpRight size={14} aria-hidden="true" /></>}</Button>}
    </header>
    {read.isPending && seen ? <div role="status" aria-label="正在读改动" className="flex flex-col gap-2 px-3.5 py-3">{[0, 1].map(index => <span key={index} className="h-4 w-2/3 animate-pulse rounded-sm bg-field motion-reduce:animate-none" />)}</div>
      : read.isError ? <p className="flex items-center gap-2 px-3.5 py-2.5 text-small text-text-secondary"><CircleAlert size={14} aria-hidden="true" className="text-destructive" />改动明细这次没读到
        <Button variant="link" className="h-auto text-label" onClick={() => void read.refetch()}>重试</Button></p>
      : <ul className="m-0 list-none p-0">{files.map(file => <FileRow key={file.path} file={file} open={shownOpen === file.path}
        onToggle={() => setOpen(shownOpen === file.path ? null : file.path)} onAll={reader ? openAll : null} />)}</ul>}
    {read.data?.note && <p className="border-t border-border px-3.5 py-2 text-small text-text-secondary" data-turn-diff-note="">{read.data.note}</p>}
  </section>;
}

function FileRow({ file, open, onToggle, onAll }: { file: ChangedFile; open: boolean; onToggle(): void; onAll: (() => void) | null }) {
  const reader = useReader();
  const lines = useMemo(() => open && file.patch ? diffLines(file.patch) : [], [open, file.patch]);
  // Picked lines: a press on a line's number picks it, a shift-press stretches the pick to there.
  const [pick, setPick] = useState<{ from: number; to: number } | null>(null);
  useEffect(() => { if (!open) setPick(null); }, [open]);
  const firstLine = lines.findIndex(line => line.kind !== "hunk" && line.kind !== "meta");
  const [low, high] = pick ? [Math.min(pick.from, pick.to), Math.max(pick.from, pick.to)] : [-1, -1];
  const picked = pick ? lines.slice(low, high + 1).filter(line => line.kind !== "hunk" && line.kind !== "meta") : [];
  const numbers = picked.map(line => line.now ?? line.old).filter((value): value is number => value !== null);
  const range = numbers.length ? numbers[0] === numbers.at(-1) ? `第 ${numbers[0]} 行` : `第 ${Math.min(...numbers)}–${Math.max(...numbers)} 行` : "";
  const name = file.path.split("/").at(-1) ?? file.path;
  const say = () => {
    reader?.quote?.({ source: `${name} ${range}`, text: picked.map(line => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "} ${line.text}`).join("\n") });
    setPick(null);
  };
  return <li className="border-b border-border last:border-b-0" data-turn-file={file.path}>
    <Button variant="row" aria-expanded={open} onClick={onToggle} disabled={!file.patch && !file.cut}
      className="flex h-10 items-center gap-2 rounded-none px-3.5 font-mono text-caption text-foreground hover:bg-selected disabled:opacity-100">
      <ChevronRight size={14} aria-hidden="true" className={cn("shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) motion-reduce:transition-none", open && "rotate-90", !file.patch && "invisible")} />
      <span className="min-w-0 flex-1 truncate [direction:rtl] text-left" title={file.path}><bdi>{file.path}</bdi></span>
      {file.added > 0 && <span className="shrink-0 tabular-nums text-done">+{file.added}</span>}{file.removed > 0 && <span className="shrink-0 tabular-nums text-destructive">−{file.removed}</span>}
      <ChangeBar added={file.added} removed={file.removed} />
    </Button>
    {open && (file.patch ? <div className="relative animate-in fade-in-0 slide-in-from-top-1 duration-(--duration-fast) motion-reduce:animate-none">
      <div role="presentation" className="overflow-x-auto bg-background/40 py-1 font-mono text-caption leading-(--leading-body)">
        {lines.slice(0, inlineLines).map((line, index) => {
          const inPick = index >= low && index <= high && line.kind !== "hunk";
          return <div key={index} className={cn("flex min-w-max", line.kind === "add" ? "bg-done-soft" : line.kind === "del" ? "bg-danger-soft" : "", inPick && "shadow-[inset_3px_0_0_var(--primary)] bg-accent/60")} data-diff-line={line.kind}>
            {line.kind === "hunk" ? <span className="px-3.5 text-muted-foreground">{line.text}</span> : <>
              {/* One tab stop per file (the first line, or the first picked one); ↑/↓ move between line numbers. */}
              <Button variant="ghost" aria-label={`选第 ${line.now ?? line.old} 行`} aria-pressed={inPick} data-diff-number=""
                tabIndex={index === (pick ? low : firstLine) ? 0 : -1}
                onKeyDown={event => {
                  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                  const all = [...(event.currentTarget.closest("[data-turn-file]")?.querySelectorAll<HTMLElement>("[data-diff-number]") ?? [])];
                  const next = all[all.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1)];
                  if (next) { event.preventDefault(); next.focus(); }
                }}
                onClick={event => setPick(old => event.shiftKey && old ? { ...old, to: index } : old && old.from === index && old.to === index ? null : { from: index, to: index })}
                className="h-auto w-12 shrink-0 justify-end rounded-none px-0 pr-2 font-mono text-caption font-normal tabular-nums text-muted-foreground hover:bg-transparent hover:text-primary">{line.now ?? line.old}</Button>
              <span aria-hidden="true" className={cn("w-4 shrink-0 select-none", line.kind === "add" ? "text-done" : line.kind === "del" ? "text-destructive" : "text-transparent")}>{line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}</span>
              <span className="whitespace-pre pr-4 text-foreground">{line.text || " "}</span>
            </>}
          </div>;
        })}
        {lines.length > inlineLines && <p className="px-3.5 py-1.5 font-sans text-label text-text-secondary">还有 {lines.length - inlineLines} 行{onAll && <Button variant="link" className="ml-2 h-auto text-label" onClick={onAll}>在右边看全部</Button>}</p>}
      </div>
      {pick && reader?.quote && <div className="sticky bottom-0 flex items-center gap-2 border-t border-border bg-raised px-3.5 py-2 animate-in fade-in-0 slide-in-from-bottom-1 duration-(--duration-fast) motion-reduce:animate-none" data-diff-pick="">
        <MessageSquareQuote size={14} aria-hidden="true" className="text-primary" />
        <span className="text-label text-text-secondary">选中了{range}</span>
        <Button variant="secondary" size="compact" className="ml-auto" onClick={say} data-diff-say="">就{numbers.length > 1 ? "这几行" : "这一行"}说一句</Button>
        <IconButton label="不选了" compact icon={<X aria-hidden="true" />} onClick={() => setPick(null)} />
      </div>}
    </div> : <p className="px-3.5 pb-2 text-small text-text-secondary">这个文件的差异太大，没有存下来，只有增删行数。</p>)}
  </li>;
}

// ── a pull request it names ──
const checkTone: Record<PullRequestCheck["status"], string> = {
  success: "bg-done", failure: "bg-destructive", pending: "bg-primary animate-pulse motion-reduce:animate-none", skipped: "bg-line-strong", cancelled: "bg-line-strong",
};
const checkWord: Record<PullRequestCheck["status"], string> = { success: "过了", failure: "没过", pending: "在跑", skipped: "跳过", cancelled: "取消了" };
const stateWord = { open: "开着", merged: "已合并", closed: "已关闭" } as const;

/** The PR cards of one reply: each number it names that a delivery of this project names too. */
export function PullRequestCards({ projectId, numbers }: { projectId: string; numbers: readonly number[] }) {
  if (!numbers.length) return null;
  return <div className="mt-2 flex min-w-0 flex-col gap-2">{numbers.map(number => <PullRequestCard key={number} projectId={projectId} number={number} />)}</div>;
}

function PullRequestCard({ projectId, number }: { projectId: string; number: number }) {
  const read = useProjectQuery<PullRequestStatus | null>(projectId, ["pull-request", number], async signal => {
    try { return await chatDevClient(projectId).pullRequest(number, signal); }
    catch (cause) { if (cause instanceof ApiError && (cause.status === 404 || cause.status === 403)) return null; throw cause; }
  }, { retry: false, staleTime: 10_000, refetchInterval: false });
  const snapshot = read.data?.snapshot ?? null;
  const pending = !!snapshot && snapshot.state === "open" && snapshot.checks.some(check => check.status === "pending");
  // While a check runs the card asks again every 15 s (the service keeps its own copy for 15 s, so this costs the host nothing more).
  useEffect(() => {
    if (!pending) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void read.refetch(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps
  const [open, setOpen] = useState(false);
  const [log, setLog] = useState<string | null>(null);
  if (read.data === null || (!read.data && !read.isPending && !read.isError)) return null;
  if (!snapshot) return read.isPending ? <div role="status" aria-label={`正在读拉取请求 #${number}`} className="h-16 animate-pulse rounded-lg border border-border bg-raised motion-reduce:animate-none" />
    : read.isError || read.data?.error ? <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-text-secondary" data-pr-error={number}><CircleAlert size={14} aria-hidden="true" className="text-destructive" />拉取请求 #{number} 读不到{read.data?.error ? `：${read.data.error}` : ""}
      {/* Every bad state has a way out (ChatError): read it again. */}
      <Button variant="link" className="h-auto text-small" disabled={read.isFetching} onClick={() => void read.refetch()}>{read.isFetching ? "在读…" : "重试"}</Button></p> : null;
  const checks = snapshot.checks;
  const passed = checks.filter(check => check.status === "success").length;
  const failed = checks.filter(check => check.status === "failure");
  const running = checks.filter(check => check.status === "pending");
  const verdict = !checks.length ? "没有检查" : failed.length ? `${failed.length} 项没过` : running.length ? `检查 ${passed} / ${checks.length} · ${running[0]!.name}${running.length > 1 ? ` 等 ${running.length} 项` : ""}在跑` : `检查全过 · ${checks.length} 项`;
  const StateIcon = snapshot.state === "merged" ? GitMerge : GitBranch;
  return <section aria-label={`拉取请求 #${snapshot.number}`} data-pr-card={snapshot.number} data-pr-state={snapshot.state}
    className={cn("min-w-0 overflow-hidden rounded-lg border bg-raised transition-colors duration-(--duration-fast)", failed.length && snapshot.state === "open" ? "border-destructive/60" : "border-border hover:border-line-strong")}>
    {/* On a narrow screen the checks go to a second line, so the title keeps at least one line (review #763 item 6). */}
    <Button variant="row" aria-expanded={open} onClick={() => setOpen(old => !old)} className="flex h-auto flex-wrap items-center gap-x-3 gap-y-2 rounded-none px-3.5 py-3 text-foreground hover:bg-field">
      <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-md", snapshot.state === "merged" ? "bg-done-soft text-done" : snapshot.state === "closed" ? "bg-field text-muted-foreground" : "bg-primary/15 text-primary")}><StateIcon size={17} aria-hidden="true" /></span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-small font-semibold">#{snapshot.number} {snapshot.title}</span>
        <span className="truncate text-caption text-text-secondary"><span className="font-mono">{snapshot.headBranch}</span> → <span className="font-mono">{snapshot.baseBranch}</span> · {snapshot.commitCount} 次提交 · {stateWord[snapshot.state]}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 max-sm:basis-full max-sm:flex-row max-sm:items-center max-sm:gap-2.5">
        <span className="flex gap-1" aria-hidden="true">{checks.slice(0, 12).map(check => <span key={check.name} title={`${check.name}：${checkWord[check.status]}`} className={cn("size-2.5 rounded-full", checkTone[check.status])} />)}</span>
        <span className={cn("text-caption", failed.length ? "text-destructive" : "text-text-secondary")} data-pr-verdict="">{verdict}</span>
      </span>
    </Button>
    {read.data?.stale && <p className="flex items-center gap-2 border-t border-border px-3.5 py-2 text-small text-text-secondary" data-pr-stale=""><CircleAlert size={14} aria-hidden="true" className="text-warning" />这次没读到新的，上面是上次读到的。
      <Button variant="link" className="h-auto text-small" disabled={read.isFetching} onClick={() => void read.refetch()}>重试</Button></p>}
    {open && <div className="border-t border-border animate-in fade-in-0 slide-in-from-top-1 duration-(--duration-fast) motion-reduce:animate-none">
      <ul className="m-0 list-none p-0">{checks.map(check => <li key={check.name} className="border-b border-border last:border-b-0">
        <Button variant="row" aria-expanded={check.logTail?.length ? log === check.name : undefined} disabled={!check.logTail?.length}
          onClick={() => setLog(old => old === check.name ? null : check.name)} className="flex h-9 items-center gap-2.5 rounded-none px-3.5 text-label disabled:opacity-100" data-pr-check={check.status}>
          <span className={cn("size-2 shrink-0 rounded-full", checkTone[check.status])} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate text-foreground">{check.name}</span>
          <span className={cn("shrink-0", check.status === "failure" ? "text-destructive" : "text-text-secondary")}>{checkWord[check.status]}{check.logTail?.length ? " · 看日志" : ""}</span>
        </Button>
        {log === check.name && check.logTail && <pre className="max-h-72 overflow-auto bg-background/40 px-3.5 py-2 font-mono text-caption whitespace-pre text-text-secondary" data-pr-log="">{check.logTail.join("\n")}</pre>}
      </li>)}</ul>
      <p className="flex items-center gap-3 px-3.5 py-2 text-label">
        <a href={snapshot.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">在代码托管里打开<ExternalLink size={13} aria-hidden="true" /></a>
        <Button variant="link" className="h-auto text-label" disabled={read.isFetching} onClick={() => void read.refetch()}>{read.isFetching ? <><LoaderCircle size={13} className="animate-spin" aria-hidden="true" />在读</> : <><RotateCw size={13} aria-hidden="true" />现在读一次</>}</Button>
      </p>
    </div>}
  </section>;
}

// ── a page it published ──
const shownHeight = (height: number) => Math.min(560, Math.max(120, height));

function usePageLink(projectId: string, sessionId: string, page: { id: string; state?: PublishedPageRef["state"] }, enabled: boolean) {
  const live = (page.state ?? "available") === "available";
  // The link lives 15 minutes; it is asked again a minute before it ends while the frame is on the page.
  return useProjectQuery(projectId, ["published-page-link", sessionId, page.id], () => chatDevClient(projectId).pageLink(sessionId, page.id),
    { enabled: enabled && live, retry: false, staleTime: 14 * 60_000, refetchInterval: 14 * 60_000 });
}

/** It drew this (ChatFigure): the page in its frame under the line, a placeholder of the same height while it loads, and 放大 into the column. */
export function PageCard({ projectId, sessionId, page }: { projectId: string; sessionId: string; page: PublishedPageRef }) {
  const reader = useReader();
  const link = usePageLink(projectId, sessionId, page, true);
  const [loaded, setLoaded] = useState(false);
  // A drag that starts on the figure is the frame's own: the conversation would take the move for one the page made itself. The frame says it,
  // and it is said again here as a wheel on the frame, which everything that listens for the reader's hand already hears.
  const figure = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const heard = (event: MessageEvent) => {
      const frame = figure.current;
      // This card's frame and no other; a sandboxed frame's origin is "null".
      if (!frame || event.source !== frame.contentWindow || event.origin !== "null") return;
      if ((event.data as { type?: unknown } | null)?.type === PAGE_SCROLLING) frame.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    };
    window.addEventListener("message", heard);
    return () => window.removeEventListener("message", heard);
  }, []);
  const height = shownHeight(page.height);
  const gone = page.state === "withdrawn" ? "这张图已经撤回" : page.state === "expired" ? "这张图已经过期（发布 7 天后收回）" : null;
  const key = `page:${page.id}`;
  const frame: ReactNode = gone ? null
    : link.isError ? <p className="flex items-center gap-2 px-3.5 py-3 text-small text-text-secondary"><CircleAlert size={14} aria-hidden="true" className="text-destructive" />这张图这次打不开：{link.error instanceof Error ? link.error.message : "读取失败"}
      <Button variant="link" className="h-auto text-label" onClick={() => void link.refetch()}>再试</Button></p>
    : link.data && !link.data.url ? <p className="px-3.5 py-3 text-small text-text-secondary">实例没有配置显示页面的地址，这张图现在看不了。</p>
    : <div className="relative" style={{ height }}>
      {(!link.data || !loaded) && <div role="status" aria-label="正在打开这张图" className="absolute inset-3 rounded-md border border-dashed border-line-strong bg-field/40 animate-pulse motion-reduce:animate-none" />}
      {link.data?.url && <iframe ref={figure} title={`它画的图：${page.title}`} src={link.data.url} sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={() => setLoaded(true)}
        className={cn("block size-full border-0 transition-opacity duration-(--duration-base) motion-reduce:transition-none", loaded ? "opacity-100" : "opacity-0")} data-page-frame={page.id} />}
    </div>;
  return <section aria-label={`它画的图：${page.title}`} data-page-card={page.id} data-page-state={page.state ?? "available"}
    className={cn("mt-2 min-w-0 overflow-hidden rounded-lg border bg-raised", reader?.showing(key) ? "border-primary" : "border-border")}>
    <header className="flex min-h-11 items-center gap-2 border-b border-border px-3.5 py-2">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary"><ShieldCheck size={14} aria-hidden="true" /></span>
      <span className="min-w-0 truncate text-small font-semibold text-foreground">{page.title}</span>
      {!gone && reader && <Button variant="link" className="ml-auto h-auto shrink-0 gap-1 text-label" data-page-open=""
        onClick={() => reader.open({ kind: "page", key, title: page.title, projectId, sessionId, pageId: page.id, height: page.height })}>放大<ArrowUpRight size={14} aria-hidden="true" /></Button>}
    </header>
    {gone ? <p className="px-3.5 py-3 text-small text-text-secondary" data-page-gone="">{gone}</p> : frame}
  </section>;
}

/** The reading column's tab for a published page: the whole height, in the same frame. */
export function PageTab({ item }: { item: Extract<ReaderItem, { kind: "page" }> }) {
  const link = usePageLink(item.projectId, item.sessionId, { id: item.pageId }, true);
  return <>
    <SubHead>
      <ShieldCheck size={14} aria-hidden="true" className="text-primary" />
      <span className="min-w-0 truncate font-medium text-foreground">{item.title}</span>
      <span className="inline-flex items-center gap-1 rounded-sm bg-done-soft px-1.5 py-0.5 text-caption text-done" title="不能联网，读不到你的登录">隔离显示</span>
    </SubHead>
    {link.data?.url ? <iframe title={`它画的图：${item.title}`} src={link.data.url} sandbox="allow-scripts" referrerPolicy="no-referrer" className="block min-h-0 w-full flex-1 border-0" data-reader-page-frame="" />
      : <p className="m-auto text-small text-text-secondary">{link.isError ? "这张图这次打不开" : link.data ? "实例没有配置显示页面的地址" : "正在打开…"}</p>}
  </>;
}
