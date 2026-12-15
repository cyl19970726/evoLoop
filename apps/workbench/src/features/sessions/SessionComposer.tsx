// The bottom of the agent page: the checklist of the running turn and the queued messages above the composer, the
// composer itself (Enter, Cmd/Ctrl+Enter, stop, / skills and commands, @ other agents), and one line of facts under it.
// What Enter does follows composerPlan; the commands are the ones the project already has (ordinary message,
// 即时输入, cancel, interrupt), each sent with a recovery receipt. An ordinary message goes through the shared command
// hook: an unknown result keeps the draft with its original operation ID and, once checked, applied clears it. A
// 即时输入 found received on any path (at once, on reading the receipt, after 核对结果) clears the draft too, so the same
// text is never sent again by mistake.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { hasDecisionAuthority, hasPermission, mayAccessSession } from "@evoloop/contracts";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import type { SessionSnapshot } from "@evoloop/contracts/session-observation";
import type { WorkspaceEntry, WorkspaceTurn } from "@evoloop/contracts/session-timeline";
import type { SessionTarget } from "@evoloop/contracts/session-work";
import {
  AgentAvatar, Button, Composer, Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, Field, Icon, IconButton, Textarea, TodoList, cn,
  composerMenu, type ComposerAgent, type ComposerAttachment, type ComposerCommand, Segmented, SegmentedItem
} from "@evoloop/ui";
import { commandDrafts, useCommand, type MutationContext } from "../../shared/command";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { useDuties } from "../../shared/duties";
import { agentLook } from "./agentLook";
import { roleClient } from "../../shared/roleClient";
import { sessionClient } from "../../shared/sessionClient";
import type { SubmissionOutcome } from "../../shared/submissionOutcome";
import { href } from "../../shared/ui/shared";
import type { NativeProgressView } from "./NativeSessionPanel";
import { composerPlan, contextUseText, executionReading, mentionCandidates, mentionedAgents, messageOutlook, messageWithSkill, queueOnlyHint, receiptPhase, receiptText, sentResultText, type SentResult } from "./composerPresentation";
import { isLeaderSession } from "./arrangementModel";
import { latestPlan, planExplanation, planSteps } from "./conversationPresentation";
import { agentStatusLabel } from "./sessionStatusPresentation";
import { sendSessionCommand } from "./sessionCommand";
import { useDirectInput, type DirectSendResult } from "./useDirectInput";
import { queuedMessageSummary } from "./queuedMessagePresentation";
import { nameOnly } from "../../shared/workPresentation";
import { useTaskName } from "../../shared/ui/RecordName";
import { date } from "../../shared/ui/shared";
import { noticeFor, useFileGuard } from "./fileGuard";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { ShortTime } from "../../shared/ui/ShortTime";
import { grantBlockText } from "./queuedMessagePresentation";
import type { ComposerSummary } from "./agentPagePresentation";
import { shownTaskTitle } from "../../shared/taskTitle";

type Agent = ComposerAgent & { target: SessionTarget };

/** One queued message as a short Chinese line (kind · task · time); the original text stays behind “原文与标识”. */
function QueuedSummary({ projectId, body, originTaskId }: { projectId: string; body: string; originTaskId: string | null }) {
  const summary = queuedMessageSummary(body, originTaskId);
  const task = useTaskName(projectId, summary.taskId);
  if (!summary.label) return <>{summary.preview}</>;
  return <><strong className="font-medium text-foreground">{summary.label}</strong>{summary.taskId && <> · {nameOnly("任务", task)}</>}{summary.occurredAt && <> · {date(summary.occurredAt)}</>}</>;
}
function queuedItem(projectId: string, entry: Extract<WorkspaceEntry, { kind: "message" }>) {
  const body = entry.body || "";
  const summary = queuedMessageSummary(body, entry.origin?.taskId ?? null);
  return { id: entry.origin!.id, text: <QueuedSummary projectId={projectId} body={body} originTaskId={entry.origin?.taskId ?? null} />,
    ...(summary.label || body.trim() !== summary.preview ? { detail: body } : {}) };
}
type Skill = { id: string; name: string; slug: string };
const skillSourceLabel: Record<string, string> = { evoloop: "evoLoop 业务", project: "项目", personal: "个人", builtin: "运行时内置" };

