// 群里作答 (docs/product/decisions-and-authority.md): which open decision request a group message answers, and with what. A pure rule: the
// caller has already read the message from the group's own records and knows who wrote it; here nothing is guessed. A message that cannot be
// matched to exactly one request gets one 是指哪一条 question, never a pick; a bare letter is an option only of a request that offers options.

/** An open request of the speaker, created before the message was written. */
export interface GroupAnswerCandidate { id: string; subject: string; options: readonly string[]; createdAt: string }
/**
 * A 是指哪一条 question already asked in this group of this speaker and not yet settled: the requests it listed (still open) and the distinct
 * answers waiting on it. A reply that is only a short id takes the waiting answer only when there is exactly one.
 */
export interface PendingClarification { claimId: string; candidateIds: readonly string[]; answerTexts: readonly string[] }
export type GroupAnswerRefusal = "NOT_AN_ANSWER" | "NO_OPEN_REQUEST" | "NAMED_REQUEST_NOT_OPEN" | "REQUEST_MISMATCH" | "INVALID_REQUEST_REF" | "NO_ANSWER_TEXT"
  | "ANSWER_NOT_AN_OPTION" | "LETTER_WITHOUT_OPTIONS" | "PENDING_ANSWERS_DIFFER" | "MESSAGE_TIME_UNKNOWN";

/** Trailing punctuation, tildes, closing brackets, spaces, emoji (and their variation selector) and WeChat's [表情] tokens. */
const TRAILING = /(?:\s|[。.，,、!！~～…·)）\]】」』》]|\p{Extended_Pictographic}|\u{FE0F}|\u{200D}|\[[^[\]\s]{1,8}\])+$/u;
/**
 * X不X with X a real character (not 不 itself, 没, a space or punctuation), not after 不 (“不用不用” is a repeated no) and not followed by 都
 * (“要不要都行” answers).
 */
const A_NOT_A = /(?<!不)([^\s不没\p{P}\p{S}])不\1(?!都)/u;
/** 有没有, not inside 没有没有 (a firm no). */
const HAS_OR_NOT = /(?<!没)有没有/u;
/** Question words that ask without a question mark; 什么 not after 没 (“没什么” answers). */
const QUESTION_WORD = /啥|(?<!没)什么|怎么|为什么|哪/u;
/** Putting it off is not an answer either. */
const STALLING = /想想|等等|等一下|等会|再说|考虑一下/u;
/**
 * Whether a message asks back (or puts it off) instead of answering, judged strictly (stricter than the send gate's question rule, which is
 * about our own messages and stays as it is): a question mark anywhere; a line ending in 吗 or 么, or in 呢 not after 的 or 好 (“好的呢” answers),
 * once trailing punctuation, brackets, emoji and [表情] are gone (“可以吗。”“可以吗～”“可以吗[疑问]”“可以吗😂”“那B呢”); an A-not-A form
 * (行不行, 能不能, 要不要, 是不是, but not “不不不” or “要不要都行”); 有没有 (not “没有没有”); a question word (啥, 什么, 怎么, 为什么, 哪; not
 * “没什么”); stalling (想想, 等等, 再说). 吧 is an answer (“那就A吧”). Refusing is the safe side: a question never closes a request.
 */
export function asksBack(text: string): boolean {
  if (/[?？]/u.test(text)) return true;
  if (A_NOT_A.test(text) || HAS_OR_NOT.test(text) || QUESTION_WORD.test(text) || STALLING.test(text)) return true;
  return text.split(/\r?\n/u).some(line => {
    const bare = line.replace(TRAILING, "");
    return (/(吗|么)$/u.test(bare) && !/没什么$/u.test(bare)) || (/呢$/u.test(bare) && !/(的|好)呢$/u.test(bare));
  });
}
/**
 * An amount of money written in the text: a currency next to a number (PHP 1,234, USD 77, ¥44, 66元, 55 美元). A bare number is not money:
 * on the ops instance most request texts with digits carried only cursors, order ids, counts and dates, and those with a currency next to a
 * number were all real amounts.
 */
