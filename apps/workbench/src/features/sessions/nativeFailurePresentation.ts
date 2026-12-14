import { nativeFailureClass, type NativeFailureClass } from "@evoloop/contracts/runtime";
import { NEVER_STARTED_FAILURE_CATEGORY, type SessionMessageProcessingState } from "@evoloop/contracts/session-messages";

interface FailureWording { title: string; who: string }
const wording: Record<NativeFailureClass, FailureWording> = {
  quota_or_auth: { title: "运行受阻：模型服务额度不足或鉴权失败", who: "需账户使用者处理（充值或重新授权）；处理前再恢复，新的运行会以同样原因失败" },
  context_too_long: { title: "上下文超长", who: "同一会话可重试，原生运行时会先压缩上下文" },
  connection: { title: "与模型服务的连接中断", who: "通常自行恢复；持续出现时请检查网络与服务状态" },
  other: { title: "原生运行失败", who: "原因未归入已知类别，请核对原始记录" },
};

/** Not a native error: the coordinator checked native history and found the Turn never began. */
const neverStarted: FailureWording = { title: "历史已证实未启动", who: "原生一侧没有开始这次运行，没有做任何工作；系统不会自动重发" };

/**
 * Null when the failure was not classified (older records, or a Turn that ended without a native error).
 * "never_started" gets its own wording and is never shown as a native error.
 */
export function nativeFailureWording(category: string | null | undefined): FailureWording | null {
  if (category === NEVER_STARTED_FAILURE_CATEGORY) return neverStarted;
  const failureClass = nativeFailureClass(category);
  return failureClass ? wording[failureClass] : null;
}

/**
 * The message detail's notice for the saved failure text, by the processing's actual state. The same field holds the reason a
 * result is still being checked (markUnknown: start acknowledgement lost, bound Turn not readable yet), which is not a failure.
 * Only a failed processing gets the class line and "处理失败".
 */
export function messageFailureNotice(state: SessionMessageProcessingState, category: string | null | undefined, failure: string):
  { tone: "error" | "waiting"; text: string } {
  if (state === "failed") return { tone: "error", text: `${nativeFailureLine(category) ?? ""}处理失败：${failure}` };
  if (state === "unknown") return { tone: "waiting", text: `处理结果尚未确认，待核原因：${failure}` };
  return { tone: "waiting", text: `此前记录的待核原因：${failure}` };
}

/** One line for a notice: what stopped, then who has to act. */
export function nativeFailureLine(category: string | null | undefined): string | null {
  const text = nativeFailureWording(category);
  return text ? `${text.title}。${text.who}。` : null;
}
