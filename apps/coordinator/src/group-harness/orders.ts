// Orders of the 群助手 harness (docs/architecture/group-assistant-harness.md §5.4): which step each order is at and for how long, the reminders
// the machine owes the group assistant, and the daily todo list. Pure functions; the pump and the context call them.
import type { GroupOrder, OrderReminder, OrderResult } from "@evoloop/adapter-postgres/group-harness";
import type { TurnFacts } from "./recognize.js";

/** The platform results of one Turn that name an order, in the order they were printed. The step is the platform's, else the operation. */
export function orderResults(facts: TurnFacts): OrderResult[] {
  return facts.platform.filter(result => result.orderRef).map(result => ({ orderRef: result.orderRef!, ok: result.ok, code: result.code,
    accountRef: result.accountRef, step: result.step ?? result.operation }));
}

/** The local date (YYYY-MM-DD) and minutes since local midnight of one instant in one IANA time zone. */
export function localClock(at: string, timeZone: string): { day: string; minutes: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}
/** "10:00" as minutes since midnight. */
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
/** A short local time for a message: 12-21 15:00. */
export function localShort(at: string, timeZone: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(at)).map(part => [part.type, part.value]));
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
/** How long, in words: 26 小时, 3 天 2 小时, 40 分钟. */
export function durationText(fromIso: string, toIso: string): string {
  const minutes = Math.max(0, Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 60_000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} 小时`;
  return `${Math.floor(hours / 24)} 天${hours % 24 ? ` ${hours % 24} 小时` : ""}`;
}
const waitingText = (order: GroupOrder): string => order.waitingOn === "them" ? "等对方" : order.waitingOn === "us" ? "等我们" : "未标等谁";

export function stalledText(order: GroupOrder, now: string, timeZone: string): string {
  return `单 ${order.orderRef} 已 ${durationText(order.lastProgressAt, now)}没有进展（${order.step ? `卡在「${order.step}」，` : ""}${waitingText(order)}；上次进展 ${localShort(order.lastProgressAt, timeZone)}）：本轮推一下，或问清卡在哪并用 group order set 记下。`;
}
/** The message that wakes the group assistant when an agreed reminder time has come. */
export function remindAtMessage(order: GroupOrder, groupLabel: string, timeZone: string): string {
  return [
    `【约定的提醒到点 · ${groupLabel}】单 ${order.orderRef}：约定 ${localShort(order.remindAt!, timeZone)} 提醒对方，现在到了。`,
    `要提醒的事：${order.remindNote ?? "（没有备注，按这单卡住的步骤提醒）"}${order.step ? `；这单卡在「${order.step}」，已 ${durationText(order.stepSince, order.remindAt!)}` : ""}。`,
    `请现在在群里提醒对方。之后用 evoloop group order set ${order.orderRef} --group ${order.groupId} --remind-at <下次时间>（或 --remind-at none）更新；办完用 group order done。`,
  ].join("\n");
}

/** The lines of the reminders a Turn's context carries. */
export function reminderLines(reminders: readonly OrderReminder[]): string[] {
  return reminders.length ? [`单子提醒（机器按记录算的，本轮处理）：`, ...reminders.map(r => `- ${r.text}`)] : [];
}

/**
 * The daily todo list of one group: the open orders, the longest stuck first, at most `limit`, split by who has to act. The data, not the group
 * message: the group assistant writes the message through the send rules.
 */
export function dailyTodoMessage(input: { groupLabel: string; groupId: string; day: string; orders: readonly GroupOrder[]; now: string; timeZone: string; limit: number }): { text: string | null; listed: number } {
  const open = input.orders.filter(order => order.state === "open").sort((a, b) => a.stepSince.localeCompare(b.stepSince) || a.orderRef.localeCompare(b.orderRef));
  if (!open.length) return { text: null, listed: 0 };
  const listed = open.slice(0, input.limit);
  const line = (order: GroupOrder) => `- ${order.orderRef}｜${order.step ? `卡在「${order.step}」` : "步骤未记"}｜已 ${durationText(order.stepSince, input.now)}｜下次提醒 ${order.remindAt ? localShort(order.remindAt, input.timeZone) : "未约"}`;
  const them = listed.filter(order => order.waitingOn === "them"), us = listed.filter(order => order.waitingOn !== "them");
  const text = [
    `【${input.day.slice(5)} 10:00 待办单 · ${input.groupLabel}】机器按单子记录整理：本群 ${open.length} 单没办完${open.length > listed.length ? `，下面是卡得最久的 ${listed.length} 单` : ""}。`,
    "请核对后整理成一条群消息发出（标题一行，每单一行，不超过 10 行）；已办完的先用 evoloop group order done 结束，不要发给对方。",
    ...(them.length ? ["等对方做：", ...them.map(line)] : []),
    ...(us.length ? ["等我们做（含未标等谁的）：", ...us.map(line)] : []),
    `全量：evoloop group orders --group ${input.groupId}`,
  ].join("\n");
  return { text, listed: listed.length };
}
