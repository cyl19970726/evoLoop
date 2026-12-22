// The send gate of the 群助手 harness (docs/architecture/group-assistant-harness.md §5.5): fixed rules over one message a group assistant wants
// to send to its group. Deterministic, no model: the same message with the same history always gets the same verdict.

export type GateRule = "too_long" | "error_code" | "repeat" | "answered_question" | "hollow";
export interface GateFinding { rule: GateRule; message: string }
export interface GateInput {
  text: string;
  /** A daily todo list may use up to 10 lines when the group had its list from the harness in the last 24 hours. */
  kind: "message" | "daily_todo"; dailyTodoAllowed: boolean;
  /** The group's last passed messages, newest first (the rule reads 3). */
  recent: readonly string[];
  /** The group's passed questions of the last 7 days, and whether the other side has written since each. */
  questions: ReadonlyArray<{ text: string; answeredSince: boolean }>;
  /** The practices that apply to the group. */
  practices: ReadonlyArray<{ text: string; keywords: readonly string[] }>;
}
export interface GateVerdict { verdict: "pass" | "blocked"; findings: GateFinding[]; isQuestion: boolean; withResult: boolean }

export const MAX_LINES = 5, DAILY_TODO_MAX_LINES = 10, REPEAT_SIMILARITY = 0.8, QUESTION_SIMILARITY = 0.6;

/** Without whitespace, punctuation and symbols, lower case: what two messages share once their wording noise is gone. */
export const normalize = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
const bigrams = (text: string): Set<string> => {
  const chars = Array.from(normalize(text)), out = new Set<string>();
  if (chars.length === 1) out.add(chars[0]!);
  for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i]! + chars[i + 1]!);
  return out;
};
/** Dice similarity of the two texts' character bigram sets, 0 to 1. */
export function similarity(a: string, b: string): number {
  const x = bigrams(a), y = bigrams(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared++;
  return (2 * shared) / (x.size + y.size);
}

const lines = (text: string): string[] => text.split(/\r?\n/).filter(line => line.trim());
/** Platform error codes and exception names the other side cannot act on: FORBIDDEN_X, TypeError, HTTP 403. */
export function errorCodes(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g))
    if (match[0].split("_").filter(part => /^[A-Z]+$/.test(part)).length >= 2) found.add(match[0]);
  for (const match of text.matchAll(/\b[A-Z][A-Za-z0-9]*(?:Error|Exception)\b/g)) found.add(match[0]);
  for (const match of text.matchAll(/\bHTTP[\s_-]?[1-5]\d\d\b/gi)) found.add(match[0]);
  return [...found];
}
export const isQuestion = (text: string): boolean => /[?？]/.test(text) || lines(text).some(line => /(吗|么)\s*$/.test(line.trim()));
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** Phrases that say only "we are on it". Longer first, so 正在处理 goes before 处理. */
const HOLLOW = ["正在处理", "正在核实", "正在查", "核实中", "处理中", "我看一下", "我看下", "看一下", "看下", "请稍等", "稍等", "请等", "等一下", "等等", "在查", "在核", "收到", "马上",
  "好的", "这边", "我们", "帮您", "帮你", "一下", "了", "啊", "哈", "呢", "哦", "嗯", "的", "好", "我", "您", "你", "中", "下"];
/** True when, without punctuation, the message is only "在查""请等" and the like, with no number, order or address in it. */
export function isHollow(text: string): boolean {
  if (/\d/.test(text) || EMAIL.test(text)) return false;
  let rest = normalize(text);
  if (!rest) return true;
  for (const phrase of HOLLOW) rest = rest.split(phrase).join("");
  return rest.length === 0;
}

export function judge(input: GateInput): GateVerdict {
  const findings: GateFinding[] = [];
  const count = lines(input.text).length;
  const limit = input.kind === "daily_todo" && input.dailyTodoAllowed ? DAILY_TODO_MAX_LINES : MAX_LINES;
  if (count > limit) findings.push({ rule: "too_long", message: `有 ${count} 行，超过 ${limit} 行：只留结论和对方要做的事，一件事一行。` });
  const codes = errorCodes(input.text);
  if (codes.length) findings.push({ rule: "error_code", message: `含对方看不懂的英文错误码 ${codes.slice(0, 3).join("、")}：说成对方能做的事（例如“这个号不能用，请换一个”）。` });
  const own = normalize(input.text);
  const repeated = input.recent.slice(0, 3).find(previous => normalize(previous) === own || similarity(previous, input.text) >= REPEAT_SIMILARITY);
  if (repeated !== undefined) findings.push({ rule: "repeat", message: `跟最近发过的一条几乎一样（「${Array.from(repeated).slice(0, 30).join("")}」）：没有新进展就不发，有进展就写进展。` });
  const question = isQuestion(input.text);
  if (question) {
    const asked = input.questions.find(q => q.answeredSince && similarity(q.text, input.text) >= QUESTION_SIMILARITY);
    if (asked) findings.push({ rule: "answered_question", message: `7 天内问过相近的问题（「${Array.from(asked.text).slice(0, 30).join("")}」），对方之后回过话：先读群里的回答，不再问。` });
    else {
      const text = input.text.toLowerCase();
      const known = input.practices.find(p => p.keywords.length > 0 && p.keywords.every(keyword => text.includes(keyword.toLowerCase())));
      if (known) findings.push({ rule: "answered_question", message: `做法本已经定了：「${Array.from(known.text).slice(0, 60).join("")}」：照做，不再问。` });
    }
  }
  const hollow = isHollow(input.text);
  if (hollow) findings.push({ rule: "hollow", message: "只有“在查”“请等”这类话：查到结果再发，或写清在等谁、什么时候给结果。" });
  const verdict = findings.length ? "blocked" : "pass";
  // Whether the text carries a result, whatever the verdict: a message sent while the gate only observes is counted by it too.
  const withResult = input.kind === "daily_todo" || (!hollow && (/\d/.test(input.text) || EMAIL.test(input.text)));
  return { verdict, findings, isQuestion: question, withResult };
}
