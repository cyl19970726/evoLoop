// The center of the agent page: one continuous flow of what was said and done, in the order the records give.
// A person's message is a bubble on the right, the agent's reply is plain prose, tool calls sit under one muted line: the
// round in progress and the newest finished round show them open as the drawing's activity card, older rounds keep them
// folded (failures and the running step stay in sight), a finished turn closes with one line of what it produced, and a live
// status line ends the flow while a turn runs. The composer stays at the bottom. Reading position, history paging
// and the long poll come from useSessionTimeline and are kept as they were.
import { senderClassLabel } from "./senderClassPresentation";
import { messageFailureNotice } from "./nativeFailurePresentation";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowDown, FileText, Info, LoaderCircle, MessageCircle, Users } from "lucide-react";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { SessionMessageProcessing, SessionMessageRecord } from "@evoloop/contracts/session-messages";
import type { WorkspaceEntry, WorkspaceReasoning, WorkspaceRecord, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import type { SessionIdentity } from "@evoloop/contracts/session-identity";
import type { SessionTarget } from "@evoloop/contracts/session-work";
import {
  AgentAvatar, AgentMessage, Button, CollapsibleRow, Dialog, DialogContent, DialogDescription, DialogTitle, Icon, LiveStatusLine, MessageBubble, Notice,
  StatusTag, TodoList, ToolSummary, TurnSummary, cn, type IconName,
} from "@evoloop/ui";
import { errorText } from "../../shared/api";
import { ActionForm, type MutationContext } from "../../shared/ActionForm";
import { ShortTime } from "../../shared/ui/ShortTime";
import { shortTime } from "../../shared/shanghaiTime";
import { dayLabel, fullTime, shanghaiDay } from "../../shared/shanghaiTime";
import { StepStrip } from "./AgentPageParts";
import { RunningTail, StepDetail, ThoughtBody, ThoughtLineView, ThoughtIcon, thoughtWords } from "./StepViews";
import { clusterTail, extrasOf, flowItems, lonelyThought, plainDuration, runningTail, stepPoint, stepWords, turnExtrasOf } from "./stepFlow";
import { stepStrip, stepsLine, type ComposerSummary, type RoundStats, type StripMark } from "./agentPagePresentation";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { bandTables, readingBase } from "../../shared/ui/readingProse";
import { sessionClient } from "../../shared/sessionClient";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { useProjectQuery } from "../../shared/query";
import { useDuties } from "../../shared/duties";
import { agentLook, type AgentLook } from "./agentLook";
import { useSessionTimeline } from "./useSessionTimeline";
import { ActorIdentifiers } from "../../shared/ui/ActorIdentifiers";
import { settleEndedTools, workspaceReadingGroups } from "./workspaceTimelineModel";
import { buildRounds, isCoordinationRound, lastReplyId, roundEntries, timelineRows, type Round } from "./timelineRounds";
import { nodeHref, nodeMark, nodeText, rowsWithNodes } from "./businessNodes";
import { useBusinessNodes } from "./useBusinessNodes";
import { useMessageFacts } from "./useMessageFacts";
import { CoordinationGroup, CoordinationLine } from "./CoordinationLine";
import { RoundTimes } from "./RoundTimes";
import { reworkHref, runSourceLabel, sentAndStarted, type SentStarted } from "./roundPresentation";
import { replyingPhrase } from "./sessionStatusPresentation";
import { api } from "../../shared/api";
import { currentPath } from "../../shared/navigation";
import {
  elapsedText, entryStateLabel, isFailedEntry, toolStepKind, liveStatusText, pinnedToolIds, planExplanation, planSteps, recordLabel, toolDetailReason, toolGroupSummary,
  entryAuthorText, recentReadFiles, toolKind, toolLabel, toolStepState, toolStepText, turnSummaries, type ToolKind,
} from "./conversationPresentation";
import { SessionIdentityMark } from "./SessionIdentityMark";
import { SessionComposer, noQueueState, type ComposerHandle, type QueueActions, type QueueState, type SendActions } from "./SessionComposer";
import { LocalSendBubble, QueuedBubble } from "./ChatBubbles";
import { newSince, reachedOf, reachedText, useLocalSends, visibleSends } from "./localSends";
import { grantBlockText, grantBlockedNotice } from "./queuedMessagePresentation";
import { LongMessage } from "./LongMessage";
import { foldAtBlock } from "./longText";
import { SourceLimitations } from "./SourceLimitations";
import type { NativeProgressView } from "./NativeSessionPanel";
import { shownTaskTitle } from "../../shared/taskTitle";
import { textKey } from "../../shared/ui/readerContext";
import { ReplyGiven } from "./ReaderCards";
import { MediaThumbs } from "./ChatMedia";
import { PageCard, PullRequestCards, TurnChangesCard } from "./ChatDev";
import { SelectionBar } from "./SelectionBar";
import { sessionHref } from "./SessionNavigation";
import { markSeen, readSeenEntry, saveSeenEntry, seenScope } from "./seenAgents";
import { placed, placeInView, placing, reaim, travelling } from "./placeInView";
import { pullRequestNumbers } from "./chatMediaClient";
import { longOutputLines, newestFirst, replyArtifacts, type GivenItem, type ReaderQuote } from "./readerModel";

const messageStates: Record<SessionMessageRecord["state"], string> = { queued: "待派发", processing: "原会话处理中", replied: "已回复", completed_without_reply: "已完成但无回复", failed: "失败", unknown: "结果未知", cancelled: "已取消", manual_pending: "待人工转交" };
const originKinds: Record<string, string> = { run: "任务运行", message: "普通消息", native: "原生来源" };
type ReadingPosition = { top: number; height: number; id: string | null; offset: number; pageTop: number | null; listTop: number; pageScroll: number; follow: boolean;
  /** The entries under it, in case it is not there when the list is put back: earlier entries that join its row take its name with them. */
  after: { id: string; pageTop: number }[];
  /** Where the list stood up the page, and the page's own scroll, the last time the list's move was made up for: when noted, and at every put-back. */
  seen: { list: number; page: number } };
const readingPositions = new Map<string, ReadingPosition>();
/** The reader's own open / fold choice per tool entry; a group nobody touched follows its round (open when latest or in progress). */
const expandedTools = new Map<string, Map<string, boolean>>();
/** Full reads of tool steps and messages already fetched, by project, agent and entry. */
const readCache = new Map<string, WorkspaceEntry>();
/** The step whose detail the reader has open, per group of steps: it survives the group being drawn again and a reload of the page's read. */
const openDetails = new Map<string, string>();
let viewCacheGeneration = 0;
export function clearSessionTimelineViews() { viewCacheGeneration++; readingPositions.clear(); expandedTools.clear(); readCache.clear(); openDetails.clear(); }
/**
 * How far down the agent page something is, and how far the page itself is scrolled (on a phone it scrolls, to keep the box in sight). Measured
 * against the window, a move of the page (that scroll, a notice pushing it down) was made up for inside the list, and carried what was being read
 * out of sight.
 */
const agentPage = (node: HTMLElement) => node.closest<HTMLElement>(".session-workspace");
function pageTopOf(node: HTMLElement, item: Element) {
  const page = agentPage(node);
  return item.getBoundingClientRect().top - (page ? page.getBoundingClientRect().top - page.scrollTop : 0);
}
function readingPosition(node: HTMLElement, follow: boolean): ReadingPosition {
  const top = node.getBoundingClientRect().top;
  const entries = [...node.querySelectorAll<HTMLElement>("[data-workspace-entry]")], at = entries.findIndex(item => item.getBoundingClientRect().bottom > top);
  const entry = entries[at];
  // The rows under it, in case it is gone when put back; and the first one outside the block of the list it is in: a group drawn anew loses its lines.
  let block: Element | null = entry ?? null;
  while (block && block.parentElement !== node) block = block.parentElement;
  const under = entries.slice(at + 1), beyond = under.find(item => !block?.contains(item));
  return { top: node.scrollTop, height: node.scrollHeight, id: entry?.dataset.workspaceEntry ?? null,
    offset: entry ? entry.getBoundingClientRect().top - top : 0,
    pageTop: entry ? pageTopOf(node, entry) : null, listTop: pageTopOf(node, node), pageScroll: agentPage(node)?.scrollTop ?? 0, follow,
    after: entry ? [...under.slice(0, 5), ...beyond ? [beyond] : []].map(item => ({ id: item.dataset.workspaceEntry!, pageTop: pageTopOf(node, item) })) : [],
    seen: standing(node) };
}
const standing = (node: HTMLElement) => ({ list: pageTopOf(node, node), page: agentPage(node)?.scrollTop ?? 0 });
/** How far the list moved up or down the page, less the part that is the page scrolling back by itself: that part leaves the text where the eye is. */
function listMove(node: HTMLElement, from: { list: number; page: number }) {
  const now = standing(node), list = now.list - from.list, page = now.page - from.page;
  return { list, carried: list * page > 0 ? Math.sign(page) * Math.min(Math.abs(list), Math.abs(page)) : 0 };
}
/** Keeps the reading place of an agent, for the two opened last. */
function keepPlace(scope: string, node: HTMLElement, follow: boolean) {
  readingPositions.delete(scope); readingPositions.set(scope, readingPosition(node, follow));
  while (readingPositions.size > 2) readingPositions.delete(readingPositions.keys().next().value!);
}
/**
 * Opening an agent shows its last reply from its beginning, with the line that says where the round came from just above it
 * (the round's source when that is near, else a little context). Without any reply the view stays at the end, as before.
 */
function landOnLastReply(node: HTMLElement) {
  const reply = node.querySelector<HTMLElement>("[data-last-reply]");
  if (!reply) { node.scrollTop = node.scrollHeight; return; }
  // A round running after the last reply is what is happening now (list items 17, 32): open at the end, where its step and output are.
  const live = node.querySelector(".workspace-tool.running, [data-running-tail]");
  if (live && reply.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING) { node.scrollTop = node.scrollHeight; return; }
  const box = node.getBoundingClientRect();
  let source: Element | null = reply.previousElementSibling;
  while (source && !source.hasAttribute("data-round-source")) source = source.previousElementSibling;
  const replyTop = reply.getBoundingClientRect().top - box.top;
  const sourceTop = source ? source.getBoundingClientRect().top - box.top : null;
  const wanted = sourceTop !== null && replyTop - sourceTop < node.clientHeight * .6 ? sourceTop - 12 : replyTop - 48;
  node.scrollTop += wanted;
}
/**
 * Puts what was being read back where it was on the page. When something above folds (the 现在 card), the list moves up the page and a scrolled page
 * runs out of room and scrolls back by itself: that part of the move is taken off, so the text stays where the eye is instead of jumping down by it.
 */
function restorePosition(node: HTMLElement, prior: ReadingPosition) {
  if (prior.follow) { node.scrollTop = node.scrollHeight; return; }
  const entries = [...node.querySelectorAll<HTMLElement>("[data-workspace-entry]")];
  const [kept] = [{ id: prior.id, pageTop: prior.pageTop }, ...prior.after].flatMap(noted => {
    const entry = entries.find(item => item.dataset.workspaceEntry === noted.id);
    return entry ? [{ entry, pageTop: noted.pageTop! }] : [];
  });
  if (!kept) { node.scrollTop = prior.top; return; }
  const { carried } = listMove(node, { list: prior.listTop, page: prior.pageScroll });
  node.scrollTop += pageTopOf(node, kept.entry) - (kept.pageTop + carried);
  prior.seen = standing(node);
}
/** Agent replies read as prose: the shared reading type (body size, reading line height), as AgentMessage draws them. */
const replyProse = cn(readingBase, bandTables, "[&_:is(h2,h3)]:mt-5 [&_:is(h2,h3)]:text-body [&_:is(h4,h5,h6)]:mt-4");
/** Small text actions under an entry (详情、消息详情、查看来源): Button variant="link" at caption size. */
const linkButton = "text-caption";
/**
 * A text action in the line under an entry (消息详情、查看来源、查看来源任务、读取完整…). Its words are 12px, so its press area reaches 8px above them and
 * 1px below: at least 24px high, into the entry's own last line spacing and the 18px gap, and still 1px short of the next entry. A step's 详情 reaches
 * 4px above and below, inside its own row.
 */
const lineAction = cn(linkButton, "relative after:absolute after:inset-x-0 after:-top-2 after:-bottom-px");
const stepAction = cn(linkButton, "relative shrink-0 after:absolute after:inset-x-0 after:-inset-y-1");
// What a resting pointer can be about to press: a control, or anything inside an opened steps card or step detail.
const pressable = "button, a[href], summary, label, input, textarea, select, [contenteditable=''], [contenteditable='true'], [role=button], [role=tab], [role=link], [role=menuitem], [role=checkbox], [role=radio], [role=switch], [data-activity-card], .workspace-tool-inline";
/**
 * The quiet line under a reply (the agent's mark, the time, 查看来源), which the drawing does not have: with hover, laid over the gap below the reply and
 * shown while the reply is hovered or holds the focus, so the conversation keeps the drawing's rhythm; on a touch screen always in its place. The same
 * rule as a person's message (MessageBubble quietFooter). The reply's article carries `group/entry`. Laid over the gap it is 16px high, its words and
 * buttons on the tight line height and the mark at 16px, so it ends 2px above the next entry and never takes a press meant for it (the gap is 18px).
 * While faded it lets the pointer through (inventory F-16): a pointer resting in the gap between two entries does not bring it up; the reply hovered
 * or focused does, and then it takes the pointer, so moving down onto it keeps it up and reaches its link.
 */
const quietReplyLine = "[@media(hover:hover)]:absolute [@media(hover:hover)]:left-10 [@media(hover:hover)]:top-full [@media(hover:hover)]:z-10 [@media(hover:hover)]:mt-0 [@media(hover:hover)]:h-4 [@media(hover:hover)]:flex-nowrap [@media(hover:hover)]:whitespace-nowrap [@media(hover:hover)]:leading-(--leading-tight) [@media(hover:hover)]:[&_button]:h-auto [@media(hover:hover)]:[&_button]:leading-(--leading-tight) [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:duration-150 [@media(hover:hover)]:group-hover/entry:opacity-100 [@media(hover:hover)]:group-focus-within/entry:opacity-100 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:group-hover/entry:pointer-events-auto [@media(hover:hover)]:group-focus-within/entry:pointer-events-auto";


/** Ticks once a second while `active`, for the live status line's elapsed time. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function ImageViews({ entries, mayReadOriginal, projectId, sessionId }: { entries: WorkspaceRecord[]; mayReadOriginal: boolean; projectId: string; sessionId: string | null }) {
  const media = entries.flatMap(entry => entry.media ?? []);
  // The images it looked at, as thumbnails (ChatImages): the names only where the service kept none.
  if (sessionId && media.length) return <article className="min-w-0 pl-[38px] text-small text-text-secondary" aria-label={`看了 ${media.length} 张图片`} data-image-views="" data-workspace-entry={entries[0]!.id} data-turn-id={entries[0]!.turnId ?? undefined}>
    <p className="mb-1.5 flex items-center gap-1.5"><Icon name="image" size={14} aria-hidden="true" />看了 {media.length} 张图</p>
    <MediaThumbs media={media} projectId={projectId} sessionId={sessionId} title={`它看的图 · ${media.filter(item => item.state === "stored").length} 张`} />
  </article>;
  const grouped = entries.length > 1;
  const title = grouped ? `看了 ${entries.length} 张图片` : "看了图片";
  const names = mayReadOriginal ? entries.filter(entry => entry.imageName) : [];
  const summary = <span className="flex min-w-0 items-baseline gap-2">
    <span className="shrink-0">{title}</span>
    {names.length > 0 && <span className="min-w-0 truncate font-mono text-caption" data-image-preview="">· {names.slice(0, 2).map(entry => entry.imageName).join("、")}</span>}
  </span>;
  return <article className="min-w-0 pl-[38px] text-small text-text-secondary" aria-label={title} data-image-views="" data-workspace-entry={entries[0]!.id} data-turn-id={entries[0]!.turnId ?? undefined}>
    {grouped && names.length ? <CollapsibleRow summary={summary} triggerClassName="max-w-full">
      <ul className="flex min-w-0 flex-col gap-1 font-mono text-caption [overflow-wrap:anywhere]">
        {names.map(entry => <li key={entry.id}>{entry.imageName}</li>)}
      </ul>
    </CollapsibleRow> : summary}
  </article>;
}

/** The icon of each kind of step in the activity card (AgentE: reading is the file, editing the pencil). */
const toolKindIcon: Record<ToolKind, IconName> = { read: "file", change: "pencil", command: "terminal", list: "folder", search: "search", web: "globe", other: "plug" };
const toolKindLabel: Record<ToolKind, string> = {
  read: "读取文件", change: "修改文件", command: "执行命令", list: "列出文件", search: "搜索", web: "网页搜索", other: "调用工具",
};
/** How many of a group's latest steps the open card shows before the earlier ones fold behind one line (100+ steps stay usable). */
const cardSteps = 6;

/** A step's mark in the one-line strip: done, failed, the running one, or not settled. */
function stepMark(entry: WorkspaceTool): StripMark {
  const kind = toolStepKind(entry);
  return kind === "failed" ? "failed" : kind === "running" ? "running" : kind === "completed" ? "done" : "other";
}
/** "做了 27 步 · 1 步失败已重试": a failure counts as retried when a later step of the same tool finished. */
function stepsOf(entries: readonly WorkspaceTool[]): RoundStats {
  const failed = entries.flatMap((entry, index) => isFailedEntry(entry) ? [index] : []);
  const retried = failed.length > 0 && failed.every(index => entries.slice(index + 1).some(later => later.name === entries[index]!.name && toolStepKind(later) === "completed"));
  return { total: entries.length, failed: failed.length, retried, running: entries.some(entry => entry.state === "running" && entry.freshness === "live"),
    marks: stepStrip(entries.map(stepMark)), startedAt: entries[0]?.occurredAt ?? null };
}

/**
 * A round's tool steps fold to one line by default (owner-approved decision 3): the strip, how many steps and how many failed, and 展开步骤. Opened,
 * they are the drawing's activity card, in place (height and opacity over 200ms; none with reduced motion). The reader's choice is kept per entry.
 */
function ToolGroup({ entries, thoughts, scope, context, sessionKey, mayReadOriginal, onAsk }: { entries: WorkspaceTool[]; thoughts: ReadonlyMap<string, readonly WorkspaceReasoning[]>; scope: string; context: MutationContext; sessionKey: string; mayReadOriginal: boolean; onAsk?: ((text: string) => void) | undefined }) {
  const [choice, setChoice] = useState<boolean | null>(() => entries.map(entry => expandedTools.get(scope)?.get(entry.id)).find(value => value !== undefined) ?? null);
  const open = choice ?? false;
  const stats = stepsOf(entries);
  const [selectedId, setSelectedId] = useState<string | null>(() => openDetails.get(`${scope}\0${entries[0]!.id}`) ?? null);
  const [openThoughts, setOpenThoughts] = useState<ReadonlySet<string>>(() => new Set());
  const pinned = pinnedToolIds(entries, selectedId);
  const live = stats.running || [...thoughts.values()].some(group => group.some(entry => entry.state === "running" && entry.freshness === "live"));
  const now = useNow(live);
  const groupKey = `${scope}\0${entries[0]!.id}`;
  const select = (id: string | null, rowId?: string) => {
    setSelectedId(id); if (id) openDetails.set(groupKey, id); else openDetails.delete(groupKey); while (openDetails.size > 20) openDetails.delete(openDetails.keys().next().value!);
    if (id) revealing.current = { id: rowId ?? id, until: Date.now() + 15_000 };
  };
  // An opened step is brought into sight as its detail arrives and grows (list item 9): its bottom above the 回到最新内容 button, never its top out of sight.
  // It keeps doing so while the detail is read and drawn, however long the read takes, and stops as soon as the reader scrolls the list
  // themself (or after 15 seconds). The row is found again on every change, as it can be drawn anew when its detail arrives.
  const revealing = useRef<{ id: string; until: number } | null>(null);
  useEffect(() => {
    const wanted = revealing.current;
    const list = holder.current;
    const box = list?.closest<HTMLElement>(".workspace-timeline-scroll");
    if (!wanted || !list || !box) return;
    const observer = new ResizeObserver(() => reveal());
    const watched = new Set<Element>();
    const reveal = () => {
      const now = revealing.current;
      if (!now || now.id !== wanted.id || Date.now() > now.until) { observer.disconnect(); if (box.dataset.revealing === wanted.id) delete box.dataset.revealing; return; }
      const row = list.querySelector<HTMLElement>(`[data-workspace-entry="${CSS.escape(wanted.id)}"]`);
      if (!row) return;
      if (!watched.has(row)) { watched.add(row); observer.observe(row); }
      const view = box.getBoundingClientRect(), at = row.getBoundingClientRect();
      const below = at.bottom - (view.bottom - 56), above = view.top + 12 - at.top;
      if (above > 0) box.scrollTop -= above;
      else if (below > 0) box.scrollTop += Math.min(below, at.top - view.top - 12);
    };
    // The reader's own scrolling ends it: the wheel, a touch drag, a scrolling key on the list itself, or a press on its scrollbar. Presses inside
    // the opened step (a file's diff, a tab) do not: what they open is brought into sight too.
    const stop = () => { if (revealing.current === wanted) revealing.current = null; observer.disconnect(); if (box.dataset.revealing === wanted.id) delete box.dataset.revealing; };
    const key = (event: KeyboardEvent) => { if (event.target === box && /^(PageUp|PageDown|ArrowUp|ArrowDown|Home|End| )$/.test(event.key)) stop(); };
    const press = (event: PointerEvent) => { if (event.target === box) stop(); };
    // The list grows with the detail; the box changes height when the 现在 card above it folds or unfolds. Either can push the row out.
    // While it works the conversation does not follow its end (SessionTimeline), so the two never pull the list opposite ways.
    box.dataset.revealing = wanted.id;
    const expire = window.setTimeout(stop, Math.max(0, wanted.until - Date.now()));
    observer.observe(list); observer.observe(box);
    box.addEventListener("wheel", stop, { passive: true }); box.addEventListener("touchmove", stop, { passive: true });
    box.addEventListener("keydown", key); box.addEventListener("pointerdown", press);
    reveal();
    return () => {
      observer.disconnect(); window.clearTimeout(expire); if (box.dataset.revealing === wanted.id) delete box.dataset.revealing;
      box.removeEventListener("wheel", stop); box.removeEventListener("touchmove", stop); box.removeEventListener("keydown", key); box.removeEventListener("pointerdown", press);
    };
  }, [selectedId]);
  const toggle = (next: boolean) => {
    const saved = expandedTools.get(scope) ?? new Map<string, boolean>();
    for (const entry of entries) saved.set(entry.id, next);
    expandedTools.delete(scope); expandedTools.set(scope, saved);
    while (expandedTools.size > 2) expandedTools.delete(expandedTools.keys().next().value!);
    setChoice(next);
    // Opened by the reader: once it has grown (200ms, none with reduced motion), bring as much of the list into view as fits, its top first.
    if (next) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      window.setTimeout(() => holder.current?.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" }), reduced ? 0 : 220);
    }
  };
  const holder = useRef<HTMLDivElement>(null);
  const steps = flowItems(entries, thoughts).map(item => {
    if (item.kind === "thought") {
      const thought = item.thought, expanded = openThoughts.has(thought.id), words = thoughtWords(thought, now);
      return { id: `thought:${thought.id}`, text: words, verb: words, icon: <ThoughtIcon />, thought: true, state: "completed" as const, expanded,
        onToggle: () => setOpenThoughts(value => { const next = new Set(value); if (!next.delete(thought.id)) next.add(thought.id); return next; }),
        rowProps: { className: "workspace-thought", "data-thought-row": thought.id },
        detail: expanded ? <ThoughtBody thought={thought} projectId={context.projectId} /> : undefined };
    }
    const { cluster } = item, entry = cluster.entries.at(-1)!, first = cluster.entries[0]!;
    const category = cluster.kind;
    const label = mayReadOriginal ? toolLabel(entry.name) : toolKindLabel[category];
    const selected = cluster.entries.some(member => member.id === selectedId);
    const preview = mayReadOriginal ? entry.preview : undefined;
    // A command is its own words (the icon says it is a command, drawing ChatSteps 1), so a narrow row keeps the command, not a label. An edit and a tool
    // call say what they did in words; a tool call's preview that is only its own internal name is not shown.
    const command = mayReadOriginal && category === "command" && (preview || entry.nativeKind === "commandExecution") ? (preview ?? stepWords(entry, true).title) : null;
    const words = stepWords(entry, mayReadOriginal);
    const parts = !mayReadOriginal ? { verb: label, target: null as string | null }
      : command ? { verb: undefined, target: null as string | null }
      : preview && entry.nativeKind === "fileChange" && !extrasOf(entry).files?.length ? { verb: "改了", target: preview }
      : preview && preview !== entry.name && category === "other" ? { verb: words.verb, target: words.target ?? preview } : words;
    const kind = toolStepKind(entry);
    const point = stepPoint(entry);
    // The step running now carries its own clock (the time since it began, from the records), and the newest lines it has printed.
    const began = Date.parse(entry.occurredAt ?? "");
    const clock = kind === "running" ? plainDuration(Number.isFinite(began) ? now - began : entry.durationMs) : undefined;
    const tail = kind === "running" && mayReadOriginal ? runningTail(entry) : "";
    const meta = cluster.entries.length > 1 ? clusterTail(cluster) : kind === "running" ? clock ?? "" : kind === "completed" ? point.text : [point.text, kind === "failed" ? "" : toolStepState(entry)].filter(Boolean).join(" · ");
    const toggleDetail = () => select(selected ? null : entry.id, first.id);
    const failed = isFailedEntry(entry);
    return {
      id: first.id, text: command ?? parts.verb ?? "", verb: parts.verb, target: parts.target ?? undefined, code: !!command, count: cluster.entries.length,
      ...(point.added !== undefined ? { delta: { added: point.added, removed: point.removed ?? 0 } } : {}),
      icon: <Icon name={toolKindIcon[category]} size={16} />,
      // The end mark says done or running; the words stay for what the mark cannot say (time taken, not confirmed, failed).
      meta,
      failed, state: kind,
      running: entry.state === "running" && entry.freshness === "live", pinned: cluster.entries.some(member => pinned.has(member.id)),
      expanded: selected, onToggle: toggleDetail,
      rowProps: { className: cn("workspace-tool", entry.state, failed && "workspace-tool-failed"), "data-workspace-entry": first.id, "data-turn-id": entry.turnId ?? undefined, ...(cluster.entries.length > 1 ? { "data-step-repeat": String(cluster.entries.length) } : {}) },
      // A failed step says where to look (drawing ChatSteps 1: 看报错): it opens on the error lines.
      action: failed && !selected
        ? <Button variant="link" className={cn(stepAction, "text-destructive")} aria-label={`看报错：${label}`} aria-expanded={false} onClick={toggleDetail} data-step-error-link="">看报错</Button>
        // On a narrow screen the row itself is the control, so 详情 / 收起 give the command their room.
        : <Button variant="link" className={cn(stepAction, command && !selected && "max-[560px]:hidden")} aria-label={`${selected ? "收起" : "查看"}工具详情：${label}`} aria-expanded={selected}
          onClick={toggleDetail}>{selected ? "收起" : "详情"}</Button>,
      detail: selected ? <div className="workspace-tool-inline flex min-w-0 flex-col gap-2 rounded-md bg-raised p-3 text-small text-foreground" role="region" aria-label={`${label}详情`}>
        <EntryInspector key={entry.id} entry={entry} context={context} sessionKey={sessionKey} mayReadOriginal={mayReadOriginal} readToolOnOpen inline onAsk={onAsk} />
      </div> : tail ? <RunningTail text={tail} /> : undefined,
    };
  });
  // The card sits in the reply's column, under the text (the drawing's AgentE: 40px in, past the agent's avatar).
  return <div ref={holder} className="min-w-0 scroll-my-3"><ToolSummary
    className="workspace-tools pl-10 max-[560px]:pl-0"
    triggerClassName="workspace-tools-toggle"
    open={open}
    onOpenChange={toggle}
    card
    limit={cardSteps}
    summary={<span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-steps-line="" data-steps-of={entries.map(entry => entry.id).join(" ")} title={toolGroupSummary(entries)}>
      <StepStrip marks={stats.marks} />
      <span className={stats.failed ? "text-text-secondary" : undefined}>{stepsLine(stats)}</span>
      <span className="text-primary" aria-hidden="true">{open ? "收起步骤" : "展开步骤"}</span>
    </span>}
    status=""
    steps={steps} /></div>;
}

/** The agent's answer to a saved message, from the message list, for a round whose Turn the timeline has not shown. */
/** The agent beside its replies: no state dot, as the drawing has none in a conversation. */
const agentAvatar = (look: AgentLook, size: number) => <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="panel" size={size} />;

function ReplyRecord({ id, reply, title, look, lastReply, projectId, onFull }: { id: string; reply: { body: string; truncated: boolean; at: string | null }; title: string; look: AgentLook; lastReply: boolean; projectId: string; onFull(): void }) {
  return <article aria-label={title} className="group/entry relative flex min-w-0 gap-3" data-workspace-entry={id} data-reply-record="" {...(lastReply ? { "data-last-reply": "" } : {})}>
    <span className="mt-0.5 inline-flex shrink-0" title={`${title}${reply.at ? ` · ${fullTime(reply.at)}` : ""}`}>{agentAvatar(look, 28)}</span>
    <div className="min-w-0 flex-1">
      <AgentMessage className={replyProse}><MarkdownBody tables="band" source={reply.truncated ? foldAtBlock(reply.body).shown : reply.body} identity={`workspace-${id}`} projectId={projectId} topHeading={3} linkify refLinks htmlPages /></AgentMessage>
      <ReplyGiven body={reply.body} projectId={projectId} />
      {(reply.at || reply.truncated) && <footer data-reply-footer={reply.truncated ? "" : "quiet"} className={cn("mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption", !reply.truncated && quietReplyLine)}>
        {reply.at && <ShortTime at={reply.at} className="text-muted-foreground" />}
        {reply.truncated && <><span className="text-text-secondary" data-reply-cut="">已显示前一部分，后面还有内容</span><Button variant="link" className={lineAction} onClick={onFull}>读取完整回复</Button></>}
      </footer>}
    </div>
  </article>;
}

function RunStrip({ id, turnId, label, at, href, reworkHref = null }: { id: string; turnId: string | null; label: string; at: string | null; href: string | null; reworkHref?: string | null }) {
  return <article className="workspace-system-strip flex flex-wrap items-center gap-x-2 gap-y-1 self-center rounded-md bg-muted px-3 py-1.5 text-caption text-text-secondary" data-workspace-entry={id} data-round-source="" data-turn-id={turnId ?? undefined}>
    <FileText size={14} aria-hidden="true" /><strong className="font-medium text-foreground">{label}</strong>
    {at && <ShortTime at={at} />}
    {href && <a className="text-primary hover:underline" href={href}>查看任务与指令</a>}
    {reworkHref && <a className="text-primary hover:underline" href={reworkHref} data-rework-link="">查看退回意见</a>}
  </article>;
}

/** One business step of a Task this agent accepted: a status mark and a line of small text, at the level of the round's source line (Task 13518ac6). */
function BusinessNodeLine({ item, href, me }: { item: import("./businessNodes").NodeActivity; href: string; me: string }) {
  const mark = nodeMark(item.node);
  return <article className="workspace-business-node flex flex-wrap items-center gap-x-2 gap-y-0.5 self-center text-caption text-text-secondary" data-business-node={item.node.kind} data-node-id={item.id}>
    <StatusTag tone={mark.tone} label={mark.label} />
    <a className="min-w-0 text-text-secondary [overflow-wrap:anywhere] hover:text-foreground hover:underline" href={href}>{nodeText(item.node, me)}</a>
    {item.node.kind !== "accepted" && <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">「{item.node.title}」</span>}
    {item.occurredAt && <ShortTime at={item.occurredAt} />}
  </article>;
}

function TimelineEntry({ process = false, item, context, title, look, sessionKey, target, identity, taskHref, times, replyAt, lastReply, senderClassLabel, queue, receipt, roundChanges = null, prNumbers, onDetail, onMessage, onExpanded }: {
  /** Under the round's last reply: what the round changed (ChatDev). */
  roundChanges?: ReactNode;
  /** The pull requests this reply names that no later reply names again: a PR's card sits under its latest mention only. */
  prNumbers?: readonly number[] | undefined;
  /** What the agent said on the way (more work follows in the round): shown quieter than its conclusion. */
  process?: boolean;
  item: WorkspaceEntry; context: MutationContext; title: string; look: AgentLook; sessionKey: string; target: SessionTarget; identity: SessionIdentity | null;
  /** An input's send time and processing start; a reply's time is `replyAt`. */
  times: SentStarted | null; replyAt: { at: string; fromTurnStart: boolean } | null; lastReply: boolean;
  taskHref(taskId: string): string;
  senderClassLabel?: string | null;
  /** A message of mine that still waits for the round: drawn as a dashed bubble with its place in line. */
  queue?: { position: number; state: QueueState; actions: QueueActions | null } | undefined;
  /** Where my message has got to (已送达 / 它已读到 / …); `now` keeps it in sight, otherwise it shows with the quiet line. */
  receipt?: { text: string; now: boolean } | null;
  onDetail(entry: WorkspaceEntry): void; onMessage(id: string): void; onExpanded?(entry: WorkspaceEntry): void;
}) {
  const [fullText, setFullText] = useState<{ body: string; truncated: boolean } | null>(null);
  const [bodyError, setBodyError] = useState("");
  const [bodyBusy, setBodyBusy] = useState(false);
  const [copiedReply, setCopiedReply] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const bodyScope = `${context.projectId}\0${item.id}`;
  const currentBodyScope = useRef(bodyScope); currentBodyScope.current = bodyScope;
  useEffect(() => () => { currentBodyScope.current = ""; }, [bodyScope]);
  const expandBody = async () => {
    if (item.kind !== "message") return;
    if (!item.turnId || !item.nativeItemId) { if (item.origin?.kind === "message") onMessage(item.origin.id); else onDetail(item); return; }
    setBodyBusy(true); setBodyError("");
    try {
      const value = await sessionClient("", context.projectId).timelineItem(sessionKey, item.turnId, item.nativeItemId);
      if (currentBodyScope.current !== bodyScope) return;
      if (value.kind !== "message" || value.id !== item.id || value.turnId !== item.turnId || value.nativeItemId !== item.nativeItemId) throw new Error("正文与所选消息不符");
      setFullText({ body: value.body, truncated: value.truncated });
      onExpanded?.(value);
    } catch (cause) { if (currentBodyScope.current === bodyScope) setBodyError(errorText(cause)); }
    finally { if (currentBodyScope.current === bodyScope) setBodyBusy(false); }
  };
  const dispatched = item.kind === "message" && item.role === "input" && item.origin?.kind === "run";
  const mine = !dispatched && item.kind === "message" && item.role === "input" && item.author.kind === "actor" && item.author.id === context.principal.actorId;
  const assistant = item.kind === "message" && item.role === "assistant";
  const provenSession = assistant && target.kind === "owned" && item.author.kind === "session" && item.author.id === target.sessionId;
  const sessionId = target.kind === "owned" ? target.sessionId : null;
  const label = mine ? "我" : assistant ? title : senderClassLabel ?? entryAuthorText(item.author, title, context.principal.actorId);
  const messageId = item.origin?.kind === "message" ? item.origin.id : null;
  const heading = item.kind === "message" ? null : item.kind === "tool" ? toolLabel(item.name) : item.kind === "reasoning" ? "思考过程" : recordLabel(item.label);
  const expandedBody = item.kind === "message" && fullText && item.state !== "running" && fullText.body.startsWith(item.body) ? fullText : null;
  const uncheckedNotice = item.kind === "notice" && item.nativeKind === "userMessage" && item.label === "未核对的原生输入";
  const uncheckedMessage = item.kind === "message" && item.role === "input" && item.inputBinding === "unchecked";
  const inputCheck = uncheckedMessage && <span data-input-binding-check="" className="text-muted-foreground">原生对应待核对</span>;
  const cutShort = assistant && !expandedBody && item.truncated;
  const rawBody = expandedBody?.body ?? (uncheckedNotice ? "" : item.kind === "tool" ? toolStepText(item) : item.body);
  const body = cutShort ? foldAtBlock(rawBody).shown : rawBody;
  const runHref = item.origin?.kind === "run" && item.origin.taskId ? `${taskHref(item.origin.taskId)}${taskHref(item.origin.taskId).includes("?") ? "&" : "?"}run=${encodeURIComponent(item.origin.id)}` : null;
  const failedInput = item.kind === "message" && item.role === "input" && ["failed", "unknown", "interrupted"].includes(item.state);
  const stateTag = item.kind === "message" && item.role === "input" && ["pending", "running", "failed", "unknown", "interrupted", "declined"].includes(item.state)
    ? <span className={cn("workspace-input-state text-caption", failedInput ? "font-medium text-destructive" : "text-text-secondary")}>{item.state === "pending" ? (item.kind === "message" && grantBlockText(item.blockedReason) !== null ? "受阻：缺少消息授权" : "排队中") : item.state === "running" && mine ? replyingPhrase("me") : item.state === "declined" ? "已撤回" : entryStateLabel[item.state]}</span> : null;
  const actions = <>
    {assistant && body && <Button variant="link" className={lineAction} data-copy-reply="" onClick={() => {
      void navigator.clipboard.writeText(rawBody).then(() => { setCopiedReply(true); window.setTimeout(() => setCopiedReply(false), 1500); }, () => undefined);
    }}>{copiedReply ? "已复制" : "复制"}</Button>}
    {/* 复制这一处的链接 (ChatFlow 6): the page opened from it stops on this message and marks it for a moment. */}
    {item.kind === "message" && <Button variant="link" className={lineAction} data-copy-link="" onClick={() => {
      const link = new URL(`${sessionHref(context.projectId, sessionKey)}&at=${encodeURIComponent(item.id)}`, window.location.href).href;
      void navigator.clipboard.writeText(link).then(() => { setCopiedLink(true); window.setTimeout(() => setCopiedLink(false), 1500); }, () => undefined);
    }}>{copiedLink ? "链接已复制" : "复制链接"}</Button>}
    {cutShort && <span className="text-text-secondary" data-reply-cut="">已显示前 {body.length.toLocaleString("zh-CN")} 字，后面还有内容</span>}
    {assistant && expandedBody && <span className="text-text-secondary" data-reply-full="">已读取完整回复，共 {expandedBody.body.length.toLocaleString("zh-CN")} 字</span>}
    {(expandedBody?.truncated ?? item.truncated) && <Button variant="link" className={lineAction} disabled={bodyBusy} onClick={() => void expandBody()}>{bodyBusy ? "读取完整内容中…" : `读取完整${assistant ? "回复" : "内容"}`}</Button>}
    {messageId && <Button variant="link" className={lineAction} onClick={() => onMessage(messageId)}>消息详情</Button>}
    {runHref && <a className={cn(lineAction, "text-primary hover:underline")} href={runHref}>查看来源任务</a>}
    {(uncheckedMessage || !messageId && !mine) && item.nativeItemId && <Button variant="link" className={lineAction} onClick={() => onDetail(item)}>查看来源</Button>}
  </>;
  const input = item.kind === "message" && item.role === "input";
  const time = input ? (times ? <RoundTimes times={times} /> : item.occurredAt ? <ShortTime at={item.occurredAt} /> : null)
    : replyAt ? <ShortTime at={replyAt.at} prefix={replyAt.fromTurnStart ? "本轮开始 " : ""} />
      : item.occurredAt ? <ShortTime at={item.occurredAt} /> : null;
  // A plan the native source wrote as numbered steps folds into one line; the running turn's plan is also pinned above the composer.
  const steps = item.kind === "plan" ? planSteps(item.body) : null;
  if (item.kind === "plan" && steps) {
    const done = steps.filter(step => step.status === "done").length;
    const explanation = planExplanation(item.body);
    return <article aria-label="执行计划" className="min-w-0 pl-[38px]" data-workspace-entry={item.id} data-turn-id={item.turnId ?? undefined}>
      <CollapsibleRow summary={<span>执行计划 · 已完成 {done} / {steps.length} 步{item.freshness === "stale" ? " · 上次观察" : ""}</span>}>
        <div className="flex flex-col gap-2">{explanation && <p className="text-small text-text-secondary">{explanation}</p>}<TodoList items={steps} /></div>
      </CollapsibleRow>
    </article>;
  }
  // The native source's own bookkeeping, said in as little room as it deserves (list item 31): a wait takes none, a memory tidy-up is a thin line with one sentence,
  // a picture it drew is one short line over the picture, and says so when there is none.
  if (item.kind === "notice" && item.nativeKind !== "imageView" && item.nativeKind !== "userMessage") {
    if (item.label === "Wait") return null;
    if (item.label === "Context compacted") return <p role="separator" className="workspace-compacted flex items-center gap-3 pl-[38px] text-caption text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border" data-workspace-entry={item.id} data-turn-id={item.turnId ?? undefined} data-compacted="">
      <span>它在这里整理了一次记忆，更早的细节可能记不全</span></p>;
    if (item.label === "Image generation") return <div className="flex flex-col gap-1.5 pl-[38px] text-small text-text-secondary" data-workspace-entry={item.id} data-turn-id={item.turnId ?? undefined} data-drew-image="">
      <p className="flex items-center gap-2"><Icon name="image" size={16} aria-hidden="true" />{item.state === "failed" ? `没画成：${item.drawFailure?.reason === "usage_limit" ? "画图的额度用完了" : "画图的服务没说原因"}` : item.state === "completed" || item.media?.length ? "它画了一张图" : item.state === "running" ? "它在画一张图" : "它画图，不知道画成没有"}</p>
      <MediaThumbs media={item.media} projectId={context.projectId} sessionId={sessionId} title="它画的图" />
    </div>;
    if (item.page && sessionId) return <div className="pl-[38px]" data-workspace-entry={item.id} data-turn-id={item.turnId ?? undefined}><PageCard projectId={context.projectId} sessionId={sessionId} page={item.page} /></div>;
  }
  const stale = item.freshness === "stale" && <span className="workspace-stale">上次读到的</span>;
  // An input the runtime recorded that is not matched to a sent message yet: one grey line, its source a click away (it is not "unknown").
  if (uncheckedNotice) return <article aria-label="系统输入" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-[38px] text-caption text-muted-foreground" data-workspace-entry={item.id} data-turn-id={item.turnId ?? undefined} data-system-input="">
    <span className="font-medium text-text-secondary">系统输入</span>{time}
    {item.nativeItemId && <Button variant="link" className={lineAction} onClick={() => onDetail(item)}>看来源</Button>}
  </article>;
  // Who sent it, when, and 消息详情 are quiet (shown on hover or focus) unless the line also says something the reader must see: a state (排队中, 失败 …),
  // an earlier read, a cut body.
  const urgent = uncheckedMessage || !!stateTag || !!stale || cutShort || !!(expandedBody?.truncated ?? item.truncated);
  if (mine && queue && messageId) return <QueuedBubble id={item.id} messageId={messageId} text={body} position={queue.position} projectId={context.projectId} state={queue.state} actions={queue.actions}
    blockedNote={item.kind === "message" && grantBlockText(item.blockedReason) !== null ? "受阻：缺少消息授权" : null} />;
  if (mine) return <article aria-label="我发出的消息" className="flex w-full min-w-0 flex-col items-end gap-1" data-workspace-entry={item.id} data-round-source="" data-turn-id={item.turnId ?? undefined}>
    <MediaThumbs media={item.media} projectId={context.projectId} sessionId={sessionId} title="你发的图" align="end" />
    <MessageBubble quietFooter={!urgent && !receipt?.now} footer={<span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1"><span>你的消息</span>{inputCheck}{stateTag}{!stateTag && receipt && <span data-receipt="" className="inline-flex items-center gap-1"><Icon name="check" size={12} aria-hidden="true" />{receipt.text}</span>}{time}{stale}{actions}</span>}>{body ? <LongMessage text={body} identity={item.id} projectId={context.projectId} /> : "（没有可公开的正文）"}</MessageBubble>
    {bodyError && <p role="alert" className="text-caption text-destructive">{bodyError}</p>}
  </article>;
  return <article aria-label={label} className={cn("group/entry relative flex min-w-0 gap-3", item.kind !== "message" && "text-small")} data-workspace-entry={item.id} data-turn-id={item.turnId ?? undefined} {...(input ? { "data-round-source": "" } : {})} {...(lastReply ? { "data-last-reply": "" } : {})} {...(process ? { "data-process-words": "" } : {})}>
    {/* The agent's reply is its avatar and the text, as the drawing has it: who and when move to the avatar's hint and a quiet line under the text. */}
    {assistant ? <span className="mt-0.5 inline-flex shrink-0" title={`${label}${replyAt ? ` · ${fullTime(replyAt.at)}` : item.occurredAt ? ` · ${fullTime(item.occurredAt)}` : ""}`}>{agentAvatar(look, 28)}</span>
      : <span className="mt-0.5 flex size-[26px] shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden="true">{item.author.kind === "actor" ? <Users size={14} /> : <Info size={14} />}</span>}
    <div className="min-w-0 flex-1">
      {!assistant && <header className="mb-1 flex flex-wrap items-center gap-x-2 text-caption text-muted-foreground"><strong className="font-medium text-text-secondary">{label}</strong>{inputCheck}{time}{stale}{stateTag}</header>}
      {heading && <h3 className="mb-1 text-label font-medium text-text-secondary">{heading}</h3>}
      {body ? <AgentMessage className={cn(replyProse, (item.kind !== "message" || process) && "text-small text-text-secondary", process && "opacity-90")}><MarkdownBody tables="band" source={body} identity={`workspace-${item.id}`} projectId={context.projectId} topHeading={3} linkify refLinks htmlPages /></AgentMessage>
        : item.kind === "message" && <p className="text-small text-muted-foreground">{assistant && item.state === "running" ? "正在回复…" : "来源没有提供可公开的正文。"}</p>}
      {item.kind !== "message" || !mine ? <MediaThumbs media={item.media} projectId={context.projectId} sessionId={sessionId} title={assistant ? `${label} 给的图` : "图"} className="mt-2" /> : null}
      {assistant && body && <ReplyGiven body={body} projectId={context.projectId} />}
      {assistant && body && item.state !== "running" && <PullRequestCards projectId={context.projectId} numbers={prNumbers ?? pullRequestNumbers(rawBody)} />}
      {roundChanges}
      {bodyError && <p role="alert" className="mt-1 text-caption text-destructive">{bodyError}</p>}
      <footer data-reply-footer={assistant && !urgent ? "quiet" : ""} className={cn("mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption", assistant && !urgent && quietReplyLine)}>
        {assistant && <span className="flex items-center gap-1.5 text-muted-foreground" data-reply-meta="">{provenSession && <SessionIdentityMark target={target} identity={identity} name={title} size={urgent ? "small" : "line"} />}{time}{stale}{stateTag}</span>}
        {actions}
      </footer>
    </div>
  </article>;
}

/** A tool's or message's source: what the summary shows, the original input and output where the reader may see them. */
function EntryInspector({ entry, context, sessionKey, mayReadOriginal, readToolOnOpen = false, inline = false, agentName = "这个智能体", onChecked, onAsk }: {
  entry: WorkspaceEntry; context: MutationContext; sessionKey: string; mayReadOriginal: boolean;
  readToolOnOpen?: boolean; agentName?: string; onChecked?(entry: WorkspaceEntry): void;
  /** Drawn under the step's own row: without the lines that say again what the row says. */
  inline?: boolean;
  /** Puts a sentence into the composer (把这段错误发给它). */
  onAsk?: ((text: string) => void) | undefined;
}) {
  const [value, setValue] = useState(() => readCache.get(`${context.projectId}\0${sessionKey}\0${entry.id}`) ?? entry);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const scope = `${context.projectId}\0${sessionKey}\0${entry.id}`;
  const current = useRef(scope); current.current = scope;
  const uncheckedMessage = entry.kind === "message" && entry.role === "input" && entry.inputBinding === "unchecked";
  const read = async () => {
    if (!entry.turnId || !entry.nativeItemId) return;
    setBusy(true); setError("");
    try {
      const result = await sessionClient("", context.projectId).timelineItem(sessionKey, entry.turnId, entry.nativeItemId);
      if (current.current !== scope) return;
      if (result.turnId !== entry.turnId || result.nativeItemId !== entry.nativeItemId) throw new Error("详情与所选活动不符");
      setValue(result);
      // A step read once is not read again when it is opened a second time (the page keeps the last few).
      readCache.delete(scope); readCache.set(scope, result);
      while (readCache.size > 40) readCache.delete(readCache.keys().next().value!);
      if (uncheckedMessage && result.nativeKind === "userMessage" &&
        (result.kind === "message" && result.role === "input" && !result.inputBinding ||
          result.kind === "notice" && result.label !== "未核对的原生输入")) onChecked?.(result);
    } catch (cause) { if (current.current === scope) setError(errorText(cause)); }
    finally { if (current.current === scope) setBusy(false); }
  };
  // A "not checked" input: opening its source asks the service to check this one Item with its own budget; what comes back replaces the notice.
  const unchecked = entry.kind === "notice" && entry.nativeKind === "userMessage" && entry.label === "未核对的原生输入";
  const autoReadTool = entry.kind === "tool" && mayReadOriginal && readToolOnOpen && entry.detailAvailable && !entry.detail && !(value.kind === "tool" && value.detail);
  useEffect(() => {
    current.current = scope;
    if (entry.kind === "message" && entry.truncated || uncheckedMessage || unchecked || autoReadTool) void read();
    return () => { current.current = ""; };
  }, [scope, autoReadTool]);
  return <>
    {!(inline && value.kind === "tool") && <>
      <p className="text-caption text-muted-foreground">{entryAuthorText(value.author, agentName, context.principal.actorId)}{value.occurredAt ? ` · ${fullTime(value.occurredAt)}` : " · 来源未提供时间"}</p>
      <ActorIdentifiers actors={[["发送者", value.author.kind === "actor" ? value.author.id ?? value.author.label : null]]} />
    </>}
    {value.kind === "tool" ? <>
      {/* Opened under its own row the step is not named again: the row says what it is, the detail says what it did (list item 35: no repeated or internal lines). */}
      {!inline && <>
        <p className="font-medium">{mayReadOriginal ? toolLabel(value.name) : toolKindLabel[toolKind(value)]}</p>
        {mayReadOriginal && <p className="text-text-secondary [overflow-wrap:anywhere]">{value.preview || toolStepText(value)}</p>}
        <p className="text-caption text-muted-foreground">{toolStepState(value)}{value.exitCode !== null ? ` · 退出码 ${value.exitCode}` : ""}</p>
      </>}
      {value.detail && mayReadOriginal ? <>
        <StepDetail entry={value} detail={value.detail} onAsk={onAsk} />
        {value.detail.resources.length > 0 && <ul className="flex flex-col gap-0.5 font-mono text-caption">{value.detail.resources.map(resource => <li key={resource}>{resource}</li>)}</ul>}
      </> : value.detailAvailable && mayReadOriginal ? <Button size="compact" className="self-start" disabled={busy} onClick={() => void read()}>{busy ? "读取中…" : "读取原始输入与输出"}</Button>
        : <p className="text-caption text-muted-foreground">{mayReadOriginal ? toolDetailReason(value.detailReason) : "当前身份可阅读活动摘要；原始输入与输出未获授权。"}</p>}
    </> : <div className={replyProse}><MarkdownBody tables="band" source={value.body} identity={`workspace-detail-${value.id}`} projectId={context.projectId} topHeading={4} linkify refLinks /></div>}
    {busy && <p role="status" className="text-caption text-muted-foreground">正在读取完整内容…</p>}
    {error && <Notice tone="error" action={<Button size="compact" disabled={busy} onClick={() => void read()}>重试详情</Button>}>{error}</Notice>}
    {value.truncated && !busy && <p className="text-caption text-muted-foreground">来源内容仍有截断，当前显示不能代表完整原件。</p>}
    <FullIdentifiers summary="排查用" rows={[
      { label: "轮次 ID", value: value.turnId || "未提供" }, { label: "条目 ID", value: value.nativeItemId || "未提供" },
      { label: "来源", value: value.origin ? originKinds[value.origin.kind] ?? "来源类型未识别" : "未关联业务来源", text: true },
      { label: "读取于", value: fullTime(value.observedAt) ?? "没读到", text: true },
    ]} />
  </>;
}

/** One saved message: its state, the reply, and the read receipt or withdrawal the sender may record. */
function MessageInspector({ id, context, snapshot, onApplied }: { id: string; context: MutationContext; snapshot: SessionSnapshot; onApplied(): void }) {
  // Each opening reads the message again: an answer from an earlier opening never decides what may be recorded now.
  const [openedAt] = useState(() => Date.now());
  const read = useProjectQuery(context.projectId, ["session-messages", id, "detail", openedAt], async signal => {
    const result = await sessionClient("", context.projectId).message(id, signal);
    const target = result.message.target;
    if (result.message.id !== id || result.message.projectId !== context.projectId || `${target.kind}:${target.kind === "owned" ? target.sessionId : target.linkId}` !== snapshot.session.key)
      throw new Error("消息详情与所选智能体不符");
    return result;
  }, { refetchInterval: 5000 });
  const value = read.data;
  if (!value) return read.isError ? <Notice tone="error" action={<Button size="compact" onClick={() => void read.refetch()}>重试</Button>}>{errorText(read.error)}</Notice>
    : <p role="status" className="text-small text-muted-foreground">正在读取消息…</p>;
  const { message, processing } = value as { message: SessionMessageRecord; processing: SessionMessageProcessing | null };
  const canRead = message.target.kind === "owned" && !message.readReceipt && processing?.receiverActorId === context.principal.actorId
    && processing.projectId === context.projectId && processing.messageId === message.id && processing.sessionId === message.target.sessionId && !!processing.nativeTurnId?.trim()
    && (processing.state === "running" && message.state === "processing" || ["completed", "failed"].includes(processing.state) && ["replied", "completed_without_reply", "failed"].includes(message.state));
  const applied = () => { void read.refetch(); onApplied(); };
  const failureNotice = processing?.failure ? messageFailureNotice(processing.state, processing.failureCategory, processing.failure) : null;
  return <div className="flex min-w-0 flex-col gap-3 text-small">
    {read.isError && <Notice tone="error">重新读取失败：{errorText(read.error)}；下面是上次读回，当前待核对。</Notice>}
    <h3 className="text-label font-semibold">消息详情 · {messageStates[message.state]}</h3>
    <p className="text-caption text-muted-foreground">发送于 {fullTime(message.createdAt)}{message.senderActorId === context.principal.actorId ? " · 由我发送" : ""}{senderClassLabel(message.senderClass) ? ` · 发送者：${senderClassLabel(message.senderClass)}` : ""}</p>
    <div className={replyProse}><MarkdownBody tables="band" source={message.content} identity={`message-detail-${message.id}`} projectId={context.projectId} topHeading={4} linkify refLinks /></div>
    {processing?.response && <><h3 className="text-label font-semibold">回复</h3><div className={replyProse}><MarkdownBody tables="band" source={processing.response} identity={`message-response-${processing.id}`} projectId={context.projectId} topHeading={4} linkify refLinks /></div></>}
    {failureNotice && <Notice tone={failureNotice.tone}>{failureNotice.text}</Notice>}
    {message.blockedReason && <p className="text-text-secondary">等待原因：{grantBlockText(message.blockedReason) ?? message.blockedReason}</p>}
    {message.readReceipt && <p className="text-text-secondary">已读回执：{message.readReceipt.evidence} · {fullTime(message.readReceipt.at)}</p>}
    {canRead && <ActionForm context={{ ...context, draftScope: `message-read:${message.id}` }} requiredPermissions={["session"]} title="记录本人已读原消息" fields={[{ name: "evidence", label: "阅读证据", kind: "textarea" }]} build={v => ({ type: "session.message.receipt", messageId: message.id, stage: "read", evidence: v.evidence })} onApplied={applied} />}
    {(["queued", "manual_pending"].includes(message.state)) && message.senderActorId === context.principal.actorId && <ActionForm context={{ ...context, draftScope: `message-cancel:${message.id}`, draftBaseline: String(message.version) }} requiredPermissions={["session"]} title="取消待处理消息" fields={[{ name: "reason", label: "取消原因", kind: "textarea" }]} build={v => ({ type: "session.message.cancel", messageId: message.id, expectedVersion: message.version, reason: v.reason })} onApplied={applied} />}
    {message.state === "manual_pending" && <p className="text-caption text-muted-foreground">外部消息仍待人工转交；保存不代表已送达或已读。</p>}
    <FullIdentifiers rows={[{ label: "消息 ID", value: message.id }, { label: "发送者", value: message.senderActorId }, { label: "发送者类别", value: senderClassLabel(message.senderClass) ?? undefined }, { label: "处理记录 ID", value: processing?.id }, { label: "原轮次 ID", value: processing?.nativeTurnId }]} />
  </div>;
}

/** What was said: a reply's or a message's text (not the buttons, steps or receipts around it). */
const saidText = (node: Node) => !!(node instanceof Element ? node : node.parentElement)?.closest("[data-workspace-entry] .markdown-body, [data-workspace-entry] [data-said]");
/** 引用自 前端实现 · 14:21, or 引用自 我说的 · 14:12. */
const saidSource = (range: Range) => {
  const entry = (range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement)?.closest<HTMLElement>("[data-workspace-entry]");
  if (!entry) return "对话";
  const who = entry.getAttribute("aria-label") === "我发出的消息" ? "我说的" : entry.getAttribute("aria-label") ?? "对话";
  // The short time only: the time element also carries the full moment for screen readers, and a prefix such as 发出.
  const at = shortTime(entry.querySelector("time[datetime]")?.getAttribute("datetime"));
  return [who, at].filter(Boolean).join(" · ");
};

export function SessionTimeline({ context, snapshot, onApplied, taskHref, titleOf: knownTitleOf, refresh = 0, reauthorizeVersion = 0, progress = null, waitingTurnIds, holdReason = null, onReadFiles, onRound, onReach, onReadingDown, pinned, onGiven, quote, onQuote, onQuoteClear, stopRequest = 0, children }: {
  context: MutationContext; snapshot: SessionSnapshot; onApplied(): void; taskHref(taskId: string): string; titleOf?(taskId: string): string | null; refresh?: number; reauthorizeVersion?: number;
  progress?: NativeProgressView | null; waitingTurnIds?: ReadonlySet<string>; holdReason?: string | null;
  /** The files the steps read back so far say they read (newest first), for the right column's 最近读过的文件. Called when they change. */
  onReadFiles?(files: { path: string; at: string | null }[]): void;
  /** The latest round's steps (how many, how many failed, the strip), for the page's 现在 card. Called when they change. */
  onRound?(stats: RoundStats | null): void;
  /** What can be done to the agent now, from the composer, for the page's 你能对它做什么. */
  onReach?(summary: ComposerSummary): void;
  /** The conversation is being read down (true after about 40px of scrolling down) or back up (false): the page folds its 现在 card to one line. */
  onReadingDown?(down: boolean): void;
  /** Bumped by the page's 你能对它做什么 → 停止…: opens the stop confirmation, as the live line's own button does. */
  stopRequest?: number;
  /** Pinned above the composer, outside the scrolling conversation: the agent's open decision request (对话与确认, ChatAsk). */
  pinned?: ReactNode;
  /** What it gave in this conversation (documents, pages, long outputs; newest first) and how many replies it wrote, for the reading column. */
  onGiven?(given: { items: GivenItem[]; replies: number }): void;
  /** Words chosen in the reading column for the next message (引用着问它), and taking them away. */
  quote?: ReaderQuote | null;
  onQuoteClear?(): void;
  /** Words selected in what was said (引用着问它 in the conversation): put above the box, as from the reading column. */
  onQuote?(quote: ReaderQuote): void;
  children?: ReactNode;
}) {
  const timeline = useSessionTimeline(context.token, context.projectId, context.principal.actorId, snapshot.session.key, refresh, reauthorizeVersion);
  // The agent as the team space draws it (agentLook): its duty's colour, figure and shape, on every reply and on the live line.
  const duties = useDuties(context.projectId);
  const look = agentLook(snapshot.session, duties.toneOf);
  const settledEntries = useMemo(() => settleEndedTools(timeline.entries, timeline.turns), [timeline.entries, timeline.turns]);
  // Message ids the page shows, so the message list is read far enough to tell who sent each and what was answered.
  const wantedMessages = useMemo(() => [...new Set([...settledEntries, ...timeline.pending].flatMap(entry => entry.origin?.kind === "message" ? [entry.origin.id] : []))], [settledEntries, timeline.pending]);
  const activeId = timeline.live?.activeTurnId ?? "";
  // The reply reached the timeline on the 1.5 s update channel; the receipt and the header read the snapshot. Read it now instead of at its next tick, so the three settle together.
  const seenActive = useRef(activeId);
  const settleRead = useRef(onApplied); settleRead.current = onApplied;
  useEffect(() => {
    const was = seenActive.current; seenActive.current = activeId;
    if (was && !activeId) settleRead.current?.();
  }, [activeId]);
  const facts = useMessageFacts(context.projectId, snapshot.session.key, wantedMessages, timeline.loaded && !timeline.denied, `${settledEntries.length}:${timeline.pending.length}:${timeline.turns.length}:${activeId}`);
  const rounds = useMemo(() => buildRounds(settledEntries, timeline.pending, timeline.turns, { messages: facts.messages, me: context.principal.actorId }),
    [settledEntries, timeline.pending, timeline.turns, facts.messages, context.principal.actorId]);
  const items = useMemo(() => roundEntries(rounds), [rounds]);
  // 它给过你的东西: the documents and pages its replies hold and the outputs long enough for a tab of their own, newest first.
  const given = useMemo(() => givenIn(items, context.projectId, snapshot.session.target.kind === "owned" ? snapshot.session.target.sessionId : null), [items, context.projectId, snapshot.session.target]);
  const givenKey = `${given.replies}|${given.items.map(entry => entry.item.key).join(",")}`;
  const givenSink = useRef(onGiven);
  givenSink.current = onGiven;
  useEffect(() => { givenSink.current?.(given); }, [givenKey]); // eslint-disable-line react-hooks/exhaustive-deps -- the key says when it changed
  // The reader's own sends are drawn here from Enter on; the composer fills these in.
  const sendsScope = `${context.projectId}\0${context.principal.actorId}\0${snapshot.session.key}`;
  const localSends = useLocalSends(sendsScope);
  const sendActions = useRef<SendActions | null>(null);
  const queueActions = useRef<QueueActions | null>(null);
  const composerHandle = useRef<ComposerHandle | null>(null);
  const [queueState, setQueueState] = useState<QueueState>(noQueueState);
  const localShown = visibleSends(localSends.sends, items, timeline.pending, context.principal.actorId);
  const readFiles = useMemo(() => recentReadFiles(items), [items]);
  const readFilesKey = readFiles.map(file => file.path).join("\n");
  const onReadFilesRef = useRef(onReadFiles); onReadFilesRef.current = onReadFiles;
  useEffect(() => { onReadFilesRef.current?.(readFiles); }, [readFilesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const roundRows = useMemo(() => timelineRows(rounds), [rounds]);
  // The latest round's steps go up to the 现在 card.
  const latestStats = useMemo(() => {
    const last = rounds.at(-1);
    const tools = last ? last.body.filter((entry): entry is WorkspaceTool => entry.kind === "tool") : [];
    return tools.length ? stepsOf(tools) : null;
  }, [rounds]);
  const statsKey = latestStats ? `${latestStats.total}:${latestStats.failed}:${latestStats.retried}:${latestStats.running}:${latestStats.marks.join("")}` : "";
  const onRoundRef = useRef(onRound); onRoundRef.current = onRound;
  useEffect(() => { onRoundRef.current?.(latestStats); }, [statsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The stop dialog opens from the live line's 停止这一轮… (the composer holds it and says whether stopping is possible now).
  const [stopOpen, setStopOpen] = useState(false);
  useEffect(() => { if (stopRequest) setStopOpen(true); }, [stopRequest]);
  // The turn the reader asked to stop: the live line says 正在停… until that turn has ended.
  const [stopAsked, setStopAsked] = useState<string | null>(null);
  const [reach, setReach] = useState<ComposerSummary | null>(null);
  // The business nodes of the Tasks this agent accepted, from the earliest round on the page: reading history further back brings the nodes of its range.
  const historyLeft = !!(timeline.nextCursor || timeline.messagesCursor);
  const since = useMemo(() => {
    if (!historyLeft) return null;
    const times = rounds.flatMap(round => { const time = Date.parse(round.at ?? round.sentAt ?? ""); return Number.isNaN(time) ? [] : [time]; });
    return times.length ? new Date(Math.min(...times)).toISOString() : "";
  }, [rounds, historyLeft]);
  const nodesEnabled = timeline.loaded && !timeline.denied && since !== "";
  const nodeRead = useBusinessNodes(context.projectId, snapshot.session.key, since || null, nodesEnabled,
    `${refresh}:${timeline.turns.length}:${timeline.live?.activeTurnId ?? ""}`);
  // The landing waits for the nodes too: they add lines between the rounds and move everything under them.
  const nodesSettled = !nodesEnabled || nodeRead.loaded || nodeRead.error;
  const rows = useMemo(() => rowsWithNodes(roundRows, timeline.denied ? [] : nodeRead.nodes), [roundRows, nodeRead.nodes, timeline.denied]);
  // 你上次看到这里: read once per agent when its page opens (what you saw on the visit before), and drawn for the whole visit.
  const seenLineRef = useRef<{ key: string; id: string | null } | null>(null);
  if (seenLineRef.current?.key !== snapshot.session.key) seenLineRef.current = { key: snapshot.session.key, id: readSeenEntry(seenScope(context.principal.actorId, context.projectId), snapshot.session.key) };
  const seenLine = seenLineRef.current;
  const lineIndex = seenLine.id ? items.findIndex(entry => entry.id === seenLine.id) : -1;
  const lineCount = lineIndex >= 0 ? newSince(items, seenLine.id) : 0;
  const lineBefore = lineCount > 0 ? items.slice(lineIndex + 1).find(entry => entry.kind === "message")?.id ?? null : null;
  const deliveryFacts = useMemo(() => nodeRead.loaded && !nodeRead.error ? nodeRead.nodes.flatMap(item => item.node.kind === "delivered" && item.occurredAt
    ? [{ taskId: item.node.taskId, deliveryId: item.node.deliveryId, number: item.node.number, label: item.node.artifact.label, at: item.occurredAt }] : []) : null, [nodeRead]);
  const lastReply = useMemo(() => lastReplyId(rounds), [rounds]);
  // Titles of the Tasks the rounds are for: what the page already knows, then one read for the rest (the newest few).
  const unknownTasks = useMemo(() => [...new Set(rounds.flatMap(round => round.taskId && !knownTitleOf?.(round.taskId) && round.taskId !== snapshot.currentWork?.id ? [round.taskId] : []))].slice(-12).sort(), [rounds, knownTitleOf, snapshot.currentWork?.id]);
  const taskFacts = useProjectQuery(context.projectId, ["round-task-titles", ...unknownTasks], async () => {
    const settled = await Promise.allSettled(unknownTasks.map(id => api().leaderTask(context.projectId, id)));
    const titles: Record<string, string> = {};
    settled.forEach((result, index) => { if (result.status === "fulfilled" && result.value.taskId === unknownTasks[index]) titles[unknownTasks[index]!] = result.value.title; });
    return titles;
  }, { enabled: unknownTasks.length > 0 && !timeline.denied, retry: false, keepPrevious: true });
  const titleOf = (taskId: string): string | null => shownTaskTitle(snapshot.currentWork?.id === taskId ? snapshot.currentWork.title : knownTitleOf?.(taskId) ?? taskFacts.data?.[taskId] ?? null);
  const taskLink = (taskId: string, runId: string) => `${taskHref(taskId)}${taskHref(taskId).includes("?") ? "&" : "?"}run=${encodeURIComponent(runId)}`;
  const grantNotice = useMemo(() => grantBlockedNotice(items), [items]);
  const summaries = useMemo(() => turnSummaries(items, timeline.turns, snapshot.results, waitingTurnIds, deliveryFacts), [items, timeline.turns, snapshot.results, waitingTurnIds, deliveryFacts]);
  const [inspector, setInspector] = useState<{ entry: WorkspaceEntry } | { messageId: string } | null>(null);
  const inspectorTrigger = useRef<HTMLElement | null>(null);
  const inspect = (selection: NonNullable<typeof inspector>) => {
    inspectorTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setInspector(selection);
  };
  const [nearBottom, setNearBottom] = useState(true);
  // How much came in while the reader was reading higher up (list item 11: the way back says how many are waiting), and a mark on the tab when a reply
  // arrived while the reader was in another tab (item 18).
  /** The newest entry the reader had seen when they left the live end: only messages after it are new (earlier pages read in are not). */
  const seenLast = useRef<string | null>(null);
  const [unseen, setUnseen] = useState(0);
  const scrollMemory = useRef({ top: 0, run: 0 });
  // Set by the reader's wheel, touch or keys, so scrolling the page does by itself (landing, following new text) never folds the card.
  const userScroll = useRef(false);
  const onReadingDownRef = useRef(onReadingDown); onReadingDownRef.current = onReadingDown;
  const userTimer = useRef<number | undefined>(undefined);
  // A press counts as scrolling only on the list's own scroll bar (the list itself is the target): a press on a button inside it is not, so a
  // scroll that reaches the page during that press (one the page or a tool made just before) never folds the 现在 card and moves the button
  // away between press and release.
  const markUserScroll = () => { userScroll.current = true; window.clearTimeout(userTimer.current); userTimer.current = window.setTimeout(() => { userScroll.current = false; }, 600); };
  // While the reader is about to press something in the conversation, the page does not take it to its end by itself, so what they reach for
  // stays under the pointer: the pointer rests on something pressable or inside an opened steps card, or it moved within the last second;
  // for a moment after they press or type in it; and while an opened step is being brought into sight. A pointer resting on the text or on
  // blank space does not hold it. Held, new content only lights 回到最新内容; following resumes with the next change once they have let go.
  const pointerAt = useRef<Element | null>(null);
  const movedAt = useRef(-Infinity);
  const pointerXY = useRef({ x: -1, y: -1 });
  const pressedAt = useRef(-Infinity);
  const pressed = () => { pressedAt.current = performance.now(); };
  const held = (node: HTMLElement) => {
    const now = performance.now(), hit = pointerAt.current?.closest(pressable);
    const reaching = !!hit && node.contains(hit);
    return reaching || now - movedAt.current < 1000 || now - pressedAt.current < 1500 || node.dataset.revealing !== undefined;
  };
  const followToEnd = (node: HTMLElement) => {
    if (held(node)) { setNearBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 90); return; }
    node.scrollTop = node.scrollHeight; followedTo.current = node.scrollTop; setNearBottom(true);
  };
  useEffect(() => () => window.clearTimeout(userTimer.current), []);
  const scroll = useRef<HTMLDivElement | null>(null);
  const viewportSize = useRef({ width: 0, height: 0 });
  const follow = useRef(true);
  const anchor = useRef<ReadingPosition | null>(null);
  const restore = useRef<ReadingPosition | null>(null);
  const cacheGeneration = useRef(viewCacheGeneration);
  /** Where the list was last put back to after a change of size: the scroll event that follows is the page's own, not the reader's. */
  const putBack = useRef<number | null>(null);
  /** Where following the end last put the list, until a place is noted again: a move is read from here while the end is moving away frame by frame. */
  const followedTo = useRef<number | null>(null);
  /** Whether a reading place may be kept now: the list is drawn, reading is allowed, and the kept places were not cleared since (a sign-out). */
  const mayKeep = useRef<(node: HTMLElement) => boolean>(() => false);
  mayKeep.current = node => !!node.clientHeight && !timeline.denied && cacheGeneration.current === viewCacheGeneration;
  const scope = `${context.token}\0${context.projectId}\0${context.principal.actorId}\0${snapshot.session.key}`;
  const historyFill = useRef({ scope, count: 0, busy: false });
  // Bumped when an automatic read has settled: the page it brought re-renders before the read is marked done, so the check that follows it would
  // still see it busy and stop after one page; this runs the check again once it is done.
  const [fillSettled, setFillSettled] = useState(0);
  /** Opening an agent lands on its last reply once; a saved reading position (coming back from a Task) wins. */
  const landing = useRef(false);
  /** Coming back to an agent you left at its end: land at the end again, unless something new came after what you saw (then the line wins). */
  const landAtEnd = useRef(false);
  useLayoutEffect(() => {
    historyFill.current = { scope, count: 0, busy: false };
    cacheGeneration.current = viewCacheGeneration;
    const saved = readingPositions.get(scope) ?? null;
    // A place in the middle is put back as it was. Following the end is not a place: it goes through landing, so 你上次看到这里 can win.
    landing.current = saved === null || saved.follow;
    landAtEnd.current = !!saved?.follow;
    restore.current = saved?.follow ? null : saved; follow.current = saved?.follow ?? true;
    inspectorTrigger.current = null; setInspector(null); setNearBottom(saved?.follow ?? true);
  }, [scope]);
  useEffect(() => { if (timeline.denied) { readingPositions.delete(scope); expandedTools.delete(scope); inspectorTrigger.current = null; setInspector(null); } }, [scope, timeline.denied]);
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    viewportSize.current = { width: node.clientWidth, height: node.clientHeight };
    let hidden = node.clientHeight === 0;
    // After the page scrolled by itself or the list was put back, the place is read again once things are at rest. Not at once: while the 现在 card folds
    // (200ms) the page scrolls back and the list grows step by step, and the place from before the fold is the one to keep through all of it.
    let rest = 0, frame = 0;
    const note = () => {
      putBack.current = null;
      // A place still waiting to be opened on (the conversation is being read) is not overwritten by where the empty list stands.
      if (mayKeep.current(node) && !travelling(node) && !restore.current && readingPositions.has(scope)) keepPlace(scope, node, follow.current);
    };
    // The timer can come due with the list already moved and the page not yet told (its scroll not heard, the observers not run). Noted then, the move
    // would be kept for good instead of made up for, and the text jumped by it. So it is noted only after the next frame, which does both.
    const atRest = () => {
      window.clearTimeout(rest); cancelAnimationFrame(frame);
      rest = window.setTimeout(() => { frame = requestAnimationFrame(() => { rest = window.setTimeout(note); }); }, 300);
    };
    const observer = new ResizeObserver(() => {
      if (node.clientHeight === 0) { hidden = true; viewportSize.current = { width: 0, height: 0 }; return; }
      const position = readingPositions.get(scope);
      const changed = viewportSize.current.width !== node.clientWidth || viewportSize.current.height !== node.clientHeight;
      // On the way to a message (a link, 还没选): the size change is the page's own doing (回到最新内容 appearing, the 现在 card folding), not a
      // reason to put the old reading place back; aim at the message again from here.
      if (travelling(node)) reaim(node);
      // While an opened step is being brought into sight, that says where the list stands: the place from before it is not put back over it. The two
      // run in no order to count on, and the last one would stay (a step opened on a phone, the 现在 card unfolding just then, was left half out of sight).
      else if ((hidden || changed && !follow.current) && position) { if (hidden || node.dataset.revealing === undefined) { restorePosition(node, position); putBack.current = node.scrollTop; } atRest(); }
      viewportSize.current = { width: node.clientWidth, height: node.clientHeight };
      hidden = false;
      // Reflow changes scrollHeight; retain the reader's prior follow intention.
      if (follow.current && !anchor.current) followToEnd(node);
      else if (!anchor.current) setNearBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 90);
    });
    observer.observe(node);
    // While what is above folds (the 现在 card, the phone tiles) the list moves up the page. Often its own size does not change with it: on a phone it has
    // its least height, and only the page scrolls back. So the place is put back on every step of the fold, before it is painted.
    const above = new ResizeObserver(() => {
      const position = readingPositions.get(scope);
      if (!position || !mayKeep.current(node) || travelling(node) || restore.current || Math.abs(pageTopOf(node, node) - position.listTop) < .5) return;
      if (!follow.current && node.dataset.revealing === undefined && pageTopOf(node, node) < position.listTop) { restorePosition(node, position); putBack.current = node.scrollTop; }
      atRest();
    });
    for (const part of Array.from(agentPage(node)?.children ?? [])) above.observe(part);
    // A jump (a link, 还没选) leaves the end, and where it lands is the reading place: a later change of size keeps it instead of following the end.
    const leave = () => { follow.current = false; };
    const land = () => {
      if (!mayKeep.current(node)) return;
      const left = node.scrollHeight - node.scrollTop - node.clientHeight;
      follow.current = left < 4; setNearBottom(left < 90);
      keepPlace(scope, node, follow.current);
    };
    node.addEventListener(placing, leave);
    node.addEventListener(placed, land);
    const page = agentPage(node);
    page?.addEventListener("scroll", atRest, { passive: true });
    return () => {
      observer.disconnect(); above.disconnect(); node.removeEventListener(placing, leave); node.removeEventListener(placed, land);
      window.clearTimeout(rest); cancelAnimationFrame(frame); page?.removeEventListener("scroll", atRest);
    };
  }, [scope]);
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    if (restore.current && timeline.loaded && !timeline.moreBusy && items.length) {
      restorePosition(node, restore.current); restore.current = null;
    } else if (landing.current && timeline.loaded && facts.settled && nodesSettled && !timeline.moreBusy) {
      // Wait for the message list too: it adds the replies and folds the Leader's lines, which moves everything.
      if (timeline.error || timeline.denied) landing.current = false;
      else if (items.length) {
        landing.current = false; anchor.current = null;
        // Something came after what you last saw here: open on 你上次看到这里 (ChatFlow 2), clear of the 32px top fade, with 回到最新内容 counting what is below.
        // A round running now still wins: what is happening is at the end (landOnLastReply).
        const line = node.querySelector(".workspace-tool.running, [data-running-tail]") ? null : node.querySelector<HTMLElement>("[data-seen-line]");
        if (line) { node.scrollTop += line.getBoundingClientRect().top - node.getBoundingClientRect().top - 56; seenLast.current = seenLine.id; }
        else if (landAtEnd.current) node.scrollTop = node.scrollHeight;
        else landOnLastReply(node);
        landAtEnd.current = false;
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 90; setNearBottom(follow.current);
        if (!follow.current) readingPositions.set(scope, readingPosition(node, false));
      }
    } else if (anchor.current && !timeline.moreBusy) {
      restorePosition(node, anchor.current);
      anchor.current = null;
    } else if (!anchor.current && follow.current) followToEnd(node);
    // Not following: new content stays below, and once it puts the end out of reach 回到最新内容 says so.
    else if (!anchor.current) setNearBottom(node.scrollHeight - node.scrollTop - node.clientHeight < 90);
  }, [items, rows.length, localShown.length, timeline.moreBusy, timeline.turns, timeline.loaded, facts.settled, nodesSettled]);
  // Pressing Enter takes the reader to the end: their own message must be in sight.
  const sentCount = useRef(localSends.sends.length);
  useEffect(() => {
    if (localSends.sends.length > sentCount.current && scroll.current) { follow.current = true; setNearBottom(true); scroll.current.scrollTop = scroll.current.scrollHeight; }
    sentCount.current = localSends.sends.length;
  }, [localSends.sends.length]);
  // The sidebar's 有新的: while this page is open and in front, what the agent has done is seen, by the page's own latest reading of it (the
  // sidebar's list can be a step behind: leaving just after the agent finished must not mark that as new on the next refresh).
  const progressAt = snapshot.session.lastProgressAt;
  useEffect(() => {
    const seen = seenScope(context.principal.actorId, context.projectId);
    const mark = () => { if (!document.hidden) markSeen(seen, snapshot.session.key, progressAt); };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => { mark(); document.removeEventListener("visibilitychange", mark); };
  }, [context.principal.actorId, context.projectId, snapshot.session.key, progressAt]);
  // 看到哪里 moves on only once the reader has really reached the end: not while the page is still landing (nearBottom starts true and the
  // landing moves it), so opening on 你上次看到这里 and leaving without reading down keeps the line for the next visit. Checked when the
  // content changes and when a scroll (a smooth one included) arrives at the end.
  const saveIfAtEnd = useRef(() => {});
  saveIfAtEnd.current = () => {
    const latest = items.at(-1)?.id;
    const node = scroll.current;
    const atEnd = !!node && !landing.current && !restore.current && node.scrollHeight - node.scrollTop - node.clientHeight < 90;
    if (atEnd && latest && timeline.loaded && !document.hidden) saveSeenEntry(seenScope(context.principal.actorId, context.projectId), snapshot.session.key, latest);
  };
  useEffect(() => { if (nearBottom) saveIfAtEnd.current(); }, [nearBottom, items, timeline.loaded, context.projectId, snapshot.session.key]);
  useEffect(() => {
    // The state can still say "at the end" in the commit where the landing has just moved to 你上次看到这里: ask the list itself.
    const node = scroll.current;
    const atEnd = nearBottom && (!node || node.scrollHeight - node.scrollTop - node.clientHeight < 90);
    if (atEnd || seenLast.current === null) { seenLast.current = items.at(-1)?.id ?? null; setUnseen(0); return; }
    setUnseen(newSince(items, seenLast.current));
  }, [nearBottom, items]);
  const lastAssistant = [...items].reverse().find(entry => entry.kind === "message" && entry.role === "assistant")?.id ?? null;
  const heardReply = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!timeline.loaded) return;
    if (heardReply.current !== undefined && lastAssistant && lastAssistant !== heardReply.current && document.hidden && !document.title.startsWith("● ")) document.title = `● ${document.title}`;
    heardReply.current = lastAssistant;
  }, [lastAssistant, timeline.loaded]);
  useEffect(() => {
    const clear = () => { if (!document.hidden && document.title.startsWith("● ")) document.title = document.title.slice(2); };
    document.addEventListener("visibilitychange", clear); window.addEventListener("focus", clear);
    return () => { document.removeEventListener("visibilitychange", clear); window.removeEventListener("focus", clear); };
  }, []);
  // A failed read keeps what was read and tries again by itself (item 13): the old content stays, faded, with when it was read.
  useEffect(() => {
    if (!timeline.error || timeline.denied) return;
    const timer = window.setTimeout(timeline.reread, 15000);
    return () => window.clearTimeout(timer);
  }, [timeline.error, timeline.denied]); // eslint-disable-line react-hooks/exhaustive-deps
  const more = async (keepLatest = false) => {
    const node = scroll.current;
    if (node) {
      follow.current = keepLatest;
      anchor.current = readingPosition(node, keepLatest);
    }
    await timeline.loadMore();
  };
  useEffect(() => {
    const node = scroll.current;
    if (!node) return;
    const fill = () => {
      const budget = historyFill.current;
      if (budget.scope !== scope || budget.busy || budget.count >= 3 || !follow.current ||
        !timeline.loaded || timeline.denied || timeline.error || timeline.moreBusy || timeline.reconciling ||
        !(timeline.nextCursor || timeline.messagesCursor) || node.clientHeight < 1) return;
      // Judged by the entries themselves, not scrollHeight: a quiet line laid over the gap under the last entry may reach past the padding without the
      // conversation filling anything.
      const first = node.firstElementChild?.getBoundingClientRect(), last = node.lastElementChild?.getBoundingClientRect();
      if (!first || !last || node.clientHeight - (last.bottom - first.top) < Math.max(120, node.clientHeight * .2)) return;
      budget.count++; budget.busy = true;
      void more(true).finally(() => { budget.busy = false; setFillSettled(turn => turn + 1); });
    };
    const observer = new ResizeObserver(fill);
    observer.observe(node); fill();
    return () => observer.disconnect();
  }, [scope, items, timeline.loaded, timeline.denied, timeline.error, timeline.moreBusy,
    timeline.reconciling, timeline.nextCursor, timeline.messagesCursor, fillSettled]);
  const applied = () => { timeline.refresh(); onApplied(); };
  const activeTurn = timeline.live?.activeTurnId
    ? timeline.turns.find(turn => turn.id === timeline.live!.activeTurnId && turn.state === "running") : undefined;
  const live = timeline.live?.freshness === "live";
  const currentTool = live && activeTurn ? [...items].reverse().find((entry): entry is WorkspaceTool => entry.kind === "tool" && entry.turnId === activeTurn.id && entry.state === "running") ?? null : null;
  const replying = live && !!activeTurn && items.some(entry => entry.turnId === activeTurn.id && entry.kind === "message" && entry.role === "assistant" && entry.state === "running");
  // Waiting: a message of mine that is saved but not yet being answered, with how long it has waited (the live turn has its own line).
  const waitingSince = !activeTurn ? items.filter((entry): entry is Extract<WorkspaceEntry, { kind: "message" }> => entry.kind === "message" && entry.role === "input" && entry.state === "pending"
    && entry.author.kind === "actor" && entry.author.id === context.principal.actorId && !!entry.occurredAt).map(entry => entry.occurredAt!).sort()[0] ?? null : null;
  const now = useNow(live && !!activeTurn || !!waitingSince || localShown.some(send => send.state === "unknown"));
  const source = activeTurn?.origin;
  const limitations = [...new Set([...(timeline.page?.limitations ?? []), ...(timeline.live?.limitations ?? [])])];
  const mayReadOriginal = timeline.page?.capabilities.originalToolDetail ?? false;
  /** Scrolls an entry of the conversation into the middle and marks it for a moment (the yellow mark fades after 1.6s; none moves with reduced motion). */
  const jumpTo = (entryId: string): boolean => {
    const node = scroll.current;
    const target = node ? [...node.querySelectorAll<HTMLElement>("[data-workspace-entry]")].find(item => item.dataset.workspaceEntry === entryId) : null;
    if (!node || !target) return false;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    follow.current = false;
    placeInView(target, { reduced });
    // As the drawing has it (ChatFlow 6): an amber bar on the left and an amber ground, gone after 1.6s. The ring carries the ground 8px past the
    // entry's other three sides; the bar sits on its left edge, where the conversation's own edge would cut anything further out. Nothing moves.
    const mark = ["bg-warning/10", "ring-8", "ring-warning/10", "before:absolute", "before:-inset-y-2", "before:left-0", "before:w-[3px]", "before:bg-warning"];
    target.classList.add("relative", "rounded-r-md", "transition-[background-color,box-shadow]", "duration-300", "motion-reduce:transition-none", ...mark);
    target.dataset.jumpedTo = "";
    window.setTimeout(() => { target.classList.remove(...mark); delete target.dataset.jumpedTo; }, 1600);
    return true;
  };
  const fillComposer = (text: string) => composerHandle.current?.fill(text);
  // An address with `at=<entry>` (and this agent's `session=`) opens on that entry: scrolled to the middle and marked for a moment.
  const wanted = useRef<{ scope: string; at: string | null }>({ scope: "", at: null });
  if (wanted.current.scope !== scope) {
    const values = new URLSearchParams(currentPath().split("?")[1] ?? "");
    wanted.current = { scope, at: values.get("session") === snapshot.session.key ? values.get("at") : null };
  }
  // A message older than what is loaded: read earlier pages to reach it (up to five at a time), and say so when it is still not there.
  const [linkSearch, setLinkSearch] = useState<{ scope: string; at: string; state: "seeking" | "missing" } | null>(null);
  const seekPages = useRef(0);
  useEffect(() => {
    const at = wanted.current.at;
    if (!at || !timeline.loaded || !facts.settled || !nodesSettled || !items.length || timeline.moreBusy) return;
    const frame = window.requestAnimationFrame(() => {
      if (jumpTo(at)) { wanted.current = { scope, at: null }; seekPages.current = 0; setLinkSearch(null); return; }
      if (historyLeft && seekPages.current < 5) { seekPages.current++; setLinkSearch({ scope, at, state: "seeking" }); void more(); return; }
      wanted.current = { scope, at: null }; seekPages.current = 0; setLinkSearch({ scope, at, state: "missing" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scope, timeline.loaded, facts.settled, nodesSettled, items.length, timeline.moreBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  const seekFurther = () => { if (!linkSearch) return; wanted.current = { scope, at: linkSearch.at }; seekPages.current = 1; setLinkSearch({ ...linkSearch, state: "seeking" }); void more(); };
  const linkNote = linkSearch?.scope === scope && <div role="status" data-link-search={linkSearch.state}
    className="flex flex-wrap items-center gap-x-3 gap-y-1 self-stretch rounded-lg border border-border bg-raised px-3 py-2 text-body text-foreground animate-in fade-in-0 duration-(--duration-base) motion-reduce:animate-none">
    {linkSearch.state === "seeking" ? <><LoaderCircle size={15} className="animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />正在往前找链接里的那条消息…</>
      : <><span className="min-w-0 flex-1">{historyLeft ? "链接里的那条消息在更早的记录里，还没读到。" : "链接里的那条消息不在这段对话里。"}</span>
        {historyLeft && <Button variant="link" className="h-auto p-0 text-body" onClick={seekFurther} data-link-seek="">加载更早的，继续找</Button>}
        <Button variant="link" className="h-auto p-0 text-body text-text-secondary" onClick={() => setLinkSearch(null)}>收起</Button></>}
  </div>;
  const summaryFor = (id: string) => {
    const line = summaries.get(id);
    const delivered = line?.delivery
      ? <a className="text-primary hover:underline" href={nodeHref({ kind: "delivered", taskId: line.delivery.taskId, deliveryId: line.delivery.deliveryId, title: "", number: line.delivery.number, artifact: { kind: "other", label: "" }, technicalResult: "passed", by: "" }, taskHref)} data-turn-delivery="">{line.delivered}</a>
      : line?.delivered;
    // One line per round (drawing AgentE): the steps line already counts what the tools did, so this line keeps only what it does not say —
    // what was delivered and who moves next — and is left out when there is neither.
    // A turn that failed or was interrupted does not end in a sentence: three ways forward stand beside it (list items 4, 10).
    const exits = line?.ended ? <>
      <Button variant="link" className="text-label" onClick={() => fillComposer("接着刚才没做完的做。")} data-exit-continue="">让它接着做</Button>
      <Button variant="link" className="text-label" onClick={() => fillComposer(line.ended === "failed" ? "刚才那一轮为什么没做成？是哪一步出的问题？" : "刚才那一轮为什么停了？停在哪一步？")} data-exit-why="">问它为什么</Button>
      {line.failedStep && <Button variant="link" className="text-label" onClick={() => jumpTo(line.failedStep!)} data-exit-step="">看失败的那一步</Button>}
    </> : undefined;
    // Why a failed turn failed, in the words the service recorded for it (the native source's own report, when it gave one).
    const failure = line?.ended === "failed" ? turnExtrasOf(turnOf(items.find(entry => entry.id === id)?.turnId ?? null)).failure : null;
    const reason = failure?.summary?.trim() || failure?.message?.trim() || null;
    const next = reason ? `这一轮失败：${reason}` : line?.next;
    return line && (delivered || next) ? <TurnSummary key={`summary:${id}`} delivered={delivered} next={next} actions={exits} /> : null;
  };
  const turnOf = (turnId: string | null) => turnId === null ? undefined : timeline.turns.find(turn => turn.id === turnId);
  /** A reply's time: when the source gave one, else when the Turn finished (its last reply) or began, said as such. */
  const replyTime = (round: Round, entry: WorkspaceEntry): { at: string; fromTurnStart: boolean } | null => {
    if (entry.occurredAt) return { at: entry.occurredAt, fromTurnStart: false };
    const turn = turnOf(round.turnId);
    const last = [...round.body].reverse().find(item => item.kind === "message" && item.role === "assistant");
    if (last?.id === entry.id && turn?.completedAt) return { at: turn.completedAt, fromTurnStart: false };
    return turn?.startedAt ? { at: turn.startedAt, fromTurnStart: true } : null;
  };
  // My saved messages that still wait for the round, in line order; the newest of my messages keeps its receipt in sight.
  const queuedOrder = items.filter((entry): entry is Extract<WorkspaceEntry, { kind: "message" }> => entry.kind === "message" && entry.role === "input" && entry.state === "pending"
    && entry.origin?.kind === "message" && entry.author.kind === "actor" && entry.author.id === context.principal.actorId).map(entry => entry.id);
  const lastMine = [...items].reverse().find(entry => entry.kind === "message" && entry.role === "input" && entry.author.kind === "actor" && entry.author.id === context.principal.actorId && entry.origin?.kind !== "run")?.id;
  const ownedSessionId = snapshot.session.target.kind === "owned" ? snapshot.session.target.sessionId : null;
  // Each pull request's card goes under the latest reply that names it, not under every reply that does.
  const prLatest = useMemo(() => {
    const seen = new Set<number>(), out = new Map<string, number[]>();
    for (const entry of [...items].reverse()) {
      if (entry.kind !== "message" || entry.role !== "assistant") continue;
      const own = pullRequestNumbers(entry.body).filter(number => !seen.has(number));
      pullRequestNumbers(entry.body).forEach(number => seen.add(number));
      out.set(entry.id, own);
    }
    return out;
  }, [items]);
  /** The round's changes card, for the last thing it said in a round that is over (a running round's changes still move). */
  const changesOf = (round: Round) => {
    const turn = turnOf(round.turnId);
    if (!ownedSessionId || !turn || turn.state === "running" || inProgress(round) || !(turn.diffSummary?.filesChanged || turn.changes?.files)) return null;
    return <TurnChangesCard projectId={context.projectId} sessionId={ownedSessionId} sessionKey={snapshot.session.key} turn={turn} />;
  };
  const entryView = (round: Round, entry: WorkspaceEntry, key = entry.id, process = false, roundChanges: ReactNode = null) => {
    const input = entry.kind === "message" && entry.role === "input";
    const queuePosition = queuedOrder.indexOf(entry.id);
    const fact = round.fact;
    const receipt = input && entry.kind === "message" && fact && round.source.kind === "message" && round.source.from === "me" ? {
      text: reachedText[reachedOf(entry, { readReceipt: !!fact.readReceipt, replied: fact.processing?.response ? true : fact.state === "completed_without_reply" ? false : null, turnRunning: inProgress(round),
        answeredAfter: round.body.slice(round.body.indexOf(entry) + 1).some(later => later.kind === "message" && later.role === "assistant") })],
      now: entry.id === lastMine } : null;
    const view = <TimelineEntry key={key} process={process} item={entry} context={context} title={agentDisplayName(snapshot.session)} look={look} sessionKey={snapshot.session.key} target={snapshot.session.target} identity={snapshot.session.identity}
      taskHref={taskHref} times={input ? sentAndStarted(round) : null} replyAt={input ? null : replyTime(round, entry)} lastReply={entry.id === lastReply}
      senderClassLabel={entry.kind === "message" && entry.inputBinding === "unchecked" && round.source.kind === "message"
        && round.source.classLabel !== "其他智能体" ? round.source.classLabel : null}
      queue={queuePosition >= 0 ? { position: queuePosition + 1, state: queueState, actions: queueActions.current } : undefined} receipt={receipt} roundChanges={roundChanges} prNumbers={prLatest.get(entry.id)}
      onExpanded={timeline.replaceEntry} onDetail={detail => inspect({ entry: detail })} onMessage={messageId => inspect({ messageId })} />;
    // 你上次看到这里 sits right above the first message that came after it, inside its round when the round went on.
    return <Fragment key={key}>{entry.id === lineBefore ? <p role="separator" aria-label={`你上次看到这里，之后有 ${lineCount} 条`} data-seen-line=""
      className="flex items-center gap-3 text-caption text-warning before:h-px before:flex-1 before:bg-warning/50 after:h-px after:flex-1 after:bg-warning/50 animate-in fade-in-0 duration-(--duration-base) motion-reduce:animate-none">
      <span>你上次看到这里 · 之后有 <span className="tabular-nums">{lineCount}</span> 条</span></p> : null}{view}</Fragment>;
  };
  // The round in progress reads as the drawing's AgentE: what the agent has said in it so far, then the card of what it is doing, open. The rounds that
  // ended keep the order the records give (their steps where they happened).
  const inProgress = (round: Round) => !!activeTurn && round.turnId === activeTurn.id;
  const bodyViews = (round: Round) => {
    // The steps stay where the records put them, also in the round that runs (list item 32: the order is the true order).
    const groups = workspaceReadingGroups(round.body);
    // What the agent said on the way, before it did something more, is process; only its last words in the round are the conclusion (item 34).
    const lastSaid = [...round.body].reverse().find(entry => entry.kind === "message" && entry.role === "assistant")?.id;
    return groups.map((group, index) => <Fragment key={group.kind === "entry" ? group.entry.id : group.id}>{group.kind === "reasoning"
      ? [thoughtView(group, round.body.find((_, at) => round.body[at - 1] === group.entries.at(-1))), summaryFor(group.entries.at(-1)!.id)]
      : group.kind === "tools"
        ? [<ToolGroup key={`tools:${group.id}`} entries={group.entries} thoughts={group.thoughts} scope={scope} context={context} sessionKey={snapshot.session.key} mayReadOriginal={mayReadOriginal} onAsk={fillComposer} />, summaryFor(group.entries.at(-1)!.id)]
        : group.kind === "images"
          ? [<ImageViews key={group.id} entries={group.entries} mayReadOriginal={mayReadOriginal} projectId={context.projectId} sessionId={ownedSessionId} />, summaryFor(group.entries.at(-1)!.id)]
          : [entryView(round, group.entry, group.entry.id, group.entry.kind === "message" && group.entry.role === "assistant" && group.entry.id !== lastSaid && groups.slice(index + 1).some(later => later.kind !== "images"),
            group.entry.id === lastSaid ? changesOf(round) : null), summaryFor(group.entry.id)]}</Fragment>);
  };
  const thoughtView = (group: Extract<ReturnType<typeof workspaceReadingGroups>[number], { kind: "reasoning" }>, next: WorkspaceEntry | undefined) => {
    const thought = lonelyThought(group.entries, next);
    return thought ? <ThoughtLineView key={`thought:${group.id}`} thought={thought} projectId={context.projectId} nowMs={now} entryId={group.entries[0]!.id} /> : null;
  };
  const renderRound = (round: Round) => {
    const { source, input } = round;
    const head = source.kind === "run" && (input?.origin?.taskId ?? source.taskId) !== null
      ? <RunStrip key={`source:${round.key}`} id={input?.id ?? round.key} turnId={round.turnId} label={runSourceLabel(source.label, titleOf(source.taskId ?? input!.origin!.taskId!))}
        at={round.startedAt ?? round.at} href={taskLink(source.taskId ?? input!.origin!.taskId!, source.runId)}
        reworkHref={source.dispatch?.source === "rework" ? reworkHref(taskHref(source.taskId ?? input!.origin!.taskId!), source.dispatch) : null} />
      : isCoordinationRound(round) && input
        ? <CoordinationLine key={`source:${round.key}`} round={round} projectId={context.projectId} titleOf={titleOf} taskHref={taskHref} onMessage={messageId => inspect({ messageId })} />
        : input ? entryView(round, input, `source:${round.key}`) : null;
    const reply = round.replyRecord;
    return <Fragment key={round.key}>{head}{input && summaryFor(input.id)}{bodyViews(round)}
      {reply && <ReplyRecord key={`reply:${round.key}`} id={`reply:${round.key}`} reply={reply} title={agentDisplayName(snapshot.session)} look={look}
        lastReply={`reply:${round.key}` === lastReply} projectId={context.projectId} onFull={() => round.messageId && inspect({ messageId: round.messageId })} />}</Fragment>;
  };
  const rowDay = (row: (typeof rows)[number]): string | null => shanghaiDay(row.kind === "node" ? row.item.occurredAt
    : row.kind === "coordination-group" ? row.rounds[0]?.at ?? row.rounds[0]?.sentAt ?? null : row.round.at ?? row.round.sentAt ?? null);
  // Each row's day, carrying the last known day over rows without a time.
  const rowDays = rows.reduce<(string | null)[]>((days, row, index) => [...days, rowDay(row) ?? (index > 0 ? days[index - 1]! : null)], []);
  // The limits of this read are said where they matter: only when there is one. (The standing “消息怎样处理与读取范围” block is gone.)
  const readingLimits = limitations.length > 0 || timeline.page?.partial ? <details className="workspace-reading-limits text-small text-text-secondary">
    <summary className="w-fit cursor-pointer hover:text-foreground">{timeline.page?.partial ? "更早的内容这次没读到" : "有些内容这次没读到"} · 看原因</summary>
    <div className="mt-1.5 flex flex-col gap-1"><SourceLimitations items={limitations} /></div>
  </details> : null;
  const routing = { held: holdReason, replying: source?.kind === "message",
    taskTitle: source?.kind === "run" && source.taskId && snapshot.currentWork?.id === source.taskId ? shownTaskTitle(snapshot.currentWork.title) : null };
  // overflow-clip, not hidden: a hidden box can still be scrolled by focus or scrollIntoView, which once left the whole column blank.
  return <section className="session-conversation unified-session-timeline flex min-h-0 flex-1 flex-col gap-2 overflow-clip" aria-label="活动与对话">
    {snapshot.session.kind === "external" && <p className="flex items-center gap-1.5 text-caption text-muted-foreground"><Info size={13} aria-hidden="true" />外部智能体 · 这里只显示已同步的内容，消息保存后需人工转交。</p>}
    {timeline.error && <Notice tone="error" action={<Button size="compact" onClick={timeline.reread}>现在重试</Button>}>活动暂不可读取：{timeline.error}{items.length > 0 && timeline.page?.observedAt ? ` · 下面是 ${fullTime(timeline.page.observedAt)} 读到的，会自动重试` : ""}
      {timeline.errorOriginal && <details className="mt-1 text-caption text-muted-foreground"><summary className="w-fit cursor-pointer">原文</summary><p lang="en" className="mt-1 font-mono [overflow-wrap:anywhere]">{timeline.errorOriginal}</p></details>}</Notice>}
    {grantNotice && <Notice tone="waiting"><span role="status" data-grant-blocked-notice="">有 {grantNotice.count} 条来自 {grantNotice.senders.join("、")} 的消息因缺少消息授权而受阻：补上授权前不会送达，它们没有占用队列，后面的消息照常处理。{grantNotice.reason}</span></Notice>}
    <div className="relative flex min-h-0 flex-1 flex-col">
    {onQuote && <SelectionBar root={scroll} mark="said-quote" quoting={!!quote} accept={saidText} sourceOf={saidSource} onQuote={onQuote} />}
    {/* The conversation reads in a column of at most 720px from the left (the drawing's AgentE), 18px between entries; the scroll bar stays at the edge. */}
    <div ref={scroll} className={cn("session-conversation-scroll workspace-timeline-scroll flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto py-6 [mask-image:linear-gradient(to_bottom,transparent,black_32px)] pl-0 pr-[max(0px,calc(100%-720px))] outline-none focus-visible:shadow-[var(--focus-ring)] [&>:first-child]:mt-auto", timeline.error && items.length > 0 && !timeline.denied && "opacity-70 transition-opacity duration-150")} role="log" tabIndex={0} aria-label="消息与工具时间线" aria-live="off" aria-busy={!timeline.loaded}
      onWheel={markUserScroll} onTouchMove={markUserScroll} onKeyDown={() => { markUserScroll(); pressed(); }} onPointerDown={event => { if (event.target === event.currentTarget) markUserScroll(); pressed(); }}
      onPointerMove={event => {
        if (event.pointerType !== "mouse") return;
        pointerAt.current = event.target as Element;
        // The browser also reports a move when the content shifts under a resting pointer; only a change of place is the reader moving.
        if (event.clientX !== pointerXY.current.x || event.clientY !== pointerXY.current.y) { pointerXY.current = { x: event.clientX, y: event.clientY }; movedAt.current = performance.now(); }
      }} onPointerLeave={() => { pointerAt.current = null; pointerXY.current = { x: -1, y: -1 }; }} onScroll={event => {
      const node = event.currentTarget;
      if (!mayKeep.current(node)) return;
      // A scroll is heard before the observers run. What the list moved in this very frame (the 现在 card folding) is made up for here, under the reader's
      // own move, or the place noted below would keep it for good: on a slow machine one frame holds much of the card.
      const noted = readingPositions.get(scope);
      if (noted && !noted.follow && !follow.current && node.dataset.revealing === undefined && !travelling(node) && !restore.current
        && viewportSize.current.width === node.clientWidth) {
        // Up the page always; down only when the list's own size changed, as the observers have it.
        const { list, carried } = listMove(node, noted.seen), moved = list - carried;
        if (moved < -.5 || moved > .5 && viewportSize.current.height !== node.clientHeight) {
          const from = putBack.current ?? noted.top, was = node.scrollTop;
          // Grown at its end, the list may have taken the reader up part of that way by itself: only the rest is left to make up. A reader who came
          // down to the end in this very frame is at it, and nothing is made up for: it would take them off the end again.
          const taken = moved < 0 && node.scrollHeight - was - node.clientHeight < 1 ? was < from ? Math.max(moved, was - from) : was - from > .5 ? moved : 0 : 0;
          node.scrollTop = was + moved - taken;
          // Where the page would have them without a move of their own: what is measured from below.
          putBack.current = from + taken + node.scrollTop - was; followedTo.current = null;
          scrollMemory.current.top += node.scrollTop - was;
          noted.seen = standing(node);
        }
      }
      // A resize may scroll the viewport before ResizeObserver restores its prior reading position (or, on the way to a message, aims again), so the
      // place is not read as usual then. But the 现在 card folds and opens over many frames and a reader goes on scrolling: while only the height changes,
      // a list standing anywhere but where the page put it was moved (a wheel, a key, the scroll bar), so the place is noted anew and kept from there.
      // Not while the width changes, a message is being reached or an opened step brought into sight, nor when a list that grew is drawn back from its end.
      if (viewportSize.current.width !== node.clientWidth || viewportSize.current.height !== node.clientHeight) {
        const from = followedTo.current ?? putBack.current ?? readingPositions.get(scope)?.top, end = node.scrollHeight - node.scrollTop - node.clientHeight;
        if (viewportSize.current.width !== node.clientWidth || from === undefined || Math.abs(node.scrollTop - from) < 1 || node.dataset.revealing !== undefined
          || travelling(node) || end < 1 && node.scrollTop < from) return;
        // Going down never stops following: the end moves away as the list shrinks, and whoever was heading there is still there.
        const down = node.scrollTop > from;
        follow.current = end < 4 || follow.current && down;
        putBack.current = followedTo.current = null; keepPlace(scope, node, follow.current);
        scrollMemory.current = { top: node.scrollTop, run: 0 };
        if (anchor.current) anchor.current = readingPosition(node, anchor.current.follow && follow.current);
        // The top and the end act here as below: what the change of size does to the list afterwards brings no further scroll of the reader's to act on.
        if (userScroll.current) {
          if (node.scrollTop < 48 && (timeline.nextCursor || timeline.messagesCursor) && !timeline.moreBusy && !timeline.reconciling) {
            userScroll.current = false; void more();
          } else if (node.scrollTop < 8) { userScroll.current = false; onReadingDownRef.current?.(false); }
          else if (end < 90 && down) onReadingDownRef.current?.(false);
        }
        return;
      }
      const left = node.scrollHeight - node.scrollTop - node.clientHeight, near = left < 90;
      // Scrolled up to the top by the reader: the earlier part is read by itself, and the reading position stays (item 12).
      if (node.scrollTop < 48 && userScroll.current && (timeline.nextCursor || timeline.messagesCursor) && !timeline.moreBusy && !timeline.reconciling) {
        // The move that keeps the reading place after the earlier part arrives is the page's own: it is not the reader scrolling down.
        userScroll.current = false; scrollMemory.current.run = 0; void more();
      }
      // Only a reader at the very end is following it. Stopping short, even by a little, is reading what is there: new content then lights
      // 回到最新内容 instead of pulling the list down under them (and under whatever they were about to press).
      follow.current = left < 4; setNearBottom(near);
      // The earlier part is still on its way and the reader has moved on: where they are now is what is kept when it comes, or fails to.
      if (anchor.current) anchor.current = readingPosition(node, anchor.current.follow && follow.current);
      if (near) saveIfAtEnd.current();
      // Folding the 现在 card: once the reader has moved 40px away from the live end (either way) it folds to one line; the live end and the very top open it again. Scrolls the page makes itself do not count.
      const delta = node.scrollTop - scrollMemory.current.top; scrollMemory.current.top = node.scrollTop;
      // Those include bringing an opened step into sight, which often follows a key or the wheel closely enough to look like the reader's.
      const own = putBack.current !== null && Math.abs(node.scrollTop - putBack.current) < 1;
      if (!userScroll.current || node.dataset.revealing !== undefined) scrollMemory.current.run = 0;
      // Folding gives the list the card's height back, which can clamp the scroll position to the live end; only reading down to it opens the card, and a list with nothing to read does not fold it.
      else if (node.scrollTop < 8 || near && delta > 0) { scrollMemory.current.run = 0; onReadingDownRef.current?.(false); }
      // The page putting the reading place back is not the reader moving away: counted, it folded the card again as soon as it had opened at the top.
      else if (own) scrollMemory.current.run = 0;
      else if (!near) { scrollMemory.current.run += Math.abs(delta); if (scrollMemory.current.run > 40 && node.scrollHeight - node.clientHeight > 220) onReadingDownRef.current?.(true); }
      if (!own) { putBack.current = followedTo.current = null; keepPlace(scope, node, follow.current); }
    }}>
      {(timeline.nextCursor || timeline.messagesCursor) && <Button variant="ghost" size="compact" className="h-auto self-center px-3 py-1 text-caption font-normal text-primary hover:bg-accent hover:text-primary disabled:text-muted-foreground disabled:opacity-100" disabled={timeline.moreBusy || timeline.reconciling} onClick={() => void more()}>{timeline.reconciling ? "正在校准历史…" : timeline.moreBusy ? "正在读取更早内容…" : "加载更早的消息与活动"}</Button>}
      {/* What this read could not reach sits where it is missing: at the top, above the earliest entry (item 13). */}
      {readingLimits && <div className="self-center">{readingLimits}</div>}
      {!timeline.loaded && <p className="flex items-center gap-2 text-small text-muted-foreground" role="status"><LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />正在读取对话…</p>}
      {timeline.loaded && !timeline.error && !rows.length && !children && !activeTurn && <div className="session-conversation-empty flex flex-col items-center gap-1.5 py-10 text-center text-small text-muted-foreground"><MessageCircle size={25} aria-hidden="true" /><strong className="text-body font-medium text-foreground">{timeline.page?.partial ? "当前来源尚未提供可读的活动" : "从这里开始沟通"}</strong><span>{timeline.page?.partial ? "这不代表原来没有历史记录，可在读取范围中查看原因。" : "发送消息后，这个智能体的回复与工具活动会连续显示在这里。"}</span></div>}
      {rows.map((row, index) => {
        // A day line where the Shanghai day changes (以上海时间分日), so short times ("01:02") never mislead.
        const day = rowDay(row), before = index > 0 ? rowDays[index - 1] : null;
        const view = row.kind === "node" ? <BusinessNodeLine key={row.id} item={row.item} href={nodeHref(row.item.node, taskHref)} me={context.principal.actorId} />
          : row.kind === "coordination-group"
            ? <CoordinationGroup key={row.id} rounds={row.rounds} projectId={context.projectId} titleOf={titleOf} taskHref={taskHref} onMessage={messageId => inspect({ messageId })} />
            : renderRound(row.round);
        return <Fragment key={row.kind === "round" ? row.round.key : row.id}>{day && day !== before ? <p role="separator" aria-label={dayLabel(day)} className="flex items-center gap-3 text-caption text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border" data-day-line="">{dayLabel(day)}</p> : null}{view}</Fragment>;
      })}
      {!timeline.denied && localShown.map(send => <LocalSendBubble key={send.id} send={send} projectId={context.projectId} actions={sendActions.current} now={now} />)}
      {activeTurn && (live
        ? <LiveStatusLine className="workspace-turn-state" avatar={agentAvatar(look, 20)}
          text={stopAsked === activeTurn.id ? "正在停，等它收尾…" : liveStatusText(currentTool, replying)} elapsed={elapsedText(activeTurn.startedAt, now) ?? undefined}>
          {source?.taskId && <a className="text-primary hover:underline" href={taskHref(source.taskId)}>{snapshot.currentWork?.id === source.taskId ? `任务「${shownTaskTitle(snapshot.currentWork.title)}」` : "查看关联任务"}</a>}
          {reach?.stop.ok && stopAsked !== activeTurn.id && <>{source?.taskId ? " · " : ""}<Button variant="ghost" size="compact" className="ml-1 h-6 rounded-md border border-destructive px-2 text-caption text-destructive hover:bg-danger-soft hover:text-destructive" onClick={() => setStopOpen(true)} data-stop-turn="">停止这一轮…</Button></>}
        </LiveStatusLine>
        : <p className="workspace-turn-state stale text-label text-muted-foreground" role="status">上次读回时这一轮在进行，当前连接状态待核对。</p>)}
      {waitingSince && !timeline.denied && <LiveStatusLine className="workspace-turn-state" avatar={agentAvatar(look, 20)}
        text="等它开始处理你的消息" elapsed={elapsedText(waitingSince, now) ?? undefined} />}
      {!timeline.denied && children}
    </div>
    </div>
    {linkNote && <div className="max-w-[720px] shrink-0">{linkNote}</div>}
    {!nearBottom && items.length > 0 && <Button size="compact" className="h-auto shrink-0 gap-1.5 self-center bg-raised px-3 py-1 text-caption font-normal hover:bg-selected" onClick={() => { if (scroll.current) scroll.current.scrollTo({ top: scroll.current.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); follow.current = true; setNearBottom(true); }}><ArrowDown size={15} aria-hidden="true" />回到最新内容{unseen > 0 && <span className="tabular-nums text-primary" data-unseen="">· {unseen} 条新的</span>}</Button>}
    {!timeline.denied && pinned}
    <SessionComposer context={context} snapshot={snapshot} entries={items} activeTurn={activeTurn} live={live} progress={progress} routing={routing} onApplied={applied}
      sends={localSends} sendActions={sendActions} queueActions={queueActions} onQueueState={setQueueState} handle={composerHandle}
      stopOpen={stopOpen} onStopOpenChange={setStopOpen} stopped={{ stopping: () => setStopAsked(activeTurn?.id ?? null), requested: !!activeTurn && stopAsked === activeTurn.id }}
      onReach={value => { setReach(value); onReach?.(value); }} onMessageDetail={messageId => inspect({ messageId })} quote={quote} onQuoteClear={onQuoteClear} />
    <Dialog open={inspector !== null && !timeline.denied} onOpenChange={open => { if (!open) setInspector(null); }}>
      <DialogContent className="workspace-inspector max-h-[85dvh] w-[min(640px,calc(100vw-32px))] overflow-y-auto" aria-describedby="workspace-inspector-description" onCloseAutoFocus={event => { const trigger = inspectorTrigger.current; if (trigger?.isConnected && trigger.getClientRects().length) { event.preventDefault(); trigger.focus({ preventScroll: true }); } inspectorTrigger.current = null; }}>
        <DialogTitle>活动详情</DialogTitle>
        <DialogDescription id="workspace-inspector-description">核对所选内容、消息状态与来源。</DialogDescription>
        {inspector && !timeline.denied && ("entry" in inspector ? <EntryInspector key={inspector.entry.id} entry={inspector.entry} context={context} sessionKey={snapshot.session.key} mayReadOriginal={mayReadOriginal} agentName={agentDisplayName(snapshot.session)} onChecked={timeline.replaceEntry} onAsk={text => { setInspector(null); fillComposer(text); }} /> : <MessageInspector key={inspector.messageId} id={inspector.messageId} context={context} snapshot={snapshot} onApplied={applied} />)}
      </DialogContent>
    </Dialog>
  </section>;
}

function givenIn(items: readonly WorkspaceEntry[], projectId: string, sessionId: string | null): { items: GivenItem[]; replies: number } {
  const found: GivenItem[] = [];
  let replies = 0;
  for (const item of items) {
    const at = item.occurredAt ?? "";
    // Images it saw, made or was given, and pages it published, each opens in the column the way its card in the conversation opens it.
    const images = sessionId ? (item.media ?? []).filter(media => media.kind === "image" && media.state === "stored") : [];
    if (sessionId && images.length) {
      const group = images.map(media => ({ mediaId: media.mediaId, name: media.name, width: media.width, height: media.height, byteSize: media.byteSize }));
      found.push({ item: { kind: "image", key: `image:${group.map(entry => entry.mediaId).join(",")}`, title: images.length > 1 ? `${images[0]!.name} 等 ${images.length} 张` : images[0]!.name,
        projectId, sessionId, index: 0, images: group }, at, kind: "image" });
    }
    if (sessionId && item.kind === "notice" && item.page && (item.page.state ?? "available") === "available")
      found.push({ item: { kind: "page", key: `page:${item.page.id}`, title: item.page.title, projectId, sessionId, pageId: item.page.id, height: item.page.height }, at, kind: "page" });
    if (item.kind === "message" && item.role === "assistant") {
      replies++;
      if (item.body) for (const artifact of replyArtifacts(item.body, projectId)) found.push({ item: artifact, at, kind: artifact.kind });
    } else if (item.kind === "tool" && item.detail?.output && item.detail.output.split("\n").length >= longOutputLines) {
      const text = item.detail.output;
      found.push({ item: { kind: "output", key: textKey("output", text), title: `${(item.detail.input ?? item.summary).split("\n")[0]!.slice(0, 80)} 的全部输出`, text }, at, kind: "output" });
    }
  }
  return { items: newestFirst(found), replies };
}
