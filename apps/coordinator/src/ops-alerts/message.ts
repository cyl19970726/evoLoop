import type { AlertMessage } from "./outlet.js";
import { redact } from "../session-messages/error-line.js";
import { childLossWhyText, heldAccountText } from "@evoloop/contracts/provider-hold";
import { outsideText, type OutsideAlertDetails } from "../outside-schedules/words.js";

export interface PendingWork { ready: number; queued: number; awaitingAcceptance: number }
export interface AffectedSession { sessionId: string; role: string | null }
export interface AlertDetails extends OutsideAlertDetails {
  sessionIds?: string[]; since?: string;
  provider?: string; category?: string; reason?: string; heldAt?: string;
  /** Whose quota it is (contracts/provider-hold.ts); null: the whole engine is paused. The model is `model`, below. */
  account?: string | null;
  /** A provider pause that was told as a spent quota, and turned out to need a login. */
  loginFoundLate?: true;
  releasedBy?: string; releaseReason?: string;
  sessions?: AffectedSession[]; sessionTotal?: number; pending?: PendingWork;
  lastRunAt?: string | null; stallMinutes?: number;
  /** Sessions a provider pause explains (their work is not counted), by provider; set only when a pause is open. */
  pausedSessions?: { provider: string; sessions: number }[];
  /** Scheduling stall: the scheduler's state, the start of its last error, its last tick, the silence limit in minutes. */
  schedulingState?: string; lastError?: string | null; lastTickAt?: string | null; thresholdMinutes?: number;
  /** Quota-blocked Session: which one, what closed its gate, since when, how much waits; a pause released after it began and the code its resume was refused with. */
  sessionId?: string; role?: string | null; model?: string | null; causeKind?: "message" | "run"; causeId?: string; blockedSince?: string; queuedMessages?: number;
  releasedHoldId?: string; releasedAt?: string; resumeRefused?: string; gatePhase?: string;
  /** Lost Codex child: why the connection was lost, when, the original Turn it cut off, why the system did not take it over (child-loss.ts). */
  lossReason?: string | null; lostAt?: string; originalId?: string; originalKind?: "message" | "run" | null; why?: string;
  /** How one span of a Session a loss left blocked ended (child-loss.ts, endedChildLossBlockAlerts). */
  endedBy?: "closed" | "reclosed" | "other_cause" | "released"; span?: string; gateClosedAt?: string;
  /** A lost child's record: every team Turn it cut off (at most 20) and how many there were. */
  turns?: Array<{ sessionId: string; role: string | null; kind: "message" | "run" | null; originalId: string; sender: string | null; state: string | null;
    gateBlocked: boolean; resumedBySystem: boolean }>; turnTotal?: number;
  /** What the engine said about itself (runtime/engine-troubles.ts): how many compactions in a row, how full after the last; the engine connection it was heard on. */
  times?: number; percent?: number; connectionId?: string | null;
  /**
   * How that ended: it was well again, another model came in its place, the Session is closed or being closed, or the engine was disconnected or the
   * service started anew, and nothing is known of before. That does not say that an engine is there again.
   */
  troubleEnded?: "well" | "replaced" | "closed" | "forgotten";
}

export const providerName = (provider: string | undefined) => provider === "claude" ? "Claude" : provider === "codex" ? "Codex" : provider ?? "未知提供方";
/** What is paused, for people, up to the next word: the engine, or one account of it by a model they know. */
export const heldName = (hold: { provider?: string; account?: string | null; model?: string | null }) => `${providerName(hold.provider)}${heldAccountText(hold) || " "}`;
const categoryText = (category: string | undefined) => category === "quota_exhausted" ? "额度用完" : category === "authentication_failed" ? "认证失败" : category ?? "原因未记录";
const total = (pending: PendingWork | undefined) => pending ? pending.ready + pending.queued + pending.awaitingAcceptance : 0;
const pendingText = (pending: PendingWork | undefined) => pending
  ? `压着 ${total(pending)} 件活（就绪未派 ${pending.ready}，在队伍里排队 ${pending.queued}，等验收 ${pending.awaitingAcceptance}）` : "压着的活数未读到";
