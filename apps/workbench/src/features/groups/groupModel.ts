// The rules of 群名册 and of the groups on 团队 (canvas boards TeamGroups, GroupRoster and GroupAgent, 2026-12-13): what state a group is in,
// what its row says, how the groups are counted and in which order they are listed. Pure, so the pages and the tests agree.
import type { IconName, Tone } from "@evoloop/ui";
import type { MessageGroup, MessageGroupAudience } from "@evoloop/contracts/message-groups";

/**
 * A group's word: 在岗, 等你 (a customer message waited past the group's reply limit), 真人接管, 停住了 (its reporter says it cannot work, has
 * gone quiet, or never reported), 暂停, 试运行. 接管 and 暂停 are what a person set, so they win over what the health says.
 */
export type GroupWord = "on" | "you" | "take" | "stop" | "pause" | "trial";
export const groupWordText: Record<GroupWord, string> = { on: "在岗", you: "等你", take: "真人接管", stop: "停住了", pause: "暂停", trial: "试运行" };
export const groupWordTone: Record<GroupWord, Tone> = { on: "running", you: "waiting", take: "violet", stop: "blocked", pause: "idle", trial: "sky" };
/** The order of the state bar and its legend. */
export const groupWords: readonly GroupWord[] = ["on", "you", "take", "stop", "trial", "pause"];
/** A group in one of these is listed among 出了状况的. */
export const flaggedWords: ReadonlySet<GroupWord> = new Set<GroupWord>(["you", "take", "stop"]);
const flaggedOrder: Record<GroupWord, number> = { you: 0, take: 1, stop: 2, trial: 3, pause: 4, on: 5 };

export const audiences: readonly MessageGroupAudience[] = ["agency", "customer", "internal"];
export const audienceText: Record<MessageGroupAudience, string> = { agency: "代理机构", customer: "客户", internal: "内部" };
export const audienceIcon: Record<MessageGroupAudience, IconName> = { agency: "team", customer: "person", internal: "shield" };

const channelNames: Record<string, string> = { wechat: "微信", feishu: "飞书", telegram: "Telegram" };
export const channelText = (provider: string): string => channelNames[provider] ?? provider;
export const channelTone = (provider: string): Tone => provider === "wechat" ? "green" : provider === "feishu" ? "sky" : "teal";

/** The doorbell reports at least every five minutes; three missed reports is a reporter that has gone quiet. */
export const healthQuietMs = 15 * 60_000;
const minute = 60_000;