const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?`;
const CHINESE_NUMBER = "[一二两三四五六七八九十百千万]+";
const CODES = "USDT|USD|PHP|RMB|CNY|HKD|SGD|EUR|JPY|GBP";
const MONEY = new RegExp([
  // A currency code or sign before the number: PHP 1,234, USD77, US$5, €20, £15, ¥44, ₱500. The number ends there (not USD1234X, not CNY2024A).
  String.raw`(?:(?<![A-Za-z])(?:${CODES}|US\$)|[$¥￥₱€£])\s?${NUMBER}(?![A-Za-z0-9])`,
  // Philippine style P500 (three digits or more: P1, P2 are priorities, not pesos).
  String.raw`(?<![A-Za-z])P\s?\d{3,}[\d,]*(?:\.\d+)?(?![A-Za-z0-9])`,
  // A unit after the number: 66元 (not 元旦, 元素, 元组), 300块, 55 美元, 20$, 50刀, 200 pesos, 500円, 100USDT.
  String.raw`${NUMBER}\s?(?:元(?![旦素组])|块|美元|美金|比索|pesos?\b|刀|円|\$|(?:${CODES})(?![A-Za-z]))`,
  // A number in Chinese numerals with a unit: 三百元, 五十美元.
  String.raw`${CHINESE_NUMBER}(?:元(?![旦素组])|块|美元)`,
  // A labelled amount: 金额：300, 服务费: 50.
  String.raw`(?:金额|费用|价格|退款|服务费)[:：]\s*\d`,
].join("|"), "iu");
export const mentionsMoney = (text: string): boolean => MONEY.test(text);

export type GroupAnswerMatch =
  | { kind: "answer"; requestId: string; answer: string; resolves: PendingClarification | null }
  | { kind: "clarify"; candidateIds: string[]; answerText: string; question: string }
  | { kind: "refuse"; code: GroupAnswerRefusal; message: string };

const compact = (id: string): string => id.toLowerCase().replace(/-/g, "");
/**
 * The short id of each request: the first 8 hex digits of its id (as group notices already show them), longer only where two of the given
 * requests share those 8.
 */
export function shortIds(ids: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of ids) {
    const own = compact(id);
    let length = 8;
    while (length < own.length && ids.some(other => other !== id && compact(other).startsWith(own.slice(0, length)))) length++;
    out.set(id, own.slice(0, length));
  }
  return out;
}

/** Runs of hex digits (a UUID with its dashes is one) of at least 8, standing alone. */
export function idTokens(text: string): string[] {
  return [...text.matchAll(new RegExp(TOKEN.source, TOKEN.flags))].map(match => compact(match[0]));
}
const TOKEN = /(?<![0-9a-z])[0-9a-f](?:-?[0-9a-f]){7,31}(?![0-9a-z])/giu;
/**
 * Which of the candidates the text names by id (a prefix of 8 hex digits or more, or the whole id), what is left once those are taken out, and
 * whether it names an id that is none of them. `others` are the ids of the project's other requests (any state) that a token of the text is a
 * prefix of: a token naming one of those is never plain text, digits only or not. A run of digits that names no request at all is left in the
 * text: it is an order number or an amount.
 */
export function namedRequests(text: string, candidates: readonly Pick<GroupAnswerCandidate, "id">[], others: readonly string[] = []): { named: string[]; rest: string; unknown: boolean } {
  const named = new Set<string>();
  let unknown = false;
  const rest = text.replace(TOKEN, token => {
    const hex = compact(token);
    const hits = candidates.filter(candidate => compact(candidate.id).startsWith(hex));
    if (hits.length) { for (const hit of hits) named.add(hit.id); return " "; }
    if (!/^\d+$/.test(hex) || others.some(id => compact(id).startsWith(hex))) unknown = true;
    return token;
  });
  return { named: [...named], rest, unknown };
}

// Square brackets stay: they belong to WeChat's [表情] tokens, which clearAnswer takes off whole.
const EDGE = /^[\s，,。.、:：;；!！?？~～"“”'‘’()（）【】-]+|[\s，,。.、:：;；!！?？~～"“”'‘’()（）【】-]+$/gu;
/** The answer part of a message: without the ids it named, the punctuation around it, and a leading 选 / 选择 / 答. */
export function answerPart(rest: string): string {
  let part = rest.replace(/\s+/gu, " ").replace(EDGE, "");
  part = part.replace(/^(?:选择|选|答)\s*/u, "").replace(EDGE, "");
  return part;
}
const FULL_WIDTH = /[Ａ-Ｚａ-ｚ]/gu;
const letterIndex = (part: string): number | null => {
  const half = part.replace(FULL_WIDTH, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  return /^[A-Za-z]$/u.test(half) ? half.toUpperCase().charCodeAt(0) - 65 : null;
};
/** The option a short reply names: its letter (A for the first) or its whole text. Null: it names none of them. */
export function optionOf(part: string, options: readonly string[]): string | null {
  const index = letterIndex(part);
  if (index !== null) return options[index] ?? null;
  const same = (value: string) => value.replace(/\s+/gu, "").toLowerCase();
  return options.find(option => same(option) === same(part)) ?? null;
}

const QUESTION_ITEMS = 4;
const cut = (text: string, max: number): string => { const chars = Array.from(text.replace(/\s+/gu, " ").trim()); return chars.length <= max ? chars.join("") : chars.slice(0, max - 1).join("") + "…"; };
/**
 * The one question asked when the message fits several requests: their short ids, newest first, each with the start of its subject. At most
 * five lines, so the send gate lets it through; more requests are counted, not listed.
 */
export function clarificationQuestion(candidates: readonly GroupAnswerCandidate[]): string {
  const ordered = [...candidates].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  const short = shortIds(ordered.map(candidate => candidate.id));
  const more = ordered.length - QUESTION_ITEMS;
  return [`是指哪一条？请回短号，可以连答案一起回${more > 0 ? `（另有 ${more} 条没列出）` : ""}：`,
    ...ordered.slice(0, QUESTION_ITEMS).map(candidate => `${short.get(candidate.id)} ${cut(candidate.subject, 24)}`)].join("\n");
}

/** The clear answers a request without options takes; any other words answer nothing (不许猜). */
export const YES_WORDS = ["可以", "同意", "确认", "好", "好的", "行", "没问题", "就这样", "照办"] as const;
export const NO_WORDS = ["不行", "不同意", "不可以", "不用", "不要", "先别", "算了"] as const;
const repeated = (words: readonly string[]) => new RegExp(`^(${[...words].sort((a, b) => b.length - a.length).join("|")})\\1*$`, "u");
const YES = repeated(YES_WORDS), NO = repeated(NO_WORDS);
/** A leading form of address: “Leader：可以”, “老板，好的” is not (only a colon marks it). */
const ADDRESS = /^[^\s：:，,。!！?？]{1,12}[：:]\s*/u;
const PARTICLE = /[的了吧啊哈呢呀]$/u;
const SEPARATORS = /[\s，,。.、!！~～…·;；]+/u;
/**
 * Whether a whole reply is one clear yes or no: after a leading form of address, each part between punctuation, with trailing emoji, brackets
 * and particles (的 了 吧 啊 哈 呢 呀) taken off, is a whitelist word, possibly repeated (“好好好”“不用不用”), and all of them say the same thing
 * (“好的，可以” is yes; “好的，不用” and “可以，但是……” are nothing). Null: not a clear answer.
 */
export function clearAnswer(text: string): "yes" | "no" | null {
  const parts = text.replace(ADDRESS, "").split(SEPARATORS).map(piece => piece.replace(TRAILING, "")).filter(Boolean);
  if (!parts.length) return null;
  const said = parts.map(piece => {
    for (let word = piece; word; word = word.slice(0, -1)) {
      if (YES.test(word)) return "yes" as const;
      if (NO.test(word)) return "no" as const;
      if (!PARTICLE.test(word)) break;
    }
    return null;
  });
  return said.every(value => value === said[0]) ? said[0]! : null;
}
const NOT_CLEAR = "没有选项的请求只收明确的答复：请直接回“可以”或“不行”（有几条待答时带上短号），或在 evoLoop 里答。";

function settle(target: GroupAnswerCandidate, part: string): GroupAnswerMatch | { answer: string } {
  if (target.options.length) {
    const option = optionOf(part, target.options);
    if (option !== null) return { answer: option };
    // Yes or no maps only onto a request whose two options are themselves a clear yes and a clear no.
    const sides = target.options.length === 2 ? target.options.map(clearAnswer) : [];
    const said = part ? clearAnswer(part) : null;
    if (said && sides.includes("yes") && sides.includes("no")) return { answer: target.options[sides.indexOf(said)]! };
    return { kind: "refuse", code: part ? "ANSWER_NOT_AN_OPTION" : "NO_ANSWER_TEXT",
      message: part ? `「${cut(part, 20)}」不是这条请求的选项：要回选项的字母（A 是第一个）或选项原文。` : "这条消息没有答案，只有短号。" };
  }
  if (!part) return { kind: "refuse", code: "NO_ANSWER_TEXT", message: "这条消息没有答案，只有短号。" };
  if (letterIndex(part) !== null)
    return { kind: "refuse", code: "LETTER_WITHOUT_OPTIONS", message: `这条请求没有给选项，「${part}」这样的单个字母不算答复（Y、N 也一样）：请对方直接回“可以”或“不行”。` };
  if (!clearAnswer(part)) return { kind: "refuse", code: "NOT_AN_ANSWER", message: NOT_CLEAR };
  return { answer: Array.from(part).slice(0, 4000).join("") };
}

/**
 * What one group message answers. `candidates` are the speaker's open requests (created before the message, when its time is known);
 * `pending` is the 是指哪一条 still waiting in this group for this speaker; `requestRef` is what the recorder said it answers, checked, never used
 * to break a tie; `others` are the project's other request ids a token of the text names; `shown` are the candidates whose short id this group
 * was sent by the service's own records before the message; `timeKnown` is false when the message carries no time of its own.
 */
export function matchGroupAnswer(input: { text: string; candidates: readonly GroupAnswerCandidate[]; pending: PendingClarification | null; requestRef?: string | null;
  others?: readonly string[]; shown?: ReadonlySet<string>; timeKnown?: boolean }): GroupAnswerMatch {
  const { candidates, pending } = input;
  if (asksBack(input.text)) return { kind: "refuse", code: "NOT_AN_ANSWER", message: "这是一句问话，不是答复：请按问题回答，再报这条。" };
  const ref = input.requestRef === undefined || input.requestRef === null ? null : compact(input.requestRef.trim());
  if (ref !== null && !/^[0-9a-f]{8,32}$/u.test(ref)) return { kind: "refuse", code: "INVALID_REQUEST_REF", message: "--request 要写短号（8 位以上十六进制）或完整的请求编号。" };
  const { named, rest, unknown } = namedRequests(input.text, candidates, input.others ?? []);
  const part = answerPart(rest);
  if (unknown)
    return { kind: "refuse", code: "NAMED_REQUEST_NOT_OPEN", message: "消息里的短号不是这个人现在待答的请求（已答、已撤回、过期，或问的是别人）。" };
  const clarify = (among: readonly GroupAnswerCandidate[]): GroupAnswerMatch => {
    if (!part) return { kind: "refuse", code: "NO_ANSWER_TEXT", message: "这条消息没有答案，只有短号。" };
    // Words that answer none of them are refused at once: nobody is asked which one an unclear reply meant.
    if (!among.some(candidate => !("kind" in settle(candidate, part)))) return { kind: "refuse", code: "NOT_AN_ANSWER", message: NOT_CLEAR };
    return { kind: "clarify", candidateIds: among.map(candidate => candidate.id), answerText: part, question: clarificationQuestion(among) };
  };
  let target: GroupAnswerCandidate | null = null, resolves: PendingClarification | null = null, answerText = part;
  if (named.length > 1) return clarify(candidates.filter(candidate => named.includes(candidate.id)));
  if (named.length === 1) {
    target = candidates.find(candidate => candidate.id === named[0])!;
    // A reply to the question: the short id alone takes the answer that was waiting, only when one answer waits; with its own answer, that counts.
    if (pending && pending.candidateIds.includes(target.id)) {
      resolves = pending;
      if (!part) {
        if (pending.answerTexts.length !== 1)
          return { kind: "refuse", code: "PENDING_ANSWERS_DIFFER", message: "这个人等着的答复不止一种：请回“短号 + 答案”，例如“" + shortIds(candidates.map(c => c.id)).get(target.id) + " A”。" };
        answerText = pending.answerTexts[0]!;
      }
    }
  } else if (input.timeKnown === false) {
    return { kind: "refuse", code: "MESSAGE_TIME_UNKNOWN", message: "群记录里没有这条消息的发送时间，分不清它在请求之前还是之后：请对方带短号回复。" };
  } else if (!candidates.length) return { kind: "refuse", code: "NO_OPEN_REQUEST", message: "这个人现在没有待答的请求。" };
  // Only one open request, and this group was sent its short id: that one. Not sent here, or several: ask.
  else if (candidates.length === 1 && input.shown?.has(candidates[0]!.id)) target = candidates[0]!;
  else return clarify(candidates);
  if (ref !== null && !compact(target.id).startsWith(ref))
    return { kind: "refuse", code: "REQUEST_MISMATCH", message: `这条消息对上的是 ${shortIds(candidates.map(c => c.id)).get(target.id)}，不是 ${cut(input.requestRef!, 36)}。` };
  const settled = settle(target, answerText);
  if ("kind" in settled) return settled;
  return { kind: "answer", requestId: target.id, answer: settled.answer, resolves };
}
