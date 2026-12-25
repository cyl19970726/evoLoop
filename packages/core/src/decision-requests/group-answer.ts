// 群里作答 (docs/product/decisions-and-authority.md): which open decision request a group message answers, and with what. A pure rule: the
// caller has already read the message from the group's own records and knows who wrote it; here nothing is guessed.
//
// The whole message is split into recognised pieces and nothing else. Nothing is taken off first (no forms of address, no brackets, no emoji,
// no particles, no quotes): one character that is not a piece means it is not an answer. The pieces:
//   1. at most one short id, at the start or at the end;
//   2. for a request without options, one word from a fixed list: a yes word, two yes words, or one no word;
//   3. for a request with options, its option letter or the option's text exactly;
//   4. between pieces, only whitespace (space, tab, newline, return, the ideographic space) and ， , 。 . ！ ! ～ ~; at the end, whitespace
//      and at most one of 。 . ！ ! ～ ~ (“可以……”“可以。。。”“好～～～” trail off and are not answers). Nothing before the first piece.
// A message that fits several requests gets one 是指哪一条 question, never a pick.

/** An open request of the speaker, created before the message was written. */
export interface GroupAnswerCandidate { id: string; subject: string; options: readonly string[]; createdAt: string }
/**
 * A 是指哪一条 question already asked in this group of this speaker and not yet settled: the requests it listed (still open) and the distinct
 * answers waiting on it. A reply that is only a short id takes the waiting answer only when there is exactly one.
 */
export interface PendingClarification { claimId: string; candidateIds: readonly string[]; answerTexts: readonly string[] }
export type GroupAnswerRefusal = "NOT_AN_ANSWER" | "QUESTION_NOT_ANSWER" | "NO_OPEN_REQUEST" | "NAMED_REQUEST_NOT_OPEN" | "REQUEST_MISMATCH"
  | "INVALID_REQUEST_REF" | "NO_ANSWER_TEXT" | "ANSWER_NOT_AN_OPTION" | "LETTER_WITHOUT_OPTIONS" | "PENDING_ANSWERS_DIFFER" | "MESSAGE_TIME_UNKNOWN";
export type GroupAnswerMatch =
  | { kind: "answer"; requestId: string; answer: string; resolves: PendingClarification | null }
  | { kind: "clarify"; candidateIds: string[]; answerText: string; question: string }
  /** `hint`: the one line the group may be sent about it (how to answer), when there is one; a question gets none. */
  | { kind: "refuse"; code: GroupAnswerRefusal; message: string; hint?: string };

/** The words a request without options takes, exactly as written. */
export const YES_WORDS = ["可以", "可以的", "同意", "确认", "好", "好的", "行", "没问题", "就这样", "照办"] as const;
export const NO_WORDS = ["不行", "不可以", "不同意", "不用", "不要", "先别", "算了"] as const;
/** The whitespace allowed: space, tab, newline, return, the ideographic space. Any other invisible character (NBSP, U+FEFF, U+2028) is noise. */
const SPACE = "[ \\t\\n\\r\\u3000]";
/** The only characters allowed between pieces. */
const SEPARATOR = "[ \\t\\n\\r\\u3000，,。.！!～~]";
/** The end of a message: whitespace, at most one closing mark, whitespace. */
const END = `${SPACE}*(?:[。.！!～~]${SPACE}*)?$`;
/** A short id: 8 to 32 hex digits, or a whole id with its dashes. */
const SHORT_ID = "[0-9A-Fa-f](?:-?[0-9A-Fa-f]){7,31}";
/** The whole message: an optional short id at the start, the answer, an optional short id at the end, separators between and after. */
const SHAPE = new RegExp(`^(?:(${SHORT_ID})${SEPARATOR}+)?(.*?)(?:${SEPARATOR}+(${SHORT_ID}))?${END}`, "su");
const ONLY_ID = new RegExp(`^(${SHORT_ID})${END}`, "u");
const TWO_YES = new RegExp(`^(${YES_WORDS.join("|")})${SEPARATOR}+(${YES_WORDS.join("|")})$`, "u");
const LETTER = /^[A-Za-z]$/u;
/** Two yes words and a separator: the longest answer a request without options takes. */
const LONGEST_WORDS = 2 * Math.max(...YES_WORDS.map(word => word.length)) + 2;
/** A message to a request without options is never longer than this. */
const MAX_FREE_MESSAGE = 200;

