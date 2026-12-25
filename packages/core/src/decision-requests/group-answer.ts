// 群里作答 (docs/product/decisions-and-authority.md): which open decision request a group message answers, and with what. A pure rule: the
// caller has already read the message from the group's own records and knows who wrote it; here nothing is guessed. A message that cannot be
// matched to exactly one request gets one 是指哪一条 question, never a pick; a bare letter is an option only of a request that offers options.

/** An open request of the speaker, created before the message was written. */
export interface GroupAnswerCandidate { id: string; subject: string; options: readonly string[]; createdAt: string }
/** A 是指哪一条 question already asked in this group of this speaker and not yet settled: its candidates and the answer waiting for a target. */
export interface PendingClarification { claimId: string; candidateIds: readonly string[]; answerText: string }
export type GroupAnswerRefusal = "NO_OPEN_REQUEST" | "NAMED_REQUEST_NOT_OPEN" | "REQUEST_MISMATCH" | "NO_ANSWER_TEXT" | "ANSWER_NOT_AN_OPTION" | "LETTER_WITHOUT_OPTIONS";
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
const TOKEN = /(?<![0-9a-z])[0-9a-f](?:-?[0-9a-f]){7,31}(?![0-9a-z])/giu;
/**
 * Which of the candidates the text names by id (a prefix of 8 hex digits or more, or the whole id), what is left once those are taken out, and
 * whether it names an id that is none of them. A run of digits only that names no candidate is left in the text: it is an order number or an
 * amount, not a request.
 */
export function namedRequests(text: string, candidates: readonly Pick<GroupAnswerCandidate, "id">[]): { named: string[]; rest: string; unknown: boolean } {
  const named = new Set<string>();
  let unknown = false;
  const rest = text.replace(TOKEN, token => {
    const hex = compact(token);
    const hits = candidates.filter(candidate => compact(candidate.id).startsWith(hex));
    if (hits.length) { for (const hit of hits) named.add(hit.id); return " "; }
    if (!/^\d+$/.test(hex)) unknown = true;
    return token;
  });
  return { named: [...named], rest, unknown };
}

const EDGE = /^[\s，,。.、:：;；!！?？~～"“”'‘’()（）【】\[\]-]+|[\s，,。.、:：;；!！?？~～"“”'‘’()（）【】\[\]-]+$/gu;
/** The answer part of a message: without the ids it named, the punctuation around it, and a leading 选 / 选择 / 答. */
export function answerPart(rest: string): string {
  let part = rest.replace(/\s+/gu, " ").replace(EDGE, "");
  part = part.replace(/^(?:选择|选|答)\s*/u, "").replace(EDGE, "");
  return part;
}
const FULL_WIDTH = /[Ａ-Ｚａ-ｚ]/gu;
const letterIndex = (part: string): number | null => {
  const half = part.replace(FULL_WIDTH, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  return /^[A-Ja-j]$/u.test(half) ? half.toUpperCase().charCodeAt(0) - 65 : null;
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
  return [`是指哪一条？请回短号，可以连答案一起回${more > 0 ? `（另有 ${more} 条没列出，也可以回它们的短号）` : ""}：`,
    ...ordered.slice(0, QUESTION_ITEMS).map(candidate => `${short.get(candidate.id)} ${cut(candidate.subject, 24)}`)].join("\n");
}

function settle(target: GroupAnswerCandidate, part: string): GroupAnswerMatch | { answer: string } {
  if (target.options.length) {
    const option = optionOf(part, target.options);
    if (option === null) return { kind: "refuse", code: part ? "ANSWER_NOT_AN_OPTION" : "NO_ANSWER_TEXT",
      message: part ? `「${cut(part, 20)}」不是这条请求的选项：要回选项的字母（A 是第一个）或选项原文。` : "这条消息没有答案，只有短号。" };
    return { answer: option };
  }
  if (!part) return { kind: "refuse", code: "NO_ANSWER_TEXT", message: "这条消息没有答案，只有短号。" };
  if (letterIndex(part) !== null)
    return { kind: "refuse", code: "LETTER_WITHOUT_OPTIONS", message: `这条请求没有给选项，「${part}」对不上任何一项：请回完整的答复。` };
  return { answer: Array.from(part).slice(0, 4000).join("") };
}

/**
 * What one group message answers. `candidates` are the speaker's open requests created before the message; `pending` is the 是指哪一条 still
 * waiting in this group for this speaker; `requestRef` is what the recorder said it answers, checked, never used to break a tie.
 */
export function matchGroupAnswer(input: { text: string; candidates: readonly GroupAnswerCandidate[]; pending: PendingClarification | null; requestRef?: string | null }): GroupAnswerMatch {
  const { candidates, pending } = input;
  const { named, rest, unknown } = namedRequests(input.text, candidates);
  const part = answerPart(rest);
  if (unknown && !named.length)
    return { kind: "refuse", code: "NAMED_REQUEST_NOT_OPEN", message: "消息里的短号不是这个人现在待答的请求（已答、已撤回、过期，或问的是别人）。" };
  const clarify = (among: readonly GroupAnswerCandidate[]): GroupAnswerMatch => part
    ? { kind: "clarify", candidateIds: among.map(candidate => candidate.id), answerText: part, question: clarificationQuestion(among) }
    : { kind: "refuse", code: "NO_ANSWER_TEXT", message: "这条消息没有答案，只有短号。" };
  let target: GroupAnswerCandidate | null = null, resolves: PendingClarification | null = null, answerText = part;
  if (named.length > 1) return clarify(candidates.filter(candidate => named.includes(candidate.id)));
  if (named.length === 1) {
    target = candidates.find(candidate => candidate.id === named[0])!;
    // A reply to the question: the short id alone takes the answer that was waiting; with its own answer, that one counts.
    if (pending && pending.candidateIds.includes(target.id)) { resolves = pending; if (!part) answerText = pending.answerText; }
  } else if (!candidates.length) return { kind: "refuse", code: "NO_OPEN_REQUEST", message: "这个人现在没有待答的请求。" };
  else if (candidates.length === 1) target = candidates[0]!;
  else return clarify(candidates);
  const ref = input.requestRef?.trim();
  if (ref && !compact(target.id).startsWith(compact(ref)))
    return { kind: "refuse", code: "REQUEST_MISMATCH", message: `这条消息对上的是 ${shortIds(candidates.map(c => c.id)).get(target.id)}，不是 ${cut(ref, 36)}。` };
  const settled = settle(target, answerText);
  if ("kind" in settled) return settled;
  return { kind: "answer", requestId: target.id, answer: settled.answer, resolves };
}
