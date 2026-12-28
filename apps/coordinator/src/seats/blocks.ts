import type { SeatBlock, SeatHoldCode, SeatWaitCode } from "@evoloop/contracts/seats";
import type { SessionMediaRecord } from "@evoloop/contracts/session-media";
import { holdMarks, type RecoveryHold } from "@evoloop/contracts/session-messages";

/** What a person sees when their words are kept: plain short sentences, with no codes, interface names or file names. */
const BLOCKS: Record<SeatHoldCode, [reason: string, ...actions: string[]]> = {
  SEAT_NO_SESSION: ["这个席位还没有主会话。", "给席位指定一个主会话，话会自动送过去。"],
  SESSION_NEEDS_WAKE: ["接手的会话还没有启动。", "唤醒这个会话，话会自动送过去。", "或者给席位换一个主会话。"],
  SESSION_STARTING: ["会话正在启动。", "等它就绪，话会自动送过去。"],
  SESSION_NO_THREAD: ["这个会话还没有准备好对话。", "唤醒这个会话，话会自动送过去。", "或者给席位换一个主会话。"],
  SESSION_CLOSING: ["会话正在关闭，不能再收消息。", "给席位换一个主会话，话会自动送过去。"],
  SESSION_CLOSED: ["会话已经关闭，不能再收消息。", "给席位换一个主会话，话会自动送过去。"],
  SESSION_STATE_UNKNOWN: ["还不能确认这个会话是否在运行。", "核对这个会话。", "或者给席位换一个主会话。"],
  SESSION_MESSAGES_UNAVAILABLE: ["这个实例还没有开启会话消息。", "请实例管理员开启会话消息。"],
  MESSAGE_GRANT_MISSING: ["发话人还没有给接手的会话发消息的授权。", "请实例管理员补上这条授权，话会自动送过去。"],
  MESSAGE_ROUTE_DENIED: ["按团队的沟通规则，这句话不能直接发给这位成员。", "建一个任务交给统筹安排。", "或者撤回这句话。"],
  SENDER_UNAVAILABLE: ["发话人现在进不了接手的会话，或身份已经读不到。", "让发话人能进这个会话，话会自动送过去。", "或者给席位换一个发话人能进的会话。", "或者撤回后重发。"],
  TASK_MISMATCH: ["这句话带的任务和版本对不上，没有送出。", "撤回这句话，带上正确的任务版本重发。"],
  REVIEW_NOMINATION_INVALID: ["这句话里点名架构审核的写法不对，整句没有送出。", "撤回这句话，改好点名那一行和所带的任务后重发。"],
  MESSAGE_ID_TAKEN: ["这句话的编号已经被别的消息用过，没有送出。", "撤回这句话后重发。"],
  DELIVERY_REFUSED: ["系统拒收了这句话，暂时没有送出。", "请实例管理员查看服务记录里的拒收原因。", "或者撤回这句话。"],
  RECOVERY_BLOCKED: ["会话停住了，要放行。", "放行这个会话，话会按先后顺序自动送过去。", "或者给席位换一个主会话。"],
  RECOVERY_IN_PROGRESS: ["会话放行后还在恢复中。", "等它恢复好，话会按先后顺序自动送过去。"],
  PROVIDER_HELD: ["模型额度或登录暂停了，会话停着。", "恢复后，话会按先后顺序自动送过去。"],
  TURN_UNSETTLED: ["上一轮中断了，正在核对。", "核对完放行这个会话，话会按先后顺序送过去。"],
  EARLIER_MESSAGE_HELD: ["排在前一句后面，会自己送出。", "前一句一直没送出时，先看它卡在哪。"],
  MEDIA_NOT_STORED: ["这句话带的图或文件已经不在了，没有送出。", "撤回这句话，重新贴一次再发。"],
  IMAGE_INPUT_UNSUPPORTED: ["这句话带着图，现在这个会话的引擎看不了图，没有送出。", "撤回这句话，去掉图再发。", "或者给席位换一个看得了图的主会话，话会自动送过去。"],
  RECIPIENT_UNIDENTIFIED: ["还认不出接手的会话用哪个身份收话，话暂时送不进去。", "把同一职责里不用的旧会话关掉，话会自动送过去。", "或者请实例管理员给接手的会话单独配一个身份。"],
};