/** Where the running turn came from, for stopping it: an ordinary message (with its processing record) or a task's run. */
type TurnSource = { kind: "message" | "run"; id: string };

/** What the page already knows about where a message would go: the provider's pause, the Task being worked on, whom the turn answers. */
export interface ComposerRouting { held: string | null; taskTitle: string | null; replying: boolean }

export function SessionComposer({ context, snapshot, entries, activeTurn, live, progress, facts, routing, onApplied, stopOpen: stopOpenProp, onStopOpenChange, onReach, onMessageDetail }: {
  context: MutationContext; snapshot: SessionSnapshot; entries: WorkspaceEntry[]; activeTurn: WorkspaceTurn | undefined; live: boolean;
  progress: NativeProgressView | null; facts: string[]; routing: ComposerRouting; onApplied(): void;
  /** The stop dialog, when the page opens it from its own button (the live line's 停止这一轮…). */
  stopOpen?: boolean | undefined; onStopOpenChange?: ((open: boolean) => void) | undefined;
  /** What can be done to the agent now (send, insert, stop), for the page's 你能对它做什么. Called when it changes. */
  onReach?: ((summary: ComposerSummary) => void) | undefined;
  /** Opens a message's details (the queue's 查看受阻详情). */
  onMessageDetail?: ((messageId: string) => void) | undefined;
}) {
  const { session } = snapshot;
  const { projectId, principal } = context;
  const owned = session.kind === "owned" && session.target.kind === "owned" ? session.target.sessionId : null;
  const draftKey = `${principal.actorId}:${projectId}:session-composer:${session.key}`;
  const [taskAttached, setTaskAttached] = useState(true);
  const taskContext = owned && taskAttached && snapshot.currentWork
    ? { taskId: snapshot.currentWork.id, taskRevisionId: snapshot.currentWork.revisionId } : undefined;
  const [skill, setSkill] = useState<Skill | null>(null);
  const [picked, setPicked] = useState<Agent[]>([]);
  const [sending, setSending] = useState(false);
  // 排队 / 插话 (对话与确认 drawing, ChatAsk): one send key, and while a round runs a switch for where the message goes. 排队 by default.
  const [way, setWay] = useState<"queue" | "steer">("queue");
  const [outcome, setOutcome] = useState<{ text: ReactNode; failed: boolean } | null>(null);
  // How the last message went out (inserted, started, queued, queued after the Turn changed); kept until the next send.
  // The one receipt of the last message: it changes in place (已发出 → 处理中 → 已回复) and goes when the next message is typed.
  const [delivered, setDelivered] = useState<(SentResult & { messageId?: string }) | null>(null);
  const [worked, setWorked] = useState(false);
  const [ownStopOpen, setOwnStopOpen] = useState(false);
  const stopOpen = stopOpenProp ?? ownStopOpen;
  const setStopOpen = (next: boolean) => { if (onStopOpenChange) onStopOpenChange(next); else setOwnStopOpen(next); };
  // One withdrawal at a time: the row says 正在撤回… and its button cannot be pressed again until the answer is back.
  const [withdrawing, setWithdrawing] = useState<string | null>(null);
  // The message is gone: clear the box and its kept draft, the chosen skill and @ names, and what was said about it.
  const sent = () => { setValue(""); setSkill(null); setPicked([]); setOutcome(null); guard.dismiss(); };
  // A pasted or dropped file is not sent (Task 5415aed3): the line says so until the next typing or the next send.
  const guard = useFileGuard();
  // Ordinary messages: the shared command hook keeps the draft (and an unknown operation) under this agent's key.
  // The page is mounted once per agent, so the key never changes under it.
  const command = useCommand(context, undefined, { draft: { store: commandDrafts, key: draftKey }, onApplied: () => { sent(); onApplied(); } });
  const [value, setValue] = useState(() => String((command.restoredDraft as { content?: string } | undefined)?.content ?? ""));
  const change = (next: string, inputType?: string) => {
    // Text pasted or dropped along with a file keeps the line about the file; typing or deleting takes it away.
    if (inputType !== "insertFromPaste" && inputType !== "insertFromDrop") guard.dismiss();
    setValue(next);
    if (next || command.unconfirmed) command.saveDraft({ content: next }); else command.dropDraft();
  };
  // The @ copies of a 即时输入 go out once the runtime has received it, whichever way that is found out.
  const afterDirect = useRef<{ content: string; agents: Agent[] } | null>(null);
  const direct = useDirectInput({ projectId, sessionId: owned ?? "", actorId: principal.actorId, active: !!owned, taskContext, draft: messageWithSkill(value.trim(), skill), onAccepted: receipt => {
    command.dropDraft(); command.clear(); sent();
    setWorked(false);
    setDelivered(receipt.queuedMessageId ? { kind: "converted", reason: receipt.reason, messageId: receipt.queuedMessageId }
      : { kind: receipt.mode === "start" ? "started" : "inserted" });
    const copies = afterDirect.current; afterDirect.current = null;
    if (copies) void sendCopies(copies.content, copies.agents);
    onApplied();
  } });
  const running = live && !!activeTurn || session.busy === true;
  const canWriteSession = hasPermission(principal, projectId, "session") &&
    (!owned || mayAccessSession(principal, projectId, owned));
  const canDecideSession = hasDecisionAuthority(principal, projectId, "session") &&
    (!owned || mayAccessSession(principal, projectId, owned));
  const plan = composerPlan({
    kind: session.kind, canSave: session.capabilities.send.available, saveReason: session.capabilities.send.reason,
    direct: direct.capability, retryMode: direct.retryMode, directPending: direct.pending, running, canWrite: canWriteSession, blocked: context.blocked,
    leader: isLeaderSession(session),
  });

  // Where the last message stands: a saved message by its own record, an inserted or started input by whether its turn has run.
  const sentEntry = delivered?.messageId ? entries.find(entry => entry.kind === "message" && entry.role === "input" && entry.origin?.id === delivered.messageId) : undefined;
  useEffect(() => { if (delivered && !delivered.messageId && running) setWorked(true); }, [delivered, running]);
  const phase = !delivered ? null
    : delivered.messageId || delivered.kind === "queued" ? receiptPhase(sentEntry?.state ?? null)
      : running ? "working" as const : worked ? "replied" as const : "sent" as const;
  // The next message being typed retires a finished receipt: nothing stale stays above the box.
  useEffect(() => { if (phase === "replied" && value.trim()) setDelivered(null); }, [phase, value]);

  // Messages I saved that are still waiting: they can be withdrawn until they are handled.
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
  // Every sentence about what will happen to the message, from one place (messageOutlook), so the line above the box, the line under it and the queue's
  // note never disagree, and none promises more than the service says.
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
  }, { enabled: menu?.kind === "mention" || picked.length > 0 });
  // Each candidate drawn as the team space draws it (agentLook); the duties are the read the agent's page already holds.
  const duties = useDuties(projectId, menu?.kind === "mention" || picked.length > 0);
  const agents: Agent[] = mentionCandidates(directory.data?.items ?? [], session.key).map(({ item, name }) => { const look = agentLook(item, duties.toneOf); return {
    id: item.key, name, target: item.target, state: agentStatusLabel(item),
    // A copy is saved as an ordinary message to that agent and handled in its order: never promised as delivered now.
    delivery: "queued", system: item.roles.length > 0 && item.roles.every(role => role.roleClass === "system"),
    avatar: <AgentAvatar glyph={look.glyph} tone={look.tone} shape={look.shape} ground="card" size={28} />,
  }; });
  // The commands are always listed; one that cannot be used now says why. A role without skills (a Codex role may have none) still gets
  // this menu, so typing / never answers with nothing.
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
  ];

  async function withdraw(messageId: string) {
    if (withdrawing) return;
    setOutcome(null); setWithdrawing(messageId);
    try {
      const detail = await sessionClient("", projectId).message(messageId);
      if (detail.message.id !== messageId || detail.message.projectId !== projectId) throw new Error("消息与当前智能体不符");
      if (!["queued", "manual_pending"].includes(detail.message.state)) { setOutcome({ text: "这条消息已经开始处理或已结束，不能再撤回。", failed: true }); onApplied(); return; }
      const result = await sendSessionCommand(context, { type: "session.message.cancel", messageId, expectedVersion: detail.message.version,
        reason: "发送者在输入框上方撤回了这条排队消息" });
      setOutcome({ text: result.applied ? "已撤回，原文放回了输入框。" : result.message, failed: result.failed });
      if (result.applied) {
        // The text goes back into the box (after what is already typed), so a withdrawn message is never lost.
        if (detail.message.content) change(value.trim() ? `${value.replace(/\s+$/, "")}\n\n${detail.message.content}` : detail.message.content);
        setDelivered(old => old?.messageId === messageId ? null : old);
        onApplied();
      }
    } catch (cause) { setOutcome({ text: `撤回前读取消息失败：${errorText(cause)}；没有撤回。`, failed: true }); }
    finally { setWithdrawing(null); }
  }

  /** @: a copy of the message to each agent named, saved as an ordinary message to it. An unknown result is not a failure. */
  async function sendCopies(content: string, agents: Agent[]) {
    if (!agents.length) return;
    const copied: string[] = [], unknown: string[] = [], refused: string[] = [];
    for (const agent of agents) {
      const copy = await sendSessionCommand(context, { type: "session.message.post", messageId: crypto.randomUUID(), target: agent.target, content });
      (copy.applied ? copied : copy.unconfirmed ? unknown : refused).push(agent.name);
    }
    setOutcome({ failed: unknown.length + refused.length > 0, text: <>
      {copied.length > 0 && `已另发一份给 ${copied.join("、")}。`}
      {unknown.length > 0 && <>另发给 {unknown.join("、")} 的结果未确认：请先<a className="text-primary underline underline-offset-2" href={href(projectId, "operations")}>按原操作核对</a>，确认前不要重发。</>}
      {refused.length > 0 && `另发给 ${refused.join("、")} 没有成功（服务明确拒绝），可以在对方页面重新发送。`}
    </> });
  }

  async function deliver(action: "start" | "steer" | "post", text: string): Promise<DirectSendResult | "posted" | "skipped"> {
    if (sending || command.busy || !text.trim()) return "skipped";
    const content = messageWithSkill(text.trim(), skill);
    const agents = mentionedAgents(text, picked);
    setOutcome(null); setDelivered(null);
    if (action === "post") {
      // Copies follow only an applied message; the hook calls back once it is applied, now or after it is checked.
      const messageId = crypto.randomUUID();
      await command.submit(() => ({ type: "session.message.post", messageId, target: session.target, content,
        ...(taskContext && { context: taskContext }) }),
      () => { setWorked(false); setDelivered({ kind: "queued", messageId }); void sendCopies(content, agents); });
      return "posted";
    }
    setSending(true); command.clear();
    afterDirect.current = { content, agents };
    try {
      const result = await direct.send(content);
      // Refused or not sent: its @ copies must never go out later with another input.
      if (result === "rejected" || result === "skipped") afterDirect.current = null;
      return result;
    } finally { setSending(false); }
  }

  // 插入这一轮 on a queued message (owner, 2026-12-15): the service has no one-step "make this queued message an addition", so the page
  // withdraws it (its text comes into the empty box) and sends that same text as an addition to the running round, through the composer's own
  // 即时输入 path with its receipt and 核对. Refused: the text goes back to the queue (the service does that itself when the round has just
  // changed; otherwise the page saves it again as a queued message). Unknown: never re-sent; the text stays in the box for 核对结果.
  const [inserting, setInserting] = useState<string | null>(null);
  const insertText = useRef<string | null>(null);
  async function insertQueued(messageId: string) {
    if (inserting || withdrawing || value.trim() || skill) return;
    setOutcome(null); setInserting(messageId);
    try {
      const detail = await sessionClient("", projectId).message(messageId);
      if (detail.message.id !== messageId || detail.message.projectId !== projectId) throw new Error("消息与当前智能体不符");
      if (detail.message.state !== "queued") { setOutcome({ text: "这条消息已经开始处理或已结束，不用再插。", failed: true }); onApplied(); setInserting(null); return; }
      const result = await sendSessionCommand(context, { type: "session.message.cancel", messageId, expectedVersion: detail.message.version,
        reason: "发送者把这条排队消息插进了当前这一轮" });
      if (!result.applied || !detail.message.content) { setOutcome({ text: result.applied ? "这条消息没有原文，插不了。" : `没插进去：${result.message}；它还在队列里。`, failed: true }); setInserting(null); return; }
      insertText.current = detail.message.content.trim();
      change(detail.message.content);
      onApplied();
    } catch (cause) { setOutcome({ text: `插入前读取消息失败：${errorText(cause)}；它还在队列里。`, failed: true }); setInserting(null); }
  }

  // The drawing's tool row holds only what works here: linking the agent's current Task to the message (the chip 关联任务 · …).
  // Files and images cannot be sent from this page (fileGuard refuses a pasted or dropped one), so there is no attach or image button.
  const linkable = session.kind === "owned" ? snapshot.currentWork : null;
  // The drawing's 36px icon button; whether the Task is linked is the chip 关联任务 · … beside the label, so the button itself has no pressed fill.
  const linkTask = linkable ? <IconButton label="关联当前任务" icon={<Icon name="work" size={20} />} aria-pressed={taskAttached} disabled={!canWriteSession || context.blocked || sending || direct.pending}
    title={taskAttached ? `已关联任务「${shownTaskTitle(linkable.title)}」，再按一次取消关联` : `关联当前任务「${shownTaskTitle(linkable.title)}」`}
    className="text-text-secondary aria-pressed:text-foreground [@media(max-height:859px)]:size-7" onClick={() => setTaskAttached(value => !value)} /> : null;
  const usage = contextUseText(progress?.usage);
  // While a round runs: 排队 (default) or 插话; when inserting is not possible 插话 stays, disabled, and the reason is written next to it. Idle: one send key.
  const steerOk = running && (plan.enter === "steer" || plan.modEnter === "steer");
  const steerCause = plan.steerNote ? plan.steerNote.replace(/^不能插入当前这一轮：/, "") : null;
  const typing = !!value.trim();
  const busyNow = !!plan.disabledReason || sending || command.busy || direct.busy || direct.pending;
  // Once the withdrawn text is in the box (the input hook reads the box), send it as the addition.
  useEffect(() => {
    const text = insertText.current;
    if (!text || value.trim() !== text) return;
    insertText.current = null;
    void (async () => {
      try {
        const result = await deliver(steerOk ? "steer" : "start", text);
        if (result === "rejected" || result === "skipped") {
          const back = await deliver("post", text);
          setOutcome({ failed: true, text: back === "posted" ? "没插进去：这一轮现在收不了插话。这条已经放回队列（排到最后），下一轮会轮到它。"
            : "没插进去，也没能放回队列：原文在输入框里，可以再排队发送。" });
        } else if (result === "queued") setOutcome({ failed: true, text: "没插进去：这一轮刚好结束了。这条已经放回队列（排到最后），下一轮会轮到它。" });
      } finally { setInserting(null); }
    })();
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  // One send key (对话与确认, replacing b411de20's 排队发送 + 插入当前这一轮). While a round runs on an agent of this project the switch says where
  // the message goes: 排队 (after this round) or 插话 (into it). 插话 stays visible but disabled when the round cannot take it, with the reason.
  const queueAction = plan.enter !== "steer" ? plan.enter : plan.modEnter !== "steer" ? plan.modEnter : null;
  const pair = running && session.kind === "owned";
  // Where no ordinary message can be saved but the round takes additions, 插话 is the only way and the switch stands on it.
  const steering = pair && steerOk && (way === "steer" || !queueAction);
  const sendAction = steering ? "steer" as const : pair ? queueAction : plan.enter === "steer" ? null : plan.enter;
  // ⌘/Ctrl+Enter is the switch's other way; where the round cannot take 插话 both keys queue.
  const otherAction = pair ? (steering ? queueAction : steerOk ? "steer" as const : queueAction) : plan.modEnter;
  const whyText = !plan.disabledReason && pair && !steerOk && plan.steerNote && !plan.steerNote.startsWith("正在核对") ? plan.steerNote : null;
  const wayHint = !pair ? null : steering ? "Enter 插进这一轮，它这一轮里就能看到" : "它正在做别的：Enter 排到这一轮之后";
  const sendLabel = sending || command.busy ? "正在发…" : session.kind === "external" ? "保存" : steering ? "发送（插话）" : pair ? "发送（排队）" : "发送";
  const sendButton = session.kind === "external"
    ? <Button variant="primary" disabled={!sendAction || !typing || busyNow} onClick={() => { if (sendAction) void deliver(sendAction, value); }} data-send-primary="">{sendLabel}</Button>
    : <Button variant="primary" size="icon" aria-label={sendLabel} title={sendLabel} disabled={!sendAction || !typing || busyNow} aria-keyshortcuts="Enter"
      className="rounded-full [@media(max-height:859px)]:size-8" onClick={() => { if (sendAction) void deliver(sendAction, value); }} data-send-primary="" data-send-way={pair ? way : undefined}>
      {sending || command.busy ? <Icon name="progress" size={18} className="step-spin" /> : <Icon name="arrow-up" size={18} />}</Button>;
  const actions = <>
    {(whyText || wayHint) && <span className={cn("min-w-0 flex-1 basis-[180px] text-right text-caption text-muted-foreground [overflow-wrap:anywhere] max-compact:text-left",
      !whyText && "max-compact:hidden")}
      title={whyText ? plan.steerDetail ?? undefined : undefined} data-send-why={whyText ? "" : undefined} data-send-hint="">{whyText ?? wayHint}</span>}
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
      <SegmentedItem role="radio" selected={steering} tabIndex={steering ? 0 : -1} disabled={!steerOk} title={steerOk ? "插进这一轮，它这一轮里就能看到" : steerCause ?? "现在不能插话"}
        onClick={() => setWay("steer")} className="gap-1 px-2.5 text-label disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60" data-send-insert="" data-send-option="steer">
        <Icon name="next" size={14} />插话</SegmentedItem>
    </Segmented>}
    {sendButton}
  </>;
  // Under the box only what the buttons do not already say: why nothing can be sent, or a refusal from the service.
  const said = outlook.below.filter(item => item !== plan.steerNote);
  const steerDescriptionId = useId();
  const shortWindow = useMediaQuery("(max-height: 959px)");
  const steerDetail = plan.steerNote && outlook.below.includes(plan.steerNote) ? plan.steerDetail : null;
  // While the switch shows (a round runs), Enter is the switch's way and the hint beside it says so; only the other way's keys are listed here.
  const pairHint = pair && queueAction ? (steering ? "⌘/Ctrl+Enter 排队" : steerOk ? "⌘/Ctrl+Enter 插话" : queueAction ? "Enter 排队" : null) : undefined;
  const hints = [...facts, ...(usage ? [usage] : []), ...(pairHint !== undefined ? (pairHint ? [pairHint] : []) : plan.hint ? [plan.hint === queueOnlyHint ? "Enter 排队" : plan.hint] : [])];
  // What the page's 你能对它做什么 says, from the same plan as the buttons.
  const reach: ComposerSummary = {
    send: { ok: !plan.disabledReason, text: plan.disabledReason ?? (session.kind === "external" ? "保存下来，等人工转交" : running ? "排到这一轮之后，不打断它" : plan.enter === "start" ? "发出后马上开始新的一轮" : outlook.queueNote) },
    steer: { ok: steerOk, text: steerOk ? "插进这一轮，它这一轮里就能看到" : !running ? "它在做事时才用得上" : steerCause ?? "现在不能插话" },
    stop: { ok: mayStop && running, text: mayStop && running ? "会中断当前命令；已做的改动不会撤回" : !running ? "现在没有在做的一轮" : stopNote ?? "现在不能从这里停" },
  };
  const reachKey = JSON.stringify(reach);
  const onReachRef = useRef(onReach); onReachRef.current = onReach;
  useEffect(() => { onReachRef.current?.(reach); }, [reachKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The queue (b411de20): said once, in plain words, with each message numbered and its own 撤回. Truly blocked is red and says whom to go to;
  // a state that was not read is neutral and says the message is kept.
  const execution = session.kind === "owned" ? session.capabilities.ordinaryExecution ?? null : null;
  const grantBlocked = queued.some(entry => grantBlockText(entry.blockedReason) !== null);
  // Busy is not blocked (executionReading): a message behind another piece of work is an ordinary queue, never red.
  const reading = executionReading(execution);
  const queueTone: "blocked" | "unknown" | "normal" = grantBlocked || reading.state === "blocked" ? "blocked" : reading.state === "unknown" ? "unknown" : "normal";
  // 插入这一轮 beside each queued message, only while a round runs on an agent of ours. Why it cannot be pressed is said once, under the list.
  const insertRow = running && session.kind === "owned";
  const insertWhy = !insertRow || inserting ? null : context.blocked ? null : !steerOk ? `现在插不了：${steerCause ?? "这一轮现在收不了插话"}，消息只能等这一轮结束。`
    : typing || skill ? "先把输入框里的字发出或清空，再插这一条。" : null;
  const insertBlock = inserting ? "正在插入另一条" : withdrawing ? "正在撤回另一条" : context.blocked ? "这个项目还有结果未确认的操作" : busyNow && !insertWhy ? "正在发送" : insertWhy;
  const queueBlock = queued.length > 0 && <section aria-label="排队消息" data-queue-tone={queueTone} data-queued-count={queued.length}
    className={cn("flex min-w-0 flex-col gap-1.5 rounded-lg border px-3.5 py-3 text-small [@media(max-height:959px)]:py-2", queueTone === "blocked" ? "border-destructive bg-danger-soft" : "border-border bg-raised")}>
    {/* On a short window the heading and its sentence share a line. */}
    <div className="flex min-w-0 flex-col gap-1 [@media(max-height:959px)]:flex-row [@media(max-height:959px)]:flex-wrap [@media(max-height:959px)]:items-baseline [@media(max-height:959px)]:gap-x-2">
    <h2 className={cn("text-label font-semibold", queueTone === "blocked" ? "text-destructive" : "text-foreground")}>
      {queueTone === "blocked" ? "会话受阻，需恢复" : queueTone === "unknown" ? "没读清它什么时候处理" : running ? "前面还有一轮在处理" : "消息已入队"}</h2>
    <p className="text-caption text-text-secondary [overflow-wrap:anywhere]">
      {queueTone === "blocked" ? grantBlocked ? "缺少消息授权：补上之前这些消息不会送达。请把消息详情交给运营值守，由值守补上授权后恢复。已发送的消息不用再发。"
        : `${reading.cause ? `${reading.cause}。` : "它现在处理不了。"}消息都存着，不会丢；请把消息详情交给运营值守，由值守恢复。已发送的消息不用再发。`
        : queueTone === "unknown" ? "消息已经存下，不会丢；读清以后这里会更新。"
          : outlook.queueNote ? `你的 ${queued.length} 条消息已入队。${outlook.queueNote}。`
            : running ? `你的 ${queued.length} 条消息已入队，等这一轮结束后才会轮到。` : `你的 ${queued.length} 条消息已入队。`}
      {queueTone === "blocked" && onMessageDetail && <> <Button variant="link" className="text-caption" onClick={() => onMessageDetail(queued[0]!.origin!.id)}>查看受阻详情</Button></>}
      {queueTone === "unknown" && <> <Button variant="link" className="text-caption" onClick={onApplied}>重新读取</Button></>}
    </p>
    </div>
    <ol className="m-0 flex max-h-[min(22dvh,10rem)] min-w-0 list-none flex-col overflow-y-auto p-0" data-queued-list="">
      {queued.map((entry, index) => { const id = entry.origin!.id; const busy = withdrawing === id; return <li key={id} className="flex min-h-9 min-w-0 items-center gap-2.5 border-t border-border first:border-t-0" data-queued-row="">
        <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-field font-numeric text-caption font-semibold text-text-secondary">{index + 1}</span>
        <span className={cn("min-w-0 flex-1 truncate", busy && "text-muted-foreground")} title={entry.body}>{queuedItem(projectId, entry).text}</span>
        {entry.occurredAt && <ShortTime at={entry.occurredAt} className="shrink-0 text-caption text-muted-foreground" />}
        {insertRow && <Button variant="secondary" size="compact" className="shrink-0" disabled={!!insertBlock} aria-busy={inserting === id}
          title={insertBlock ?? undefined} aria-label={inserting === id ? "正在把这条消息插进这一轮" : `把第 ${index + 1} 条消息插进这一轮`} onClick={() => void insertQueued(id)} data-queued-insert="">
          {inserting === id ? "正在插入…" : "插入这一轮"}</Button>}
        <Button variant="link" className="shrink-0 text-caption" disabled={context.blocked || withdrawing !== null || inserting !== null} aria-busy={busy}
          aria-label={busy ? "正在撤回这条消息" : `撤回第 ${index + 1} 条消息，原文放回输入框`} onClick={() => void withdraw(id)}>{busy ? "正在撤回…" : "撤回"}</Button>
      </li>; })}
    </ol>
    {insertRow && insertWhy && <p className="text-caption text-text-secondary [overflow-wrap:anywhere]" data-queued-insert-why="">{insertWhy}</p>}
  </section>;
  // data-dirty: leaving the project, reloading or signing out asks first while a message is unsent.
  // At most 720px, as the conversation above it, and 24px above the panel's foot on a wide screen (the drawing's AgentE); on a phone it sits on the
  // tab bar as before, so the conversation keeps its height.
  return <div className="session-composer-host group/composer relative flex w-full max-w-[720px] shrink-0 flex-col gap-2 pt-2 compact:pb-6" data-dirty={value.trim() ? "true" : undefined}>
    {/* On a short window the checklist folds to one line (and the box keeps one empty line while a checklist or queue sits above it), so the conversation keeps its room. */}
    {todo && <TodoList items={todo.items} note={todo.note || undefined} fold={shortWindow} className="max-compact:py-2" />}
    {queueBlock}
    {direct.receipt}
    {command.outcome?.failed && <p role={command.outcome.failed ? "alert" : "status"} className="text-caption text-destructive">{command.outcome.message}
      {/* The service's original answer, folded: for a missing message grant that is only the code (no configuration text, no local path). */}
      {command.outcome.detail && <ErrorDetails failure={{ text: command.outcome.message, detail: command.outcome.detail }} />}</p>}
    {/* One receipt for one message, updated in place. A failure or an unchecked result has its own notice above and is never mixed in here. */}
    {delivered && phase && <p role="status" data-sent-result={delivered.kind} data-receipt-phase={phase} className="text-caption text-muted-foreground">{phase === "sent" ? sentResultText(delivered) : receiptText[phase]}</p>}
    {outcome && <p role={outcome.failed ? "alert" : "status"} className={outcome.failed ? "text-caption text-destructive" : "text-caption text-muted-foreground"}>{outcome.text}</p>}
    {/* Why nothing can be sent now, or the provider's pause: said above the box. Otherwise the buttons' own line says where the message goes. */}
    {/* What will happen to the message (or why nothing can be sent now), in the service's words: always shown, and the one place the queue is explained. */}
    <p data-destination="" role="note" className="text-caption text-muted-foreground">{outlook.above}</p>
    <Composer
      value={value}
      onChange={change}
      label="消息"
      descriptionId={steerDetail ? steerDescriptionId : undefined}
      heading={`发给${agentDisplayName(session)}`}
      rows={shortWindow && (todo || queued.length > 0) ? 1 : 2}
      tools={linkTask}
      maxLength={16000}
      placeholder={plan.placeholder}
      disabled={!!plan.disabledReason && !(direct.canRestoreDraft && canWriteSession && !context.blocked)}
      busy={busyNow}
      running={plan.running}
      sendMode={plan.sendMode}
      actions={actions}
      notice={guard.notice ? { text: guard.notice, onDismiss: guard.dismiss } : undefined}
      fileDrag={guard.dragging}
      onPasteFiles={files => guard.setNotice(noticeFor(files))}
      onSend={text => { if (sendAction) void deliver(sendAction, text); }}
      onQueue={otherAction ? text => void deliver(otherAction, text) : undefined}
      onQueueUnavailable={() => setOutcome({ text: plan.queueNote ?? "现在不能排到下一轮。", failed: false })}
      onStop={mayStop ? () => setStopOpen(true) : undefined}
      attachments={attachments}
      onRemoveAttachment={id => { if (id === "task") setTaskAttached(false); if (id === "skill") setSkill(null); }}
      commands={commands}
      commandStatus={commandStatus}
      skillScope={session.roles[0]?.title ? `${session.roles[0].title}可用` : undefined}
      onPickCommand={command => {
        if (command.kind === "skill") setSkill({ id: command.id, name: command.name, slug: command.slug });
        else if (command.id === "stop") setStopOpen(true);
        else if (command.id === "withdraw" && queued.at(-1)) void withdraw(queued.at(-1)!.origin!.id);
        else if (command.id === "task") setTaskAttached(true);
      }}
      agents={agents}
      onPickAgent={agent => { const found = agents.find(item => item.id === agent.id); if (found) setPicked(old => [...old.filter(item => item.id !== found.id), found]); }}
      meta={said.length ? <>
        {said.map(item => <span key={item}>{item}</span>)}
      </> : undefined}
      hints={hints.length ? hints.map(item => <span key={item}>{item}</span>) : undefined}
    />
    {steerDetail && <span id={steerDescriptionId} className="sr-only">{steerDetail}</span>}
    {mayStop && source && <StopTurn context={context} sessionId={owned!} source={source} open={stopOpen} onOpenChange={setStopOpen}
      onStopped={() => { setStopOpen(false); onApplied(); }} />}
  </div>;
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
