// What a group of people chatting needs besides: people hand over an account in pieces, one message after the other, and call a password by many names.
// Only `maskAmong` and what goes with it ask here; what is covered in this machine's own records does not depend on it.

import { couldBe, nearSpans, SPEAKS, type Reach } from "./nearby.js";
import { ADDRESS, saidWords, type Span } from "./passwords.js";

/** More names for a password, too short or too common elsewhere to go by. */
const ALSO = "(?<![A-Za-z\\d]|(?<![\\w@.-])\\d{1,4}(?:\\.\\d+)?[ \\t])mm(?![A-Za-z]|[ \\t]*(?:[你您]好|们|在[吗么]|[早晚](?:安|上好)))|(?<![A-Za-z\\d])(?:pwd|2fa)(?![A-Za-z])|密[马匙]|秘码|蜜码|登[录陆]码|暗号|密保|🔑|🔐|(?<=[账帐号][^\\n]{1,30})(?<![保加解秘私机严])密(?![集切封度])";
const SAYS = new RegExp(ALSO, "i"), ACCOUNT = /账号|帐号|账户|用户名|(?<![A-Za-z])accounts?(?![A-Za-z])|user[ _-]?name/i;
/** One of these is in a message, in Chinese or English, from which a password is learned: for a database to pick by, whatever case it is in. */
export const TELLS = "@|密|码|碼|口令|暗号|🔑|🔐|pass|pwd|pw|mm|pin|2fa|cred|login|auth|token|secret";
const TELLING = new RegExp(TELLS, "i");

const NAMES = "chatgpt|gpt|openai|codex|claude|opus|sonnet|haiku|fable|gemini|grok|kimi|qwen|deepseek|cursor|copilot|pro|plus|max|team|mini|ultra|air|sol|lite|turbo|high|medium|low|preview|thinking|code|iphone|ipad|ios|macos|macbook|windows|win|android|chrome|office|debian|ubuntu|whatsapp|telegram|discord|youtube|netflix|spotify|beta|alpha|visa|usdt|usdc|usd|rmb|cny|vip|api";
// Each sign can be taken in one way only, or a long word of digits and letters in turn would be tried in as many ways as there are.
/** Put together of nothing but the names of models, plans, devices and money, and short numbers: Pro20x, GPT-5.6-Sol, 100USDT. */
const CALLED = new RegExp(`^(?=.*(?:${NAMES}|k\\d))(?:${NAMES}|\\d{1,4}(?!\\d)|(?<=\\d)[xkbdmh](?![a-z])|(?<!\\d)[kv](?=\\d)|[-_.+*/])+[?!~]*$`, "i");
export const called = (word: string): boolean => CALLED.test(word);

/** How far what is said in these, and in the message itself, reaches in it: all over, as people write short. */
export const reachIn = (texts: readonly string[]): Reach => [texts.some(text => SPEAKS(text) || SAYS.test(text)) ? Infinity : 0, texts.some(text => ADDRESS.test(text) || ACCOUNT.test(text)) ? Infinity : 0];
/** Whatever could be a value, wherever it stands, without the characters it is written on to: 我用的Abc12345!. */
export const valueSpans = (text: string): Span[] => nearSpans(text, [Infinity, 0]).map(([from, to]) => [from + /^\p{Script=Han}*/u.exec(text.slice(from, to))![0].length, to]);

const NAMED = /(?:账号|帐号|账户|用户名)(?:\d{1,2}(?=[:： \t])|是|为)?[:： \t]*/g, LINE = /^[ \t>*•·-]*(?:\d{1,2}[.、)][ \t]*)?/gm;
/** One word, up to a blank, a stroke, a comma or two dashes, and what stands between two. Read one after the other from a place on: a pattern for both together would try every way to part a long row of dashes. */
const WORD = /(?:[^\s/|,\u007f-\uffff-]|(?<!-)-(?!-))+/y, BETWEEN = /[ \t/|,，、—-]+/y;
const readAt = (way: RegExp, text: string, at: number): Span | null => { way.lastIndex = at; const hit = way.exec(text); return hit && [at, at + hit[0].length]; };
/** The second of two words, where an account is spoken of: 账号 abc X, or the two alone on a line when it was spoken of before. A number of less than six digits is likelier an amount, and so is any after the name of a plan. */
export function handedOver(text: string, spoken: boolean): Span[] {
  const spans: Span[] = [];
  for (const [way, alone] of [[NAMED, false], ...spoken ? [[LINE, true] as const] : []] as const) for (const hit of text.matchAll(way)) {
    const first = readAt(WORD, text, hit.index + hit[0].length), between = first && readAt(BETWEEN, text, first[1]), second = between && readAt(WORD, text, between[1]);
    if (!second) continue;
    const a = text.slice(...first), v = text.slice(...second), end = text.indexOf("\n", second[1]);
    if (a.length < 2 || v.length < 4 || /^[a-z]+:$/i.test(a) || (alone && !/^[ \t\r。.,，]*$/.test(text.slice(second[1], end < 0 ? undefined : end)))) continue;
    if (couldBe(v) && !called(v) && (/[A-Za-z]/.test(v) || (/\d{6}/.test(v) && !called(a)))) spans.push(second);
  }
  return spans;
}

/** What is called a password in this message, however that is put. */
export const calledPassword = (text: string): string[] => TELLING.test(text) ? saidWords(text, ALSO) : [];
