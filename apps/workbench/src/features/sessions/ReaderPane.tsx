// The reading column beside a conversation (agent-chat canvas row 6: ChatReader, ReaderStates 1–9). It is not a browser: it opens what the agent
// gave in this conversation (a document of the instance, a ```html page of a reply, a step's whole output or its changes) as tabs, and nothing
// opens by itself. The line between it and the conversation is dragged (snaps at either end), moved by the keyboard and reset by a double click;
// 对话 / 并排 / 阅读 say the same thing from the header. Selecting words in it gives 引用着问它, which puts them above the composer.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, BookOpen, Check, ChevronLeft, ChevronRight, Code2, Copy, FileDiff, FileText, ListTree, MessageSquareQuote, ShieldCheck, SquareTerminal, X } from "lucide-react";
import { Button, IconButton, Segmented, SegmentedItem, cn } from "@evoloop/ui";
import type { DocumentDetail, DocumentRevision } from "@evoloop/contracts";
import { api } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { pageDocument } from "../../shared/ui/HtmlPage";
import { ShortTime } from "../../shared/ui/ShortTime";
import type { ReaderItem } from "../../shared/ui/readerContext";
import { HtmlReport, useOriginal, usePreparedHtml } from "../documents";
import { dragOutcome, givenLabel, readerLimits, readerWidth, sizeText, type GivenItem, type ReaderMode, type ReaderQuote, type ReaderState } from "./readerModel";

const kindIcon = (kind: ReaderItem["kind"], size = 15) => kind === "document" ? <FileText size={size} aria-hidden="true" />
  : kind === "html" ? <Code2 size={size} aria-hidden="true" /> : kind === "diff" ? <FileDiff size={size} aria-hidden="true" /> : <SquareTerminal size={size} aria-hidden="true" />;

/** 对话 / 并排 / 阅读 (ReaderStates 7): beside the conversation's title, and in the reading column's own head while it reads alone. */
export function ReaderSwitch({ mode, onMode, narrow }: { mode: ReaderMode; onMode(mode: ReaderMode): void; narrow?: boolean }) {
  const ways: Array<[ReaderMode, string]> = narrow ? [["chat", "对话"], ["read", "阅读"]] : [["chat", "对话"], ["split", "并排"], ["read", "阅读"]];
  const shown = narrow && mode === "split" ? "read" : mode;
  return <Segmented role="radiogroup" aria-label="对话和阅读怎么摆" ground="panel" className="shrink-0" data-reader-switch="">
    {ways.map(([way, label]) => <SegmentedItem key={way} role="radio" selected={shown === way} className="px-2.5 text-label" onClick={() => onMode(way)} data-reader-way={way}>{label}</SegmentedItem>)}
  </Segmented>;
}

export interface RailMark { key: string; label: string; icon: ReactNode; count: string | null; tone?: "waiting" | "done" | "spend" | undefined }

/**
 * The row the reading column sits in: the conversation, the line, the column and (wide) the info rail's strip. Below 1100 the column covers
 * the conversation and its head carries 返回; on a phone it covers the screen.
 */
