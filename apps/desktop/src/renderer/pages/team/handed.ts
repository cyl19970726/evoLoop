/** What one line of 协作 says: what is waited for, how long, and what was written on how it is seen to. */
import { readTime } from "../../../shared/day";
import { placeNames } from "../../../shared/goal-map";
import { nobodyTries, undoneWords, type Item } from "../../../shared/steps";
import type { seenTo } from "../../../shared/team-day";
import { stopWords } from "../../../shared/waiting";
import { duration } from "../agent/rows";
import type { Who } from "./Face";

const minute = 60_000;
/** To the minute; from a day on, in days. */
export function waitedFor(ms: number): string {
  if (ms < minute) return "不到 1 分钟";
  return ms < 24 * 60 * minute ? duration(Math.floor(ms / minute) * minute) : `${Math.floor(ms / (24 * 60 * minute))} 天`;
}

/** How long it waits. Null: not told since when, or it is no wait: before its day, or on it, what is to be used is none. */
export const waitedMs = (item: Item, long: boolean, now: number): number | null => item.since && (long || item.yours || item.waits !== "use") ? Math.max(0, now - Date.parse(item.since)) : null;
/**
 * Over the opened one: that it waits, or what is done with it, and how long. Of what others are at it is told since when it lay there, not since when they
 * are at it. `day`: not read to its end or not again, what only its Turns tell is not said, as in the lines under it (`standing`).
 */
export function longWords(item: Item, words: string, ms: number | null, day: { whole: boolean } | null): string {
  // It is to be made again; for how long who has it stands still is said where that is said.
  if (words === sentBack && !item.going) return item.stop || ms === null ? words : `${words}，${/^\d/.test(waitedFor(ms)) ? "等了 " : "等了"}${waitedFor(ms)}`;
  if (item.stop && item.back || item.halted) return words;
  if (item.going && !item.stop && item.waits !== "work") return item.byTurns && !item.back && day && !day.whole ? "" : words;
  const what = item.stop ? "停了" : item.going ? words : item.waits === "use" && !item.yours ? "过了" : "等了";
  if (ms === null) return item.stop ? "停住了" : item.going ? words : "";
  const long = waitedFor(ms);
  return /^\d/.test(long) ? `${what} ${long}` : `${what}${item.going ? "，" : ""}${long}`;
}

/** When it is looked at again. `fresh`: what was written was read just now, so past its time nothing newer was. */
export function againWords(at: string, zone: string, now: number, fresh: boolean): string {
  const later = Date.parse(at) > now;
  return `${later ? "" : "说好 "}${readTime(at, zone, now)} 再看${later || !fresh ? "" : "，还没有新的"}`;
}
/** `by`: the name of who wrote it. */
export const followWords = (seen: NonNullable<ReturnType<typeof seenTo>>, by: string | null, zone: string | null, now: number, fresh: boolean): string =>
  `${by ? `${by}：` : ""}${seen.what}${seen.again && zone ? `，${againWords(seen.again, zone, now, fresh)}` : ""}`;

const held = { ended: "等的那件结束了", basis: "等依据复核", reworded: "改过了，等重派", quota: "额度用完了", refresh: "等刷新", release: "等发布", migration: "等迁移", config_restart: "等改配置并重启" } as const;
/**
 * Of what was sent back and nobody is at, what is said before that: somebody's answer or check, what holds it, a person who was given it by hand; and that nobody can tell
 * whether it is being made just now, for then it is not left lying.
 */
export const besides = ({ waits, person, stop }: Item): boolean => waits === "unsure" || !stop && (["held", "answer", "check"].includes(waits) || !!person && (waits === "take" || waits === "turn"));
export { nobodyTries };
/** As the goal map and the page of the Task call it. Somebody at it again, it is in the colour of what goes on; nobody, in red. */
export const sentBack = placeNames.rework;
/** `to`: whom it waits for, and how they are called in a sentence; null: nobody is named. `titleOf`: the Task it waits for, where the service gives no title. `late`: it waits too long. */
export function waitWords(item: Item, to: Pick<Who, "name" | "it"> | null, titleOf: (id: string) => string | undefined, late: boolean): string {
  const { waits, task } = item, it = to?.it ?? "对方";
  // What was sent back is to be made again, whether who has it goes on or stands still: that they do is said beside their name.
  if (item.stop && !item.back) return stopWords(item.stop.cause);
  if (item.halted) return stopWords(null);
  if (item.yours) return item.asked ? "等你定" : item.step === "试" ? "等你试" : waits === "use" ? "等你去用" : "等你定";
  if (task) {
    const title = task.title ?? titleOf(task.id), name = title ? `“${title}”` : "另一件任务";
    return task.over === "cancelled" ? `${name}取消了` : task.over === "done" ? `${name}关了，没办成` : `等${name}`;
  }
  // Till it is handed over anew, whoever has it by now, or nobody. What else it waits for is said first, as on the goal map.
  if (item.back && (item.going || !besides(item))) return sentBack;
  if (item.going && waits !== "try") return waits === "take" ? "正在看" : "正在做";
  switch (waits) {
    case "assign": return item.step === "写清" ? "还没派人" : "等派人";
    case "take": return `等${it}接`;
    case "turn": return item.place ? `排在第 ${item.place} 个` : item.step === "写清" ? `等${it}开工` : `在${it}手上`;
    case "unsure": return "说不准做没做完";
    case "hand": return "跑完没交";
    case "again": return undoneWords(item.why === "unsound" ? "check" : item.why === "redo" ? "redo" : "broke");
    case "lead": return undoneWords(item.why === "stuck" ? "stuck" : "merged", to?.name);
    case "try": return item.going ? "正在试" : to ? `等${to.name ?? it}试` : nobodyTries;
    case "release": return "试过了，等上线";
    case "close": return "试过了，等关掉";
    case "use": return !item.since ? "还没约谁用" : late ? "过了说好的那天" : "还没到说好的那天";
    case "check": return `等${it}核对`;
    case "answer": return `等${it}回答`;
    default: return item.why && item.why !== "unsound" && item.why !== "redo" && item.why !== "merged" && item.why !== "stuck" ? held[item.why] : "停在队里";
  }
}
