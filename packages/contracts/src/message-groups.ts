import { z } from "zod";

const id = z.uuid();
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/);
const base = { projectId: id, operationId: id };
const actor = z.string().trim().min(1).max(240);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const count = z.number().int().min(0).max(1_000_000);

/** Who a group serves (服务对象): it decides whose data the group's assistant may look at, who decides for it, and the daily report's column. */
export const messageGroupAudiences = ["agency", "customer", "internal"] as const;
export type MessageGroupAudience = (typeof messageGroupAudiences)[number];
/**
 * What the group is set to: on trial (接群, one at a time), on duty, taken over by its owner (真人接管: the assistant does not answer in it),
 * paused (先停这个群), or retired. Whether it needs its owner now (等你) or has stopped (停住了) is read from its health, not set.
 */
export const messageGroupStates = ["trial", "active", "human", "paused", "retired"] as const;
export type MessageGroupState = (typeof messageGroupStates)[number];
/** How the group's session is woken: the doorbell (a small script that reads the group's cursor and queues a message) or the connector (messages go into the session). */
export const messageGroupWakes = ["doorbell", "connector"] as const;
export type MessageGroupWake = (typeof messageGroupWakes)[number];

/**
 * One day's health of a group, as its reporter (the doorbell, or the connector service) observed it. Counts only: the messages themselves stay
 * in the channel. `unansweredSince` is when the oldest customer message still without a reply arrived; `problem` is what keeps the group from
 * working (the cursor cannot be read, sending is paused), in a short sentence.
 */
export const messageGroupHealthSchema = z.strictObject({
  day,
  customerMessages: count,
  replied: count,
  unanswered: count,
  unansweredSince: z.iso.datetime().nullable(),
  slowestReplyMinutes: count.nullable(),
  lastCustomerAt: z.iso.datetime().nullable(),
  lastReplyAt: z.iso.datetime().nullable(),
  problem: z.string().trim().min(1).max(200).nullable(),
});
export type MessageGroupHealth = z.infer<typeof messageGroupHealthSchema>;

/** What a person sets on a group: register takes all of it (with defaults for the last four), update any of it. */
const limit = z.number().int().min(1).max(1440);
const connectionLabel = z.string().trim().min(1).max(120).nullable();
const settings = {
  label: z.string().trim().min(1).max(200), audience: z.enum(messageGroupAudiences), ownerActorId: actor, sessionId: id, reporterActorId: actor.nullable(),
  replyLimitMinutes: limit, connectionLabel, trialUntil: day.nullable(),
};

/**
 * 群名册: one row per external chat group (or private chat) an assistant serves. The channel and 服务对象 are marks on the group's session,
 * not a duty of their own: every group has its own session under the one 群助手 duty. Registering and changing a group is a decision
 * (分工 or the owner); only the identity named as its reporter (or a person) reports its health. `ownerActorId` is 本群负责人 (who gets the
 * unanswered reminder and the decisions), `sessionId` the group's own session, `reporterActorId` the doorbell or connector identity that
 * reports its health, `note` why a change was made (我来回：接管这个群). Kept short (no `.describe()` texts): the workbench
 * downloads these schemas with its shell.
 */
export const messageGroupCommands = [
  z.strictObject({ ...base, type: z.literal("message.group.register"), groupId: id, provider: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), connectionId: key,
    conversationId: key, wake: z.enum(messageGroupWakes), ...settings, conversationKind: z.enum(["group", "private"]).default("group"), state: z.enum(["trial", "active"]).default("trial"),
    reporterActorId: actor.nullable().default(null), replyLimitMinutes: limit.default(10), connectionLabel: connectionLabel.default(null), trialUntil: day.nullable().default(null) }),
  z.strictObject({ ...base, type: z.literal("message.group.update"), groupId: id, expectedVersion: z.number().int().positive(), state: z.enum(messageGroupStates).optional(),
    note: z.string().trim().min(1).max(500), ...z.object(settings).partial().shape }),
  z.strictObject({ ...base, type: z.literal("message.group.health.report"), groupId: id, health: messageGroupHealthSchema }),
] as const;
export type MessageGroupCommand = z.infer<(typeof messageGroupCommands)[number]>;

export interface MessageGroup {
  projectId: string; id: string;
  provider: string; connectionId: string; conversationId: string;
  label: string; conversationKind: "group" | "private"; audience: MessageGroupAudience;
  ownerActorId: string; sessionId: string; wake: MessageGroupWake; reporterActorId: string | null;
  replyLimitMinutes: number; connectionLabel: string | null;
  state: MessageGroupState; trialUntil: string | null;
  /** What a taken-over or paused group was before (交还 returns it there); null while it is not held, and for one held before this was recorded. */
  heldFrom: "trial" | "active" | null;
  /** The note of the last change and who made it (接管、暂停、交还 say why here). */
  stateNote: string | null; changedBy: string;
  health: MessageGroupHealth | null; healthReportedAt: string | null; healthReportedBy: string | null;
  registeredBy: string; version: number; createdAt: string; updatedAt: string;
}

export interface MessageGroupTransaction {
  getMessageGroup(id: string): Promise<MessageGroup | null>;
  findMessageGroupBySource(provider: string, connectionId: string, conversationId: string): Promise<MessageGroup | null>;
  findMessageGroupBySession(sessionId: string): Promise<MessageGroup | null>;
  insertMessageGroup(value: MessageGroup): Promise<void>;
  updateMessageGroup(value: MessageGroup, expectedVersion: number): Promise<void>;
  /** Health is a snapshot beside the record: it does not advance the version, so a report never conflicts with a person's change. */
  setMessageGroupHealth(id: string, health: MessageGroupHealth, reportedBy: string, reportedAt: string): Promise<void>;
}

/** The roster as the workbench reads it: every group that is not retired, in the order they were registered. */
export interface MessageGroupRoster { items: MessageGroup[]; observedAt: string }
