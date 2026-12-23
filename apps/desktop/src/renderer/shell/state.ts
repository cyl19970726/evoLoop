import type { ProjectSessionState } from "@evoloop/contracts/project-events";

/** A Session's state in the words and colours of the canvas. */
export const sessionStates: Record<ProjectSessionState, { word: string; dot: string }> = {
  working: { word: "运行中", dot: "bg-running" },
  idle: { word: "空闲", dot: "bg-idle" },
  starting: { word: "启动中", dot: "bg-idle" },
  blocked: { word: "卡住", dot: "bg-destructive" },
  unknown: { word: "待核对", dot: "bg-warning" },
  closed: { word: "已关闭", dot: "bg-idle" },
};
export const waitingForYou = { word: "等你", dot: "bg-warning" };

/** 14:02 today, 12月23日 14:02 otherwise; Beijing time, as everywhere in evoLoop. */
export function readTime(iso: string, now = new Date()): string {
  const day = (date: Date) => date.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric" });
  const at = new Date(iso), time = at.toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false });
  return day(at) === day(now) ? time : `${day(at)} ${time}`;
}
