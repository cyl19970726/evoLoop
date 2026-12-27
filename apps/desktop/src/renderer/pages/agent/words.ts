/** What the service and its records say in codes, in words a person reads. */
import type { Failure } from "../../../shared/bridge";

/**
 * The service writes of Sessions, releases and interjections; the person reading is told of an agent and a button. A sentence of the service
 * with none of those is shown as written. One that has them is never reworded word by word: it is replaced whole, by ours for that sentence
 * or else for its code. Only what is shown changes: nothing is decided by these words.
 */
const theirs = /会话|放行|插话/;
const goOn = "要你点“接着做”";
/** By the service's whole sentence: those for which ours asks the person to set it going. Told apart by being here, not by what they say. */
const asking: Record<string, string> = {
  "会话停住了，要放行。": `它停住了，${goOn}。`,
  "会话上次因模型额度用完停住了，确认额度恢复后要放行。": `它上次因模型额度用完停住了，确认额度恢复后${goOn}。`,
  "会话上次因模型服务登录失效停住了，确认登录恢复后要放行。": `它上次因模型服务登录失效停住了，确认登录恢复后${goOn}。`,
  "会话上次因模型服务没有容量停住了，到点没自己恢复，要放行。": `它上次因模型服务没有容量停住了，到点没自己恢复，${goOn}。`,
  "上一轮出错停了，正在核对，最多等约 10 分钟，之后会话会停住，要你放行。": `上一轮出错停了，正在核对，最多等约 10 分钟，之后它会停住，${goOn}。`,
  "上一轮中断了，正在核对，最多等约 10 分钟，之后会话会停住，要你放行。": `上一轮中断了，正在核对，最多等约 10 分钟，之后它会停住，${goOn}。`,
  "上一轮中断了，正在核对它是否真的停了，核对完会话会停住，要你放行。": `上一轮中断了，正在核对它是否真的停了，核对完它会停住，${goOn}。`,
  "会话停住了，要放行；话已经排队，放行后按顺序读。": `它停住了，${goOn}；话已经排队。`,
};
/** By the whole sentence, where one code says several things. */
const sentences: Record<string, string> = {
  ...asking,
  "会话停住了：上一轮结果不明，要先核对。": "它停住了：上一轮结果不明，要先核对。",
  "会话停住了：一项任务失败了，要先在会话页决定是否重试。": "它停住了：一项任务失败了，要先在工作台决定是否重试。",
  "会话停住了：它的模型设置还没确认，要先在会话页核对。": "它停住了：它的模型设置还没确认，要先在工作台核对。",
  "模型服务一时没有容量，会话暂停着，会自动恢复。": "模型服务一时没有容量，它暂停着，会自动恢复。",
  "模型服务的登录失效了，会话停着，要请实例管理员先处理登录。": "模型服务的登录失效了，它停着，要请实例管理员先处理登录。",
  "模型额度用完了，会话停着，要先等额度恢复。": "模型额度用完了，它停着，要先等额度恢复。",
  "模型额度或登录暂停了，会话停着。": "模型额度或登录暂停了，它停着。",
  "会话在等交付验收。": "它在等交付验收。",
  "会话已经放行，正在恢复。": "它可以接着做了，正在恢复。",
  "会话放行后还在恢复中；话已经排队，恢复好就读。": "它正在恢复；话已经排队，恢复好就读。",
  "发消息需要本项目的会话权限。": "你没有给它发话的权限，找项目管理员开。",
};
const byCode: Record<string, string> = {
  FORBIDDEN: "没有权限，找项目管理员开", VERSION_CONFLICT: "情况刚变了，看一眼再试", NOT_FOUND: "它已经不在了",
  RECOVERY_BLOCKED: "它停住了。", RECOVERY_IN_PROGRESS: "它正在恢复。", PROVIDER_HELD: "模型服务暂停了，它停着。", TURN_UNSETTLED: "上一轮中断了，正在核对。",
  SEAT_NO_SESSION: "它还没有可以接话的对话。", SESSION_NEEDS_WAKE: "接手的那边还没有启动。", SESSION_STARTING: "它正在启动。",
  SESSION_NO_THREAD: "它还没有准备好对话。", SESSION_CLOSING: "它的对话正在关闭，不能再收消息。", SESSION_CLOSED: "它的对话已经关闭，不能再收消息。",
  SESSION_STATE_UNKNOWN: "还不能确认它是否在运行。", SESSION_MESSAGES_UNAVAILABLE: "这个实例还没有开启发消息，请实例管理员开启。",
  SENDER_UNAVAILABLE: "你现在发不到它那里，请实例管理员看一下。",
  STEER_UNSUPPORTED: "对方现在不能中途接话，已经排队，忙完就读。", STEER_NOT_GRANTED: "你没有中途打断它的权限，已经排队，忙完就读。",
  DELIVERY_UNCONFIRMED: "这句话还没确认对方收到没有。",
};

const plain = (message: string | null | undefined): string => (message ?? "").replace(/^[A-Z][A-Z0-9_]{2,}\s*[:：]\s*/, "");
/** A wait's reason is the stop's sentence with the queue said after it. */
const ours = (table: Record<string, string>, words: string): string | undefined => table[words] ?? table[words.split("话已经排队")[0]!];

/** The sentences of the service that ask for a press, and whether this is one: where there is nothing to press, it must not be said. */
export const askingSentences: readonly string[] = Object.keys(asking);
export const asksToGoOn = (message: string | null | undefined): boolean => ours(asking, plain(message)) !== undefined;

/** What the service said of something, for a person. Empty: neither it nor its code says anything readable. */
export function serviceWords(code: string | null | undefined, message: string | null | undefined): string {
  const words = plain(message), chinese = /[\u4e00-\u9fff]/.test(words);
  if (chinese && !theirs.test(words)) return words;
  const known = chinese ? ours(sentences, words) : undefined;
  return known ?? (code ? byCode[code] : undefined) ?? "";
}
/** Why something was not taken. */
export const refusalWords = ({ code, message }: Failure, otherwise = "服务没有收"): string => serviceWords(code, message) || otherwise;

/** A name for who did something. The identity codes of agents and of the service itself are not names. */
export function personName(label: string, me: string): string {
  if (label === me) return "你";
  if (label.startsWith("worker-")) return "一个智能体";
  if (label.startsWith("system:")) return "系统";
  return /[0-9a-f]{8}-[0-9a-f]{4}/i.test(label) ? "另一个身份" : label;
}
