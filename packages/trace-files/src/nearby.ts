// Where a password is spoken of, whatever could be a value is covered, without asking how it was put.
// The ways to say a password cannot all be listed; the places where one is spoken of can be found.

import { ADDRESS, unescaped, type Span } from "./passwords.js";

const SPOKEN = /密[ \t　]?[码碼]|账密|口令|锁屏|密(?=[ \t]{0,3}[:：])|(?<=[账帐号][^\n]{1,30})密(?=[ \t])|(?:通行|备用|验证|兑换|激活|解锁|授权|恢复|动态|安全|提取|PIN ?)码|passw(?:or)?d|pass ?(?:code|phrase|word)|(?<![A-Za-z-])(?:otp|pin|pw|mima|clave|(?:pwd|pass)(?=["'`]?[ \t]*(?:[:：=是]|is )))(?![A-Za-z])|--?pw-?file|sudo -S|(?<![A-Za-z])su -c|(?:verification|one[- ]time|2fa|login|security|recovery|backup|unlock|access) codes?|secret word|credentials?|(?<![A-Za-z])creds(?![A-Za-z])|パスワード|暗証番号|비밀번호|contraseña|mot de passe|passwort|kennwort|senha|hasło|пароль|mật khẩu|รหัสผ่าน/i;
const EVERY = new RegExp(SPOKEN.source, "gi");
/** How many lines on either side are near, how many of the last or first lines of the next message are looked at, and how long one line may be before it counts as several. */
const NEAR = 2, EDGE = 5, LONG = 240;

const LINK = /^[a-z][\w+.-]*:\/\//i;
/** Days, times, paths from the root and names of variables say by themselves what they are, also alone on a line. */
const SELF = /^(?:\$\{[A-Z_][A-Z\d_]*\}?|\$[A-Z_]{3}[A-Z\d_]*|(?:~|\.{1,2})?\/[\w.@+~/-]*|\d{4}[-/]\d\d?(?:[-/]\d\d?)?(?:T[\d:.]+(?:Z|[+-]\d\d:?\d\d)?)?|\d{1,2}[-/]\d{1,2}|\d{1,2}:\d\d(?::\d\d)?(?:\.\d+)?)$/;
/** Alone on a line little else stays: a row of numbers with dots or a name with one may as well be the password. */
const PATH = /^[\w.@+-]+\/[\w.@/+-]*\.(?:[cm]?[jt]sx?|json|jsonl|md|ya?ml|txt|log|sh|py|sql|html|css|toml|png|jpe?g|pdf|csv|swift)$/i;
/** In a sentence, links, flags, numbers of jobs, versions, amounts, names of algorithms and files stay as well. */
const PLAINLY = /^(?:[a-z][\w+.-]*:\/\/[^\s?#&=]*|--[a-z][a-z-]*|#\d{1,5}|v?(?:20\d\d|\d{1,3})(?:\.\d{1,3})+|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,4}(?:\.\d+)?(?:px|ms|s|m|h|d|kb|mb|gb|k|%|rem|em)|(?:sha|md|utf|base|aes|bcrypt|argon|oauth|http)-?\d+|[\w.@/+-]+\.(?:[cm]?[jt]sx?|json|jsonl|md|ya?ml|txt|log|sh|py|sql|html|css|toml|png|jpe?g|pdf|csv|swift))$/i;
const NOTHING = /^(?:string|number|boolean|null|undefined|true|false|unknown|any|none|void|never|required|optional|missing|empty|ok|yes|no|done)$/i;

const wholeAddress = (word: string): boolean => (ADDRESS.exec(word)?.[0].length ?? 0) >= word.length;
const known = (word: string): boolean => SELF.test(word) || PLAINLY.test(word) || wholeAddress(word);
const couldBe = (word: string): boolean => word.length >= 4 && /[\d!@#$%^&*?+~]/.test(word) && /[A-Za-z0-9]/.test(word) && !known(word);

/** An account is named: what stands alone on one of the next lines is likely its password. */
const NAMED = /账号|帐号|用户名|(?<![A-Za-z])accounts?(?![A-Za-z])|user[ _-]?name/i;
/** `tells`: a password is spoken of. `address`: one stands there, and a password often comes right after it. `names`: an account is named. */
interface Line { from: number; to: number; tells: boolean; address: boolean; names: boolean }
/** How many of the next lines are near: those where whatever could be a value is covered, and those where only a value alone on its line is. */
export type Reach = readonly [any: number, alone: number];
/** The lines, from end to end, that speak of a password. */
export const tellingLines = (text: string): Span[] => [...text.matchAll(/[^\r\n]+/g)].filter(line => SPOKEN.test(line[0])).map(line => [line.index, line.index + line[0].length]);
export const farthest = (...all: (Reach | undefined)[]): Reach => [Math.max(0, ...all.map(reach => reach?.[0] ?? 0)), Math.max(0, ...all.map(reach => reach?.[1] ?? 0))];
/** The lines that say something. Blank ones and those of signs only do not count, and a long one counts as several. */
function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  for (const hit of unescaped(text).matchAll(/[^\n]{1,240}(?=[\s,"'`{}[\]();|]|$)|[^\n]{1,240}/g)) if (/[\p{L}\p{N}]/u.test(hit[0])) lines.push({ from: hit.index, to: hit.index + hit[0].length, tells: SPOKEN.test(hit[0]), address: ADDRESS.test(hit[0]), names: NAMED.test(hit[0]) });
  return lines;
}

/** A value, less the words in it that tell: `#password` and `newPassword2` name a field, and covered whole they would no longer tell what the value next to them is. */
function around(value: string, at: number): Span[] {
  const spans: Span[] = []; let from = 0;
  for (const hit of [...value.matchAll(EVERY), null]) { const to = hit ? hit.index : value.length; if (/[\p{L}\p{N}]/u.test(value.slice(from, to))) spans.push([at + from, at + to]); if (hit) from = to + hit[0].length; }
  return spans;
}

/** The value of a line that is one value and nothing else, whatever it is made of; null when the line is something else. */
function aloneIn(line: string): Span[] | null {
  const value = /^[\s>*•·–-]*(?:\d{1,6}(?:[.、)][ \t]+|\t))?(?:[\p{L}\p{N}_ -]{1,40}(?:：[ \t]*|:[ \t]+))?["'`“「【（([]*(\p{Script=Han}{0,8}[\x21-\x7e\uff01-\uff5e]+?)["'`”」】）)\],;.。！]*\s*$/du.exec(line), word = value?.[1] ?? "";
  if (word.length < 3 || LINK.test(word) || !/[\p{L}\p{N}]/u.test(word) || (/^\p{Script=Han}/u.test(word) && !/[\d!@#$%^&*]/.test(word)) || (word.length > 64 && /["{}<>,]/.test(word))) return null;
  return SELF.test(word) || PATH.test(word) || NOTHING.test(word) || wholeAddress(word) ? [] : around(word, value!.indices![1]![0]);
}

function valuesIn(line: string): Span[] {
  const alone = aloneIn(line); if (alone) return alone;
  const spans: Span[] = [];
  for (const run of line.matchAll(/[\x21-\x7e]+/g)) {
    const from = run.index + /^["'`([{<,;:]*/.exec(run[0])![0].length, word = run[0].slice(from - run.index).replace(/["'`)\]}>,;:.]{1,8}$/, "");
    if (!word || known(word) || (/^[0-9a-f]{7}$/.test(word) && line[run.index + run[0].length] === "⟦")) continue; // The start of a covered commit number stays.
    if (LINK.test(word)) { // Of a link, what is asked with: `?code=`.
      for (const part of word.matchAll(/[?#&=][^?#&=]+/g)) if (couldBe(part[0].slice(1))) spans.push([from + part.index + 1, from + part.index + part[0].length]);
      continue;
    }
    const pieces = [...word.matchAll(/[^"'`{}<>()[\]=,;|:]+/g)].filter(piece => couldBe(piece[0]));
    if (pieces.length && word.length <= 40 && !/["'{}<>()=:]/.test(word)) spans.push(...around(word, from));
    else for (const piece of pieces) spans.push(...around(piece[0], from + piece.index));
  }
  for (const hit of line.matchAll(/(?<![\d.:/-])\d{2,4}(?:[ -]\d{2,4}){1,3}(?![\d.:/-])/g)) if (hit[0].replace(/\D/g, "").length >= 6 && !known(hit[0])) spans.push([hit.index, hit.index + hit[0].length]);
  for (const hit of line.matchAll(/(?:(?<![\w-])[a-z0-9]{4}|⟦[^⟧\n]{1,9}⟧)(?: [a-z0-9]{4}){3,7}(?![\w-])/gi)) spans.push([hit.index, hit.index + hit[0].length]); // Handed out in fours.
  return spans;
}

/** What could be a value near a line that tells, on the line of an address and the one below it, or alone on a line below an account. `before`: how far what the message ahead speaks of reaches into this one; `after`: how many of the last lines are near what the message that follows speaks of. */
export function nearSpans(text: string, before: Reach = [0, 0], after = 0): Span[] {
  if (!before[0] && !before[1] && !after && !SPOKEN.test(text) && !ADDRESS.test(text) && !NAMED.test(text)) return [];
  const lines = linesOf(text), near = new Uint8Array(lines.length), below = new Uint8Array(lines.length);
  lines.forEach((line, i) => { if (line.tells) near.fill(1, Math.max(0, i - NEAR), i + NEAR + 1); if (line.address) near.fill(1, i, i + 2); if (line.names) below.fill(1, i + 1, i + 1 + NEAR); });
  near.fill(1, 0, before[0]); below.fill(1, 0, before[1]); near.fill(1, Math.max(0, lines.length - after));
  return lines.flatMap((line, i) => {
    const said = text.slice(line.from, line.to), spans = near[i] ? valuesIn(said) : below[i] ? aloneIn(said) ?? [] : [];
    return spans.map(([from, to]): Span => [line.from + from, line.from + to]);
  });
}
/** How far into the next message reaches what this one speaks of at its end. */
export function reachOn(text: string): Reach {
  const lines = linesOf(text.slice(-2 * EDGE * LONG)).slice(-EDGE);
  return [lines.some(line => line.tells) ? NEAR : lines.at(-1)?.address ? 1 : 0, lines.some(line => line.names) ? NEAR : 0];
}
/** The same from messages of a group of people around one. All of that one is near: people write short, and often somebody else's message stands between. */
export const reachIn = (texts: readonly string[]): Reach => [texts.some(text => SPOKEN.test(unescaped(text))) ? Infinity : 0, texts.some(text => ADDRESS.test(text) || NAMED.test(text)) ? Infinity : 0];
/** What a command speaks of anywhere in it, for what it gave back: which of its lines gave the first one is not known. */
export const reachOver = (text: string): Reach => [SPOKEN.test(unescaped(text)) ? NEAR : 0, 0];
/** How many of the last lines of the message ahead are near what this one speaks of at its start. */
export const reachBack = (text: string): number => linesOf(text.slice(0, 2 * EDGE * LONG)).slice(0, EDGE).some(line => line.tells) ? NEAR : 0;