export function ReaderFrame({ state, narrow, phone, chat, pane, strip, savedWidth, onWidth, onMode, onChatNarrow }: {
  state: ReaderState; narrow: boolean; phone: boolean; chat: ReactNode; pane: ReactNode; strip: ReactNode;
  savedWidth: number | null; onWidth(width: number | null): void; onMode(mode: ReaderMode): void;
  /** The conversation beside the column is narrower than 640 (ReaderStates 4: the 现在 card folds to one line). */
  onChatNarrow?(narrow: boolean): void;
}) {
  const row = useRef<HTMLDivElement | null>(null);
  const [total, setTotal] = useState(0);
  const [drag, setDrag] = useState<{ raw: number } | null>(null);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () => setTotal(node.clientWidth - (node.querySelector<HTMLElement>("[data-reader-strip]")?.offsetWidth ?? 0));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [narrow, state.mode]);
  const open = state.mode !== "chat";
  const overlay = narrow && open;
  const width = !open || overlay ? 0 : state.mode === "read" ? total : drag ? Math.min(total - readerLimits.chat, Math.max(readerLimits.reader, drag.raw)) : readerWidth(total, savedWidth);
  const chatWidth = total - width;
  const past = drag ? dragOutcome(total, drag.raw).mode : null;
  const chatNarrow = open && !overlay && state.mode === "split" && total > 0 && chatWidth < 640;
  const tellNarrow = useRef(onChatNarrow);
  tellNarrow.current = onChatNarrow;
  useEffect(() => { tellNarrow.current?.(chatNarrow); }, [chatNarrow]);
  // The line keeps the pointer while it is dragged (pointer capture), so moving over a page shown in a frame does not lose it.
  const dragging = useRef<((x: number) => number) | null>(null);
  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const box = row.current!.getBoundingClientRect();
    const strip = row.current!.querySelector<HTMLElement>("[data-reader-strip]")?.offsetWidth ?? 0;
    dragging.current = (x: number) => box.right - strip - x;
    setDrag({ raw: dragging.current(event.clientX) });
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => { if (dragging.current) setDrag({ raw: dragging.current(event.clientX) }); };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const rawAt = dragging.current;
    if (!rawAt) return;
    dragging.current = null;
    setDrag(null);
    if (event.type === "pointercancel") return;
    const outcome = dragOutcome(total, rawAt(event.clientX));
    if (outcome.width !== null) onWidth(outcome.width);
    onMode(outcome.mode);
  };
  const key = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === "ArrowLeft" ? readerLimits.step : event.key === "ArrowRight" ? -readerLimits.step : 0;
    if (event.key === "Home") { event.preventDefault(); onMode("read"); return; }
    if (event.key === "End") { event.preventDefault(); onMode("chat"); return; }
    if (!step) return;
    event.preventDefault();
    onWidth(readerWidth(total, width + step));
  };
  // Esc reads alone no more: back to 并排 (ReaderStates 7). A dialog or a menu keeps its own Esc.
  useEffect(() => {
    if (state.mode !== "read" || narrow) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || (event.target instanceof Element && event.target.closest("[role=dialog], [role=menu], [data-panel-floating]"))) return;
      event.preventDefault(); onMode("split");
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [state.mode, narrow, onMode]);
  const moving = drag !== null;
  return <div ref={row} data-reader-frame={state.mode} className="relative flex min-h-0 w-full min-w-0 flex-1">
    <div data-reader-chat="" data-narrow={chatNarrow ? "" : undefined} inert={open && !narrow && state.mode === "read" ? true : undefined} aria-hidden={open && !narrow && state.mode === "read" ? true : undefined}
      style={open && !overlay ? { width: Math.max(0, chatWidth) } : undefined}
      className={cn("@container/chat flex min-h-0 min-w-0 flex-col overflow-hidden", !open || overlay ? "flex-1" : "shrink-0",
        !moving && "transition-[width] duration-(--duration-switch) ease-out motion-reduce:transition-none")}>{chat}</div>
    {open && !overlay && <div role="separator" aria-orientation="vertical" aria-label="对话和阅读的分隔线" tabIndex={0} data-reader-line={moving ? "dragging" : ""}
      aria-valuemin={readerLimits.reader} aria-valuemax={Math.max(readerLimits.reader, total - readerLimits.chat)} aria-valuenow={Math.round(width)}
      aria-valuetext={`对话 ${Math.round(chatWidth)} · 阅读 ${Math.round(width)}`}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag} onKeyDown={key} onDoubleClick={() => { onWidth(null); onMode("split"); }}
      className={cn("group/line relative z-10 -mx-1 w-2 shrink-0 cursor-col-resize touch-none outline-none", state.mode === "read" && "hidden")}>
      <span aria-hidden="true" className={cn("absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-[background-color,width] duration-(--duration-fast)",
        "group-hover/line:w-0.5 group-hover/line:bg-primary group-focus-visible/line:w-0.5 group-focus-visible/line:bg-primary", moving && "w-0.5 bg-primary")} />
      <span aria-hidden="true" className={cn("absolute left-1/2 top-1/2 h-8 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-line-strong opacity-0 transition-opacity duration-(--duration-fast)",
        "group-hover/line:bg-primary group-hover/line:opacity-100 group-focus-visible/line:opacity-100", moving && "bg-primary opacity-100")} />
      {moving && <span aria-hidden="true" data-reader-line-size="" className={cn("pointer-events-none absolute right-3 top-1/2 whitespace-nowrap rounded-md border px-2 py-1 text-caption tabular-nums shadow-(--shadow-popover)",
        past === "split" ? "border-line-strong bg-raised text-foreground" : "border-primary bg-accent text-primary")}>
        {past === "read" ? "松手：只看阅读" : past === "chat" ? "松手：只看对话" : `对话 ${Math.round(chatWidth)} · 阅读 ${Math.round(width)}`}</span>}
    </div>}
    {open && <div data-reader-column="" style={overlay ? undefined : { width }}
      className={cn("flex min-h-0 min-w-0 flex-col bg-background",
        overlay ? cn(phone ? "fixed inset-0 z-50" : "absolute inset-0 z-20", "animate-in fade-in-0 slide-in-from-right-4 duration-(--duration-switch) motion-reduce:animate-none")
          : cn("shrink-0 animate-in fade-in-0 duration-(--duration-switch) motion-reduce:animate-none", !moving && "transition-[width] duration-(--duration-switch) ease-out motion-reduce:transition-none"))}>{pane}</div>}
    {open && !narrow && strip}
    {/* While the line moves, a page shown in a frame takes no pointer and the cursor stays the resize one everywhere. */}
    {moving && <div aria-hidden="true" className="fixed inset-0 z-40 cursor-col-resize" />}
  </div>;
}

