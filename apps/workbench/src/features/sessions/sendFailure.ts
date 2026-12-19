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
};

/** The first sentence of a message: the page's older failure text carries a second sentence about keeping the draft, which the bubble does not need. */
const firstSentence = (text: string) => { const cut = text.search(/[。；;]/); return (cut > 0 ? text.slice(0, cut) : text).trim(); };

export function failureOf(outcome: Pick<SubmissionOutcome, "message" | "detail" | "code">, way: SendWay): SendFailure {
  const known = outcome.code ? causes[outcome.code] : undefined;
  const reason = known ?? (firstSentence(outcome.message) || "这次没有发出去");
  return { reason, exit: way === "steer" ? "requeue" : null, detail: outcome.detail ?? null };
}

/** An input the runtime refused (插话 or 开始一轮): the code in its reason, when there is one, in words. */
export function directFailure(reason: string | null | undefined, way: SendWay): SendFailure {
  const code = /^([A-Z][A-Z_]+):/.exec(reason ?? "")?.[1] ?? "";
  const known = causes[code];
  const fallback = way === "steer" ? "它这一轮不接受中途插话" : "它现在不能开始新的一轮";
  return { reason: known ?? fallback, exit: way === "steer" ? "requeue" : null, detail: reason?.trim() || null };
}

/** A send whose answer never came: the page checks the record itself, then says what it found. */
export const unknownText = "正在确认有没有收到…";