export function seatBlock(code: SeatHoldCode): SeatBlock {
  const [reason, ...actions] = BLOCKS[code];
  return { code, reason, actions };
}

/** What the words carry that cannot go to this Session now, said before anything is handed over; null: nothing. `takesImages` null: not known yet. */
export function attachmentBlock(carried: SessionMediaRecord[], takesImages: boolean | null): SeatBlock | null {
  const gone = carried.find(item => item.state !== "stored");
  if (gone) return { ...seatBlock("MEDIA_NOT_STORED"), reason: `这句话带的「${gone.name}」已经不在了，没有送出。` };
  return takesImages === false && carried.some(item => item.kind === "image") ? seatBlock("IMAGE_INPUT_UNSUPPORTED") : null;
}
/** Kept for what they carry, which no waiting changes: what the sender says after them goes on, as it does in a Session's queue. */
export const letsOthersPass = (held: { code: SeatHoldCode } | null): boolean => held?.code === "MEDIA_NOT_STORED" || held?.code === "IMAGE_INPUT_UNSUPPORTED";

/**
 * A stopped or recovering Session, in the words that fit why. Changing the main Session is suggested only where it helps: when
 * the model service is the cause, only if there is a Session on another one to change to.
 */
export function recoveryBlock(held: RecoveryHold, otherProvider = false): SeatBlock {
  const change = held.providerWide ? otherProvider ? "或者给席位换一个用别的模型服务的主会话。" : null
    : held.code === "RECOVERY_BLOCKED" ? "或者给席位换一个主会话。" : null;
  return { code: held.code, reason: held.reason, canRelease: held.canRelease, ...holdMarks(held), actions: change ? [held.action, change] : [held.action] };
}

/** The same seat without a main Session, for a sender who may only enter some Sessions. */
export const noSessionForRestricted = (): SeatBlock => ({ code: "SEAT_NO_SESSION",
  reason: "这个席位还没有主会话。你的身份只能进指定的几个会话：指定的主会话不在其中时，这句话会送不出去。",
  actions: ["给席位指定一个你能进的会话，话会自动送过去。", "或者请实例管理员让你也能进指定的会话。"] });

export const WAITING: Record<SeatWaitCode, string> = {
  SESSION_BUSY: "对方正在忙，已经排队，忙完就读。",
  STEER_UNSUPPORTED: "对方现在不能中途插话，已经排队，忙完就读。",
  STEER_NOT_GRANTED: "你没有向这个会话插话的授权，已经排队，忙完就读。",
  PROVIDER_HELD: "模型额度或登录暂停了，已经排队，恢复后再读。",
  RECOVERY_BLOCKED: "会话停住了，要放行；话已经排队，放行后按顺序读。",
  RECOVERY_IN_PROGRESS: "会话放行后还在恢复中；话已经排队，恢复好就读。",
  TURN_UNSETTLED: "上一轮中断了，正在核对；话已经排队。",
  RATE_LIMITED: "模型服务一时没有容量，会自动再试。话已经排队，轮到时读。",
  COMMANDS_STILL_RUNNING: "上一条命令还没停下来，停好就读。",
  MEDIA_NOT_STORED: "这句话带的图或文件不在了，或者读不出来，没有送。撤回它，重新贴一次再发。",
  IMAGE_INPUT_UNSUPPORTED: "这句话带着图，这个会话的引擎现在看不了图，没有送。撤回它，去掉图再发。",
};

export const UNCONFIRMED = { code: "DELIVERY_UNCONFIRMED" as const, reason: "这句插话还没确认对方收到没有。",
  actions: ["看对方的回应里有没有这句话。", "没有的话可以再发一次；系统不会自己重发。"] };