/** The info rail folded to a strip while reading (ReaderStates 2): an icon with its number for each card; a press floats the rail over the column. */
export function RailStrip({ marks, picked, onPick }: { marks: RailMark[]; picked: string | null; onPick(key: string): void }) {
  return <nav aria-label="信息栏" data-reader-strip="" className="flex w-12 shrink-0 flex-col items-center gap-1 border-l border-border bg-background pt-3">
    {marks.map(mark => <Button key={mark.key} variant="ghost" size="inline" aria-label={`${mark.label}${mark.count ? ` ${mark.count}` : ""}`} title={mark.label} aria-expanded={picked === mark.key}
      onClick={() => onPick(mark.key)} data-rail-mark={mark.key}
      className={cn("flex w-10 flex-col gap-0.5 rounded-md py-1.5 text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground aria-expanded:bg-selected aria-expanded:text-foreground [&_svg]:size-4",
        mark.tone === "waiting" && "text-warning", mark.tone === "done" && "text-done", mark.tone === "spend" && "text-warning")}>
      {mark.icon}
      {mark.count !== null && <span className="text-caption tabular-nums leading-none">{mark.count}</span>}
    </Button>)}
  </nav>;
}

/** The column itself: its tabs, what the tab on show holds, 它给过你的东西 when none is on show, and the bar a selection brings. */
export function ReaderPane({ projectId, state, given, narrow, onMode, onActivate, onClose, onOpen, onQuote }: {
  projectId: string; state: ReaderState; given: GivenItem[]; narrow: boolean;
  onMode(mode: ReaderMode): void; onActivate(key: string): void; onClose(key: string): void; onOpen(item: ReaderItem): void; onQuote(quote: ReaderQuote): void;
}) {
  const active = state.tabs.find(tab => tab.key === state.active) ?? null;
  const body = useRef<HTMLDivElement | null>(null);
  const tabRow = useRef<HTMLDivElement | null>(null);
  // A tab opened from the conversation is scrolled into the row, so the one on show is always seen.
  useEffect(() => { tabRow.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [state.active]);
  const docHref = active?.kind === "document" ? `/p/${encodeURIComponent(projectId)}/documents/${active.documentId}${active.revisionId ? `?revision=${active.revisionId}` : ""}` : null;
  return <section aria-label="阅读" data-reader="" className="relative flex min-h-0 flex-1 flex-col">
    <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-2" data-reader-head="">
      {narrow ? <Button variant="ghost" size="compact" onClick={() => onMode("chat")} data-reader-back=""><ChevronLeft aria-hidden="true" />对话</Button>
        : <span className="flex shrink-0 items-center gap-1.5 px-2 text-label font-semibold text-text-secondary"><BookOpen size={15} aria-hidden="true" />阅读</span>}
      <div ref={tabRow} role="tablist" aria-label="打开的东西" className="flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none]">
        {/* Tabs give way before the row scrolls: the others narrow to their icon and a few characters, the one on show keeps its name. */}
        {state.tabs.map(tab => <span key={tab.key} className={cn("group/tab flex min-w-0 items-center rounded-md transition-colors duration-(--duration-fast)",
          tab.key === state.active ? "max-w-52 shrink-0 bg-selected shadow-[inset_0_0_0_1px_var(--border-strong)]" : "min-w-[76px] max-w-48 shrink hover:bg-field")}>
          <Button role="tab" variant="tab" aria-selected={tab.key === state.active} onClick={() => onActivate(tab.key)} title={tab.title} data-reader-tab={tab.kind}
            className={cn("flex min-w-0 flex-1 items-center justify-start gap-1.5 pr-1 hover:bg-transparent aria-selected:bg-transparent [&>svg]:shrink-0", tab.key === state.active && "text-foreground")}>
            {kindIcon(tab.kind, 14)}<span className="truncate">{tab.title}</span></Button>
          <IconButton label={`关闭 ${tab.title}`} icon={<X aria-hidden="true" />} className="mr-0.5 size-6 shrink-0 rounded-sm opacity-60 group-hover/tab:opacity-100 [&_svg]:size-3.5" onClick={() => onClose(tab.key)} />
        </span>)}
      </div>
      {state.mode === "read" && !narrow && <ReaderSwitch mode={state.mode} onMode={onMode} />}
      {docHref && <Button asChild variant="ghost" size="icon-compact"><a href={docHref} aria-label="在文档页打开" title="在文档页打开"><ArrowUpRight aria-hidden="true" /></a></Button>}
      {!narrow && <IconButton label="关掉阅读栏" icon={<X aria-hidden="true" />} compact onClick={() => onMode("chat")} data-reader-close="" />}
    </div>
    <div ref={body} className="relative flex min-h-0 flex-1 flex-col" data-reader-body="">
      {active ? <div key={active.key} className="flex min-h-0 flex-1 flex-col animate-in fade-in-0 duration-(--duration-fast) motion-reduce:animate-none">
        {active.kind === "document" ? <DocumentTab projectId={projectId} item={active} wide={state.mode === "read"} />
          : active.kind === "html" ? <HtmlTab item={active} />
            : active.kind === "output" ? <OutputTab item={active} wide={state.mode === "read"} />
              : <DiffTab item={active} wide={state.mode === "read"} />}
      </div> : <GivenList given={given} onOpen={onOpen} />}
      <SelectionBar root={body} source={active?.title ?? ""} onQuote={onQuote} />
    </div>
  </section>;
}

const readingWidth = (wide: boolean) => cn("mx-auto w-full", wide ? "max-w-[860px]" : "max-w-[760px]");

function SubHead({ children }: { children: ReactNode }) {
  return <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-5 py-2 text-small text-text-secondary" data-reader-subhead="">{children}</div>;
}

/** A document of the instance: its current (or the linked) version, drawn like the document page, with an outline of its headings. */
function DocumentTab({ projectId, item, wide }: { projectId: string; item: Extract<ReaderItem, { kind: "document" }>; wide: boolean }) {
  const detail = useProjectQuery<DocumentDetail>(projectId, ["documents", item.documentId, "detail"], () => api().document(projectId, item.documentId), { enabled: !item.revisionId });
  const pinned = useProjectQuery<DocumentRevision>(projectId, ["documents", item.documentId, "revision", item.revisionId ?? ""],
    () => api().documentRevision(projectId, item.documentId, item.revisionId!), { enabled: !!item.revisionId });
  const revision = item.revisionId ? pinned.data : detail.data?.current;
  const title = detail.data?.document.title ?? item.title;
  const html = revision?.format === "html";
  const original = useOriginal(projectId, item.documentId, revision?.id ?? "", !!revision && (html || revision.body === null));
  const available = original.data?.status === "available" ? original.data : null;
  const report = usePreparedHtml(html ? available : null, true);
  const source = revision && !html ? revision.body ?? available?.body ?? null : null;
  const failed = item.revisionId ? pinned.isError : detail.isError;
  const scroller = useRef<HTMLDivElement | null>(null);
  const [outline, setOutline] = useState<Array<{ id: number; text: string; level: number }>>([]);
  const [outlineOpen, setOutlineOpen] = useState(false);
  useEffect(() => {
    const node = scroller.current;
    if (!node || !source) { setOutline([]); return; }
    const frame = window.requestAnimationFrame(() => setOutline([...node.querySelectorAll<HTMLElement>(".markdown-body [data-source-level]")]
      .filter(heading => Number(heading.dataset.sourceLevel) <= 3).map((heading, id) => ({ id, text: heading.textContent ?? "", level: Number(heading.dataset.sourceLevel) }))));
    return () => window.cancelAnimationFrame(frame);
  }, [source]);
  const jump = (id: number) => {
    const heading = scroller.current?.querySelectorAll<HTMLElement>(".markdown-body [data-source-level]")[id];
    heading?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setOutlineOpen(false);
  };
  return <>
    <SubHead>
      <FileText size={14} aria-hidden="true" className="text-primary" />
      <span className="font-medium text-foreground">实例里的文档</span>
      {revision && <span className="min-w-0 truncate" data-reader-doc-meta="">{revision.author} 写于 <ShortTime at={revision.createdAt} />{revision.revisionNumber ? ` · 第 ${revision.revisionNumber} 版` : ""}</span>}
      {outline.length > 1 && <Button variant="ghost" size="compact" className="ml-auto" aria-expanded={outlineOpen} onClick={() => setOutlineOpen(value => !value)} data-reader-outline=""><ListTree aria-hidden="true" />目录</Button>}
    </SubHead>
    {outlineOpen && <nav aria-label="目录" className="absolute right-4 top-24 z-20 max-h-[60%] w-64 overflow-y-auto rounded-lg border border-border bg-raised p-1.5 shadow-(--shadow-popover) animate-in fade-in-0 zoom-in-95 duration-(--duration-fast)">
      {outline.map(entry => <Button key={entry.id} variant="row" className={cn("px-2 py-1.5 text-small", entry.level === 3 && "pl-5")} onClick={() => jump(entry.id)}>{entry.text}</Button>)}
    </nav>}
    <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-8 py-6" data-reader-scroll="">
      <article className={readingWidth(wide)} data-reader-document={item.documentId}>
        <h2 className="mb-3 text-title font-semibold leading-(--leading-tight)">{title}</h2>
        {failed ? <p className="text-small text-destructive">这份文档没有读回来。<a className="text-primary hover:underline" href={`/p/${encodeURIComponent(projectId)}/documents/${item.documentId}`}>在文档页打开</a></p>
          : html ? <HtmlReport query={original} prepared={report} />
            : source !== null ? <MarkdownBody source={source} identity={`reader-${item.key}`} projectId={projectId} topHeading={3} omitLeadingTitle={title} linkify refLinks />
              : <div className="flex flex-col gap-2.5" aria-label="正在读取文档" role="status">{[92, 78, 85, 60].map(width => <span key={width} className="h-3.5 animate-pulse rounded-sm bg-field motion-reduce:animate-none" style={{ width: `${width}%` }} />)}</div>}
      </article>
    </div>
  </>;
}

/** A page made in a reply, shown as the page (ReaderStates 1): 页面 / 源码 in 150 ms; its links open in the browser outside, it never navigates itself. */
function HtmlTab({ item }: { item: Extract<ReaderItem, { kind: "html" }> }) {
  const [view, setView] = useState<"page" | "source">("page");
  // `target=_blank` on every link: the sandbox lets a link open a window of its own (allow-popups) and nothing else (no scripts, no forms).
  const doc = useMemo(() => pageDocument(`<base target="_blank">${item.source}`), [item.source]);
  const lines = useMemo(() => item.source.split("\n"), [item.source]);
  return <>
    <SubHead>
      <Code2 size={14} aria-hidden="true" className="text-primary" />
      <span className="min-w-0 truncate font-medium text-foreground">{item.title}</span>
      <span className="tabular-nums text-muted-foreground">{sizeText(item.source)}</span>
      <span className="inline-flex items-center gap-1 rounded-sm bg-done-soft px-1.5 py-0.5 text-caption text-done" title="不能联网，读不到你的登录"><ShieldCheck size={12} aria-hidden="true" />隔离显示</span>
      <Segmented role="tablist" aria-label="怎么看这一页" ground="card" className="ml-auto">
        <SegmentedItem role="tab" selected={view === "page"} className="px-2.5 text-label" onClick={() => setView("page")} data-reader-view="page">页面</SegmentedItem>
        <SegmentedItem role="tab" selected={view === "source"} className="px-2.5 text-label" onClick={() => setView("source")} data-reader-view="source">源码</SegmentedItem>
      </Segmented>
    </SubHead>
    <div key={view} className="flex min-h-0 flex-1 flex-col animate-in fade-in-0 duration-(--duration-fast) motion-reduce:animate-none">
      {view === "page"
        ? <iframe title={`网页：${item.title}`} sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={doc} data-reader-page="" className="block min-h-0 w-full flex-1 border-0 bg-white" />
        : <div className="min-h-0 flex-1 overflow-auto py-3" data-reader-scroll=""><NumberedLines lines={lines} wrap={false} /></div>}
    </div>
  </>;
}

/** Lines with their numbers (a step's output, a page's source). Very long texts are drawn as one block without numbers. */
function NumberedLines({ lines, wrap }: { lines: readonly string[]; wrap: boolean }) {
  if (lines.length > 4000) return <pre className={cn("px-5 font-mono text-caption text-foreground", wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")}>{lines.join("\n")}</pre>;
  return <div role="presentation" className="grid w-max min-w-full grid-cols-[auto_minmax(0,1fr)] font-mono text-caption leading-relaxed" data-numbered="">
    {lines.map((line, index) => <div key={index} className="contents">
      <span aria-hidden="true" className="select-none pl-5 pr-4 text-right tabular-nums text-muted-foreground">{index + 1}</span>
      <span className={cn("pr-5 text-foreground", wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre")}>{line || " "}</span>
    </div>)}
  </div>;
}

function useCopy(text: string) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(text); setCopied(true); window.setTimeout(() => setCopied(false), 1500); } catch { /* the text stays selectable */ } };
  return [copied, copy] as const;
}

/** A step's whole output (ReaderStates 9): every line with its number, wrapping on request. */
function OutputTab({ item, wide }: { item: Extract<ReaderItem, { kind: "output" }>; wide: boolean }) {
  const [wrap, setWrap] = useState(false);
  const [copied, copy] = useCopy(item.text);
  const lines = useMemo(() => item.text.replace(/\n$/, "").split("\n"), [item.text]);
  return <>
    <SubHead>
      <SquareTerminal size={14} aria-hidden="true" className="text-primary" />
      <code className="min-w-0 truncate font-mono text-caption text-foreground">{item.title}</code>
      <span className="tabular-nums text-muted-foreground">{lines.length} 行</span>
      <span className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="compact" aria-pressed={wrap} onClick={() => setWrap(value => !value)}>{wrap ? "不换行" : "自动换行"}</Button>
        <Button variant="ghost" size="compact" onClick={() => void copy()}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "已复制" : "复制"}</Button>
      </span>
    </SubHead>
    <div className={cn("min-h-0 flex-1 overflow-auto py-3", wide && "px-4")} data-reader-scroll=""><NumberedLines lines={lines} wrap={wrap} /></div>
  </>;
}

/** The changes of one step, every file in full. */
function DiffTab({ item, wide }: { item: Extract<ReaderItem, { kind: "diff" }>; wide: boolean }) {
  return <>
    <SubHead>
      <FileDiff size={14} aria-hidden="true" className="text-primary" />
      <span className="font-medium text-foreground">{item.title}</span>
    </SubHead>
    <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" data-reader-scroll="">
      <div className={cn("flex flex-col gap-4", readingWidth(wide))}>
        {item.files.map(file => {
          const lines = file.diff.split("\n");
          const added = lines.filter(line => line.startsWith("+") && !line.startsWith("+++")).length;
          const removed = lines.filter(line => line.startsWith("-") && !line.startsWith("---")).length;
          return <section key={file.path} className="min-w-0 overflow-hidden rounded-lg border border-border" data-reader-diff-file={file.path}>
            <h3 className="flex items-center gap-3 border-b border-border bg-raised px-3 py-2 font-mono text-caption font-normal">
              <span className="min-w-0 flex-1 truncate text-foreground" title={file.path}>{file.path}</span>
              <span className="tabular-nums text-done">+{added}</span><span className="tabular-nums text-destructive">−{removed}</span>
            </h3>
            <pre className="overflow-x-auto py-1 font-mono text-caption">{lines.map((line, index) => <span key={index} className={cn("block whitespace-pre px-3",
              line.startsWith("+") && !line.startsWith("+++") ? "bg-done-soft text-foreground" : line.startsWith("-") && !line.startsWith("---") ? "bg-danger-soft text-foreground"
                : line.startsWith("@@") ? "text-muted-foreground" : "text-text-secondary")}>{line || " "}</span>)}</pre>
          </section>;
        })}
      </div>
    </div>
  </>;
}

/** 它给过你的东西 (ReaderStates 8): everything it gave in this conversation, newest first; the open column shows it when no tab is on show. */
function GivenList({ given, onOpen }: { given: GivenItem[]; onOpen(item: ReaderItem): void }) {
  return <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5" data-reader-given="">
    <h2 className="mb-3 flex items-baseline gap-2 text-heading font-semibold">它给过你的东西{given.length > 0 && <span className="text-small font-normal tabular-nums text-muted-foreground">{given.length}</span>}</h2>
    {given.length === 0 ? <p className="text-small text-text-secondary">这段对话里它还没给过你文档、报告或长输出。</p>
      : <ul className="m-0 flex list-none flex-col gap-1.5 p-0">{given.map(entry => <li key={entry.item.key}>
        <Button variant="row" onClick={() => onOpen(entry.item)} data-given={entry.kind}
          className="group/given flex items-center gap-3 rounded-lg border border-border bg-raised px-3 py-2.5 text-foreground hover:border-line-strong hover:bg-selected">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-primary">{kindIcon(entry.item.kind, 14)}</span>
          <span className="min-w-0 flex-1 truncate text-small">{entry.item.title}</span>
          <span className="shrink-0 text-caption text-muted-foreground">{givenLabel[entry.kind]} · <ShortTime at={entry.at} /></span>
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) group-hover/given:translate-x-0.5" />
        </Button>
      </li>)}</ul>}
  </div>;
}

