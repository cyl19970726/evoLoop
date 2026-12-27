// 群名册 of the screenshot fixture, switched on by FIXTURE_GROUPS=1 (off, nothing changes): six WeChat groups, each served by its own session
// under one duty 群助手 (canvas boards TeamGroups, GroupRoster and GroupAgent). One waits on its owner (客户群 04, 26 minutes without a reply),
// one is taken over by the reader, one cannot send, one is on trial. Every name, id and time is invented.
import { actorId, ago, id, projectId } from "./common.mjs";

export const groupsOn = () => process.env.FIXTURE_GROUPS === "1";
export const groupRole = { id: id(15), title: "群助手", templateKey: null, roleClass: "business", responsibility: "在每个群里读消息、回客户，办不了的建 Task 或请本群负责人决定" };
/** NOW is 2026-11-10 11:00 in Asia/Shanghai, the screenshot browser's time zone: the reporter's day is the reader's day. */
const day = "2026-11-10";

const health = (customerMessages, replied, unanswered, waitedMinutes, lastReplyMinutes, slowest, problem = null) => ({ day, customerMessages, replied, unanswered,
  unansweredSince: unanswered ? ago(waitedMinutes) : null, slowestReplyMinutes: slowest, lastCustomerAt: ago(unanswered ? waitedMinutes : lastReplyMinutes + 2),
  lastReplyAt: ago(lastReplyMinutes), problem });
const group = (n, label, audience, state, value, more = {}) => ({ projectId, id: id(1300 + n), provider: "wechat", connectionId: "wx-cli-macmini",
  conversationId: `group-${n}@chatroom`, label, conversationKind: "group", audience, ownerActorId: actorId, sessionId: id(1200 + n), wake: "doorbell",
  reporterActorId: "wechat-doorbell", replyLimitMinutes: 10, connectionLabel: "wx-cli · Mac mini", state, trialUntil: null, heldFrom: null, stateNote: null, changedBy: "leader-actor",
  health: value, healthReportedAt: ago(1), healthReportedBy: "wechat-doorbell", registeredBy: "leader-actor", version: 1,
  createdAt: ago(60 * 24 * (10 - n)), updatedAt: ago(60 * 24 * (10 - n)), ...more });

export const groups = () => [
  group(1, "JUN 群", "agency", "active", health(23, 23, 0, 0, 27, 6)),
  group(2, "客户群 04", "customer", "active", health(6, 5, 1, 26, 72, 7)),
  group(3, "代理机构群 11", "agency", "human", health(14, 14, 0, 0, 55, 8), { changedBy: actorId, stateNote: "我来回：接管这个群", updatedAt: ago(40), version: 2 }),
  group(4, "代理机构群 17", "agency", "active", health(9, 7, 2, 12, 19, 5, "微信发送端暂停了，2 条回复排着没发出去")),
  group(5, "客户群 10", "customer", "trial", health(4, 4, 0, 0, 58, 3), { trialUntil: "2026-11-12" }),
  group(6, "运营值班群", "internal", "active", health(26, 26, 0, 0, 21, 9)),
];
/** The session that serves each group, as the directory lists it. */
export const groupSessions = () => groups().map(item => ({ sessionId: item.sessionId, title: `${item.label} · 群助手` }));
export const roster = () => groupsOn() ? { items: groups(), observedAt: ago(0) } : { items: [], observedAt: ago(0) };
