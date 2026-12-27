/**
 * What runs on a timer of the computer, outside the service (`outside` of `GET …/routine-health`, docs/architecture/outside-schedules.md), as rows of
 * 日程 like the service's own. Only what was seen is said: a time nothing tells of is not drawn, and movement is not called a success.
 */
import type { OutsideRoutine, OutsideRoutines, OutsideSlot } from "@evoloop/contracts/routine-health";
import { clockTime, dayOf, midnightOf, type Zone } from "./day";
import { dateWords, everyWords, nextWords, todayIn, type Look, type Ran, type Row, type Run, type Tick, type Trouble } from "./schedules";

const DAY = 86_400_000;
type Said = OutsideSlot["state"];
const words: Record<Said, string> = { ran: "跑成了", failed: "没跑成", missed: "该跑没跑", running: "正在跑", seen: "有动静，成没成看不出来", unknown: "不知道", waiting: "到点了" };
const whys: Record<NonNullable<OutsideRoutine["why"]>, string> = {
  unreadable: "读不到它的记录", nothing_yet: "还没有记录", muted: "铃静音了，没发", not_said: "铃说不用再管，没说发没发",
  list_changed: "清单刚改过，这一轮不算漏", list_behind: "清单没跟上，时刻可能改了", gone: "程序不在，还说不出多久",
};
const looks: Record<Said, Look> = { ran: "done", failed: "failed", missed: "missed", running: "doing", seen: "seen", unknown: "unsure", waiting: "waiting" };
const squared: Record<Exclude<Said, "waiting">, Ran> = { ran: "done", failed: "failed", missed: "missed", running: "open", seen: "seen", unknown: "unknown" };

/** 05:30 today, 12月25日 05:30 another day. */
const moment = (text: string, zone: string, now: number): string => {
  const at = Date.parse(text), day = dayOf(at, zone);
  return day === dayOf(now, zone) ? clockTime(at, zone) : `${dateWords(day)} ${clockTime(at, zone)}`;
};

/** How often in words, and the time of day of a daily one, in the project's zone whatever zone its timer goes by. */
export function outsideWhen(item: OutsideRoutine, zone: Zone): { often: string | null; main: string } {
  if (item.when.kind === "always") return { often: null, main: "一直开着" };
  if (item.when.kind === "interval") return { often: null, main: everyWords(item.when.everyMinutes) };
  return zone && item.nextAtUtc ? { often: "每天", main: clockTime(Date.parse(item.nextAtUtc), zone) } : { often: null, main: "每天" };
}

export function outsideTicks(item: OutsideRoutine, zone: Zone, now: number): Tick[] {
  if (!zone || item.when.kind === "always") return [];
  const [from, to] = todayIn(zone, now), ticks: Tick[] = [];
  const put = (text: string | null, look: Look) => { const at = text ? Date.parse(text) : NaN; if (at >= from && at < to) ticks.push({ at, look }); };
  if (item.when.kind === "daily") {
    for (const slot of item.slots) put(slot.expectedAtUtc, looks[slot.state]);
  } else {
    // Of one by the interval only the last time it was seen is known: what that one came to is not told by what happened after it.
    const good = item.state === "ran" || item.atUtc !== null && item.atUtc === item.lastGoodAtUtc;
    put(item.atUtc, good ? "done" : item.state === "failed" && !item.missedSinceUtc ? "failed" : "seen");
    put(item.missedSinceUtc, item.state === "failed" ? "failed" : "missed");
  }
  if (item.nextAtUtc && Date.parse(item.nextAtUtc) > now) put(item.nextAtUtc, "ahead");
  return ticks.sort((a, b) => a.at - b.at);
}

/** The last times of a daily one that are over, oldest first. The service tells of no others. */
export function outsideRuns(item: OutsideRoutine, zone: Zone): Run[] {
  if (!zone) return [];
  return item.slots.flatMap(({ expectedAtUtc, state }) => {
    if (state === "waiting") return [];
    const at = Date.parse(expectedAtUtc), said = words[state];
    return [{ at, ran: squared[state], said, words: `${dateWords(dayOf(at, zone))} ${clockTime(at, zone)} ${said}` }];
  }).slice(-7);
}

/** How it stands now; where that cannot be told, why. */
export function outsideNow(item: OutsideRoutine): string {
  if (item.state === "unknown") return item.why ? `不知道：${whys[item.why]}` : "不知道";
  if (item.when.kind === "always") return item.state === "running" ? "开着" : item.state === "missed" ? "不在了" : words[item.state];
  return words[item.state];
}

