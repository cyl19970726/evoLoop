// The project's working identities as a reader says them (需求会话, 独立验收会话 …), and titles with those English names put into words, for
// every page that writes who wrote or did something. The one table: 今天 (shared/readerText.ts), 任务, 任务列表, 目标与里程碑 and 文档 all read it.
// An identity this map does not know is never written out: the page says it plainly and keeps the raw value in 排查信息.
import { actorKind } from "./actorPresentation";

export const dutyNames: Readonly<Record<string, string>> = {
  leader: "项目负责人", lead: "项目负责人", requirements: "需求会话", "dev-impl": "功能开发会话", "dev-impl-hard": "疑难开发会话",
  "dev-check": "独立验收会话", staffing: "分工会话", evocation: "复盘会话", user: "使用者",
};
// Longest first, so dev-impl-hard is not read as dev-impl.
const known = Object.keys(dutyNames).sort((a, b) => b.length - a.length);
// In running text `lead` is an English word, so only the full names are put into words there.
const inText = known.filter(name => name !== "lead");
const pattern = new RegExp(`(?<![\\w-])(?:${inText.join("|")})(?![\\w-])`, "giu");
const said = [...new Set(Object.values(dutyNames))].join("|");
const spaces = new RegExp(`(?<=\\p{Script=Han})\\s+(?=${said})|(?<=${said})\\s+(?=\\p{Script=Han})`, "gu");

/**
 * Who an actor is, in words: 你 for the reader, the duty's name for a working identity (also one written with a suffix, `dev-check-claude`),
 * 日程 for a schedule, 自动执行方 for a run's credential; anything else 未登记名称的身份 (a Chinese account name stays as written).
 */
export function dutyName(actorId: string | null | undefined, me?: string): string | null {
  const value = actorId?.trim() ?? "";
  const kind = actorKind(value, me);
  if (kind === "missing") return null;
  if (kind === "me") return "你";
  if (kind === "worker") return "自动执行方";
  if (kind === "schedule") return "日程";
  const lower = value.toLowerCase();
  const name = known.find(key => lower === key || lower.startsWith(`${key}-`) || lower.startsWith(`${key}:`) || lower.startsWith(`${key}_`));
  if (name) return dutyNames[name]!;
  return kind === "account" && /\p{Script=Han}/u.test(value) ? value : "未登记名称的身份";
}

// Leader with a capital is the product's own word and the name the agent and its duty carry (“Leader 每日排程对账”, the bar above every page):
// it stays as written, so a title reads the same on every page and a search for what the page shows finds it. The account `leader` is 项目负责人.
const keptAsWritten = (name: string) => name.toLowerCase() === "leader" && name !== "leader";

/**
 * A title or line with the working identities' names put into words (“让 User 实际用一遍” → “让使用者实际用一遍”, “leader 登记” →
 * “项目负责人登记”; “Leader 每日排程对账” stays): the one rule every page reads a title by, so the same task is called the same thing everywhere.
 */
export function plainNames(text: string | null | undefined): string {
  // 需求身份 is what older pages called the requirements identity; texts written then still say it.
  return (text ?? "").replace(pattern, name => keptAsWritten(name) ? name : dutyNames[name.toLowerCase()] ?? name)
    .replace(/需求身份/gu, dutyNames.requirements!).replace(spaces, "");
}
