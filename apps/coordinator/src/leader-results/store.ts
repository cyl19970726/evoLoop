import type { Pool } from "pg";
import type { LeaderResultNoticeStore } from "./pump.js";
import { taskAttentionNoticeCurrent, disposeStaleTaskAttentionNotice } from "@evoloop/adapter-postgres";
import { disposeStalePendingTodo, disposeStaleTodoMessage, getLeaderNoticeByMessageId, hasInFlightLeaderNoticeMessage,
  linkLeaderNoticeMessage, listPendingLeaderNotices, markLeaderNoticeBlocked, pinLeaderNoticeRecipient,
  setLeaderNoticePendingReason } from "@evoloop/adapter-postgres/leader-result-notices";

export function pgLeaderResultStore(pool: Pool): LeaderResultNoticeStore {
  return {
    listPending: (projectId, query) => listPendingLeaderNotices(pool, projectId, query),
    getByMessageId: (projectId, messageId) => getLeaderNoticeByMessageId(pool, projectId, messageId),
    disposeStalePendingTodo: (projectId, noticeId) => disposeStalePendingTodo(pool, projectId, noticeId),
    disposeStaleTodo: (projectId, noticeId, messageId) => disposeStaleTodoMessage(pool, projectId, noticeId, messageId),
    attentionSourceCurrent: (projectId,noticeId) => taskAttentionNoticeCurrent(pool,projectId,noticeId),
    disposeStaleAttention: (projectId,noticeId) => disposeStaleTaskAttentionNotice(pool,projectId,noticeId),
    hasInFlightOnOtherSession: (projectId, sessionId) => hasInFlightLeaderNoticeMessage(pool, projectId, sessionId),
    notePendingReason: async (projectId, noticeId, reason) => {
      await setLeaderNoticePendingReason(pool, projectId, noticeId, reason);
    },
    block: async (projectId, noticeId, reason) => {
      await markLeaderNoticeBlocked(pool, projectId, noticeId, reason);
    },
    pinRecipient: (projectId, noticeId, recipient) => pinLeaderNoticeRecipient(pool, projectId, noticeId, recipient),
    markPosted: async (projectId, noticeId, messageId, sessionId) => {
      await linkLeaderNoticeMessage(pool, projectId, noticeId, messageId, sessionId);
    },
  };
}
