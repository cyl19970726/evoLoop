// What a group of people chatting needs besides: people hand over an account in pieces, one message after the other, and call a password by many names.
// Only `maskAmong` and what goes with it ask here; what is covered in this machine's own records does not depend on it.

import { couldBe, nearSpans, SPEAKS, type Reach } from "./nearby.js";
import { ADDRESS, knowable, saidWords, type Span } from "./passwords.js";

/** More names for a password, too short or too common elsewhere to go by. */
const ALSO = "(?<![A-Za-z\\d])(?:mm|pwd)(?![A-Za-z])|密马|秘码|登[录陆]码|暗号|密保|🔑|(?<=[账帐号][^\\n]{1,30})密";
const SAYS = new RegExp(ALSO, "i"), ACCOUNT = /账号|帐号|账户|用户名|(?<![A-Za-z])accounts?(?![A-Za-z])|user[ _-]?name/i;
/** What every message has in it from which a password is learned: for a database to pick by, whatever case it is in. */
export const TELLS = "@|密|码|碼|口令|暗号|🔑|pass|pwd|pw|mm|pin|cred|login|auth|token|secret";
const TELLING = new RegExp(TELLS, "i");

const NAMES = "chatgpt|gpt|openai|codex|claude|opus|sonnet|haiku|fable|gemini|grok|kimi|qwen|deepseek|cursor|copilot|pro|plus|max|team|mini|ultra|air|sol|lite|turbo|high|medium|low|preview|thinking|code|iphone|ipad|ios|macos|macbook|windows|win|android|chrome|office|visa|usdt|usdc|usd|rmb|cny|vip|api";
/** Put together of nothing but the names of models, plans, devices and money, and short numbers: Pro20x, GPT-5.6-Sol, 100USDT. */
const CALLED = new RegExp(`^(?=.*(?:${NAMES}|k\\d))(?:${NAMES}|\\d{1,4}(?!\\d)|(?<=\\d)[xkbdmh](?![a-z])|(?<![a-z])[kv](?=\\d)|[-_.+*/])+[?!~]*$`, "i");
export const called = (word: string): boolean => CALLED.test(word);

/** How far what is said in these, and in the message itself, reaches in it: all over, as people write short. */
export const reachIn = (texts: readonly string[]): Reach => [texts.some(text => SPEAKS(text) || SAYS.test(text)) ? Infinity : 0, texts.some(text => ADDRESS.test(text) || ACCOUNT.test(text)) ? Infinity : 0];
/** Whatever could be a value, wherever it stands, without the characters it is written on to: 我用的Abc12345!. */
export const valueSpans = (text: string): Span[] => nearSpans(text, [Infinity, 0]).map(([from, to]) => [from + /^\p{Script=Han}*/u.exec(text.slice(from, to))![0].length, to]);

const HANDED = /(?:账号|帐号|账户|用户名)[:： \t]*(?![a-z]+:\/\/)[^\s/|,\u007f-\uffff]{2,64}[ \t/|,，、]+(?<v>[\x21-\x7e]{4,64})/dgi, PAIR = /^[ \t>*•·-]*(?![a-z]+:\/\/)[^\s/|,\u007f-\uffff]{2,64}[ \t/|,，、]+(?<v>[\x21-\x7e]{4,64})[ \t]*$/dgim;
/** The second of two words, where an account is spoken of: 账号 abc X, or the two alone on a line when it was spoken of before. */
export const handedOver = (text: string, spoken: boolean): Span[] => [HANDED, ...spoken ? [PAIR] : []].flatMap(way => [...text.matchAll(way)].map(hit => hit.indices!.groups!.v as Span)).filter(([from, to]) => { const word = text.slice(from, to); return /[A-Za-z]/.test(word) && couldBe(word) && !called(word); });

/** Whether this word can be known again elsewhere, once somebody said that it is a password. */
export const tellable = (word: string): boolean => knowable(word) && !called(word);
/** What is called a password in this message, however that is put. */
export const calledPassword = (text: string): string[] => TELLING.test(text) ? saidWords(text, ALSO) : [];
