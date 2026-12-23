/** What the service and its records say in codes, in words a person reads. */
import type { Failure } from "../../../shared/bridge";

const refused: Record<string, string> = { VERSION_CONFLICT: "情况刚变了，看一眼再试", FORBIDDEN: "没有权限", NOT_FOUND: "它已经不在了" };
/** Why something was not taken: the service's sentence when it is in Chinese, else what its code means. */
export function refusalWords({ code, message }: Failure, otherwise = "服务没有收"): string {
  const words = message.replace(/^[A-Z][A-Z0-9_]{2,}\s*[:：]\s*/, "");
  return /[\u4e00-\u9fff]/.test(words) ? words : refused[code] ?? otherwise;
}

/** A name for who did something. The identity codes of agents and of the service itself are not names. */
export function personName(label: string, me: string): string {
  if (label === me) return "你";
  if (label.startsWith("worker-")) return "一个智能体";
  if (label.startsWith("system:")) return "系统";
  return /[0-9a-f]{8}-[0-9a-f]{4}/i.test(label) ? "另一个身份" : label;
}
