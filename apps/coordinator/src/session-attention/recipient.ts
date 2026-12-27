import { mayAccessSession, type AuthConfig } from "@evoloop/contracts";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import type { loadIntegrations } from "../configuration.js";
import { lineRecipientBinding, lineRecipientConfig } from "../session-line/recipient.js";
import { resolveSenderClass } from "../session-messages/sender.js";
import type { StallExplanation } from "@evoloop/adapter-postgres/session-attention";
import { leaderOverSession, stuckMinutes, teamNow } from "@evoloop/core/squads";
import { squadLabel } from "@evoloop/contracts/team-spec";
import type { AttentionItem, AttentionRecipient } from "./pump.js";

type StandInItem = Pick<AttentionItem, "projectId" | "sessionId" | "taskId" | "cause" | "startedAt">;
type Configuration = Awaited<ReturnType<typeof loadIntegrations>>;

export async function requirementsAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, sessionId: string): Promise<AttentionRecipient | null> {
  const session = await reader.getRuntimeSession(sessionId);
  if (!session || session.projectId !== projectId || session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId) return null;
  const liveSessions = await reader.countLiveSessionsForRole?.(session.roleId);
  const { actorId } = lineRecipientBinding(session, lineRecipientConfig(config), liveSessions ?? 0);
  if (!actorId || !identities.some(identity => identity.actorId === actorId && mayAccessSession(identity, projectId, sessionId))) return null;
  const notice = config.leaderResultNotices?.enabled ? config.leaderResultNotices.targets.find(target => target.projectId === projectId) : undefined;
  return resolveSenderClass(identities, notice, projectId, actorId).kind === "requirements" ? { sessionId, actorId } : null;
}

/** The project's Leader, as the notice configuration names it: the one who arranges work and can hand a stuck Session to somebody. */
export async function leaderAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string): Promise<AttentionRecipient | null> {
  const target = config.leaderResultNotices?.enabled ? config.leaderResultNotices.targets.find(value => value.projectId === projectId) : undefined;
  if (!target) return null;
  return reachable(reader, identities, projectId, { sessionId: target.sessionId, actorId: target.receiverActorId });
}

async function reachable(reader: Reader, identities: AuthConfig, projectId: string, who: AttentionRecipient): Promise<AttentionRecipient | null> {
  const session = await reader.getRuntimeSession(who.sessionId);
  if (!session || session.projectId !== projectId || session.state !== "ready" || !session.nativeThreadId || !session.nativeSessionId) return null;
  return identities.some(identity => identity.actorId === who.actorId && mayAccessSession(identity, projectId, who.sessionId)) ? who : null;
}

/** What stands in a Session's line and does not start is for the leader to move. A closed gate, a lost connection or an unknown outcome only the coordinator can clear. */
const leaderCanMove = new Set(["idle_queue", "queue_overdue"]);
/** Asked every round, not taken from the item: its cause stays what it was opened for, and a gate may close or a connection go after that. */
export interface AttentionNow {
  /** Whether nothing can start in this Session until the coordinator or a person clears it. */
  shut(sessionId: string): Promise<boolean>;
  /** When this Session got the message about the item, and whether it was read; false: it did not get through; null: not known, or none yet. */
  given(sessionId: string): Promise<{ at: string; read: boolean } | false | null>;
}

/**
 * The leader of the squad the stuck Session is in, who hears of it first, and what the coordinator is told besides: nothing until the leader has had it for as
 * long as the squad's `up.stuck` says. `to` is null, and the coordinator is told at once, when the leader cannot help or cannot be reached now. Null: no squad's
 * leader has a say in it, also in a project without notice packets, whose leaders get nothing.
 */
async function squadAttention(reader: Reader, config: Configuration, identities: AuthConfig, item: StandInItem, ask: AttentionNow, now: number): Promise<{ to: AttentionRecipient | null; besides: string | null } | null> {
  if (!config.leaderResultNotices?.enabled || !config.leaderResultNotices.packets || item.startedAt === undefined || !leaderCanMove.has(item.cause)) return null;
  const over = leaderOverSession(await teamNow(reader), item.sessionId);
  if (!over) return null;
  const label = squadLabel(over.squad);
  if (await ask.shut(item.sessionId)) return { to: null, besides: `恢复门关着、处理结果不明或原生连接断了，${label}的组长动不了。` };
  const to = await reachable(reader, identities, item.projectId, { sessionId: over.lead.sessionId!, actorId: over.lead.actorId });
  if (!to || await ask.shut(to.sessionId)) return { to: null, besides: `${label}的组长现在收不到。` };
  const given = await ask.given(to.sessionId);
  return { to, besides: given === false ? `这一条没能送到${label}的组长。` : !given || now - Date.parse(given.at) < stuckMinutes(over.squad) * 60_000 ? null
    : given.read ? `${label}的组长先收到了这一条，到现在还没好。` : `这一条发给了${label}的组长，组长还没看到。` };
}

