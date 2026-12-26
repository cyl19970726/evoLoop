// A refused or failed send said for the person who wrote it (canvas ChatSend 7): the reason in their words, and what they can do next. The
// service's own wording (a configuration key, a code) stays in 诊断信息 (`detail`); nothing here shows it. Pure, tested in chat-send.test.ts.
import type { SubmissionOutcome } from "../../shared/submissionOutcome";

export type SendWay = "queue" | "steer" | "start";

export interface SendFailure {
  /** One sentence: why it did not go, in the reader's words. */
  reason: string;
  /** What the person can do besides sending it again and editing it. */
  exit: "requeue" | null;
  /** The service's original answer, for the folded diagnostics. */
  detail: string | null;
}

const causes: Record<string, string> = {
  MESSAGE_GRANT_MISSING: "你还没有给它发消息的授权，要找值守开通",
  FORBIDDEN: "你现在的身份不能给它发消息",
  UNAUTHENTICATED: "登录已失效，要重新登录后再发",
  SESSION_UNAVAILABLE: "它现在还没准备好收消息",
  SESSION_BUSY: "它正在开始另一轮，稍后再发",
  SESSION_INPUT_BUSY: "它正在收另一条输入，稍后再发",
  SESSION_CLOSED: "它已经关闭，不再收消息",
  RUNTIME_UNAVAILABLE: "它的运行环境现在连不上",
  VERSION_CONFLICT: "它的状态刚变过，读一下再发",
  RECEIPT_NOT_SAVED: "浏览器存不下恢复记录，所以没有发出去，换个窗口或清理浏览器空间后再发",
  TURN_CHANGED: "你看到的那一轮已经换了或已结束",
  IMAGE_INPUT_UNSUPPORTED: "它的运行环境不收图片，这条没发出去；去掉图片再发，或换一个能看图的智能体",
  MEDIA_NOT_STORED: "附上的图或文件已经不在了，重新加一次再发",
  // Why a Session cannot take a message now (contracts sessionSendBlock); the service refuses a send with SESSION_NOT_READY and one of these sentences.
  SESSION_NEEDS_WAKE: "它还没开着，要先叫醒才能收消息；叫醒由统筹安排",
  SESSION_NO_THREAD: "它还没接上自己的对话，要先叫醒才能收消息；叫醒由统筹安排",
  SESSION_STARTING: "它正在启动，好了再发",
  SESSION_CLOSING: "它正在关闭，不再收消息",
  SESSION_STATE_UNKNOWN: "这里确定不了它现在开没开着，核对前不能发",
  SESSION_NOT_READY: "它现在还没准备好收消息",
  LINK_ENDED: "和它的外部接入已经断开或被收回",
};

/** SESSION_NOT_READY carries sessionSendBlock's sentence; which of its causes it is, read from that sentence (kept in step by chat-send.test.ts). */
export function notReadyCode(message: string | null | undefined): string {
  const text = message ?? "";
  if (/正在启动/.test(text)) return "SESSION_STARTING";
  if (/正在关闭/.test(text)) return "SESSION_CLOSING";
  if (/已关闭/.test(text)) return "SESSION_CLOSED";
  if (/未能确认/.test(text)) return "SESSION_STATE_UNKNOWN";
  if (/原生线程/.test(text)) return "SESSION_NO_THREAD";
  if (/唤醒/.test(text)) return "SESSION_NEEDS_WAKE";
  return "SESSION_NOT_READY";
}

/** The first sentence of a message: the page's older failure text carries a second sentence about keeping the draft, which the bubble does not need. */
const firstSentence = (text: string) => { const cut = text.search(/[。；;]/); return (cut > 0 ? text.slice(0, cut) : text).trim(); };

export function failureOf(outcome: Pick<SubmissionOutcome, "message" | "detail" | "code">, way: SendWay): SendFailure {
  const code = outcome.code === "SESSION_NOT_READY" ? notReadyCode(`${outcome.detail ?? ""} ${outcome.message}`) : outcome.code;
  const known = code ? causes[code] : undefined;
  const reason = known ?? (firstSentence(outcome.message) || "这次没有发出去");
  return { reason, exit: way === "steer" ? "requeue" : null, detail: outcome.detail ?? null };
}

/** An input the runtime refused (插话 or 开始一轮): the code in its reason, when there is one, in words. */
export function directFailure(reason: string | null | undefined, way: SendWay): SendFailure {
  const code = /^([A-Z][A-Z_]+):/.exec(reason ?? "")?.[1] ?? "";
  // The service writes this one without a code; its sentence is told by its first words (kept in step by chat-send.test.ts).
  const known = causes[code] ?? (/实例的私有配置/.test(reason ?? "") ? "实例的私有配置现在读不了，这句没有发出去，要请实例管理员改好" : undefined);
  const fallback = way === "steer" ? "它这一轮不接受中途插话" : "它现在不能开始新的一轮";
  return { reason: known ?? fallback, exit: way === "steer" ? "requeue" : null, detail: reason?.trim() || null };
}

/** A send whose answer never came: the page checks the record itself, then says what it found. */
export const unknownText = "正在确认有没有收到…";