/**
 * Selected words in the column bring a bar above them (ChatReader): 引用着问它 puts them above the composer with where they came from
 * (the tab and the heading they sit under); 复制 copies them. The bar leaves when the selection does.
 */
function SelectionBar({ root, source, onQuote }: { root: React.RefObject<HTMLDivElement | null>; source: string; onQuote(quote: ReaderQuote): void }) {
  const [shown, setShown] = useState<{ text: string; top: number; left: number; under: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const read = () => {
      const box = root.current;
      const selection = window.getSelection();
      if (!box || !selection || selection.isCollapsed || selection.rangeCount === 0) { setShown(null); return; }
      const range = selection.getRangeAt(0);
      if (!box.contains(range.commonAncestorContainer)) { setShown(null); return; }
      const text = selection.toString().trim();
      if (!text) { setShown(null); return; }
      const rect = range.getBoundingClientRect();
      const frame = box.getBoundingClientRect();
      // The heading the selection sits under, for 引用自 下单规则 · 撤单和退款.
      const headings = [...box.querySelectorAll<HTMLElement>(".markdown-body [data-source-level]")];
      const under = headings.filter(heading => heading.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)?.textContent?.trim() ?? "";
      setShown({ text: text.slice(0, 2000), top: Math.max(4, rect.top - frame.top - 44), left: Math.min(Math.max(8, rect.right - frame.left - 200), frame.width - 220), under });
      setCopied(false);
    };
    const settle = () => window.setTimeout(read, 0);
    document.addEventListener("selectionchange", settle);
    return () => document.removeEventListener("selectionchange", settle);
  }, [root]);
  if (!shown) return null;
  const quote = () => { onQuote({ source: [source, shown.under].filter(Boolean).join(" · "), text: shown.text }); window.getSelection()?.removeAllRanges(); setShown(null); };
  const copy = async () => { try { await navigator.clipboard.writeText(shown.text); setCopied(true); } catch { /* still selected */ } };
  return <div role="toolbar" aria-label="选中的文字" data-reader-selection="" style={{ top: shown.top, left: shown.left }}
    className="absolute z-30 flex items-center gap-1 rounded-lg border border-line-strong bg-raised p-1 shadow-(--shadow-popover) animate-in fade-in-0 zoom-in-95 duration-(--duration-fast) motion-reduce:animate-none"
    onPointerDown={event => event.preventDefault()}>
    <Button variant="primary" size="compact" onClick={quote} data-reader-quote=""><MessageSquareQuote aria-hidden="true" />引用着问它</Button>
    <Button variant="ghost" size="compact" onClick={() => void copy()}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "已复制" : "复制"}</Button>
  </div>;
}
