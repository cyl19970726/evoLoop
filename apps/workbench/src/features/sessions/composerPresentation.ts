// What the agent page's composer does with a message, decided from what the records say about the agent: Enter
// starts or sends, adds to the running turn only where the runtime declares it can (its 即时输入 capability says
// `steer`), and otherwise queues for the next turn; Cmd/Ctrl+Enter queues as an ordinary message, and does nothing (with a
// note) when no ordinary message can be saved. Pure, tested in session-conversation-presentation.test.ts.
import type { DirectInputCapability } from "@evoloop/contracts/direct-input";
import type { ComposerSendMode } from "@evoloop/ui";
import { agentDisplayName, agentNameCollisions, type AgentNameSource } from "../../shared/agentNamePresentation";

/** `start` and `steer` go through the runtime's 即时输入; `post` saves an ordinary message that is handled in order. */
export type ComposerAction = "start" | "steer" | "post";

export interface ComposerFacts {
  kind: "owned" | "external";
  /** The snapshot's send capability: an ordinary message can be saved. */
  canSave: boolean;
  saveReason: string | null;
  /** The runtime's 即时输入 capability: undefined while it is read, null when it could not be read. */
  direct: DirectInputCapability | null | undefined;
  /** An earlier 即时输入 has an unknown outcome: no new one is sent until it is checked. */
  directPending: boolean;
  retryMode?: "start" | "steer" | null;
  /** A turn is running now (live), or the project record says the agent is busy. */
  running: boolean;
  canWrite: boolean;
  /** The project has an operation of unknown outcome. */
  blocked: boolean;
  /** While it works: the two ways the composer's 排队 / 插话 switch offers (对话与确认). Enter is the switch's way, ⌘/Ctrl+Enter the other. */
  leader?: boolean;
}

export interface ComposerPlan {
  enter: ComposerAction | null;
  modEnter: "post" | "steer" | null;
  sendMode: ComposerSendMode;
  /** Both ways are open at once and shown as two named buttons (the Leader's page, running, insert and queue both possible). */
  split: { sendLabel: string; queueLabel: string; sendWay?: "insert" | "queue"; queueWay?: "insert" | "queue" } | null;
  running: boolean;
  /** Set when nothing can be sent; the composer is disabled and says why. */
  disabledReason: string | null;
  /** Keys and what they do, for the line under the composer. */
  hint: string;
  /** While a turn runs and nothing can be inserted into it: the line saying why (steerNote), shown under the box by messageOutlook. */
  steerNote: string | null;
  /** Original wording for the tooltip and the message field’s accessible description. */
  steerDetail: string | null;
  /** Why Cmd/Ctrl+Enter cannot queue for the next turn, when Enter can still send. */
  queueNote: string | null;
  placeholder: string;
}

/** The one reason shown while the agent works and nothing can be added to its turn: stable, whatever the runtime said. */
export const queueOnlyHint = "它正在工作，这条消息只能排在这一轮之后 · Enter 排队";
const defaultPlaceholder = "发消息，/ 调用技能，@ 转给其他智能体";

/** Why the running turn cannot take an insertion now, by the reason code of the runtime's capability: the cause alone (the line says the rest). */
const steerCauses: Record<string, string> = {
  FORBIDDEN: "当前身份没有即时输入的权限",
  NATIVE_UNAVAILABLE: "运行时连接暂不可用",
  DIRECT_GRANT_MISSING: "这个智能体没有即时输入的授权",
  SESSION_BUSY: "这一轮正在做的工作不接受插入",
  SESSION_INPUT_BUSY: "它正在开始另一轮或接收另一条输入，稍后再试",
  DIRECT_STEER_DISABLED: "它的即时输入授权不包含插入这一轮，需要在私有配置里为它开启",
  NATIVE_STEER_UNAVAILABLE: "当前运行时不支持插入正在进行的一轮",
  NATIVE_IDLE_START_UNAVAILABLE: "当前运行时版本不支持空闲时直接开始一轮",
  NATIVE_CAPABILITY_UNKNOWN: "运行时版本能力暂无法核对",
  NATIVE_TURN_NOT_ACTIVE: "运行时里这一轮已经不在进行",
  NATIVE_TURN_UNKNOWN: "运行时里这一轮的状态无法判断",
  PROVIDER_HELD: "模型服务因额度或鉴权问题已暂停新的一轮",
  CONFIGURATION_SECTION_CLOSED: "实例的私有配置有一段写错了，要请实例管理员改好",
  CONFIGURATION_REFUSED: "实例的私有配置现在读不了，要请实例管理员改好",
  RECOVERY_BLOCKED: "会话停住了，要放行",
  RECOVERY_IN_PROGRESS: "会话放行后还在恢复中",
  TURN_UNSETTLED: "上一轮中断了，正在核对",
};
/** Refusals use a local category and retain the original wording separately when the service gives a code. */
function steerNotice(direct: DirectInputCapability | null | undefined, pending: boolean): Pick<ComposerPlan, "steerNote" | "steerDetail"> {
  if (pending) return { steerNote: "不能插入当前这一轮：上一条即时输入的结果还没核对", steerDetail: null };
  // An answer about starting a turn predates this running turn.
  if (direct === undefined || direct?.available) return { steerNote: "正在核对能否插入当前这一轮", steerDetail: null };
  if (direct === null) return { steerNote: "能否插入当前这一轮暂无法判断", steerDetail: null };
  const detail = typeof direct.detail === "string" && direct.detail.trim() ? direct.detail : null;
  const code = direct.reasonCode.trim();
  const cause = Object.hasOwn(steerCauses, code) ? steerCauses[code]
    : (!code && detail) || "服务没有给出可读的原因";
  return { steerNote: "不能插入当前这一轮：" + cause, steerDetail: code ? detail : null };
}