/** When it was last seen, and last went well, where something says so. */
export function outsideLast(item: OutsideRoutine, zone: Zone, now: number): Array<[string, string]> {
  if (!zone) return [];
  return ([["上次看见", item.atUtc], ["上次跑成", item.lastGoodAtUtc]] as const).flatMap(([name, at]): Array<[string, string]> => at ? [[name, moment(at, zone, now)]] : []);
}

export function outsideNext(item: OutsideRoutine, zone: Zone, now: number): string {
  if (item.when.kind === "always") return item.state === "running" ? "开着" : item.state === "missed" ? "不在了" : "不知道";
  if (item.nextAtUtc) return nextWords(item.nextAtUtc, zone, now);
  // No next is named for one by the interval once its time has come.
  return item.state === "ran" || item.state === "seen" ? "到点了" : item.state === "unknown" ? "不知道" : words[item.state];
}

/** When it did not go well: since when nothing came of it, else the time of the day that failed, else the run that says so. */
const failedAt = (item: OutsideRoutine): string | null => item.missedSinceUtc ?? item.slots.findLast(slot => slot.state === "failed")?.expectedAtUtc ?? item.atUtc;

/** A daily one is looked at seven days back at most: a silence that reaches that edge may be older than what is said of it. */
const fromTheEdge = (item: OutsideRoutine, since: string): boolean =>
  // Had the time before been kept, it was seen at most a day back (25 hours when the clocks change).
  item.when.kind === "daily" && item.slots[0]?.expectedAtUtc === since && (item.atUtc === null || Date.parse(since) - Date.parse(item.atUtc) > DAY + 3_600_000);

/** Since a time before today, or with later times gone by too: said as a stretch, not as one time missed. */
const longer = (item: OutsideRoutine, since: string, zone: string, now: number): boolean => item.when.kind === "always" || dayOf(Date.parse(since), zone) !== dayOf(now, zone)
  || item.when.kind === "interval" && now - Date.parse(since) >= item.when.everyMinutes * 60_000;

function troubled(item: OutsideRoutine, zone: Zone, now: number): string {
  const what = item.state === "failed" ? "没跑成" : item.when.kind === "always" ? "不在了" : "该跑没跑", since = item.missedSinceUtc;
  if (!zone) return what;
  if (since && longer(item, since, zone, now)) return `${fromTheEdge(item, since) ? "至少" : ""}从 ${moment(since, zone, now)} 起${what}`;
  const at = item.state === "failed" ? failedAt(item) : since;
  return at ? `${moment(at, zone, now)} ${what}` : what;
}

export function outsideTroubles(items: readonly OutsideRoutine[], zone: Zone, now: number): Trouble[] {
  return items.filter(item => item.state === "failed" || item.state === "missed").map(item => ({ id: `outside:${item.id}`, words: `“${item.title}”${troubled(item, zone, now)}。` }));
}

/** What is wrong with the list the service reads them from. An older service says nothing of it, nor does an instance with no list. */
export function listNotes(outside: OutsideRoutines | undefined): string[] {
  if (!outside) return [];
  if (outside.list === "unreadable") return ["外面定时的清单读不懂，这里没列。"];
  return [
    ...outside.wrong ? [`清单里有 ${outside.wrong} 样写错了，没列。`] : [],
    ...outside.notListed.length ? [`铃叫到了清单上没有的时刻（${outside.notListed.join("、")}），清单可能没跟上。`] : [],
  ];
}

/** That nothing comes again is only said when everything was read and nothing was left out of the list. */
export const saysNothing = (complete: boolean, rows: number, outside: OutsideRoutines | undefined): boolean => complete && rows === 0 && listNotes(outside).length === 0;

/** Where it stands among the rows: one that is always there first, then by the interval, then by the time of day. */
export function outsidePlace(item: OutsideRoutine, zone: Zone): number[] {
  if (item.when.kind === "always") return [0, -1, 0];
  if (item.when.kind === "interval") return [0, 0, item.when.everyMinutes];
  const next = zone && item.nextAtUtc ? Date.parse(item.nextAtUtc) : null;
  return [0, 1, next === null ? DAY : next - midnightOf(next, zone!).getTime()];
}

export const outsideRow = (item: OutsideRoutine, zone: Zone, now: number): Row => ({
  id: `outside:${item.id}`, outside: true, title: item.title, how: [outsideWhen(item, zone).often, outsideWhen(item, zone).main].filter(Boolean).join(" "),
  band: false, ticks: outsideTicks(item, zone, now), often: item.when.kind === "interval" && item.when.everyMinutes < 24 * 60, runs: outsideRuns(item, zone), next: outsideNext(item, zone, now), resting: false, place: outsidePlace(item, zone),
});