/**
 * Who hears of a stuck Session when the project has no managed requirements Session (its requirements identity works from outside the
 * instance, where no message can reach it): the leader of its squad, then the Leader. A reason instead of a recipient means that nobody is told now; the item stays
 * open, the owner still sees it on Today, and the question is asked again every round.
 */
export async function standInAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  item: StandInItem, explained: StallExplanation | null, ask: AttentionNow, now = Date.now()): Promise<AttentionRecipient[] | string> {
  // Such an item already reaches the Leader as a notice (migration 111).
  if (item.taskId) return "LEADER_NOTICE: 没有受管的需求会话；统筹另外收到这条的通知";
  const leader = await leaderAttentionRecipient(reader, config, identities, item.projectId), squad = await squadAttention(reader, config, identities, item, ask, now);
  if (!leader && !squad?.to) return "NO_REQUIREMENTS_SESSION: 没有绑定受管会话且可读取该会话的项目需求身份，也没有可用的统筹会话";
  if (leader?.sessionId === item.sessionId) return "LEADER_ITSELF_STUCK: 卡住的就是统筹会话，发给它也读不到；项目所有者在今天页能看到";
  if (explained === "PROVIDER_HELD") return "PROVIDER_HELD: 模型服务暂停中，暂停自己有提醒；放行后仍卡住再告诉统筹";
  if (explained === "PROVIDER_JUST_RELEASED") return "PROVIDER_JUST_RELEASED: 模型服务刚放行，会话正在接回排队的事；过了卡住时限仍不动再告诉统筹";
  // A spent quota is the operations on-call's: for half an hour from when its alert got through the outlet (ops-alerts, `session_quota_block`) the
  // Leader is not told, so nobody turns it into a decision request for the owner. Without an outlet, before that or after it, the Leader is told.
  if (explained === "QUOTA_ON_CALL") return "QUOTA_ON_CALL: 模型额度用完挡住了会话，告警已经送到运营值守；30 分钟还没好再告诉统筹，不开决定请求";
  if (explained === "RATE_LIMITED") return "RATE_LIMITED: 模型服务暂时没有容量，原消息到点自动重发；重试用完仍不动再告诉统筹";
  if (explained === "SESSION_ASKING") return "SESSION_ASKING: 会话在等使用者回答它的提问（在要你决定里），不是卡住；到时限没人答会自动让它接着做，不要停掉这一回合";
  if (explained === "SESSION_WORKING") return "SESSION_WORKING: 会话正在做前一件事，消息在正常排队；等太久再告诉统筹";
  if (!squad) return [leader!];
  return [...(squad.to ? [squad.to] : []), ...(leader && squad.besides ? [{ ...leader, note: squad.besides }] : [])];
}

/** Reuse the discovery rule immediately before a fresh notification is written. */
export async function requireAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, expected: AttentionRecipient): Promise<void> {
  const leader = await leaderAttentionRecipient(reader, config, identities, projectId);
  if (leader?.sessionId === expected.sessionId && leader.actorId === expected.actorId) return;
  const team = await teamNow(reader);
  if (team?.members.some(m => m.sessionId === expected.sessionId && m.actorId === expected.actorId && team.squads?.some(s => s.lead === m.name)) &&
    await reachable(reader, identities, projectId, { sessionId: expected.sessionId, actorId: expected.actorId })) return;
  await requireRequirementsAttentionRecipient(reader, config, identities, projectId, expected);
}

/** Reuse the discovery rule immediately before a fresh notification is written. */
export async function requireRequirementsAttentionRecipient(reader: Reader, config: Configuration, identities: AuthConfig,
  projectId: string, expected: AttentionRecipient): Promise<void> {
  const current = await requirementsAttentionRecipient(reader, config, identities, projectId, expected.sessionId);
  if (current?.actorId !== expected.actorId) {
    throw new DomainError("ATTENTION_RECIPIENT_UNAVAILABLE", "原需求身份、当前会话绑定或会话读取资格不可确认");
  }
}
