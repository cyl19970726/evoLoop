// The notice a group's assistant gets when its group is taken over, paused or handed back. The roster changes first and the assistant learns of it
// only from this message, so what the page says about the assistant follows the message, never the roster alone. Each change of a group has one
// message id (from the group and its version), so every page, also after a reload, reads the same message; a further try takes the next id.
import type { SessionMessageProcessing, SessionMessageRecord } from "@evoloop/contracts/session-messages";

export const told = {
  take: "本群负责人接管了这个群：交还之前不要在群里发消息。可以继续读群消息、建 Task，有要转告负责人的写在这里。",
  pause: "本群负责人先停了这个群：交还之前不要在群里发消息。可以继续读群消息、建 Task。",
  back: "本群负责人把这个群交还给你了：按群助手的做法照常读和回。",
  retry: (waited: string) => `群里有客户消息 ${waited}没回。请再读一次本群没回的消息：能回就回；回不了的按群助手的做法建 Task，或请本群负责人决定。`,
};

/** The id of the notice of the `attempt`-th try for one version of a group: the group's own id with its last part moved. */
export function noticeId(groupId: string, version: number, attempt: number): string {
  const moved = BigInt(`0x${groupId.slice(24)}`) ^ BigInt(version * 1000 + attempt);
  return groupId.slice(0, 24) + moved.toString(16).padStart(12, "0");
}

export interface NoticeRecord {
  message: Pick<SessionMessageRecord, "state" | "readReceipt" | "supersededAt" | "supersededConfirmedAt"> & { blockedReason?: string | null };
  processing: Pick<SessionMessageProcessing, "state"> | null;
}
export type NoticeStatus = "none" | "waiting" | "delivered" | "lost" | "unsure";

/** What became of the notice: delivered only when the assistant has had it, lost when it will not get there by itself. */
export function noticeStatus(record: NoticeRecord | null): NoticeStatus {
  if (!record) return "none";
  const { message, processing } = record;
  if (message.readReceipt || message.state === "replied" || message.state === "completed_without_reply") return "delivered";
  if (message.state === "processing") return processing?.state === "dispatching" ? "waiting" : "delivered";
  if (message.state === "queued") return message.supersededAt && !message.supersededConfirmedAt ? "lost" : "waiting";
  if (message.state === "manual_pending") return "waiting";
  return message.state === "unknown" ? "unsure" : "lost";
}

/** What the page says: `hold` for the notice of a takeover or a pause, `back` for the notice that hands the group back. */
export const noticeWords: Record<"hold" | "back", Record<NoticeStatus, string>> = {
  hold: {
    none: "没查到发给群助手的通知，它可能仍在群里发消息。",
    waiting: "通知在排队，群助手还没收到；收到以前它仍可能在群里发消息。",
    delivered: "通知已送到群助手：叫它交还之前不在群里发消息。",
    lost: "通知没送到群助手，它可能仍在群里发消息。",
    unsure: "通知送没送到还没核清，它可能仍在群里发消息。",
  },
  back: {
    none: "交还的通知还没发给群助手，它可能还不回群里。",
    waiting: "交还的通知在排队，群助手还没收到；收到以前它可能还不回群里。",
    delivered: "交还的通知已送到群助手。",
    lost: "交还的通知没送到群助手，它可能还不回群里。",
    unsure: "交还的通知送没送到还没核清，它可能还不回群里。",
  },
};

export const canSendAgain = (status: NoticeStatus): boolean => status === "none" || status === "lost" || status === "unsure";