const compact = (id: string): string => id.toLowerCase().replace(/-/g, "");

/** The pieces of a message: its one short id (or null) and the rest between the pieces. Null: two short ids. */
export function messagePieces(text: string): { id: string | null; body: string } | null {
  const only = ONLY_ID.exec(text);
  if (only) return { id: compact(only[1]!), body: "" };
  const shape = SHAPE.exec(text);
  if (!shape) return null;
  const [, first, body, last] = shape;
  // Two short ids; or nothing but separators before a short id at the end (“。 0c0ffee1”): no piece may follow a separator at the start.
  if ((first && last) || (!body && last)) return null;
  return { id: first ? compact(first) : last ? compact(last) : null, body: body! };
}

/** What a body says to a request without options: yes, no, or nothing (not exactly a listed word, or two yes words). */
export function yesOrNo(body: string): "yes" | "no" | null {
  if ((YES_WORDS as readonly string[]).includes(body) || TWO_YES.test(body)) return "yes";
  if ((NO_WORDS as readonly string[]).includes(body)) return "no";
  return null;
}

/**
 * Whether a refused message looks like a question. It decides nothing about answering (exact pieces already refuse every question); it only
 * keeps the group from being sent a hint in reply to someone asking back.
 */
export const looksLikeQuestion = (text: string): boolean => /[?？]/u.test(text) || /[吗么呢][^\p{L}\p{N}]*$/u.test(text);

/**
 * An amount of money written in the text: a currency next to a number (PHP 1,234, USD 77, ¥44, 66元, 55 美元). A bare number is not money:
 * on the ops instance most request texts with digits carried only cursors, order ids, counts and dates, and those with a currency next to a
 * number were all real amounts. A few texts are still refused wrongly; the direction is safe (it only decides whether a request may be marked
 * routine, which is what lets it be answered in a group).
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

/**
 * The one line the group is sent when a reply answered nothing: how to answer these requests. With options among them, the short id and an
 * option letter (a 可以 would be refused again); otherwise 可以 or 不行.
 */
export function answerHint(candidates: readonly GroupAnswerCandidate[]): string {
  const withOptions = candidates.find(candidate => candidate.options.length);
  if (withOptions) return `这条没法记成答复：请回短号加选项字母，例如“${shortIds(candidates.map(candidate => candidate.id)).get(withOptions.id)} A”；也可以在 evoLoop 里答。`;
  return "这条没法记成答复：请直接回“可以”或“不行”，有几条待答时带上短号；也可以在 evoLoop 里答。";
}

const NOT_CLEAR = "没有选项的请求只收整句就是“可以”“同意”“不行”这类词的答复，前后不能多一个字：请对方直接回“可以”或“不行”，或在 evoLoop 里答。";

/** What a body answers to one request: its option, its yes or no word as written, or why not. */
function settle(target: GroupAnswerCandidate, body: string): GroupAnswerMatch | { answer: string } {
  if (!body) return { kind: "refuse", code: "NO_ANSWER_TEXT", message: "这条消息没有答案，只有短号。" };
  if (target.options.length) {
    // An option whose text is itself one letter: letters are taken only as option text, never by position (options B, A: “A” is A).
    if (LETTER.test(body) && !target.options.some(option => LETTER.test(option))) {
      const option = target.options[body.toUpperCase().charCodeAt(0) - 65];
      if (option !== undefined) return { answer: option };
    } else if (target.options.includes(body)) return { answer: body };
    return { kind: "refuse", code: "ANSWER_NOT_AN_OPTION", message: `「${cut(body, 20)}」不是这条请求的选项：要回选项的字母（A 是第一个）或选项原文，一字不差。` };
  }
  if (LETTER.test(body))
    return { kind: "refuse", code: "LETTER_WITHOUT_OPTIONS", message: `这条请求没有给选项，「${body}」这样的单个字母不算答复（Y、N 也一样）：请对方直接回“可以”或“不行”。` };
  if (!yesOrNo(body)) return { kind: "refuse", code: "NOT_AN_ANSWER", message: NOT_CLEAR };
  return { answer: body };
}