export interface GroupReading {
  group: MessageGroup;
  word: GroupWord;
  /** How long the oldest unanswered customer message has waited, when one waits. */
  waitedMs: number | null;
  /** Why it stopped, in words, when it did. */
  stopped: string | null;
  /** Whether the counts are today's (the reporter's day is the reader's day). */
  today: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");
export const dayKey = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** 14:02 today, 昨天 21:04, 12-11 09:12. */
export function clock(iso: string | null | undefined, now: number): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const today = dayKey(now), day = dayKey(at.getTime());
  if (day === today) return time;
  if (day === dayKey(now - 86_400_000)) return `昨天 ${time}`;
  return `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${time}`;
}
/** 26 分钟, 2 小时 10 分钟, 3 天. */
export function minutesText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / minute));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  if (hours < 24) return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天`;
}
export const monthDay = (day: string | null) => day ? day.slice(5) : "";
/** What 交还 sets: the state the group was taken from; on trial when that is not on record (on trial costs one more 转正, on duty would be one nobody gave). */
export const handBackState = (group: Pick<MessageGroup, "heldFrom">): "trial" | "active" => group.heldFrom ?? "trial";

export function readGroup(group: MessageGroup, now: number): GroupReading {
  const health = group.health;
  const today = !!health && health.day === dayKey(now);
  const since = health?.unansweredSince ? Date.parse(health.unansweredSince) : NaN;
  const waitedMs = health && health.unanswered > 0 && Number.isFinite(since) ? Math.max(0, now - since) : null;
  const reported = group.healthReportedAt ? Date.parse(group.healthReportedAt) : NaN;
  const quiet = Number.isFinite(reported) ? now - reported : null;
  const stopped = health?.problem ?? (!health ? `${group.wake === "doorbell" ? "门铃" : "连接器"}还没报过这个群的情况`
    : quiet !== null && quiet > healthQuietMs ? `${group.wake === "doorbell" ? "门铃" : "连接器"} ${minutesText(quiet)}没报了` : null);
  const word: GroupWord = group.state === "human" ? "take" : group.state === "paused" ? "pause"
    : stopped && (group.state === "active" || health) ? "stop"
    : waitedMs !== null && waitedMs > group.replyLimitMinutes * minute ? "you"
    : group.state === "trial" ? "trial" : "on";
  return { group, word, waitedMs, stopped: word === "stop" ? stopped : null, today };
}

/** Who a person's name is to the reader: 你 for themselves. */
export const whoText = (actorId: string, readerId: string, name?: (actorId: string) => string | null) =>
  actorId === readerId ? `${name?.(actorId) ?? actorId}（你）` : name?.(actorId) ?? actorId;

/** The short line under a group's name in a list: what is wrong, or what it is doing. */
export function groupLine(reading: GroupReading, now: number, readerId: string): string {
  const { group, word } = reading;
  const health = group.health;
  if (word === "you") return `最长没回 ${minutesText(reading.waitedMs ?? 0)}`;
  if (word === "take") return `${group.changedBy === readerId ? "你" : group.changedBy} ${clock(group.updatedAt, now)} 接过去`;
  if (word === "stop") return reading.stopped ?? "";
  if (word === "pause") return group.stateNote ? `先停着：${group.stateNote}` : "先停着";
  if (word === "trial") return group.trialUntil ? `试运行到 ${monthDay(group.trialUntil)}` : "试运行";
  if (health && reading.today && health.customerMessages === 0) return "今天没人说话";
  return "";
}

/** One sentence for 出了状况的: what happened, then whose move it is. */
export function flagSentence(reading: GroupReading, now: number, readerId: string): { lead: string; rest: string } {
  const { group, word } = reading;
  const health = group.health;
  if (word === "you") return {
    lead: `客户 ${clock(health?.unansweredSince, now)} 的消息 ${minutesText(reading.waitedMs ?? 0)}没回${health && health.unanswered > 1 ? `（共 ${health.unanswered} 条）` : ""}。`,
    rest: "你来回、让它再试一次，还是先停这个群？",
  };
  if (word === "take") return {
    lead: `${group.changedBy === readerId ? "你" : group.changedBy} ${clock(group.updatedAt, now)} 接过去了，还没交还。`,
    rest: group.changedBy === readerId ? "接下来是你的事：回完点交还。" : "回完要点交还。",
  };
  return { lead: `${reading.stopped ?? "停住了"}。`, rest: health?.problem ? "接下来：查发送端和门铃。" : "接下来：看门铃是否在运行、有没有上报。" };
}

/** Exceptions first (等你, 真人接管, 停住了), then the rest in the order they were connected. */
export function byAttention(readings: readonly GroupReading[]): GroupReading[] {
  return readings.map((reading, index) => ({ reading, index }))
    .sort((a, b) => flaggedOrder[a.reading.word] - flaggedOrder[b.reading.word] || (b.reading.waitedMs ?? 0) - (a.reading.waitedMs ?? 0) || a.index - b.index)
    .map(item => item.reading);
}

export interface GroupCounts {
  total: number;
  words: Record<GroupWord, number>;
  audiences: Record<MessageGroupAudience, number>;
  channels: { provider: string; count: number }[];
  flagged: GroupReading[];
  /** Today's counts over the groups that reported today; null where none did. */
  customerMessages: number | null; replied: number | null; slowestMinutes: number | null;
}

export function countGroups(readings: readonly GroupReading[]): GroupCounts {
  const words = Object.fromEntries(groupWords.map(word => [word, 0])) as Record<GroupWord, number>;
  const counts = { agency: 0, customer: 0, internal: 0 } as Record<MessageGroupAudience, number>;
  const channels = new Map<string, number>();
  let customerMessages: number | null = null, replied: number | null = null, slowest: number | null = null;
  for (const reading of readings) {
    words[reading.word] += 1;
    counts[reading.group.audience] += 1;
    channels.set(reading.group.provider, (channels.get(reading.group.provider) ?? 0) + 1);
    const health = reading.group.health;
    if (health && reading.today) {
      customerMessages = (customerMessages ?? 0) + health.customerMessages;
      replied = (replied ?? 0) + health.replied;
      if (health.slowestReplyMinutes !== null) slowest = Math.max(slowest ?? 0, health.slowestReplyMinutes);
    }
  }
  return { total: readings.length, words, audiences: counts, channels: [...channels].map(([provider, count]) => ({ provider, count })).sort((a, b) => b.count - a.count),
    flagged: byAttention(readings.filter(reading => flaggedWords.has(reading.word))), customerMessages, replied, slowestMinutes: slowest };
}

/** 另外 33 个群没出状况：今天回了 409 条客户消息，最慢 9 分钟。 */
export function quietLine(quiet: readonly GroupReading[]): string {
  if (!quiet.length) return "";
  const counted = countGroups(quiet);
  const head = `另外 ${quiet.length} 个群没出状况`;
  if (counted.replied === null) return `${head}，今天还没报数。`;
  return `${head}：今天回了 ${counted.replied} 条客户消息${counted.slowestMinutes !== null ? `，最慢 ${counted.slowestMinutes} 分钟` : ""}。`;
}

/** The page's one sentence: how many are on duty and what waits, naming the groups. */
export function rosterSentence(counts: GroupCounts, readerId: string): string {
  if (!counts.total) return "群名册里还没有群。接一个群要先有它自己的会话和本群负责人，再由分工登记。";
  const parts = [`${counts.total} 个群里 ${counts.words.on} 个在岗`];
  if (counts.replied !== null) parts[0] += `，今天回了 ${counts.replied} 条客户消息`;
  const flagged = counts.flagged.slice(0, 3).map(reading => {
    // A space after a name that ends in a letter or digit (客户群 04 有一条), none after a Chinese one.
    const name = /[A-Za-z0-9]$/.test(reading.group.label) ? `${reading.group.label} ` : reading.group.label;
    if (reading.word === "you") return `${name}有一条 ${minutesText(reading.waitedMs ?? 0)}没回，已经提醒${reading.group.ownerActorId === readerId ? "你" : "本群负责人"}`;
    if (reading.word === "take") return `${name}在${reading.group.changedBy === readerId ? "你" : reading.group.changedBy}手里`;
    return `${name}${reading.group.health?.problem ? "发不出消息" : "没有上报"}`;
  });
  const trial = counts.words.trial ? `${counts.words.trial} 个在试运行。` : "";
  return `${parts[0]}。${flagged.length ? `${flagged.join("；")}${counts.flagged.length > 3 ? ` 等 ${counts.flagged.length} 个` : ""}。` : "没有出状况的群。"}${trial}`;
}

export type ChannelFilter = "all" | string;
export type AudienceFilter = "all" | MessageGroupAudience;
export type StateFilter = "all" | "flagged";
export function filterGroups(readings: readonly GroupReading[], filter: { channel: ChannelFilter; audience: AudienceFilter; state: StateFilter; query: string },
  nameOf: (actorId: string) => string | null): GroupReading[] {
  const query = filter.query.trim().toLowerCase();
  return readings.filter(reading => (filter.channel === "all" || reading.group.provider === filter.channel)
    && (filter.audience === "all" || reading.group.audience === filter.audience)
    && (filter.state === "all" || flaggedWords.has(reading.word))
    && (!query || reading.group.label.toLowerCase().includes(query) || reading.group.ownerActorId.toLowerCase().includes(query)
      || (nameOf(reading.group.ownerActorId) ?? "").toLowerCase().includes(query)));
}

/** At most this many groups of one 服务对象 are listed before 展开. */
export const groupRowsShown = 5;

/** A link to a group's own session (its agent page), with the way back. */
export const groupSessionKey = (group: Pick<MessageGroup, "sessionId">) => `owned:${group.sessionId}`;
