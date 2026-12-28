/** How much of each plan was used today and who answers now, in the words of 团队 (`GET …/subscriptions/today`, docs/architecture/subscriptions-today.md). */
import type { SubscriptionsToday, SubscriptionToday, SubscriptionTokens } from "@evoloop/contracts/subscriptions";
import { clockTime, dayOf, midnightOf, readTime, type Zone } from "./day";
import type { TeamMember } from "./team";

/** `good`: green, `wrong`: red, `going`: blue, `none`: grey. */
export type PlanLook = "good" | "wrong" | "going" | "none";
export interface PlanRow {
  key: string; name: string;
  /** Of the length of the longest bar: one piece for each of the two who used it the most, then one for everything else (`member`: null). */
  parts: { member: string | null; share: number }[];
  /** Null: nothing is known to be used today, and no number is written. */
  amount: string | null;
  /** The names of those two. */
  most: string[];
  /** What nobody of the project used, for the grey piece. Null: the service does not say, or there is none. */
  elsewhere: string | null;
  look: PlanLook; words: string; hover: string | null;
}

const all = ({ inputTokens, outputTokens }: SubscriptionTokens): number => inputTokens + outputTokens;
const short = (value: number): string => String(Number(value.toFixed(1)));
export function tokenWords(count: number): string {
  if (count < 10_000) return String(count);
  const wan = count / 10_000;
  return wan < 10 ? `${short(wan)} 万` : Math.round(wan) < 10_000 ? `${Math.round(wan)} 万` : `${short(wan / 10_000)} 亿`;
}
/** 14:02 today, 昨天 14:02 and 明天 14:02 beside it, 12月23日 14:02 otherwise. */
function clockWords(at: string | number, zone: Zone, now: number): string {
  if (!zone) return "";
  const day = dayOf(at, zone), midnight = midnightOf(now, zone).getTime(), near = day === dayOf(midnight - 1, zone) ? "昨天 " : day === dayOf(midnight + 36 * 3_600_000, zone) ? "明天 " : null;
  return near ? near + clockTime(at, zone) : readTime(at, zone, now);
}
/** 从 14:02, 从昨天 14:02. */
const since = (words: string): string => /^\d/.test(words) ? `从 ${words}` : `从${words}`;

function standing({ state, instead, resumesAt }: SubscriptionToday, nameOf: (id: string) => string, zone: Zone, now: number): Pick<PlanRow, "look" | "words" | "hover"> {
  const other = instead && `${nameOf(instead.by)} 在替它答`, began = instead?.since && zone ? `${since(clockWords(instead.since, zone, now))} 起` : instead?.overADay ? "一天以上" : null;
  const back = resumesAt && zone && Date.parse(resumesAt) > now ? `${clockWords(resumesAt, zone, now)} 恢复` : null;
  if (state === "in_use") return { look: "good", words: "在用", hover: null };
  if (state === "spent") return other ? { look: "wrong", words: `没额度，${other}`, hover: [began, back].filter(Boolean).join("，") || null } : { look: "wrong", words: back ? `没额度，${back}` : "没额度了", hover: null };
  if (state === "others_answer") return { look: "going", words: other ?? "别家在替它答", hover: began };
  return state === "no_answer" ? { look: "wrong", words: "没答成", hover: null } : { look: "none", words: state === "quiet" ? "今天没用过" : "", hover: null };
}

/** `members`: each with the Sessions that were theirs today. What another Session used is in the grey piece, without a name. */
export function planRows({ providers }: Pick<SubscriptionsToday, "providers">, members: ReadonlyArray<Pick<TeamMember, "id" | "name" | "sessionIds">>, zone: Zone, now: number): PlanRow[] {
  const longest = Math.max(...providers.map(all)), nameOf = (id: string) => providers.find(one => one.id === id)?.name ?? id;
  const whose = new Map(members.flatMap(member => member.sessionIds.map(session => [session, member] as const)));
  return providers.map(plan => {
    const used = all(plan), each = new Map<(typeof members)[number], number>();
    for (const session of plan.sessions) { const member = whose.get(session.sessionId); if (member && all(session) > 0) each.set(member, (each.get(member) ?? 0) + all(session)); }
    const two = [...each].sort((one, other) => other[1] - one[1]).slice(0, 2), left = used - two.reduce((sum, [, tokens]) => sum + tokens, 0);
    const parts = [...two.map(([{ id }, tokens]) => ({ member: id as string | null, tokens })), ...left > 0 ? [{ member: null, tokens: left }] : []];
    return { key: plan.id, name: plan.name, parts: parts.map(({ member, tokens }) => ({ member, share: tokens / longest })), amount: used > 0 ? `${tokenWords(used)} Token` : null, most: two.map(([{ name }]) => name),
      elsewhere: plan.rest && all(plan.rest) > 0 ? `别处用掉的 ${tokenWords(all(plan.rest))}` : null, ...standing(plan, nameOf, zone, now) };
  });
}

/** The first minute of a day that is given by its date. */
function beginOf(day: string, zone: string): number {
  // Noon of that date by UTC is on it nearly everywhere; where the day is more than twelve hours ahead, its first minute by UTC is.
  const within = [12, 0].map(hour => Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00Z`));
  return midnightOf(within.find(at => dayOf(at, zone) === day) ?? within[0]!, zone).getTime();
}
/** Whether what was read is still of today, by the clock it was counted by: where no zone is written for the project that is UTC, and the pages go by this computer's. */
export const countedToday = ({ day, timeZone }: Pick<SubscriptionsToday, "day" | "timeZone">, now: number): boolean => day === dayOf(now, timeZone);
/** From when it is counted: 今天, or the time where that is another than the first minute of today here. */
export function fromWords({ day, timeZone, from }: Pick<SubscriptionsToday, "day" | "timeZone" | "from">, zone: string, now: number): string {
  const begin = beginOf(day, timeZone);
  return !from && begin === midnightOf(now, zone).getTime() ? "今天" : `${clockWords(from ?? begin, zone, now)} 起`;
}
/** What is counted by another day than the project's: lines of their own, not to be added to those above. */
export const apartRows = ({ apart }: Pick<SubscriptionsToday, "apart">, zone: Zone, now: number): { key: string; name: string; amount: string; since: string }[] =>
  !apart || !zone ? [] : apart.providers.filter(one => all(one) > 0).map(one => ({ key: one.id, name: `${one.name}（自己登录的）`, amount: `${tokenWords(all(one))} Token`,
    since: `${since(clockWords(beginOf(apart.day, apart.timeZone), zone, now))} 算起` }));

/** The name of the one that answers this Session in the place of another. Null: it is answered by the one it asks, or that is not known: what was read on another day does not say it. The one it asks is back once that answers and has answered later than this Session was. */
export function standIn(read: SubscriptionsToday | null, sessionId: string | null, now: number): string | null {
  const last = read?.book === "read" && countedToday(read, now) ? read.answeredBy.find(one => one.sessionId === sessionId) : undefined;
  if (!last?.wanted || last.wanted === last.by) return null;
  const named = (id: string) => read!.providers.find(one => one.id === id), asked = named(last.wanted);
  if (asked?.state === "in_use" && asked.lastAnswerAt && Date.parse(asked.lastAnswerAt) > Date.parse(last.at)) return null;
  return named(last.by)?.name ?? last.by;
}
