// The bottom of the agent page: the checklist of the running turn above the composer, and the composer itself (Enter, Cmd/Ctrl+Enter, stop, /
// skills and commands, @ other agents). What Enter does follows composerPlan; the commands are the ones the project already has (ordinary message,
// 即时输入, cancel, interrupt), each sent with a recovery receipt.
//
// Sending follows the drawings ChatFlow / ChatSend: the message becomes a bubble in the conversation the moment Enter is pressed (a LocalSend, drawn by
// the timeline), the box is emptied and keeps the focus, and the bubble says where the message is — 发送中, 已送达, or, when it was refused, a red
// bubble with the reason and 重发 / 改一改. A result that never came back does not lock the box: the page checks the record by the operation's own ID
// and says what it found; whatever is written meanwhile waits behind it. The words not sent yet are kept on this device per agent (chatDraft.ts). The
// messages that wait for the running round are the timeline's dashed bubbles; this component supplies what they can do (withdraw, edit, send now).
import { useEffect, useId, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { hasDecisionAuthority, hasPermission, mayAccessSession } from "@evoloop/contracts";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { SessionTarget } from "@evoloop/contracts/session-work";
import {
  AgentAvatar, Button, Composer, Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, Field, Icon, IconButton, Notice, Textarea, TodoList, cn,
  composerMenu, type ComposerAgent, type ComposerAttachment, type ComposerCommand, Segmented, SegmentedItem
} from "@evoloop/ui";
import type { MutationContext } from "../../shared/command";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { api, errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { useDuties } from "../../shared/duties";
import { agentLook } from "./agentLook";
import { roleClient } from "../../shared/roleClient";
import { sessionClient } from "../../shared/sessionClient";
import type { SubmissionOutcome } from "../../shared/submissionOutcome";
import { href } from "../../shared/ui/shared";
import type { NativeProgressView } from "./NativeSessionPanel";
import { withQuote, type ReaderQuote } from "./readerModel";
import { composerPlan, executionReading, queueAfter, mentionCandidates, mentionedAgents, messageMaxLength, messageOutlook, messageWithSkill, overLimit, pasteKeptApart, pasteLabel, reachState, withPastes } from "./composerPresentation";
import { isLeaderSession } from "./arrangementModel";
import { latestPlan, planExplanation, planSteps } from "./conversationPresentation";
import { agentStatusLabel } from "./sessionStatusPresentation";
import { sendSessionCommand } from "./sessionCommand";
import { useDirectInput, type DirectSendResult } from "./useDirectInput";
import { nameOnly } from "../../shared/workPresentation";
import { noticeFor, useFileGuard } from "./fileGuard";
import { UploadChips, pickFiles, useUploads } from "./useUploads";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { grantBlockText } from "./queuedMessagePresentation";
import type { ComposerSummary } from "./agentPagePresentation";
import { shownTaskTitle } from "../../shared/taskTitle";
import { chatDraftKey, dropChatDraft, readChatDraft, writeChatDraft, type ChatDraft } from "./chatDraft";
import { sendKey, type LocalSend, type LocalSends } from "./localSends";
import { directFailure, failureOf, type SendWay } from "./sendFailure";
import { shortTime } from "../../shared/shanghaiTime";

type Agent = ComposerAgent & { target: SessionTarget };
type Skill = { id: string; name: string; slug: string };
const skillSourceLabel: Record<string, string> = { evoloop: "evoLoop 业务", project: "项目", personal: "个人", builtin: "运行时内置" };
void nameOnly;

/** Where the running turn came from, for stopping it: an ordinary message (with its processing record) or a task's run. */
type TurnSource = { kind: "message" | "run"; id: string };

/** What the page already knows about where a message would go: the provider's pause, the Task being worked on, whom the turn answers. */
export interface ComposerRouting { held: string | null; taskTitle: string | null; replying: boolean }

/** What the dashed bubbles of the queued messages need from the composer, kept in a ref so the timeline can call it without re-rendering the composer. */
export interface QueueActions {
  withdraw(messageId: string): void;
  insert(messageId: string): void;
  /** Replaces a queued message's words: the old one is withdrawn and the new text is sent in its place (it goes to the end of the queue). */
  edit(messageId: string, text: string): Promise<boolean>;
}
/** The facts the dashed bubbles draw from, said by the composer whenever they change. */
export interface QueueState {
  /** Whether 现在就说 shows at all (a round runs on an agent of ours). */
  canInsert: boolean;
  /** Why 现在就说 cannot be pressed now, or null. */
  insertBlock: string | null;
  /** The row that is being withdrawn, inserted or replaced. */
  acting: { id: string; kind: "withdraw" | "insert" | "edit" } | null;
  /** Nothing can be changed while the project has an operation of unknown outcome. */
  blocked: boolean;
  /** What will happen to the waiting messages, in the one wording every place uses (messageOutlook): 按顺序交给它 / 它不会自己处理，要有人叫它 …*/
  note: string | null;
}
export const noQueueState: QueueState = { canInsert: false, insertBlock: null, acting: null, blocked: false, note: null };

/** What the timeline lends the composer: where to put a sentence the page wrote for the reader (a failed round's 问它为什么, a copied error). */
export interface ComposerHandle { fill(text: string, options?: { replace?: boolean }): void }

export function SessionComposer({ context, snapshot, entries, activeTurn, live, progress, routing, sends, sendActions, queueActions, onQueueState, handle, onApplied, stopOpen: stopOpenProp, onStopOpenChange, stopped, onReach, onMessageDetail, quote = null, onQuoteClear }: {
  context: MutationContext; snapshot: SessionSnapshot; entries: WorkspaceEntry[]; activeTurn: WorkspaceTurn | undefined; live: boolean;
  progress: NativeProgressView | null; routing: ComposerRouting; onApplied(): void;
  /** The reader's own just-sent messages, drawn by the timeline. */
  sends: LocalSends;
  sendActions: MutableRefObject<SendActions | null>;
  queueActions: MutableRefObject<QueueActions | null>;
  onQueueState(state: QueueState): void;
  handle: MutableRefObject<ComposerHandle | null>;
  /** The stop dialog, when the page opens it from its own button (the live line's 停止这一轮…). */
  stopOpen?: boolean | undefined; onStopOpenChange?: ((open: boolean) => void) | undefined;
  /** The stop was asked and the round has not ended yet (the live line says 正在停…), and the round the reader stopped (接着做). */
  stopped?: { stopping(): void; requested: boolean } | undefined;
  /** What can be done to the agent now (send, insert, stop), for the page's 你能对它做什么. Called when it changes. */
  onReach?: ((summary: ComposerSummary) => void) | undefined;
  /** Opens a message's details. */
  onMessageDetail?: ((messageId: string) => void) | undefined;
  /** Words chosen in the reading column with 引用着问它: drawn above the box and sent on top of the next message, then cleared. */
  quote?: ReaderQuote | null | undefined;
  onQuoteClear?: (() => void) | undefined;
}) {
  const { session } = snapshot;
  const { projectId, principal } = context;
  const owned = session.kind === "owned" && session.target.kind === "owned" ? session.target.sessionId : null;
  const draftKey = chatDraftKey(principal.actorId, projectId, session.key);
  const restored = useMemo<ChatDraft | null>(() => readChatDraft(draftKey), [draftKey]);
  const [taskAttached, setTaskAttached] = useState(restored?.taskAttached ?? true);
  const taskContext = owned && taskAttached && snapshot.currentWork
    ? { taskId: snapshot.currentWork.id, taskRevisionId: snapshot.currentWork.revisionId } : undefined;
  const [skill, setSkill] = useState<Skill | null>(restored?.skill ?? null);
  const [picked, setPicked] = useState<Agent[]>([]);
  // The names of the agents @-ed in a draft that came back; their targets are read again when the directory is (below).
  const [pickedNames, setPickedNames] = useState<Array<{ id: string; name: string }>>(restored?.picked ?? []);
  // 排队 / 插话 (对话与确认 drawing, ChatAsk): one send key, and while a round runs a switch for where the message goes. 排队 by default.
  const [way, setWay] = useState<"queue" | "steer">("queue");
  const [outcome, setOutcome] = useState<{ text: ReactNode; failed: boolean } | null>(null);
  const [ownStopOpen, setOwnStopOpen] = useState(false);
  const stopOpen = stopOpenProp ?? ownStopOpen;
  const setStopOpen = (next: boolean) => { if (onStopOpenChange) onStopOpenChange(next); else setOwnStopOpen(next); };
  // One withdrawal at a time: the row says 正在撤回… and its button cannot be pressed again until the answer is back.
  const [acting, setActing] = useState<QueueState["acting"]>(null);
  // A pasted or dropped file is not sent (Task 5415aed3): the line says so until the next typing or the next send.
  // Where the agent can take pictures and files (a session of its own), a paste, a drop or the paperclip gives them to the box (canvas ChatImages 5).
  const acceptFiles = useRef<((files: File[]) => void) | null>(null);
  const guard = useFileGuard(acceptFiles);
  const uploads = useUploads(projectId, owned);
  // A picture added (or a failure that makes its chip taller) grows the box: on a page that scrolls as a whole (the phone) the box is kept in view.
  const host = useRef<HTMLDivElement | null>(null);
  const hasChips = uploads.uploads.length > 0;
  useEffect(() => {
    const node = host.current;
    if (!hasChips || !node) return;
    // The nearest ancestor that scrolls for the reader (overflow hidden does not count: scrolling it would shift the conversation under its frame).
    let page = node.parentElement;
    while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement;
    if (!page) return;
    const scroller = page;
    const keep = () => {
      const over = node.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
      if (over > 0) scroller.scrollBy({ top: over, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    };
    const watch = new ResizeObserver(keep);
    watch.observe(node);
    return () => watch.disconnect();
  }, [hasChips]);
  // Long pastes kept beside the box (canvas ChatSend 8): they join the message when it is sent.
  const [pastes, setPastes] = useState<Array<{ id: string; text: string }>>([]);
  const [pasteOpen, setPasteOpen] = useState<string | null>(null);
  const [value, setValue] = useState(() => restored?.text ?? "");
  // 恢复了 …没发的话: said once when the box comes back filled, until it is typed in or sent.
  const [recovered, setRecovered] = useState<number | null>(() => restored && (restored.text.trim() || restored.skill) ? restored.savedAt : null);
  const [savedAt, setSavedAt] = useState<number | null>(restored?.savedAt ?? null);
  const latest = useRef({ value, skill, picked, pickedNames, taskAttached });
  latest.current = { value, skill, picked, pickedNames, taskAttached };
  const saveTimer = useRef<number | undefined>(undefined);
  // Written 500ms after the last change, and at once when the page is left (the box is read from `latest`, so no render is needed).
  const writeDraft = () => {
    window.clearTimeout(saveTimer.current); saveTimer.current = undefined;
    const now = latest.current;
    const names = now.picked.length ? now.picked.map(item => ({ id: item.id, name: item.name })) : now.pickedNames;
    const saved = writeChatDraft(draftKey, { text: now.value, skill: now.skill, picked: names, taskAttached: now.taskAttached });
    setSavedAt(saved?.savedAt ?? null);
  };
  const scheduleDraft = () => { window.clearTimeout(saveTimer.current); saveTimer.current = window.setTimeout(writeDraft, 500); };
  useEffect(() => {
    const leave = () => { if (saveTimer.current !== undefined) writeDraft(); };
    window.addEventListener("pagehide", leave);
    return () => { window.removeEventListener("pagehide", leave); leave(); };
  }, [draftKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const change = (next: string, inputType?: string) => {
    // Text pasted or dropped along with a file keeps the line about the file; typing or deleting takes it away.
    if (inputType !== "insertFromPaste" && inputType !== "insertFromDrop") guard.dismiss();
    setValue(next); latest.current = { ...latest.current, value: next }; setRecovered(null); scheduleDraft();
  };
  // The message is gone: clear the box and the chosen skill and @ names. The saved draft goes when the send is settled (a failed one stays in it).
  const clearBox = () => { window.clearTimeout(saveTimer.current); saveTimer.current = undefined; setValue(""); setSkill(null); setPicked([]); setPickedNames([]); setPastes([]); setOutcome(null); guard.dismiss(); setRecovered(null);
    latest.current = { ...latest.current, value: "", skill: null, picked: [], pickedNames: [] }; };
  const textarea = () => document.querySelector<HTMLTextAreaElement>(".session-composer-host textarea");
  const putBack = (text: string, extra?: Pick<LocalSend, "skill" | "picked" | "taskAttached">) => {
    const next = value.trim() ? `${value.replace(/\s+$/, "")}\n\n${text}` : text;
    change(next);
    if (extra?.skill) setSkill(extra.skill);
    if (extra?.picked?.length) setPickedNames(extra.picked);
    if (extra?.taskAttached !== undefined) setTaskAttached(extra.taskAttached);
    window.requestAnimationFrame(() => { const box = textarea(); if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(box.value.length, box.value.length); } });
  };
  // Opening the page is being ready to type (list item 24): the box takes the focus once, on a screen with a keyboard, unless the reader already put it somewhere else.
  useEffect(() => {
    if (window.innerWidth < 760 || !window.matchMedia("(hover: hover)").matches) return;
    const frame = window.requestAnimationFrame(() => {
      const box = textarea();
      const active = document.activeElement;
      if (box && !box.disabled && (!active || active === document.body)) box.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [session.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // A quote put above the box (引用着问它) hands it the caret, ready to say what to do with it.
  useEffect(() => { if (quote) window.requestAnimationFrame(() => textarea()?.focus({ preventScroll: true })); }, [quote]); // eslint-disable-line react-hooks/exhaustive-deps
  handle.current = { fill: (text, options) => { if (options?.replace) { change(text); window.requestAnimationFrame(() => textarea()?.focus({ preventScroll: true })); } else putBack(text); } };

  // The @ copies of a 即时输入 go out once the runtime has received it, whichever way that is found out.
  const afterDirect = useRef<{ content: string; agents: Agent[]; sendId: string } | null>(null);
  const directSend = useRef<string | null>(null);
  const directTyped = useRef<string | undefined>(undefined);
  const direct = useDirectInput({ projectId, sessionId: owned ?? "", actorId: principal.actorId, active: !!owned, taskContext, draft: messageWithSkill(withQuote(value.trim(), quote), skill),
    onAccepted: receipt => {
      const sendId = directSend.current; directSend.current = null;
      if (sendId) sends.patch(sendId, receipt.queuedMessageId ? { state: "delivered", way: "queue", messageId: receipt.queuedMessageId, converted: directFailure(receipt.reason, "steer").reason } : { state: "delivered" });
      dropChatDraft(draftKey, directTyped.current); directTyped.current = undefined; setSavedAt(null);
      const copies = afterDirect.current; afterDirect.current = null;
      if (copies) void sendCopies(copies.content, copies.agents);
      onApplied();
    },
    onRefused: reason => { const sendId = directSend.current; directSend.current = null; if (sendId) sends.patch(sendId, send => ({ state: "failed", failure: directFailure(reason, send.way) })); afterDirect.current = null; } });
  const running = live && !!activeTurn || session.busy === true;
  const canWriteSession = hasPermission(principal, projectId, "session") &&
    (!owned || mayAccessSession(principal, projectId, owned));
  acceptFiles.current = owned && canWriteSession ? files => { const said = uploads.add(files); setOutcome(said ? { failed: true, text: said } : null); textarea()?.focus({ preventScroll: true }); } : null;
  const canDecideSession = hasDecisionAuthority(principal, projectId, "session") &&
    (!owned || mayAccessSession(principal, projectId, owned));
  const plan = composerPlan({
    kind: session.kind, canSave: session.capabilities.send.available, saveReason: session.capabilities.send.reason,
    direct: direct.capability, retryMode: direct.retryMode, directPending: direct.pending, running, canWrite: canWriteSession, blocked: context.blocked,
    leader: isLeaderSession(session),
  });

  // Messages I saved that are still waiting for the round: the timeline draws them as dashed bubbles; the composer acts on them.
  const queued = entries.filter((entry): entry is Extract<WorkspaceEntry, { kind: "message" }> => entry.kind === "message" && entry.role === "input"
    && entry.origin?.kind === "message" && entry.state === "pending" && entry.author.kind === "actor" && entry.author.id === principal.actorId);

  // The running turn's checklist: its latest plan entry, or the native observation's plan for the same turn.
  const todo = useMemo(() => {
    if (!live || !activeTurn) return null;
    const entry = latestPlan(entries, activeTurn.id);
    const steps = entry ? planSteps(entry.body) : null;
    if (entry && steps) return { items: steps, note: [planExplanation(entry.body), entry.freshness === "live" ? "" : "上次读回，当前待核对"].filter(Boolean).join(" · ") };
    const native = progress?.freshness === "live" && progress.plan?.turnId === activeTurn.id ? progress.plan : null;
    return native ? { items: native.steps.map(step => ({ text: step.step, status: step.status === "completed" ? "done" as const : step.status === "inProgress" ? "active" as const : "todo" as const })),
      note: native.explanation ?? "" } : null;
  }, [entries, activeTurn, live, progress]);

  const source: TurnSource | null = live && activeTurn
    ? activeTurn.origin && (activeTurn.origin.kind === "message" || activeTurn.origin.kind === "run") ? { kind: activeTurn.origin.kind, id: activeTurn.origin.id }
      : progress?.freshness === "live" && progress.turn?.id === activeTurn.id && progress.turn.source ? { kind: progress.turn.source.kind, id: progress.turn.source.id } : null
    : null;
  const mayStop = !!owned && !!source && canDecideSession && !context.blocked;
  const stopNote = !running ? null : !live || !activeTurn ? "这一轮的实时状态未读回，暂不能从这里停止"
    : !source ? "这一轮的来源未关联，不能从这里停止" : !canDecideSession ? "停止这一轮需要此 Session 的决定权限" : null;
  const outlook = messageOutlook({ kind: session.kind, disabledReason: plan.disabledReason, blocked: context.blocked, held: routing.held, running,
    taskTitle: routing.taskTitle, replying: routing.replying, enter: plan.enter, modEnter: plan.modEnter,
    execution: session.kind === "owned" ? session.capabilities.ordinaryExecution ?? null : null, stopNote: mayStop ? null : stopNote,
    steerNote: plan.steerNote });

  const menu = composerMenu(value);
  const roleId = owned ? session.roles[0]?.id : undefined;
  const skills = useProjectQuery(projectId, ["roles", roleId, "runtime"], async () => {
    const view = await roleClient("", projectId).runtime(roleId!);
    if (view.projectId !== projectId || view.roleId !== roleId) throw new Error("运行时响应与当前职责不符");
    return view;
  }, { enabled: !!roleId && menu?.kind === "command" });
  const directory = useProjectQuery(projectId, ["session-work", "directory", "current"], async signal => {
    const page = await sessionClient("", projectId).directory({ membership: "current" }, signal);
    if (!Array.isArray(page.items)) throw new Error("智能体目录响应不完整");
    return page;
  }, { enabled: menu?.kind === "mention" || picked.length > 0 || pickedNames.length > 0 });
  // Each candidate drawn as the team space draws it (agentLook); the duties are the read the agent's page already holds.
  const duties = useDuties(projectId, menu?.kind === "mention" || picked.length > 0 || pickedNames.length > 0);
  const agents: Agent[] = mentionCandidates(directory.data?.items ?? [], session.key).map(({ item, name }) => { const look = agentLook(item, duties.toneOf); return {
    id: item.key, name, target: item.target, state: agentStatusLabel(item),
    // A copy is saved as an ordinary message to that agent and handled in its order: never promised as delivered now.
    delivery: "queued", system: item.roles.length > 0 && item.roles.every(role => role.roleClass === "system"),
    avatar: <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="card" size={28} />,
  }; });
  // The @ names of a draft that came back become agents again once the directory is read.
  useEffect(() => {
    if (!pickedNames.length || !agents.length) return;
    const found = pickedNames.flatMap(item => { const agent = agents.find(candidate => candidate.id === item.id); return agent ? [agent] : []; });
    setPicked(old => [...old, ...found.filter(agent => !old.some(item => item.id === agent.id))]); setPickedNames([]);
  }, [pickedNames, agents.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const queuedLast = queued.at(-1);
  const commands: ComposerCommand[] = [
    ...(skills.data?.skills ?? []).filter(item => item.selected).map(item => ({ id: `skill:${item.source}:${item.name}`, name: item.name,
      description: item.description ?? undefined, slug: skillSourceLabel[item.source] ?? item.source, kind: "skill" as const })),
    { id: "stop", name: "停止这一轮", description: "中断正在进行的这一轮", slug: "/stop", kind: "command" as const,
      ...(mayStop && running ? {} : { unavailable: !owned ? "这个智能体不是受管会话" : !running ? "现在没有进行中的一轮" : stopNote ?? "现在不能停止这一轮" }) },
    { id: "withdraw", name: "撤回排队消息", description: "撤回最后一条还没处理的消息", slug: "/withdraw", kind: "command" as const,
      ...(queuedLast && !context.blocked ? {} : { unavailable: context.blocked ? "项目里还有结果未确认的操作，核对后才能撤回" : "没有排队的消息" }) },
    { id: "task", name: "关联当前任务", description: shownTaskTitle(snapshot.currentWork?.title) ?? undefined, slug: "/task", kind: "command" as const,
      ...(snapshot.currentWork && !taskAttached ? {} : { unavailable: snapshot.currentWork ? "已关联当前任务" : "这个智能体现在没有当前任务" }) },
  ];
  const commandStatus = !owned || !roleId ? "这个智能体没有可读取的职责，所以没有技能可列。"
    : skills.isPending ? "正在读取这个职责可用的技能……"
    : skills.isError ? "这个职责的技能读取失败，下面的命令仍可用；稍后再输入 / 重试。"
    : (skills.data?.skills ?? []).some(item => item.selected) ? undefined
    : "这个职责现在没有可用的技能（运行时没有给它选用任何技能）。";
  const attachments: ComposerAttachment[] = [
    ...(snapshot.currentWork && taskAttached && session.kind === "owned" ? [{ id: "task", label: `关联任务 · ${shownTaskTitle(snapshot.currentWork.title)}`, kind: "task" as const }] : []),
    ...(skill ? [{ id: "skill", label: `技能 · ${skill.name}`, kind: "skill" as const }] : []),
    ...pastes.map(paste => ({ id: paste.id, label: pasteLabel(paste.text), kind: "paste" as const })),
  ];

  // ------------------------------------------------------------------------------------------------ sending
  const contextRef = useRef(context); contextRef.current = context;
  const target = session.target;
  const chain = useRef<Promise<void>>(Promise.resolve());

  /** @: a copy of the message to each agent named, saved as an ordinary message to it. An unknown result is not a failure. */
  async function sendCopies(content: string, targets: Agent[]) {
    if (!targets.length) return;
    const copied: string[] = [], unknown: string[] = [], refused: string[] = [];
    for (const agent of targets) {
      const copy = await sendSessionCommand(contextRef.current, { type: "session.message.post", messageId: crypto.randomUUID(), target: agent.target, content });
      (copy.applied ? copied : copy.unconfirmed ? unknown : refused).push(agent.name);
    }
    setOutcome({ failed: unknown.length + refused.length > 0, text: <>
      {copied.length > 0 && `已另发一份给 ${copied.join("、")}。`}
      {unknown.length > 0 && <>另发给 {unknown.join("、")} 的结果未确认：请先<a className="text-primary underline underline-offset-2" href={href(projectId, "operations")}>按原操作核对</a>，确认前不要重发。</>}
      {refused.length > 0 && `另发给 ${refused.join("、")} 没有成功（服务明确拒绝），可以在对方页面重新发送。`}
    </> });
  }

  /** One send, start to end: the bubble's state follows what the service answers. Sends run one after another, so two quick Enters keep their order. */
  async function run(item: LocalSend, copies: Agent[], taskCtx: { taskId: string; taskRevisionId: string } | undefined) {
    const id = item.id;
    if (contextRef.current.blocked) { sends.patch(id, { state: "waiting" }); return; }
    sends.patch(id, { state: "sending", failure: undefined });
    if (item.way === "queue") {
      const messageId = item.messageId ?? crypto.randomUUID();
      const operationId = crypto.randomUUID();
      sends.patch(id, { messageId, operationId });
      const result = await sendSessionCommand(contextRef.current, { type: "session.message.post", messageId, target, content: item.content, ...(taskCtx && { context: taskCtx }) }, operationId);
      if (result.applied) {
        sends.patch(id, { state: "delivered" }); dropChatDraft(draftKey, item.typed ?? item.text); setSavedAt(null); void sendCopies(item.content, copies); onApplied();
      } else if (result.unconfirmed) sends.patch(id, { state: "unknown", operationId });
      else if (contextRef.current.blocked && result.code === "RECEIPT_NOT_SAVED") sends.patch(id, { state: "waiting" });
      else sends.patch(id, { state: "failed", failure: failureOf(result, "queue") });
      return;
    }
    directSend.current = id; directTyped.current = item.typed ?? item.text;
    afterDirect.current = { content: item.content, agents: copies, sendId: id };
    const result: DirectSendResult = await direct.send(item.content, { detached: true, ...(item.attachmentIds ? { attachmentIds: item.attachmentIds } : {}) });
    if (result === "skipped") {
      // Nothing was sent (nothing could take it just now): the words go back to the box, and the bubble goes.
      directSend.current = null; afterDirect.current = null;
      sends.remove(id); putBack(item.text, item); if (item.uploads) uploads.restore(item.uploads); setOutcome({ failed: true, text: "现在发不出去：它这会儿收不了，原话放回了输入框，稍后再发。" });
    } else if (result === "unknown") sends.patch(id, { state: "unknown" });
    else if (result === "rejected") { /* onRefused marked the bubble */ if (directSend.current === id) { directSend.current = null; sends.patch(id, send => ({ state: "failed", failure: directFailure(direct.refusal, send.way) })); } }
    // accepted / queued: onAccepted marked it delivered.
  }
  function launch(item: LocalSend, copies: Agent[], taskCtx: { taskId: string; taskRevisionId: string } | undefined) {
    chain.current = chain.current.then(() => run(item, copies, taskCtx)).catch(() => undefined);
  }

  /** Enter or the send key: the bubble is drawn, the box is emptied, and the send goes on in the background. */
  function deliver(asked: "start" | "steer" | "post", typedText: string) {
    let action = asked;
    // Pictures and files go with a direct input only (a queued message carries words): it is said into the round now, or starts one.
    const files = uploads.uploads;
    if (files.length) {
      if (uploads.holdReason) { setOutcome({ failed: true, text: uploads.holdReason }); return "skipped" as const; }
      const mode = direct.capability?.available ? direct.capability.mode : null;
      if (!mode) { setOutcome({ failed: true, text: "带图的消息要它马上收到，它现在收不了：等它空下来，或者先只发文字。" }); return "skipped" as const; }
      // Said, not done quietly (review #763 item 7): the line above the chips names the way before sending, and the bubble's receipt after it.
      if (asked === "post" && mode !== "start") setOutcome({ failed: false, text: "带图的话不排队：这条插进了正在做的这一轮。" });
      action = mode;
    }
    const text = typedText.trim() || files.length === 0 ? typedText : files.every(item => item.kind === "image") ? (files.length > 1 ? `看这 ${files.length} 张图。` : "看这张图。") : "看附上的文件。";
    if (!text.trim()) return "skipped" as const;
    const quoted = withQuote(withPastes(text, pastes), quote);
    const content = messageWithSkill(quoted, skill);
    const tooLong = overLimit(content);
    if (tooLong) { setOutcome({ failed: true, text: `这条有 ${content.length.toLocaleString("zh-CN")} 字，比上限多 ${tooLong.toLocaleString("zh-CN")} 字：没有发出，也没有被截断。删掉一部分，或拆成两条再发。` }); return "skipped" as const; }
    const copies = mentionedAgents(text, picked);
    const taken = files.length ? uploads.take() : [];
    const item: LocalSend = { id: sendKey(), text: quoted, typed: text, content, way: action === "post" ? "queue" : action, state: "sending", at: Date.now(),
      skill, picked: picked.map(agent => ({ id: agent.id, name: agent.name })), taskAttached,
      ...(taken.length ? { uploads: taken, attachmentIds: taken.map(upload => upload.mediaId!) } : {}) };
    sends.add(item);
    // The words stay in the saved draft until they are delivered: a reload before that brings them back.
    writeDraft();
    clearBox();
    if (quote) onQuoteClear?.();
    // The box keeps the focus: pressing the send key with the mouse must not take the caret away.
    window.requestAnimationFrame(() => textarea()?.focus({ preventScroll: true }));
    launch(item, copies, taskContext);
    return "posted" as const;
  }

  // Messages that were written while the project waited on an unknown result go out once the page has settled it (in the order they were written).
  useEffect(() => {
    if (context.blocked) return;
    const waiting = sends.sends.filter(item => item.state === "waiting");
    for (const item of waiting) {
      const copies = mentionedAgents(item.text, agents.filter(agent => item.picked?.some(entry => entry.id === agent.id)));
      launch(item, copies, item.taskAttached && snapshot.currentWork ? { taskId: snapshot.currentWork.id, taskRevisionId: snapshot.currentWork.revisionId } : undefined);
    }
  }, [context.blocked, sends.sends.filter(item => item.state === "waiting").length]); // eslint-disable-line react-hooks/exhaustive-deps

  // A send whose answer never came: the page asks the service for the operation by its own ID, every few seconds. Found applied → it was delivered;
  // found refused → it did not go out, with the reason; not found yet → keep asking, and say so. Never sends again by itself.
  const unknownSends = sends.sends.filter(item => item.state === "unknown" && item.operationId);
  const unknownKey = unknownSends.map(item => item.operationId).join(",");
  useEffect(() => {
    if (!unknownSends.length) return;
    let stop = false;
    const check = async () => {
      for (const item of unknownSends) {
        try {
          const record = await api().operation(projectId, item.operationId!);
          if (stop) return;
          contextRef.current.onKnown(item.operationId!);
          if (record.result.status === "applied") { sends.patch(item.id, { state: "delivered" }); dropChatDraft(draftKey, item.typed ?? item.text); setSavedAt(null); contextRef.current.onChanged(); onApplied(); }
          else sends.patch(item.id, { state: "failed", failure: failureOf({ message: record.result.message ?? "", detail: null, code: record.result.code ?? null }, "queue") });
        } catch (cause) { if (!stop) sends.patch(item.id, { notFound: (cause as { status?: number }).status === 404 }); }
      }
    };
    const timer = window.setInterval(() => void check(), 3000);
    void check();
    return () => { stop = true; window.clearInterval(timer); };
  }, [unknownKey, projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 重发 on a bubble that did not go out: the same words, the same way (a way that was refused goes as queued). */
  function resend(item: LocalSend, as?: SendWay) {
    const sendWay = as ?? item.way;
    sends.remove(item.id);
    // 直接输入 reads the box: the words go there, and the effect below sends them.
    if (sendWay === "queue") {
      const next: LocalSend = { ...item, id: sendKey(), way: "queue", state: "sending", at: Date.now(), failure: undefined, messageId: undefined, operationId: undefined, notFound: false };
      sends.add(next);
      const copies = mentionedAgents(item.text, agents.filter(agent => item.picked?.some(entry => entry.id === agent.id)));
      launch(next, copies, item.taskAttached && snapshot.currentWork ? { taskId: snapshot.currentWork.id, taskRevisionId: snapshot.currentWork.revisionId } : undefined);
      return;
    }
    resendText.current = item.text; if (item.skill) setSkill(item.skill); if (item.uploads) uploads.restore(item.uploads); change(item.text);
  }
  const resendText = useRef<string | null>(null);
  useEffect(() => {
    const text = resendText.current;
    if (!text || value.trim() !== text.trim()) return;
    resendText.current = null;
    deliver(steerOk ? "steer" : "start", text);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 改一改: the words come back into the box (with the skill and @ names they had), the bubble goes. */
  function reword(item: LocalSend) { sends.remove(item.id); putBack(item.text, item); if (item.uploads) uploads.restore(item.uploads); }
  /** The bubble's actions, for the timeline. */
  sendActions.current = { resend, reword, discard: (item: LocalSend) => { sends.remove(item.id); dropChatDraft(draftKey); setSavedAt(null); },
    check: (item: LocalSend) => sends.patch(item.id, { notFound: false }), resendAsNew: (item: LocalSend) => { if (item.operationId) contextRef.current.onKnown(item.operationId); resend(item, "queue"); } };

  // ------------------------------------------------------------------------------------------------ the queue's dashed bubbles
  async function withdraw(messageId: string) {
    if (acting) return;
    setOutcome(null); setActing({ id: messageId, kind: "withdraw" });
    try {
      const detail = await sessionClient("", projectId).message(messageId);
      if (detail.message.id !== messageId || detail.message.projectId !== projectId) throw new Error("消息与当前智能体不符");
      if (!["queued", "manual_pending"].includes(detail.message.state)) { setOutcome({ text: "这条消息已经开始处理或已结束，不能再撤回。", failed: true }); onApplied(); return; }
      const result = await sendSessionCommand(contextRef.current, { type: "session.message.cancel", messageId, expectedVersion: detail.message.version,
        reason: "发送者在对话里撤回了这条排队消息" });
      if (result.applied) {
        // The text goes back into the box (after what is already typed), so a withdrawn message is never lost.
        if (detail.message.content) putBack(detail.message.content);
        setOutcome({ text: "已撤回，原文放回了输入框。", failed: false });
        onApplied();
      } else setOutcome({ text: result.message, failed: true });
    } catch (cause) { setOutcome({ text: `撤回前读取消息失败：${errorText(cause)}；没有撤回。`, failed: true }); }
    finally { setActing(null); }
  }

  // 现在就说 on a queued message (owner, 2026-12-15): the service has no one-step "make this queued message an addition", so the page
  // withdraws it (its text comes into the empty box) and sends that same text as an addition to the running round, through the composer's own
  // 即时输入 path with its receipt and 核对. Refused: the text goes back to the queue (the service does that itself when the round has just
  // changed; otherwise the page saves it again as a queued message). Unknown: never re-sent; the bubble says it is being checked.
  const insertText = useRef<string | null>(null);
  async function insertQueued(messageId: string) {
    if (acting || value.trim() || skill) return;
    setOutcome(null); setActing({ id: messageId, kind: "insert" });
    try {
      const detail = await sessionClient("", projectId).message(messageId);
      if (detail.message.id !== messageId || detail.message.projectId !== projectId) throw new Error("消息与当前智能体不符");
      if (detail.message.state !== "queued") { setOutcome({ text: "这条消息已经开始处理或已结束，不用再插。", failed: true }); onApplied(); setActing(null); return; }
      const result = await sendSessionCommand(contextRef.current, { type: "session.message.cancel", messageId, expectedVersion: detail.message.version,
        reason: "发送者把这条排队消息插进了当前这一轮" });
      if (!result.applied || !detail.message.content) { setOutcome({ text: result.applied ? "这条消息没有原文，插不了。" : `没插进去：${result.message}；它还在队列里。`, failed: true }); setActing(null); return; }
      insertText.current = detail.message.content.trim();
      change(detail.message.content);
      onApplied();
    } catch (cause) { setOutcome({ text: `插入前读取消息失败：${errorText(cause)}；它还在队列里。`, failed: true }); setActing(null); }
  }

  /** 改 on a queued message: its words are replaced in place. The old message is withdrawn and the new one saved after it, so it moves to the end of the queue. */
  async function editQueued(messageId: string, text: string): Promise<boolean> {
    if (acting || !text.trim()) return false;
    setOutcome(null); setActing({ id: messageId, kind: "edit" });
    try {
      const detail = await sessionClient("", projectId).message(messageId);
      if (detail.message.id !== messageId || detail.message.projectId !== projectId) throw new Error("消息与当前智能体不符");
      if (!["queued", "manual_pending"].includes(detail.message.state)) { setOutcome({ text: "这条消息已经开始处理或已结束，改不了了。", failed: true }); onApplied(); return false; }
      const cancelled = await sendSessionCommand(contextRef.current, { type: "session.message.cancel", messageId, expectedVersion: detail.message.version, reason: "发送者在对话里改了这条排队消息" });
      if (!cancelled.applied) { setOutcome({ text: `没改成：${cancelled.message}；原来的还在队列里。`, failed: true }); return false; }
      const item: LocalSend = { id: sendKey(), text: text.trim(), content: text.trim(), way: "queue", state: "sending", at: Date.now() };
      sends.add(item); launch(item, [], detail.message.context ?? undefined);
      onApplied();
      return true;
    } catch (cause) { setOutcome({ text: `改之前读取消息失败：${errorText(cause)}；没有改。`, failed: true }); return false; }
    finally { setActing(null); }
  }
  queueActions.current = { withdraw: id => void withdraw(id), insert: id => void insertQueued(id), edit: editQueued };

  // ------------------------------------------------------------------------------------------------ the send key
  const linkable = session.kind === "owned" ? snapshot.currentWork : null;
  const attach = acceptFiles.current ? <IconButton label="加图片或文件" icon={<Icon name="paperclip" size={20} />} disabled={!canWriteSession}
    className="text-text-secondary [@media(max-height:859px)]:size-7" onClick={() => pickFiles(files => acceptFiles.current?.(files))} data-attach="" /> : null;
  const linkTask = linkable ? <IconButton label="关联当前任务" icon={<Icon name="work" size={20} />} aria-pressed={taskAttached} disabled={!canWriteSession || direct.pending}
    title={taskAttached ? `已关联任务「${shownTaskTitle(linkable.title)}」，再按一次取消关联` : `关联当前任务「${shownTaskTitle(linkable.title)}」`}
    className="text-text-secondary aria-pressed:text-foreground [@media(max-height:859px)]:size-7" onClick={() => { setTaskAttached(old => !old); latest.current = { ...latest.current, taskAttached: !taskAttached }; scheduleDraft(); }} /> : null;
  // While a round runs: 排队 (default) or 插话; when inserting is not possible 插话 stays, disabled, and its tooltip says why. Idle: one send key.
  const steerOk = running && (plan.enter === "steer" || plan.modEnter === "steer");
  const steerCause = plan.steerNote ? plan.steerNote.replace(/^不能插入当前这一轮：/, "") : null;
  const typing = !!value.trim() || pastes.length > 0 || uploads.uploads.length > 0;
  // Only the send in flight itself holds the key: an unknown result never does (the next message waits behind it).
  const busyNow = !!plan.disabledReason || direct.busy || uploads.holdReason !== null;
  // Once the withdrawn text is in the box (the input hook reads the box), send it as the addition.
  useEffect(() => {
    const text = insertText.current;
    if (!text || value.trim() !== text) return;
    insertText.current = null;
    void (async () => {
      try {
        const result = deliver(steerOk ? "steer" : "start", text);
        if (result === "skipped") setOutcome({ failed: true, text: "没插进去：原文在输入框里，可以再排队发送。" });
      } finally { setActing(null); }
    })();
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const queueAction = plan.enter !== "steer" ? plan.enter : plan.modEnter !== "steer" ? plan.modEnter : null;
  const pair = running && session.kind === "owned";
  // Where no ordinary message can be saved but the round takes additions, 插话 is the only way and the switch stands on it.
  const steering = pair && steerOk && (way === "steer" || !queueAction);
  const sendAction = steering ? "steer" as const : pair ? queueAction : plan.enter === "steer" ? null : plan.enter;
  // ⌘/Ctrl+Enter is the switch's other way; where the round cannot take 插话 both keys queue.
  const otherAction = pair ? (steering ? queueAction : steerOk ? "steer" as const : queueAction) : plan.modEnter;
  const directOk = !!direct.capability?.available;
  const uploadWay = sendAction !== "post" ? null
    : pair ? (directOk ? direct.capability!.mode === "steer" ? "带图的话不排队：按发送会插进正在做的这一轮。" : "带图的话不排队：按发送会马上开始新的一轮。"
      : "带图的话不排队，要它马上收到，它这一轮里收不了；先只发文字，或等这一轮做完。")
    : directOk ? null : "带图的话要它马上收到，它现在收不了；先只发文字。";
  const placeholder = !pair || plan.disabledReason ? plan.placeholder : steering ? "插进这一轮，它这一轮里就能看到…" : "发消息，排在这一轮之后…";
  const sendLabel = session.kind === "external" ? "保存" : steering ? "发送（插话）" : pair ? "发送（排队）" : "发送";
  const sendButton = session.kind === "external"
    ? <Button variant="primary" disabled={!sendAction || !typing || busyNow} onClick={() => { if (sendAction) deliver(sendAction, value); }} data-send-primary="">{sendLabel}</Button>
    : <Button variant="primary" size="icon" aria-label={sendLabel} disabled={!sendAction || !typing || busyNow} title={uploads.holdReason ?? (!typing && sendAction && !busyNow ? "先写点什么" : sendLabel)} aria-keyshortcuts="Enter"
      className="rounded-full [@media(max-height:859px)]:size-8" onClick={() => { if (sendAction) deliver(sendAction, value); }} data-send-primary="" data-send-way={pair ? way : undefined}>
      <Icon name="arrow-up" size={18} /></Button>;
  const actions = <>
    {pair && <Segmented role="radiogroup" aria-label="发送方式" ground="card" className="shrink-0" data-send-switch=""
      onKeyDown={event => {
        // One tab stop; the arrow keys move between 排队 and 插话 (a radio group).
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const next = steering ? "queue" : steerOk ? "steer" : "queue";
        setWay(next);
        event.currentTarget.querySelector<HTMLElement>(`[data-send-option=${next}]`)?.focus();
      }}>
      <SegmentedItem role="radio" selected={!steering} tabIndex={steering ? -1 : 0} disabled={!queueAction} onClick={() => setWay("queue")} className="gap-1 px-2.5 text-label" data-send-option="queue">
        <Icon name="lines" size={14} />排队</SegmentedItem>
      <SegmentedItem role="radio" selected={steering} tabIndex={steering ? 0 : -1} disabled={!steerOk} title={steerOk ? "插进这一轮，它这一轮里就能看到" : [steerCause ?? "现在不能插话", plan.steerDetail].filter(Boolean).join("\n")}
        onClick={() => setWay("steer")} className="gap-1 px-2.5 text-label disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60" data-send-insert="" data-send-option="steer">
        <Icon name="next" size={14} />插话</SegmentedItem>
    </Segmented>}
    {sendButton}
  </>;
  const steerDescriptionId = useId();
  const shortWindow = useMediaQuery("(max-height: 959px)");
  const steerDetail = plan.steerNote && outlook.below.includes(plan.steerNote) ? plan.steerDetail : null;
  // What the page's 你能对它做什么 says, from the same plan as the buttons.
  const reach: ComposerSummary = {
    send: { ok: !plan.disabledReason, text: plan.disabledReason ?? (session.kind === "external" ? "保存下来，等人工转交" : running ? "排到这一轮之后，不打断它" : plan.enter === "start" ? "发出后马上开始新的一轮" : outlook.queueNote) },
    steer: { ok: steerOk, text: steerOk ? "插进这一轮，它这一轮里就能看到" : !running ? "它在做事时才用得上" : steerCause ?? "现在不能插话" },
    stop: { ok: mayStop && running, text: mayStop && running ? "会中断当前命令；已做的改动不会撤回" : !running ? "现在没有在做的一轮" : stopNote ?? "现在不能从这里停" },
  };
  const reachKey = JSON.stringify(reach);
  const onReachRef = useRef(onReach); onReachRef.current = onReach;
  useEffect(() => { onReachRef.current?.(reach); }, [reachKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The dashed bubbles' facts, said to the timeline whenever they change.
  const insertRow = running && session.kind === "owned";
  const insertWhy = !insertRow || acting ? null : context.blocked ? null : !steerOk ? `现在插不了：${steerCause ?? "这一轮现在收不了插话"}，消息只能等这一轮结束。`
    : typing || skill ? "先把输入框里的字发出或清空，再插这一条。" : null;
  const insertBlock = acting ? "正在处理另一条" : context.blocked ? "这个项目还有结果未确认的操作" : direct.busy && !insertWhy ? "正在发送" : insertWhy;
  const queueState: QueueState = { canInsert: insertRow, insertBlock, acting, blocked: context.blocked, note: outlook.queueNote || null };
  const queueKey = JSON.stringify(queueState);
  const onQueueStateRef = useRef(onQueueState); onQueueStateRef.current = onQueueState;
  useEffect(() => { onQueueStateRef.current(queueState); }, [queueKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The queue as a whole is blocked in a way the person must act on (not busy): one notice above the box, in reading size.
  const execution = session.kind === "owned" ? session.capabilities.ordinaryExecution ?? null : null;
  const grantBlocked = queued.some(entry => grantBlockText(entry.blockedReason) !== null);
  const reading = executionReading(execution);
  const queueBlocked = queued.length > 0 && !grantBlocked && reading.state === "blocked";

  const state = reachState({ kind: session.kind, disabledReason: plan.disabledReason, held: routing.held, running, runtimeState: session.kind === "owned" ? session.runtimeState : null, enter: plan.enter,
    reasonCode: execution?.reasonCode ?? session.capabilities.send.reasonCode ?? null });
  const status = <>
    {recovered !== null
      ? <><Icon name="clock" size={12} />恢复了 {shortTime(new Date(recovered).toISOString())} 没发的话
        <Button variant="link" className="text-caption" onClick={() => { clearBox(); dropChatDraft(draftKey); setSavedAt(null); setRecovered(null); }}>丢弃</Button></>
      : savedAt !== null && typing ? <span data-draft-saved="" className="inline-flex items-center gap-1"><Icon name="check" size={12} />草稿存在这台设备上 · {shortTime(new Date(savedAt).toISOString())}</span> : null}
    {state && state.key !== "ready" && <span data-reach-state={state.key} title={state.title} className={cn("inline-flex items-center gap-1", state.tone === "off" ? "text-destructive" : state.tone === "wait" ? "text-warning" : "text-muted-foreground")}>
      <Icon name={state.tone === "off" ? "warning" : state.key === "busy" ? "progress" : "clock"} size={12} />{state.label}</span>}
  </>;
  const hasStatus = recovered !== null || (savedAt !== null && typing) || (state !== null && state.key !== "ready");

  // data-dirty: leaving the project, reloading or signing out asks first while a message is unsent.
  return <div ref={host} className="session-composer-host group/composer relative flex w-full max-w-[720px] shrink-0 flex-col gap-2 pt-2 compact:pb-6" data-dirty={value.trim() ? "true" : undefined}
    data-enter={sendAction ?? undefined} data-other={otherAction ?? undefined}>
    {/* On a short window the checklist folds to one line (and the box keeps one empty line while a checklist or queue sits above it), so the conversation keeps its room. */}
    {todo && <TodoList items={todo.items} note={todo.note || undefined} fold={shortWindow} className="max-compact:py-2" />}
    {queueBlocked && <Notice tone="error" action={onMessageDetail ? <Button size="compact" onClick={() => onMessageDetail(queued[0]!.origin!.id)}>看受阻原因</Button> : undefined}>
      {reading.cause ? `${reading.cause}。` : "它现在处理不了。"}{queueAfter(execution?.reasonCode)}</Notice>}
    {/* Shown only once the page's own checks have not settled an unknown input: then the person is asked (核对结果), never sooner. */}
    {direct.pending && direct.checks >= 3 && direct.receipt}
    {outcome && <p role={outcome.failed ? "alert" : "status"} className={outcome.failed ? "text-small text-destructive" : "text-small text-text-secondary"}>{outcome.text}</p>}
    {/* Only a real blocker is said above the box, as a notice at reading size: nothing can be sent, or the provider paused it. Otherwise the
        placeholder and the switch say where the message goes. */}
    {(plan.disabledReason || routing.held !== null) && <p data-destination="" role="note"
      className="flex items-start gap-2 rounded-md border border-border bg-raised px-3 py-2 text-small text-text-secondary [overflow-wrap:anywhere]">
      <Icon name="warning" size={16} className="mt-0.5 shrink-0 text-muted-foreground" />{outlook.above}</p>}
    {quote && <div role="group" aria-label="引用" data-composer-quote=""
      className="flex items-start gap-2.5 rounded-lg border border-border border-l-[3px] border-l-primary bg-raised py-2 pl-3 pr-1.5 animate-in fade-in-0 slide-in-from-bottom-1 duration-(--duration-fast) motion-reduce:animate-none">
      <Icon name="message" size={15} className="mt-0.5 shrink-0 text-primary" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-caption text-text-secondary">引用自 {quote.source}</span>
        <span className="line-clamp-2 text-small text-foreground [overflow-wrap:anywhere]">{quote.text}</span>
      </span>
      <IconButton label="去掉引用" icon={<Icon name="x" size={15} />} compact onClick={() => onQuoteClear?.()} />
    </div>}
    <Composer
      inside={uploads.uploads.length > 0 ? <>
        <UploadChips uploads={uploads.uploads} onRemove={uploads.remove} onRetry={uploads.retry} />
        {/* Pictures never wait in a queue; they go to the agent at once. A bar at reading size (not a grey aside: the owner's rule for small grey
            sentences) says what 发送 does with them where that is not what the switch says: a round runs and 排队 is chosen, or the agent cannot
            take them now. Idle and able to take them, 发送 simply sends them: nothing to say. */}
        {uploadWay && <p role="status" className="m-0 flex items-start gap-1.5 rounded-md bg-warning-soft px-2.5 py-1.5 text-body text-foreground animate-in fade-in-0 duration-(--duration-base) motion-reduce:animate-none" data-upload-way="">
          <Icon name="help" size={16} className="mt-0.5 shrink-0 text-warning" />
          {uploadWay}</p>}
      </> : undefined}
      value={value}
      onChange={change}
      label="消息"
      descriptionId={steerDetail ? steerDescriptionId : undefined}
      heading={`发给${agentDisplayName(session)}`}
      status={hasStatus ? status : undefined}
      rows={shortWindow && (todo || queued.length > 0) ? 1 : 2}
      tools={linkTask ?? undefined}
      lead={attach ?? undefined}
      maxLength={messageMaxLength}
      placeholder={placeholder}
      disabled={!!plan.disabledReason && !(direct.canRestoreDraft && canWriteSession)}
      busy={busyNow}
      running={plan.running}
      sendMode={plan.sendMode}
      actions={actions}
      notice={guard.notice ? { text: guard.notice, onDismiss: guard.dismiss } : undefined}
      fileDrag={guard.dragging ? (acceptFiles.current ? "accept" : true) : false}
      onPasteFiles={files => { if (acceptFiles.current) acceptFiles.current(files); else guard.setNotice(noticeFor(files)); }}
      onPasteText={(text, selection) => {
        // A long text is kept beside the box instead of filling it (and is never cut at the limit): it joins the message when it is sent.
        if (!pasteKeptApart(text, value)) return false;
        setPastes(old => [...old, { id: `paste:${Date.now().toString(36)}:${old.length}`, text }]); setOutcome(null);
        void selection;
        return true;
      }}
      onOpenAttachment={id => setPasteOpen(id)}
      onSend={text => { if (sendAction) deliver(sendAction, text); }}
      onQueue={otherAction ? text => deliver(otherAction, text) : undefined}
      onQueueUnavailable={() => setOutcome({ text: plan.queueNote ?? "现在不能排到下一轮。", failed: false })}
      onStop={mayStop ? () => setStopOpen(true) : undefined}
      attachments={attachments}
      onRemoveAttachment={id => { if (id === "task") { setTaskAttached(false); latest.current = { ...latest.current, taskAttached: false }; scheduleDraft(); } else if (id === "skill") { setSkill(null); latest.current = { ...latest.current, skill: null }; scheduleDraft(); } else setPastes(old => old.filter(paste => paste.id !== id)); }}
      commands={commands}
      commandStatus={commandStatus}
      agentStatus={directory.isPending ? "正在读取智能体名单…" : directory.isError ? "没读到智能体名单，过一会儿再试。" : undefined}
      skillScope={session.roles[0]?.title ? `${session.roles[0].title}可用` : undefined}
      onPickCommand={command => {
        if (command.kind === "skill") { setSkill({ id: command.id, name: command.name, slug: command.slug }); latest.current = { ...latest.current, skill: { id: command.id, name: command.name, slug: command.slug } }; scheduleDraft(); }
        else if (command.id === "stop") setStopOpen(true);
        else if (command.id === "withdraw" && queued.at(-1)) void withdraw(queued.at(-1)!.origin!.id);
        else if (command.id === "task") setTaskAttached(true);
      }}
      agents={agents}
      onPickAgent={agent => { const found = agents.find(item => item.id === agent.id); if (found) setPicked(old => { const next = [...old.filter(item => item.id !== found.id), found]; latest.current = { ...latest.current, picked: next }; scheduleDraft(); return next; }); }}
    />
    {steerDetail && <span id={steerDescriptionId} className="sr-only">{steerDetail}</span>}
    <Dialog open={pasteOpen !== null} onOpenChange={open => { if (!open) setPasteOpen(null); }}>
      <DialogContent aria-describedby="paste-preview-description" className="w-[min(640px,calc(100vw-32px))]">
        <DialogTitle>粘贴的文本</DialogTitle>
        <DialogDescription id="paste-preview-description">这段话会接在你写的字后面一起发出。</DialogDescription>
        <pre className="max-h-[50dvh] overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-caption [overflow-wrap:anywhere]">{pastes.find(paste => paste.id === pasteOpen)?.text ?? ""}</pre>
        <DialogFooter>
          <Button variant="ghost" onClick={() => { setPastes(old => old.filter(paste => paste.id !== pasteOpen)); setPasteOpen(null); }}>去掉这段</Button>
          <Button variant="primary" onClick={() => setPasteOpen(null)}>关上</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {mayStop && source && <StopTurn context={context} sessionId={owned!} source={source} open={stopOpen} onOpenChange={setStopOpen}
      onStopped={() => { setStopOpen(false); stopped?.stopping(); onApplied(); }} />}
  </div>;
}

/** What the bubbles of the reader's own sends can do; the composer fills it in, the timeline calls it. */
export interface SendActions {
  resend(item: LocalSend, as?: SendWay): void;
  reword(item: LocalSend): void;
  discard(item: LocalSend): void;
  check(item: LocalSend): void;
  /** The check found no record and the reader says it did not arrive: sent again as a new message. */
  resendAsNew(item: LocalSend): void;
}

/** Stopping the running turn: the original message's processing or the task's run, with the reason the command needs. */
function StopTurn({ context, sessionId, source, open, onOpenChange, onStopped }: {
  context: MutationContext; sessionId: string; source: TurnSource; open: boolean; onOpenChange(open: boolean): void; onStopped(): void;
}) {
  const [reason, setReason] = useState("在智能体页手动停止这一轮");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function stop() {
    setBusy(true); setProblem("");
    try {
      let result: SubmissionOutcome;
      if (source.kind === "run") result = await sendSessionCommand(context, { type: "runtime.run.interrupt", runId: source.id, reason });
      else {
        const detail = await sessionClient("", context.projectId).message(source.id);
        const processing = detail.processing;
        if (detail.message.id !== source.id || !processing || processing.sessionId !== sessionId || !processing.nativeTurnId)
          throw new Error("这一轮的消息处理记录与当前智能体不符");
        result = await sendSessionCommand(context, { type: "session.message.interrupt", messageId: source.id, sessionId, processingId: processing.id,
          nativeTurnId: processing.nativeTurnId, expectedMessageVersion: detail.message.version, expectedProcessingVersion: processing.version, reason });
      }
      if (result.applied) onStopped(); else setProblem(result.message);
    } catch (cause) { setProblem(`停止前读取这一轮的来源失败：${errorText(cause)}；没有发送停止请求。`); }
    finally { setBusy(false); }
  }
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent aria-describedby="session-stop-description">
      <DialogTitle>停止这一轮</DialogTitle>
      <DialogDescription id="session-stop-description">{source.kind === "run" ? "请求中断这次任务运行。" : "请求中断正在处理这条消息的这一轮。"}是否停下以运行时的最终状态为准，已经做出的改动不会撤回。</DialogDescription>
      <Field label="停止原因">{control => <Textarea {...control} value={reason} maxLength={4000} onChange={event => setReason(event.target.value)} />}</Field>
      {problem && <p role="alert" className="text-small text-destructive">{problem}</p>}
      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
        <Button variant="danger" disabled={busy || !reason.trim()} onClick={() => void stop()}>{busy ? "正在请求…" : "停止这一轮"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
void ErrorDetails;