const sessionsText = (details: AlertDetails) => {
  const list = details.sessions ?? [];
  if (!list.length) return "没有受影响的 Session";
  const shown = list.slice(0, 6).map(s => `${s.role ?? "未命名职责"}（${s.sessionId.slice(0, 8)}）`).join("、");
  const extra = (details.sessionTotal ?? list.length) - Math.min(list.length, 6);
  return `${details.sessionTotal ?? list.length} 个 Session 受影响：${shown}${extra > 0 ? ` 等另外 ${extra} 个` : ""}`;
};
export const lengthText = (ms: number) => {
  const minutes = Math.max(0, Math.round(ms / 60000));
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
};
const duration = (from: string, to: string) => lengthText(Date.parse(to) - Date.parse(from));

const lossText = (reason: string | null | undefined) => reason === "line_limit" ? "一行输出超过上限，被本侧切断" : reason === "process_exited" ? "子进程退出"
  : reason === "stdout_closed" ? "子进程输出关闭" : reason === "stdin_error" ? "子进程不再读输入" : reason === "protocol_error" ? "协议错误" : reason ?? "原因未记录";

/** The alert as it is sent. Times are UTC ISO strings, so a reader in any zone can place them. Free text from a provider is redacted and cut short. */
export function buildAlert(input: { projectId: string; key: string; kind: AlertMessage["kind"]; event: "opened" | "resolved"; openedAt: string; resolvedAt: string | null; details: AlertDetails }): AlertMessage {
  const { projectId, key, kind, event, openedAt, resolvedAt, details } = input;
  const reason = details.reason ? redact(details.reason).replace(/\s+/g, " ").slice(0, 200) : "";
  // The whole engine, or one account of it.
  const stopped = heldName(details) + (details.account == null ? "提供方" : "");
  let text: string;
  if (kind === "leader_session_ambiguous") {
    text = event === "opened"
      ? `【evoLoop 告警】结果通知停发。从 ${details.since} 起有多个统筹会话同时就绪，已满五分钟。请确认保留哪个接收会话：${details.sessionIds?.join("、")}。`
      : `【evoLoop 恢复】项目 ${projectId} 的双统筹阻塞告警已于 ${resolvedAt} 解除。`;
  } else if (kind === "provider_hold" && event === "opened" && details.loginFoundLate) {
    text = `【evoLoop 告警】${stopped}还停着：打开时是额度用完，后来试出登录也失效了，要先重新登录，光等额度恢复没有用。${sessionsText(details)}；现在${pendingText(details.pending)}。${reason ? `原因：${reason}。` : ""}`;
  } else if (kind === "provider_hold" && event === "opened") {
    text = `【evoLoop 告警】${stopped}已暂停（${categoryText(details.category)}）。从 ${openedAt} 起不再开始新的 Turn；${sessionsText(details)}；当时${pendingText(details.pending)}。${reason ? `原因：${reason}。` : ""}放行后会再发一条恢复消息。`;
  } else if (kind === "provider_hold") {
    text = `【evoLoop 恢复】${stopped}已放行，共暂停 ${duration(openedAt, resolvedAt ?? openedAt)}（${openedAt} 至 ${resolvedAt}）。${details.releasedBy ? `放行人 ${details.releasedBy}。` : ""}${details.releaseReason ? `理由：${redact(details.releaseReason).replace(/\s+/g, " ").slice(0, 200)}。` : ""}`;
  } else if (kind === "session_quota_block" && event === "opened") {
    const who = `${details.role ?? "未命名职责"}（${details.sessionId?.slice(0, 8) ?? "?"}）`;
    const release = details.releasedAt ? `${providerName(details.provider)} 已在 ${details.releasedAt} 放行，但这个会话没有跟着接回${details.resumeRefused ? `（${details.resumeRefused}）` : ""}。` : "";
    text = `【evoLoop 告警·运营值守】会话 ${who} 因模型额度用完被挡住：从 ${details.blockedSince ?? openedAt} 起不处理新消息，排着 ${details.queuedMessages ?? 0} 条。${release}错误类别 ${details.category ?? "quota_exhausted"}${reason ? `：${reason}` : ""}${details.model ? `；模型 ${details.model}` : ""}。请值守换模型或补额度后，用 runtime.session.recovery.resume 放行这个会话（挡住它的${details.causeKind === "run" ? " Run" : "消息"} ${details.causeId ?? "?"}）。这是运营的事，不用找负责人，不开决定请求。放行后会再发一条恢复消息。`;
  } else if (kind === "session_quota_block") {
    const who = `${details.role ?? "未命名职责"}（${details.sessionId?.slice(0, 8) ?? "?"}）`;
    const how = details.gatePhase === "closed" ? "会话已关闭" : `${details.releasedBy ? `放行人 ${details.releasedBy}` : "闸门已不再等这次失败"}`;
    text = `【evoLoop 恢复】会话 ${who} 不再被额度挡住，共挡住 ${duration(details.blockedSince ?? openedAt, resolvedAt ?? openedAt)}（${details.blockedSince ?? openedAt} 至 ${resolvedAt}）。${how}。${details.releaseReason ? `理由：${redact(details.releaseReason).replace(/\s+/g, " ").slice(0, 200)}。` : ""}`;
  } else if (kind === "child_loss_block" && event === "opened") {
    const who = `${details.role ?? "未命名职责"}（${details.sessionId?.slice(0, 8) ?? "?"}）`;
    const original = details.originalKind === "run" ? `Run ${details.originalId ?? "?"}` : `消息 ${details.originalId ?? "?"}`;
    text = `【evoLoop 告警·运营值守】会话 ${who} 被 Codex 子进程断开（${lossText(details.lossReason)}，${details.lostAt ?? openedAt}）打断后没有自动恢复：${childLossWhyText(details.why) || "原因未记录"}。被打断的是${original}，它不会重做。请核对原轮次后用 runtime.session.recovery.resume 放行这个会话。这是运营的事，不用找负责人，不开决定请求。放行后会再发一条恢复消息。`;
  } else if (kind === "child_loss_block") {
    const who = `${details.role ?? "未命名职责"}（${details.sessionId?.slice(0, 8) ?? "?"}）`;
    const since = `${details.lostAt ?? openedAt} 的 Codex 子进程断开`;
    const closedAt = details.gateClosedAt ?? resolvedAt;
    if (details.endedBy === "reclosed" && details.span === "in-flight")
      text = `【evoLoop 更新】会话 ${who}：${since}打断的那一轮已读回，会话门在 ${closedAt} 关上了，这一条到此结束。门关着若系统没能自动放开，会另发一条告警。`;
    else if (details.endedBy === "reclosed")
      text = `【evoLoop 更新】会话 ${who}：会话门在 ${closedAt} 又一次因${since}打断的那一轮关上，算新的一段，这一条到此结束；新的一段若系统没能自动放开，会另发一条告警。`;
    else if (details.endedBy === "other_cause")
      text = `【evoLoop 更新】会话 ${who}：会话门不再等${since}打断的那一轮，但现在因为别的原因关着（${closedAt} 起），这一条到此结束；那个原因有它自己的提醒。`;
    else if (details.endedBy === "closed")
      text = `【evoLoop 恢复】会话 ${who} 已关闭，${since}的这一条到此结束（${resolvedAt}）。`;
    else
      text = `【evoLoop 恢复】会话 ${who} 不再被${since}挡住，共 ${duration(details.lostAt ?? openedAt, resolvedAt ?? openedAt)}。${details.releasedBy ? `放行人 ${details.releasedBy}。` : "闸门已不再等被打断的那一轮。"}${details.releaseReason ? `理由：${redact(details.releaseReason).replace(/\s+/g, " ").slice(0, 200)}。` : ""}`;
  } else if (kind === "child_loss") {
    const turns = details.turns ?? [];
    const listed = turns.map(t => `${t.role ?? "未命名职责"}（${t.sessionId.slice(0, 8)}）的${t.kind === "run" ? `Run ${t.originalId.slice(0, 8)}` : `消息 ${t.originalId.slice(0, 8)}${t.sender ? `（发送方 ${t.sender}）` : ""}`}${t.resumedBySystem ? "，已自动接回" : t.gateBlocked ? "，仍挡着" : ""}`).join("；");
    const extra = (details.turnTotal ?? turns.length) - turns.length;
    text = `【evoLoop 记录·运营值守】Codex 子进程断开（${lossText(details.lossReason)}，${details.lostAt ?? openedAt}），打断了 ${details.turnTotal ?? turns.length} 轮：${listed || "无"}${extra > 0 ? ` 等另外 ${extra} 轮` : ""}。被打断的消息不重发，Run 不重跑；没自动接回的会话另有告警。这是记录，不用回复。`;
  } else if (kind === "model_unknown" || kind === "compacting_in_circles") {
    const who = `${details.role ?? "未命名职责"}（${details.sessionId?.slice(0, 8) ?? "?"}）`, circles = kind === "compacting_in_circles", since = details.since ?? openedAt;
    const model = details.model ? ` ${details.model}` : "", what = circles ? "原地打转" : `引擎认不出型号${model}`, lasted = duration(since, resolvedAt ?? openedAt);
    if (event === "opened") text = circles
      ? `【evoLoop 告警·运营值守】会话 ${who} 在原地打转：记忆压缩了 ${details.times ?? "几"} 次，每次压完还占 ${details.percent ?? "?"}%，读几样就又满了（${since} 起）。系统不会替你停，请去看一眼，要停就停下这一轮。`
      : `【evoLoop 告警·运营值守】会话 ${who} 用的型号${model}，引擎不认识，按默认设置在跑，可能变慢或出错（${since} 起）。请核对型号的名字和引擎的型号清单。`;
    else if (details.troubleEnded === "forgotten") text = `【evoLoop 更新】会话 ${who} 的“${what}”到此结束：引擎断开过，或者服务重新开过，以前的不算了。再出现会另发一条。`;
    else if (details.troubleEnded === "replaced") text = `【evoLoop 更新】会话 ${who} 的“${what}”到此结束：换了一个型号，引擎还是不认识，另发一条。`;
    else if (details.troubleEnded === "closed") text = `【evoLoop 更新】会话 ${who} 开始关了，“${what}”到此结束，共 ${lasted}。`;
    else text = circles ? `【evoLoop 恢复】会话 ${who} 不再原地打转，共 ${lasted}（${since} 至 ${resolvedAt}）。这一轮停了，或者压缩以后又有地方了。`
      : `【evoLoop 恢复】会话 ${who} 又跑了一轮，引擎没再说不认识型号${model}，共 ${lasted}（${since} 至 ${resolvedAt}）。`;
  } else if (kind === "outside_schedule" || kind === "outside_list") {
    text = outsideText(kind, event, details, { openedAt, resolvedAt, lasted: duration(openedAt, resolvedAt ?? openedAt) });
  } else if (kind === "scheduling_stall" && event === "opened") {
    const error = details.lastError ? redact(details.lastError).replace(/\s+/g, " ").slice(0, 120) : "";
    text = `【evoLoop 告警】排程停摆：项目 ${projectId} 的排程状态为 ${details.schedulingState ?? "未知"}${error ? `，最近错误：${error}` : ""}；最近一次轮询在 ${details.lastTickAt ?? "（还没有）"}，超过 ${details.thresholdMinutes ?? 5} 分钟没有推进或仍在报错。从 ${openedAt} 起记为停摆，${details.schedulingState === "error" ? "出错的那部分没做成，别的日程不一定受影响" : "日程在此期间不会开 Run"}；恢复后会再发一条恢复消息。`;
  } else if (kind === "scheduling_stall") {
    text = `【evoLoop 恢复】排程已恢复，停摆共持续 ${duration(openedAt, resolvedAt ?? openedAt)}（${openedAt} 至 ${resolvedAt}）。`;
  } else if (event === "opened") {
    const paused = (details.pausedSessions ?? []).filter(p => p.sessions > 0);
    const pausedText = paused.length ? `另有 ${paused.reduce((n, p) => n + p.sessions, 0)} 个 Session 因 ${paused.map(p => providerName(p.provider)).join("、")} 暂停，它们名下的活没有计入。` : "";
    text = `【evoLoop 告警】已超过 ${details.stallMinutes ?? 30} 分钟没有新的 Run，但还有活在等：${pendingText(details.pending)}。${details.lastRunAt ? `最近一次 Run 在 ${details.lastRunAt}。` : "项目里还没有 Run。"}从 ${openedAt} 起记为停摆。${pausedText}有新 Run 或没有活在等时会再发一条恢复消息。`;
  } else {
    text = `【evoLoop 恢复】停摆已解除，共持续 ${duration(openedAt, resolvedAt ?? openedAt)}（${openedAt} 至 ${resolvedAt}）。`;
  }
  return { schema: "evoloop.alert.v1", projectId, key, kind, event, text, facts: { openedAt, resolvedAt, ...details, ...(reason ? { reason } : {}) } };
}
