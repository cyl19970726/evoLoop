/** What the service and its records say in codes, in words a person reads. */
import type { Failure } from "../../../shared/bridge";

/**
 * The service writes of Sessions, releases and interjections; the person reading is told of an agent and a button. Only what is shown is
 * reworded: nothing is decided by these words.
 */
const reworded: Array<[RegExp, string]> = [
  [/会话页/g, "工作台"], [/主会话/g, "对话"], [/换(一)?个会话/g, "换一段对话"], [/新会话/g, "新对话"], [/接手的会话/g, "接手的那边"], [/会话已经放行/g, "它可以接着做了"], [/要(你)?放行/g, "要你点“让它接着做”"],
  [/放行(这个|此)?会话/g, "让它接着做"], [/(此|这个|该|本)?会话/g, "它"], [/放行/g, "让它接着做"], [/插话/g, "这句话"],
];
export const inPlainWords = (words: string): string => reworded.reduce((said, [from, to]) => said.replace(from, to), words);

const refused: Record<string, string> = { VERSION_CONFLICT: "情况刚变了，看一眼再试", FORBIDDEN: "没有权限", NOT_FOUND: "它已经不在了" };
/** Why something was not taken: the service's sentence when it is in Chinese, else what its code means. */
export function refusalWords({ code, message }: Failure, otherwise = "服务没有收"): string {
  const words = message.replace(/^[A-Z][A-Z0-9_]{2,}\s*[:：]\s*/, "");
  return /[\u4e00-\u9fff]/.test(words) ? inPlainWords(words) : refused[code] ?? otherwise;
}

/** A name for who did something. The identity codes of agents and of the service itself are not names. */
export function personName(label: string, me: string): string {
  if (label === me) return "你";
  if (label.startsWith("worker-")) return "一个智能体";
  if (label.startsWith("system:")) return "系统";
  return /[0-9a-f]{8}-[0-9a-f]{4}/i.test(label) ? "另一个身份" : label;
}