export function composerPlan(facts: ComposerFacts): ComposerPlan {
  const direct = facts.direct && facts.direct.available && !facts.directPending ? facts.direct : null;
  const running = facts.running || facts.direct?.mode === "steer";
  const base = { running, split: null, steerNote: null, steerDetail: null, queueNote: null, placeholder: defaultPlaceholder };
  const queueNote = facts.canSave ? null : `现在不能排到下一轮：${facts.saveReason || "这个智能体不能保存普通消息"}`;
  const off = (reason: string): ComposerPlan => ({ ...base, enter: null, modEnter: null, sendMode: running ? "queue" : "send", disabledReason: reason, hint: "" });
  if (!facts.canWrite) return off("当前身份只有读取权限，不能发消息。");
  // An operation of unknown outcome does not lock the box (list item 39): what is written is kept and goes out once the page has checked it.
  if (facts.kind === "external") {
    if (!facts.canSave) return off(facts.saveReason || "当前不能保存消息。");
    return { ...base, enter: "post", modEnter: "post", sendMode: "send", disabledReason: null,
      hint: "Enter 保存，保存后需人工转交", placeholder: "写给外部智能体，保存后需人工转交…" };
  }
  // Capability describes a new input. An explicitly busy operation retains its slot and is reauthorized by submit.
  if (facts.retryMode && !facts.directPending) {
    const steer = facts.retryMode === "steer";
    return { ...base, enter: facts.retryMode, modEnter: steer ? "steer" : null, sendMode: steer ? "steer" : "send",
      disabledReason: null, hint: "Enter 按原编号重试", queueNote: "这条输入正在等待按原编号重试。" };
  }
  const post = facts.canSave ? "post" as const : null;
  if (running) {
    // 默认排队、不打断；插入当前这一轮要人明确选（第二个按钮或 ⌘/Ctrl+Enter）。
    if (direct?.mode === "steer") return post
      ? { ...base, enter: "post", modEnter: "steer", sendMode: "queue", disabledReason: null, queueNote,
        split: { sendLabel: "排到这一轮之后", queueLabel: "插入当前这一轮", sendWay: "queue", queueWay: "insert" },
        hint: "Enter 排到这一轮之后 · ⌘/Ctrl+Enter 插入当前这一轮", placeholder: "发消息，默认排在这一轮之后…" }
      : { ...base, enter: "steer", modEnter: null, sendMode: "steer", disabledReason: null, queueNote,
        hint: "Enter 补充到这一轮", placeholder: "补充到这一轮…" };
    const notice = steerNotice(facts.direct, facts.directPending);
    if (!post) return { ...off(facts.saveReason || "当前不能保存消息。"), ...notice };
    return { ...base, ...notice, enter: "post", modEnter: "post", sendMode: "queue", disabledReason: null,
      hint: queueOnlyHint };
  }
  if (direct?.mode === "start") return { ...base, enter: "start", modEnter: post, sendMode: "send", disabledReason: null, queueNote,
    hint: post ? "Enter 立即开始一轮 · ⌘/Ctrl+Enter 保存为排队消息" : "Enter 立即开始一轮" };
  if (!post) return off(facts.saveReason || "当前不能保存消息。");
  // The key and what it does; what then happens to the message is messageOutlook's line above the box.
  return { ...base, enter: "post", modEnter: "post", sendMode: "send", disabledReason: null, hint: "Enter 保存" };
}