/**
 * What one group message answers. `candidates` are the speaker's open requests (created before the message, when its time is known);
 * `pending` is the 是指哪一条 still waiting in this group for this speaker; `requestRef` is what the recorder said it answers, checked, never used
 * to break a tie; `shown` are the candidates whose short id this group was sent by the service's own records before the message; `timeKnown`
 * is false when the message carries no time of its own. A refusal of a message that tried to answer carries the hint for the group; a question
 * carries none and is refused as QUESTION_NOT_ANSWER.
 */
export function matchGroupAnswer(input: { text: string; candidates: readonly GroupAnswerCandidate[]; pending: PendingClarification | null; requestRef?: string | null;
  shown?: ReadonlySet<string>; timeKnown?: boolean }): GroupAnswerMatch {
  const match = matchPieces(input);
  if (match.kind !== "refuse" || !["NOT_AN_ANSWER", "ANSWER_NOT_AN_OPTION", "LETTER_WITHOUT_OPTIONS"].includes(match.code)) return match;
  if (looksLikeQuestion(input.text)) return { kind: "refuse", code: "QUESTION_NOT_ANSWER", message: "这是一句问话，不是答复：等对方答了再报。" };
  return input.candidates.length ? { ...match, hint: answerHint(input.candidates) } : match;
}

function matchPieces(input: { text: string; candidates: readonly GroupAnswerCandidate[]; pending: PendingClarification | null; requestRef?: string | null;
  shown?: ReadonlySet<string>; timeKnown?: boolean }): GroupAnswerMatch {
  const { candidates, pending } = input;
  // Longer than any answer could be (the longest option, or two yes words, with a whole id and a little room): no answer, before any parsing.
  const longest = Math.max(0, ...candidates.flatMap(candidate => candidate.options.map(option => option.length)));
  if (input.text.length > Math.min(candidates.some(candidate => candidate.options.length) ? Infinity : MAX_FREE_MESSAGE, Math.max(longest, LONGEST_WORDS) + 36 + 12))
    return { kind: "refuse", code: "NOT_AN_ANSWER", message: NOT_CLEAR };
  const ref = input.requestRef === undefined || input.requestRef === null ? null : compact(input.requestRef.trim());
  if (ref !== null && !/^[0-9a-f]{8,32}$/u.test(ref)) return { kind: "refuse", code: "INVALID_REQUEST_REF", message: "--request 要写短号（8 位以上十六进制）或完整的请求编号。" };
  const pieces = messagePieces(input.text);
  if (!pieces) return { kind: "refuse", code: "NOT_AN_ANSWER", message: NOT_CLEAR };
  const { id, body } = pieces;
  const clarify = (among: readonly GroupAnswerCandidate[]): GroupAnswerMatch => {
    if (!body) return { kind: "refuse", code: "NO_ANSWER_TEXT", message: "这条消息没有答案，只有短号。" };
    // Words that answer none of them are refused at once: nobody is asked which one an unclear reply meant.
    const answering = among.map(candidate => settle(candidate, body));
    if (!answering.some(result => !("kind" in result))) return answering.find(result => "kind" in result) as GroupAnswerMatch;
    return { kind: "clarify", candidateIds: among.map(candidate => candidate.id), answerText: body, question: clarificationQuestion(among) };
  };
  let target: GroupAnswerCandidate | null = null, resolves: PendingClarification | null = null, answerText = body;
  if (id !== null) {
    const named = candidates.filter(candidate => compact(candidate.id).startsWith(id));
    if (!named.length) return { kind: "refuse", code: "NAMED_REQUEST_NOT_OPEN", message: "消息里的短号不是这个人现在待答的请求（已答、已撤回、过期，或问的是别人）。" };
    if (named.length > 1) return clarify(named);
    target = named[0]!;
    // A reply to the question: the short id alone takes the answer that was waiting, only when one answer waits; with its own answer, that counts.
    if (pending && pending.candidateIds.includes(target.id)) {
      resolves = pending;
      if (!body) {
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