/**
 * What the person is told after a message went out, in the words of the two ways: 已插入当前这一轮, 已转排队 (with the
 * reason the Turn could not take it), 已排队, or 已开始新的一轮. Never says the agent has read it.
 */
export type SentResult = { kind: "inserted" | "started" | "queued" | "converted"; reason?: string | null };
export function sentResultText(result: SentResult): string {
  switch (result.kind) {
    case "inserted": return "已插入当前这一轮：运行时已接收，不代表智能体已阅读或采用。";
    case "started": return "已开始新的一轮：运行时已接收，不代表智能体已阅读或采用。";
    case "queued": return "已发出，已排队：开始处理时这里会更新，输入框上方可撤回。";
    case "converted": return `没有插入，已转排队：${convertedReason(result.reason)}这条消息已按排队保存，只有一条，输入框上方可撤回。`;
  }
}
function convertedReason(reason: string | null | undefined): string {
  if (!reason) return "";
  if (/^TURN_CHANGED/.test(reason)) return "你看到的那一轮已经换了或已结束；";
  if (/^NOT_BOUND/.test(reason)) return "这一轮刚开始、还没准备好接收补充；";
  if (/Native Turn kind/.test(reason)) return "这一轮的类型不接受补充（评审、压缩等）；";
  return "运行时说明见完整标识；";
}

/** The message text with the chosen skill named on its first line; the runtime reads it as part of the message. */
export function messageWithSkill(content: string, skill: { name: string; slug: string } | null): string {
  return skill ? `使用技能：${skill.name}（${skill.slug}）\n${content}` : content;
}

/**
 * The agents @ offers, without the page's own agent, each with the name the text will carry. Agents whose names
 * collide (two unregistered external agents of one role) carry their short identifier, so the menu, the text and the
 * copies sent from it never confuse one with the other.
 */
export function mentionCandidates<T extends AgentNameSource & { key: string }>(items: readonly T[], currentKey: string): Array<{ item: T; name: string }> {
  const others = items.filter(item => item.key !== currentKey);
  const collisions = agentNameCollisions(others);
  return others.map(item => {
    const short = collisions.get(item.key);
    return { item, name: short ? `${agentDisplayName(item)}（标识 ${short}）` : agentDisplayName(item) };
  });
}

/** The agents named with @ that are still in the text when it is sent. */
export function mentionedAgents<T extends { name: string }>(content: string, picked: readonly T[]): T[] {
  const seen = new Set<string>();
  return picked.filter(agent => {
    if (seen.has(agent.name) || !new RegExp(`(^|\\s)@${agent.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(content)) return false;
    seen.add(agent.name); return true;
  });
}

/** The usage line under the composer: the share of the context window the last turn used, when both are known. */
export function contextUseText(usage: { last: { totalTokens: number | null }; modelContextWindow: number | null } | null | undefined): string | null {
  const used = usage?.last.totalTokens, window = usage?.modelContextWindow;
  if (used == null || !window) return null;
  return `上下文 ${Math.min(100, Math.round(used / window * 100))}%`;
}

/**
 * How many ordinary replies this agent's grant has used (`ordinaryExecution.messageBudget`), as the service counts them; the account's own quota is
 * another count. When the service gave none, or numbers that are not whole and non-negative, it says so in words and never writes 0.
 */
export function messageBudgetText(budget: { used: number; limit: number | null; remaining: number | null } | null | undefined): string {
  const whole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  if (!budget || !whole(budget.used) || !(budget.limit === null || whole(budget.limit) && budget.limit > 0))
    return "普通回复的已用次数没有读到：服务这次没有给出这项授权的累计次数，不按 0 计。";
  if (budget.limit === null) return `普通回复已用 ${budget.used} 次 · 不限累计次数。账户额度与此累计次数分开。`;
  return `普通回复已用 ${budget.used} / ${budget.limit} 次${whole(budget.remaining) ? ` · 剩余 ${budget.remaining} 次` : ""}。账户额度与此累计次数分开。`;
}

/** What the agent's state means for the message about to be sent (said before sending, in the words of its state right now). */
/** What the service says of processing an ordinary message (`capabilities.ordinaryExecution`): it never promises a reply. */
export type ExecutionState = "disabled" | "blocked" | "unverified" | "manual" | "unknown";

export interface OutlookFacts {
  kind: "owned" | "external";
  /** Nothing can be sent now (composerPlan's disabledReason): why. */
  disabledReason: string | null;
  /** The project has an operation of unknown outcome: queued messages cannot be withdrawn until it is checked. */
  blocked: boolean;
  /** The provider is paused: its cause in words, "" when the cause is not read, null when not paused. */
  held: string | null;
  /** A turn is running now. */
  running: boolean;
  /** The Task being worked on, when the turn is a Task's run and its title is read. */
  taskTitle: string | null;
  /** The running turn answers a message (no Task). */
  replying: boolean;
  /** What Enter and Cmd/Ctrl+Enter do (composerPlan). */
  enter: ComposerAction | null;
  modEnter: "post" | "steer" | null;
  /** For an owned agent, the service's word on ordinary processing; the caller passes an older server's missing field as unknown, as the service does. */
  execution: { state: string; reasonCode?: string | null; reason: string } | null;
  /** While a turn runs: why it cannot be stopped from here, when it cannot. */
  stopNote: string | null;
  /** While a turn runs: why nothing can be inserted into it, when nothing can (composerPlan's steerNote). */
  steerNote: string | null;
}

/** What the person is told about a message before sending: one line above the box, one always shown under it, and the queue's note. */
export interface MessageOutlook {
  above: string;
  /** Under the box, always shown: why something cannot be done now, one sentence each (none when everything can). */
  below: string[];
  queueNote: string;
}

// What happens to a saved message under each state, in plain words. The service's own sentence (its reasonCode's text) is not shown here: it
// is written for operators ("当前发送人与接收会话没有完整的精确授权") — the cause is said in the reader's words from the code, and the original
// stays in 运行环境与诊断. No state promises a reply.
const fates: Record<ExecutionState, { fate: string; queued: string }> = {
  unverified: { fate: "按顺序交给它，不保证回复", queued: "按顺序交给它，不保证回复" },
  disabled: { fate: "会存下，但它不会自己处理", queued: "它不会自己处理，要有人叫它" },
  blocked: { fate: "会存下，但它现在处理不了", queued: "它现在处理不了，消息存着不会丢" },
  unknown: { fate: "会存下，但这里确定不了它会不会处理", queued: "这里确定不了它会不会处理，消息存着不会丢" },
  manual: { fate: "需要人工转交，不会自动处理", queued: "需要人工转交，不会自动处理" },
};
const sentence = (text: string) => { const trimmed = text.trim(); return trimmed && !/[。！？.!?]$/.test(trimmed) ? `${trimmed}。` : trimmed; };
/** Why, in the reader's words, from the service's reasonCode; an unknown code says nothing rather than the service's operator sentence. */
export const plainCauses: Readonly<Record<string, string>> = {
  FORBIDDEN: "你现在的身份不能让它处理消息",
  MESSAGE_GRANT_MISSING: "还没有允许它处理你发的消息，要找值守开通",
  MESSAGE_BUDGET_EXHAUSTED: "允许它回你的次数用完了，要找值守加",
  SESSION_UNAVAILABLE: "它现在还没准备好接消息",
  RUNTIME_UNAVAILABLE: "它的运行环境现在连不上",
  RUNTIME_DISABLED: "这里没有开启让它自己运行",
  SESSION_MESSAGES_DISABLED: "它没开自动回复",
  EXECUTION_PROFILE_NOT_ACTIVE: "它的运行设置还没生效",
  SESSION_EXECUTION_GRANT_MISSING: "它自己的运行授权现在用不了",
  SESSION_CWD_UNAVAILABLE: "它的工作目录还没核对过",
  EXECUTION_STATUS_UNAVAILABLE: "这次没读到它能不能处理",
  // Why a Session cannot take a message now (contracts sessionSendBlock, and LINK_ENDED for an external link).
  SESSION_NEEDS_WAKE: "它还没开着，要先叫醒",
  SESSION_NO_THREAD: "它还没接上自己的对话，要先叫醒",
  SESSION_STARTING: "它正在启动，好了就能收",
  SESSION_CLOSING: "它正在关闭，不再收消息",
  SESSION_CLOSED: "它已经关闭，不再收消息",
  SESSION_STATE_UNKNOWN: "这里确定不了它现在开没开着",
  SESSION_NOT_READY: "它现在还没准备好接消息",
  LINK_ENDED: "和它的外部接入已经断开或被收回",
  RUNTIME_NOT_READY: "它的运行环境还没准备好",
  DRAINING: "实例正在停机收尾，恢复后才处理",
};
/** What happens to the saved queue while the agent cannot take it, by why: it waits for a start or a wake by itself; only the rest need a person. */
export function queueAfter(code: string | null | undefined): string {
  switch (code) {
    case "SESSION_STARTING": return "排着的消息都存着，启动好就按顺序处理。";
    case "SESSION_NEEDS_WAKE": case "SESSION_NO_THREAD": return "排着的消息都存着，它被叫醒后按顺序处理；叫醒由统筹安排。";
    case "SESSION_CLOSING": case "SESSION_CLOSED": return "排着的消息不会再交给它；要接着做，请撤回后发给接替它的智能体。";
    case "LINK_ENDED": return "排着的消息不会再转给它；要接着做，请撤回后发给别的智能体。";
    default: return "排着的消息都存着，不会丢；请把消息详情交给运营值守，由值守恢复。";
  }
}
/**
 * The service's word, as the page reads it. Busy is not blocked: the service says blocked/SESSION_BUSY while the agent works on something else, and
 * that only means the message waits its turn (the same as a queue behind a running round).
 */
export function executionReading(execution: { state: string; reasonCode?: string | null } | null | undefined): { state: ExecutionState; cause: string | null } {
  if (!execution) return { state: "unknown", cause: null };
  if (execution.state === "blocked" && execution.reasonCode === "SESSION_BUSY") return { state: "unverified", cause: null };
  const state = Object.hasOwn(fates, execution.state) ? execution.state as ExecutionState : "unknown";
  return { state, cause: state === "unverified" || state === "manual" ? null : plainCauses[execution.reasonCode ?? ""] ?? null };
}

/**
 * Every sentence about what will happen to a message comes from here, so no two places disagree (the line above the composer, the line under it and
 * the queue's note): from the agent's kind, a pause, whether a turn runs and what Enter does, and the service's word on ordinary processing.
 */
export function messageOutlook(f: OutlookFacts): MessageOutlook {
  // A state this build does not know (a newer service, or a name like "toString") reads as 无法核实. Never a promise from a state we cannot read.
  const reading = f.kind === "owned" ? executionReading(f.execution) : null;
  const fate = reading ? fates[reading.state] : fates.manual;
  const because = reading?.cause ? `（${reading.cause}）` : "";
  // Under the box, always shown while a turn runs: why it cannot take an insertion, then why it cannot be stopped from here.
  const below = f.running ? [f.steerNote, f.stopNote].filter((part): part is string => !!part) : [];
  const queueNote = f.blocked ? "项目里还有结果未确认的操作，核对后才能撤回"
    : f.kind === "external" ? fates.manual.queued
      : f.held !== null ? "已暂停：恢复前不会处理"
        : `${f.running && reading?.state === "unverified" ? "这一轮结束后" : ""}${fate.queued}${because}`;
  const outlook = (above: string): MessageOutlook => ({ above, below, queueNote });
  if (f.disabledReason) return outlook(`${f.kind === "external" ? "现在不能向这个外部智能体保存或转交消息。" : "现在不能在这里发消息。"}${sentence(f.disabledReason)}`);
  if (f.kind === "external") return outlook("这是外部智能体：消息只保存，需要人工转交，不会自动处理。");
  if (f.held !== null) return outlook(`${f.held ? `已暂停（${f.held}）` : "已暂停"}。现在发的消息会保存排队，恢复前不会处理。`);
  if (!f.running) return outlook(f.enter === "start" ? "它现在空闲：这条消息会马上开始新的一轮。" : `它现在空闲：这条消息${fate.fate}${because}。`);
  const doing = f.taskTitle ? `它正在做任务「${f.taskTitle}」` : f.replying ? "它正在回复一条消息" : "它正在工作";
  if (f.enter === "steer") return outlook(`${doing}。这条消息会补充到当前这一轮。`);
  if (f.modEnter !== "steer") return outlook(`${doing}。这条消息排在这一轮之后，${fate.fate}${because}。`);
  return outlook(`${doing}。这条消息默认排在这一轮之后，不打断它；${fate.fate}${because}。要现在就插入${f.taskTitle ? `这项任务「${f.taskTitle}」` : "这一轮"}，把发送方式切到“插话”再发。`);
}

/** The single receipt of a sent message: it changes in place from 已发出 to 处理中 to 已回复, or says why it failed. */
export type ReceiptPhase = "sent" | "working" | "replied" | "failed";
export function receiptPhase(state: string | null): ReceiptPhase {
  switch (state) {
    case null: case "pending": case "unknown": return "sent";
    case "running": return "working";
    case "completed": return "replied";
    default: return "failed";
  }
}
export const receiptText: Record<Exclude<ReceiptPhase, "sent">, string> = {
  working: "处理中：它已开始处理这条消息。",
  replied: "已回复：回复在上方对话里。",
  failed: "没有处理成功：处理失败或被中断，详情见这条消息的“消息详情”。",
};


/**
 * Where a message would go if sent now, said in a few words before sending (canvas ChatSend 4): 它闲着 · 马上就到, 它在忙 · 排在这一轮之后,
 * 它没开着 · 要先叫醒, 收不到 (the reason is the notice above the box). `tone` picks the mark's colour.
 */
export interface ReachState { key: "ready" | "busy" | "asleep" | "unreachable" | "held"; tone: "ok" | "wait" | "off"; label: string; title: string }
export function reachState(f: { kind: "owned" | "external"; disabledReason: string | null; held: string | null; running: boolean; runtimeState: string | null | undefined; enter: ComposerAction | null; reasonCode?: string | null }): ReachState | null {
  if (f.reasonCode === "LINK_ENDED") return { key: "unreachable", tone: "off", label: "接入已断开，收不到", title: "和它的外部接入已经断开或被收回，消息不会转给它" };
  if (f.kind === "external") return { key: "asleep", tone: "wait", label: "外部智能体 · 要人工转交", title: "消息只保存，需要有人转交给它，不会自动处理" };
  if (f.disabledReason) return { key: "unreachable", tone: "off", label: "现在收不到", title: f.disabledReason };
  if (f.runtimeState === "closed" || f.runtimeState === "closing") return { key: "unreachable", tone: "off", label: "它已关闭，收不到", title: "它已经关闭，不再收消息" };
  if (f.held !== null) return { key: "held", tone: "wait", label: "已暂停 · 恢复后才处理", title: f.held ? `模型服务已暂停（${f.held}）：消息会存下，恢复前不会处理` : "模型服务已暂停：消息会存下，恢复前不会处理" };
  if (f.runtimeState === "creating" || f.reasonCode === "SESSION_STARTING") return { key: "asleep", tone: "wait", label: "它在启动 · 好了就处理", title: "它正在启动：消息先存下，启动好就按顺序处理" };
  if (f.runtimeState === "unknown" || f.reasonCode === "SESSION_STATE_UNKNOWN") return { key: "asleep", tone: "wait", label: "确定不了它开没开着", title: "这里确定不了它现在的运行状态：消息会存下，要先核对" };
  if (f.runtimeState && f.runtimeState !== "ready" || f.reasonCode === "SESSION_NEEDS_WAKE" || f.reasonCode === "SESSION_NO_THREAD") return { key: "asleep", tone: "wait", label: "它没开着 · 要先叫醒", title: "它现在没有在运行：消息先存下，要等它被叫醒后才处理" };
  if (f.running) return { key: "busy", tone: "wait", label: "它在忙 · 排在这一轮之后", title: "它正在做事，消息排在这一轮结束之后" };
  return { key: "ready", tone: "ok", label: f.enter === "start" ? "它闲着 · 马上就到" : "它闲着 · 按顺序处理", title: f.enter === "start" ? "它现在空闲，这条消息会马上开始新的一轮" : "它现在空闲，消息按顺序交给它" };
}

/** A long text pasted into the box is kept beside it instead of filling the box (canvas ChatSend 8): from this many lines on, or when it does not fit. */
export const pasteLineLimit = 40;
export const messageMaxLength = 16000;
export function pasteKeptApart(text: string, current: string, max = messageMaxLength): boolean {
  return text.split("\n").length > pasteLineLimit || current.length + text.length > max;
}
export const pasteLabel = (text: string) => `粘贴的文本 · ${text.split("\n").length} 行`;
/** The message as it is sent: the box's text with the long pastes after it, in the order they were pasted. */
export function withPastes(text: string, pastes: ReadonlyArray<{ text: string }>): string {
  return pastes.length ? [text.trim(), ...pastes.map(paste => paste.text.trim())].filter(Boolean).join("\n\n") : text.trim();
}
/** How far past the limit the message is (0 when it fits): the page says so and sends nothing, instead of cutting the text. */
export const overLimit = (content: string, max = messageMaxLength) => Math.max(0, content.length - max);
