// The only way text leaves this package. Everything a caller gets is `Masked`, and only this file makes one.
// Shapes with borders of their own go first. Then long strings that look random, issued keys, short passwords and values after a telling name are each
// looked for in the same text and covered together: when one covers before the next looks, it takes away what the next goes by.
// Then comes the wrapped rest of a covered line, and last, near any place where a password is spoken of, whatever could be a value.
// When in doubt it covers: a covered commit hash costs a second look, a printed key costs the key.

import { called, calledPassword, handedOver, reachIn, TELLS, valueSpans } from "./chat.js";
import { farthest, nearSpans, reachBack, reachOn, reachOver, tellingLines, type Reach } from "./nearby.js";
import { Known, ORDINARY, knowable, lateSpans, passwordSpans, strong, unescaped, type Span } from "./passwords.js";

declare const masked: unique symbol;
export type Masked = string & { readonly [masked]: true };

export const COVER = "⟦遮住了⟧" as Masked;
export const IMAGE = "⟦这里有一张图⟧" as Masked;

// ---------------------------------------------------------------- shapes we know

const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$(?![\s\S]))/g;
const DATA_URI = /data:([\w.+-]+)\/[\w.+-]+;base64,[A-Za-z0-9+/=_-]*/g;
const ISSUED = /(?<![A-Za-z0-9])(?:sk-|[srp]k_(?:live|test)_|whsec_|gh[pousr]_|github_pat_|glpat-|gldt-|xox[a-z]-|xapp-|AKIA|ASIA|AIza|ya29\.|npm_|pypi-|hf_|SG\.|AGE-SECRET-KEY-|dop_v1_|shpat_|lin_api_|ntn_|secret_|r8_|gsk_|xai-|pplx-|tvly-|eyJ)[A-Za-z0-9_\-.+/=]{8,}/g;
const BOT = /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{30,}/g;
const WEBHOOK = /(?:hooks\.slack\.com\/(?:services|workflows|triggers)|discord(?:app)?\.com\/api\/webhooks|\/bot\/v2\/hook|\/robot\/send|cgi-bin\/webhook\/send)[^\s"'<>\\)]*/g;
const URL_LOGIN = /([a-z][a-z0-9+.-]{1,20}:\/\/)([^\s"'<>`]{1,2000})@/gi;
const LOGIN_FLAG = /(\s(?:-u|--user|--proxy-user)[\s=]+\\*["']?[^\s:"']{1,100}:)([^\s"']+)/g;
const PASS_FLAG = /(\bsshpass\s+-p|\bmysql(?:dump|admin)?\b[^\n]{0,200}?\s-p|\bredis-cli\b[^\n]{0,200}?\s-a)(\s*\\*["']?)([^\s"']+)/g;

function coverBordered(text: string): string {
  return text
    .replace(PEM, COVER)
    .replace(DATA_URI, (_, kind: string) => kind === "image" ? IMAGE : COVER)
    .replace(WEBHOOK, COVER)
    .replace(URL_LOGIN, (whole, scheme: string, login: string) => login === COVER ? whole : login.includes(":") || (login.length >= 8 && !login.includes("/")) ? `${scheme}${COVER}@` : whole)
    .replace(LOGIN_FLAG, `$1${COVER}`)
    .replace(PASS_FLAG, `$1$2${COVER}`);
}
const spanOf = (hit: RegExpMatchArray): Span => [hit.index!, hit.index! + hit[0].length];
const issuedSpans = (text: string): Span[] => [...text.matchAll(ISSUED), ...text.matchAll(BOT)].map(spanOf);

// ---------------------------------------------------------------- values that follow a telling name

const NAME = /token|secret|passw(?:or)?d|passphrase|pwd|cookie|credential|authorization|bearer|jwt|\botp\b|signature|(?<=[?&])sig(?==)|(?:api|access|private|secret|auth|encryption|signing|session|master|license|account|shared|client|service|deploy|webhook|app)[-_ ]?key|密[ \t　]?[码碼]|口令|令牌|密钥|凭证|验证码|パスワード|비밀번호|contraseña|passwor[td]|kennwort|пароль|one[- ]time code|verification code|(?:兑换|激活|解锁|授权|恢复|动态|安全|提取|PIN ?)码|(?:pass(?:code)?|(?<![A-Za-z])(?:pw|p\/w|pin|pat|psk|mima|senha|has[lł]o))(?=(?:\\*["'`]|&quot;)?[ \t]*(?:[:：=＝]|%3[AD]))/gi;
/** Words that also name other things, so a short number after them stays: `pass: 47` is a count of tests. */
const WEAK = /^(?:pass|pw|pin|pat)$/i;
const CHINESE_PASSWORD = /密[ \t]?[码碼]|口令|码$/;
const NAME_REST = /[A-Za-z0-9_-]{0,60}(?:如下)?(?:\\*["'`]|&quot;|%22|\*{1,2})?[ \t]*(?:[（(][^（）()\n]{0,30}[）)])?[ \t]*[?!]?/y;
const JOINER = /(?:(?:,\s*|\r?\n[ \t]*)(?:\\*["']|&quot;)?(?:value|val|text|content)(?:\\*["']|&quot;)?\s*:)|(?:!?={1,3}>?|:=|->|[:：＝>]|%3[AD])/iy;
const GAP = /[ \t]*(?:\r?\n[ \t]*)?/y;
const SCHEME = /(?:Bearer|Basic|Digest|Token)[ \t]+/iy;
const OPEN_QUOTE = /(\\*)("""|'''|["'`])/y;
const HARMLESS = /(?:string|number|boolean|null|undefined|true|false|unknown|any|none|void|never)(?=[\s,;)\]}|>&]|$)/iy;
/** Where the value is kept, not the value: `$(cat file)`, `${NAME}`. */
const ELSEWHERE = /^(?:\$\((?:cat[ \t]+|<[ \t]*)[\w./~"$-]+\)|\$\{\w+\})$/;
/** `authorization: the owner said that this may go on` is about being allowed, and holds no key. */
const PROSE = /^[A-Za-z'’-]{1,20}(?:,? [A-Za-z'’-]{1,20}){4}/;
const COUNTED = /tokens|count|limit|budget|max|ttl|expires|length|size|bytes|age/i;
const SMALL_NUMBER = /-?\d{1,9}(?:\.\d{1,4})?(?![\w.])/y;
const WHOLE_NUMBER = /-?\d+(?:\.\d+)?(?=[,}\]])/y;
const BARE = /[^\s，。；、）」』”’]+/y;
const MIXED = /(?=[\x21-\x7e]{0,60}\d)(?=[\x21-\x7e]{0,60}[A-Za-z])[\x21-\x7e]{6,}/y;
/** A value of which the earlier passes covered only a part. */
const HALF_COVERED = /[\x21-\x7e]*⟦遮住了⟧[\x21-\x7e⟦遮住了⟧]*/y;
const REACH = 8192;

const at = (pattern: RegExp, text: string, index: number): RegExpExecArray | null => { pattern.lastIndex = index; return pattern.exec(text); };

/** Where the string opened by `slashes` + `quote` ends; the same quote with more backslashes belongs to the value. */
function closing(text: string, from: number, slashes: number, quote: string): number {
  const stop = Math.min(text.length, from + REACH);
  for (let i = from; i < stop; i++) {
    if (!text.startsWith(quote, i)) continue;
    let k = 0; while (i - k - 1 >= from && text[i - k - 1] === "\\") k++;
    if (k <= slashes) return i - k;
  }
  return -1;
}

/** The end of the bracket at `from`; quotes inside are skipped over, so a bracket in a string does not count. */
function bracketEnd(text: string, from: number): number {
  const stop = Math.min(text.length, from + REACH); let depth = 0;
  for (let i = from; i < stop; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") { let k = 0; while (text[i - k - 1] === "\\") k++; const end = closing(text, i + 1, k, c); if (end > 0) { i = end + k; } }
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) return i + 1;
  }
  return stop;
}

/** Every value inside a bracket that follows a telling name, and none of its keys. */
function insideSpans(text: string, counted: boolean, from: number): Span[] {
  const spans: Span[] = [];
  for (const hit of text.matchAll(/(\\*)(["'`])((?:(?!\1\2)[\s\S])*)\1\2(\s*:)?/g)) if (!hit[4] && hit[3]) { const start = hit.index + hit[1]!.length + 1; spans.push([start, start + hit[3].length]); }
  for (const hit of blank(text, spans).matchAll(/((?:^|[[{,:])\s*(?:[\w$-]+:\s+)?)([^\s"'`,:[\]{}\\⟦][^\s,\]}]*|⟦遮住了⟧[^\s,\]}]+)(?!\s*:)/g)) {
    const word = hit[2]!, start = hit.index + hit[1]!.length;
    if (!/^(?:true|false|null|undefined)$/.test(word) && !(counted && /^\d{1,9}$/.test(word)) && !/:$/.test(word)) spans.push([start, start + word.length]);
  }
  return spans.map(([start, end]) => [from + start, from + end]);
}

function namedSpans(text: string): Span[] {
  const spans: Span[] = []; let done = 0;
  const cover = (from: number, to: number, parts: Span[] = [[from, to]]): void => { spans.push(...parts); done = to; NAME.lastIndex = Math.max(to, NAME.lastIndex); };
  NAME.lastIndex = 0;
  for (let hit = NAME.exec(text); hit; hit = NAME.exec(text)) {
    if (hit.index < done) continue;
    const next = NAME.lastIndex, lead = /[A-Za-z0-9_-]{0,40}$/.exec(text.slice(Math.max(0, hit.index - 40), hit.index))?.[0] ?? "";
    const rest = at(NAME_REST, text, next)?.[0] ?? "", name = lead + hit[0] + rest;
    const paired = /["'`]$/.test(rest) && /\[\s*\\*["'`]$/.test(text.slice(Math.max(0, hit.index - lead.length - 8), hit.index - lead.length));
    const joined = at(JOINER, text, next + rest.length) ?? (paired ? at(/,/y, text, next + rest.length) : null); // ["authorization", "X"]
    let index = next + rest.length + (joined?.[0].length ?? 0), loose = false;
    if (!joined) {
      const said = at(/[ \t]*(?:是|为)[ \t]*/y, text, index) ?? at(/[ \t]*(?:is|was)[ \t]+/iy, text, index);
      const flag = /^-{1,2}[A-Za-z-]*$/.test(lead) && /^[A-Za-z-]*[ \t]+$/.test(rest);
      if (said) index += said[0].length;
      if (/bearer/i.test(hit[0])) index = next + (at(/[ \t]+/y, text, next)?.[0].length ?? 0);
      loose = !flag;
    } else index += at(GAP, text, index)?.[0].length ?? 0;
    index += at(SCHEME, text, index)?.[0].length ?? 0;
    if (index >= text.length) continue;
    if (text.startsWith(COVER, index) && (index + COVER.length >= text.length || /[\s"'`\\，。；、）]/.test(text[index + COVER.length]!))) { NAME.lastIndex = index + COVER.length; continue; }
    const quote = at(OPEN_QUOTE, text, index);
    if (loose && !quote) {
      // No separator between the name and what follows, or only "is": cover what has both letters and digits, not a plain word.
      const mixed = at(HALF_COVERED, text, index) ?? at(MIXED, text, index); if (mixed) cover(index, index + mixed[0].length); continue;
    }
    if (/^[_-]?scope/i.test(rest)) continue;
    if (loose && quote && !/^[ \t]*$|^.{0,6}(?:是|为|is|was)/i.test(text.slice(next, index))) continue;
    if (quote) {
      const from = index + quote[0].length, end = closing(text, from, quote[1]!.length, quote[2]!), line = text.indexOf("\n", from);
      const to = end >= 0 ? end : line >= 0 ? line : Math.min(text.length, from + REACH);
      const value = text.slice(from, to);
      // `startsWith("Bearer ")`: that quote closes, and what comes after it is code.
      if (loose && (/\n|\\n|^\s*[,;:)\]}+.]/.test(value) || (value.length > 100 && /\s/.test(value)))) { NAME.lastIndex = Math.max(from, next); continue; }
      if (to > from && value !== COVER && !ELSEWHERE.test(value)) cover(from, to); else NAME.lastIndex = Math.max(to, next);
      continue;
    }
    if (at(HARMLESS, text, index) || (WEAK.test(hit[0]) && at(/\d{1,3}(?!\w)/y, text, index)) || (COUNTED.test(name) && at(SMALL_NUMBER, text, index))) continue;
    const c = text[index]!;
    if (c === "[" || c === "{") { const end = bracketEnd(text, index); cover(index, end, insideSpans(text.slice(index, end), COUNTED.test(name), index)); continue; }
    if (/authorization|cookie/i.test(hit[0]) && c <= "\x7f") {
      if (PROSE.test(text.slice(index, index + 200))) { NAME.lastIndex = index; continue; }
      const line = /["'](?=[\s\\,)]|$)|\r?\n|\\+[nr]|$/g; line.lastIndex = index; const end = line.exec(text)?.index ?? text.length;
      if (end > index) cover(index, end); continue;
    }
    const number = at(WHOLE_NUMBER, text, index); if (number) { cover(index, index + number[0].length); continue; }
    if (c > "\x7f" && c !== COVER[0] && !CHINESE_PASSWORD.test(hit[0])) continue;
    const bare = at(BARE, text, index)?.[0].replace(/["'`\\)\],;}]+$/, "") ?? "";
    if (bare) cover(index, index + bare.length);
  }
  return spans;
}

// ---------------------------------------------------------------- long strings that look random

// Letter pairs that are common in English, pinyin and code. Real words hit them nearly always, random letters about one time in three.
const PAIRS = new Set(("ab ac ad ag ai al am an ap ar as at au av aw ay ba be bi bl bo br bu by ca cc ce ch ci ck cl co cr ct cu da de di do dr du ea ec ed ee ef eg ei el em en eo ep er es et ev ew ex ey "
  + "fa fe ff fi fl fo fr fu ga ge gh gi gl go gr gu ha he hi ho hr ht hu ia ib ic id ie if ig il im in io ip ir is it iv iz ke ki la ld le li ll lo ls lt lu ly ma me mi mm mo mp ms mu my na nc nd ne nf ng ni nk nn no ns nt nu "
  + "ob oc od og ol om on oo op or os ot ou ov ow pa pe ph pi pl po pp pr ps pt pu qu ra rc rd re rg ri rk rl rm rn ro rr rs rt ru ry sa sc se sh si sk sl sm so sp ss st su sy ta tc te th ti tl to tr ts tt tu tw ty "
  + "ua ub uc ud ue ug ui ul um un up ur us ut va ve vi vo wa we wh wi wo wr xi xp xt ya ye yo ys zh "
  + "af bs dd ds dy eq eu ft gn ix je jo js kn ks mb np nv oa of oi oj ok rv sr sw wn ws xe yn yp ze").split(" "));
const RUN = /[A-Za-z0-9_\-+/=.~%:@!#$^&*]{24,}/g;
const PLAIN = /(?<![A-Za-z0-9])mcp__[a-z][a-z_-]{2,80}(?![A-Za-z0-9])|(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])|\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?|(?:%[0-9A-F]{2})+|(?<![A-Za-z0-9])[0-9a-f]{7,12}(?![A-Za-z0-9])/gi;
const HEX = /(?<![A-Za-z0-9])(?:0x)?[0-9a-f]{24,}(?![A-Za-z0-9])/gi;
const HEX_GROUPS = /(?<![A-Za-z0-9])[0-9a-f]{2,}(?:[-:_][0-9a-f]{2,}){2,}(?![A-Za-z0-9])/gi;
const UUID = /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi;
const WINDOW = 24, LONGEST_WORD = 22, LONGEST_CAPITALS = 16;

const kind = (c: number): number => c >= 97 && c <= 122 ? 1 : c >= 65 && c <= 90 ? 2 : c >= 48 && c <= 57 ? 3 : 0;

const ordinaryIn = (run: string, from: number): Span[] => [...run.matchAll(PLAIN)].map(hit => [from + hit.index, from + hit.index + hit[0].length]);

/** Marks the characters of `run` that sit in a stretch of 24 no word, path or date would produce. */
function randomSpots(run: string, ordinary: readonly Span[] = ordinaryIn(run, 0)): Uint8Array {
  const n = run.length, spots = new Uint8Array(n), kinds = new Uint8Array(n), odd = new Uint8Array(n), pair = new Uint8Array(n), good = new Uint8Array(n);
  for (let i = 0; i < n; i++) kinds[i] = kind(run.charCodeAt(i));
  for (const [from, to] of ordinary) kinds.fill(0, from, to);
  for (let i = 1; i < n; i++) if (kinds[i] && kinds[i - 1] && (kinds[i] === 3) !== (kinds[i - 1] === 3)) odd[i] = 1;
  for (let i = 0; i < n;) {
    if (!kinds[i] || kinds[i] === 3) { i++; continue; }
    let end = i; while (end < n && (kinds[end] === 1 || kinds[end] === 2)) end++;
    const words = [...run.slice(i, end).matchAll(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g)];
    for (const word of words) {
      const from = i + word.index, size = word[0].length, low = word[0].toLowerCase();
      const capitals = size > 1 && word[0] === word[0].toUpperCase();
      if (words.length > 1 && (size <= 2 || capitals)) odd[from] = 1;
      if (size > (capitals ? LONGEST_CAPITALS : LONGEST_WORD)) spots.fill(1, from, from + size);
      for (let k = 1; k < size; k++) { pair[from + k] = 1; if (PAIRS.has(low[k - 1]! + low[k]!)) good[from + k] = 1; }
    }
    i = end;
  }
  let odds = 0, pairs = 0, goods = 0, swaps = 0, unbroken = 0; const classes = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    odds += odd[i]!; pairs += pair[i]!; goods += good[i]!; classes[kinds[i]!]!++; if (i && kinds[i] !== kinds[i - 1]) swaps++;
    unbroken = kinds[i] ? unbroken + 1 : 0;
    const gone = i - WINDOW;
    if (gone >= 0) { odds -= odd[gone]!; pairs -= pair[gone]!; goods -= good[gone]!; classes[kinds[gone]!]!--; if (kinds[gone + 1] !== kinds[gone]) swaps--; }
    if (i < WINDOW - 1) continue;
    const symbols = swaps >= 12 && classes[1]! >= 2 && classes[2]! >= 2 && classes[3]! >= 2;
    // Without a single separator only a run of real words is believed.
    const glued = unbroken >= WINDOW && (odds >= 4 || (pairs >= 8 && goods < 0.85 * pairs));
    if (odds >= 5 || symbols || glued || (pairs >= 10 && goods < 0.68 * pairs) || (odds >= 3 && pairs >= 5 && goods < 0.8 * pairs)) spots.fill(1, i - WINDOW + 1, i + 1);
  }
  // Take the rest of the word the stretch ends in, and the next piece too when that one looks odd by itself, so no tail of a key is left standing.
  const letter = (i: number): boolean => kind(run.charCodeAt(i)) > 0, spread = (from: number, step: 1 | -1): void => {
    for (let i = from; i >= 0 && i < n && !spots[i];) {
      if (letter(i) && letter(i - step)) { spots[i] = 1; i += step; continue; }
      const gap = letter(i) ? i - step : i; if (!"+/=_-".includes(run[gap]!)) return;
      let end = gap + step, strange = run[gap] === "+"; while (end >= 0 && end < n && letter(end)) { if (odd[end]) strange = true; end += step; }
      if (!strange) return;
      for (; i !== end; i += step) spots[i] = 1;
    }
  };
  for (const key of run.matchAll(ISSUED)) spots.fill(1, key.index, key.index + key[0].length);
  const edges = [...spots.keys()].filter(i => spots[i]);
  for (const i of edges) { if (i + 1 < n && !spots[i + 1]) spread(i + 1, 1); if (i && !spots[i - 1]) spread(i - 1, -1); }
  return spots;
}

function spotSpans(spots: Uint8Array, from: number): Span[] {
  const spans: Span[] = [];
  for (let i = 0; i < spots.length;) { let end = i; while (end < spots.length && spots[end] === spots[i]) end++; if (spots[i]) spans.push([from + i, from + end]); i = end; }
  return spans;
}

/** A string broken in two, by a line end, a `\\` or a `" + "`: either half can be too short to tell, so they are looked at as one. */
const BROKEN = /(?<![\w\-+/=.])[\w\-+/=.]{8,}(?:(?:\\\r?\n[ \t]{0,40}|(["'`])[ \t]{0,8}\+[ \t]{0,8}(?:\r?\n[ \t]{0,40})?\1|\u00ad|[ \t]{0,8}\r?\n[ \t]{0,40}(?:(?:>|\d{1,6}[\t→|:])[ \t]{0,4})?)[\w\-+/=.]{4,})+/g;
function brokenSpans(text: string): Span[] {
  return [...text.matchAll(BROKEN)].flatMap(hit => {
    const pieces = [...hit[0].matchAll(/[\w\-+/=.]+/g)]; if (/^[ \t]*\r?\n/.test(hit[0].slice(pieces[0]![0].length)) && pieces[0]![0].length < 16) return [];
    let run = ""; const ordinary: Span[] = [], starts = pieces.map(piece => { const start = run.length; ordinary.push(...ordinaryIn(piece[0], start)); run += piece[0]; return start; });
    const spots = randomSpots(run, ordinary);
    return pieces.flatMap((piece, i) => spotSpans(spots.subarray(starts[i]!, starts[i]! + piece[0].length), hit.index + piece.index));
  });
}

function randomSpans(text: string): Span[] {
  const open = unescaped(text), spans = [...brokenSpans(text), ...(open === text ? [] : brokenSpans(open))];
  for (const hit of text.matchAll(HEX)) spans.push([hit.index + (/^0x/i.test(hit[0]) ? 9 : 7), hit.index + hit[0].length]);
  for (const hit of blank(text, spans).matchAll(HEX_GROUPS)) {
    const groups = hit[0].replace(UUID, "").split(/[-:_]/), lettered = groups.filter(group => /[a-f]/i.test(group)).join("");
    if (lettered.length >= 16 && groups.join("").length >= WINDOW && /\d/.test(lettered)) spans.push([hit.index + 7, hit.index + hit[0].length]);
  }
  for (const hit of blank(text, spans).matchAll(RUN)) spans.push(...spotSpans(randomSpots(hit[0]), hit.index));
  return spans;
}

// ---------------------------------------------------------------- handed over in words

/** 把 token 换成 X, token 用：X, change the token to X: only such words between a name and its value, at most a colon and a line end besides. 用量 and 使用 speak of how much, not of what. */
const HANDED = /[ \t]*(?:[:：][ \t]*)?(?:[^\x00-\x7f，。；：、\n]{0,4}(?:[填写换改设给贴从]|更新|(?<![使应调引利费作])用(?![量户途法]))[^\x00-\x7f，。；：、“「\n]{0,4}|(?:to|with|as|from)(?![A-Za-z]))[ \t]*(?:[:：][ \t]*)?(?:\r?\n[ \t]*)?(["'`“「]?)/iy;
/** Up to a comma or a bracket; between quotes, up to the quote. Not without end: every name in a long run would read all of it. */
const BARE_KEY = /(?:[!#-&*+\--:<-[\]-_a-~]|⟦遮住了⟧){1,600}/y, QUOTED_KEY = /(?:[!#-&(-[\]-_a-~]|⟦遮住了⟧)+/y;
const AMOUNT = /^[~<>]?\$?\d[\d.]*(?:[kmbgtw]?(?:tok(?:en)?s?)?|[kmgt]i?b|ms|s|min|h|d|days?|%)$/i;
/** `200k/1.2M`, `$15/1M`, `200k(16%)`, `40k/task`: how much, and no key. */
const isAmount = (word: string): boolean => /^[~<>]?\$?\d/.test(word) && [...word.matchAll(/([-~+,|()=*@/]|^)([^-~+,|()=*@/]+)/g)].every(([, sign, part]) => AMOUNT.test(part!) || (sign === "/" && /^[a-z]{1,12}$/i.test(part!)));

/** The keys handed over in words: what has both letters and digits. Of one changed from this to that, both. */
function handedSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const name of text.matchAll(NAME)) {
    let index = name.index + name[0].length; index += at(NAME_REST, text, index)?.[0].length ?? 0;
    for (let from = true, step = 0; from && step < 2; step++) {
      const how = at(HANDED, text, index); if (!how) break;
      const start = index + how[0].length; let end = start + (at(how[1] ? QUOTED_KEY : BARE_KEY, text, start)?.[0].length ?? 0);
      while (!how[1] && end > start && ".:!?)]}>".includes(text[end - 1]!)) end--;
      const word = text.slice(start, end), seen = word.replaceAll(COVER, "");
      if (seen && (seen !== word || (word.length >= 6 && /[A-Za-z]/.test(word) && /\d/.test(word) && !isAmount(word.replace(/^[*_]+|[*_]+$/g, "")) && !ORDINARY.test(word)))) spans.push([start, end]);
      from = end > start && /从|from/i.test(how[0]); index = end + (from ? /^["'`”」]?(?:[ \t]*[，,])?/.exec(text.slice(end, end + 8))![0].length : 0);
    }
  }
  return spans;
}

// ---------------------------------------------------------------- put together

/** The spans in order, those that touch as one. */
function merged(spans: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) { const last = out.at(-1); if (from >= to) continue; if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]); }
  return out;
}
function replaced(text: string, spans: readonly Span[], by: (length: number, from: number) => string): string {
  let out = "", done = 0;
  for (const [from, to] of merged(spans)) { out += text.slice(done, from) + by(to - from, from); done = to; }
  return out + text.slice(done);
}
/** The same text at the same places, with the spans filled by a sign no pattern takes for part of a word. */
const blank = (text: string, spans: readonly Span[]): string => spans.length ? replaced(text, spans, length => "⟦".repeat(length)) : text;

/** A key pasted over several lines: when one line ends covered, the next line made of nothing but key characters goes with it. */
function coverWrapped(before: string, after: string): string {
  if (!after.includes(COVER) && !after.includes(UNSHOWN)) return after;
  const was = before.split("\n"), now = after.split("\n");
  if (was.length !== now.length) return after;
  for (let i = 1; i < now.length; i++)
    if ([COVER, UNSHOWN].some(end => now[i - 1]!.trimEnd().endsWith(end)) && was[i - 1]!.length >= 40 && /^\s*[A-Za-z0-9+/=_-]{2,}\s*$/.test(now[i]!) && (was[i]!.length >= 40 || /[\dA-Z+=]/.test(now[i]!))) now[i] = COVER;
  return now.join("\n");
}

// ---------------------------------------------------------------- the exits

/** Colour codes would hide a name from its value, and are not words anyone said. */
const COLOUR = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** Stands for a line of a command that speaks of a password. What a command looks for or passes on can be the password, or half of it, with nothing that tells it from any other word. */
export const UNSHOWN = "这条命令提到了密码，没给看";

export function mask(text: string, known?: Known, command = false): Masked { return atLast(maskPart(text, known, command)); }
const NOBODY: ReadonlySet<string> = new Set();
/**
 * One message of a group of people. More is covered than by `mask`: whatever could be a value, when a password is spoken of in it or in one of the messages
 * `around` it; what stands alone on its line, when there is an address or an account named in one of them; and always what looks like a password by itself,
 * whoever says it and whenever, for what told of it may be long gone.
 * What is exactly one of `kept`, or several of them in a row, stays for all that, and also when it is in `known`: the number of an order that is on record as
 * one. What has a reason of its own here to be covered (it is written as somebody's password, it looks like a key) is covered all the same.
 */
export function maskAmong(text: string, around: { before?: readonly string[]; after?: readonly string[] }, kept: ReadonlySet<string> = NOBODY, known?: Known): Masked {
  const covered = byThemselves(text), word = ([from, to]: Span): string => covered.slice(from, to), again = new Known(), reach = reachIn([text, ...around.before ?? [], ...around.after ?? []]);
  const spans = [...nearSpans(covered, reach), ...handedOver(covered, reach[1] > 0), ...valueSpans(covered).filter(span => strong(word(span)) && !called(word(span))), ...known?.spans(covered) ?? []]
    .filter(span => !word(span).split(/[,/;|+&]/).every(one => kept.has(one.replace(/^#/, ""))));
  for (const span of spans) again.add(word(span).replace(/^\p{Script=Han}+/u, ""));
  return atLast(replaced(covered, [...spans, ...again.spans(covered)], () => COVER) as Masked);
}
/** Of each word here that could be known again as a password, its longest run of letters and digits, or all of it where that is too short to look for: where else that is said, it may be told as one. What `maskAmong` covers anyway is not among them. */
export const askAfter = (text: string): string[] => [...new Set(valueSpans(text).map(([from, to]) => text.slice(from, to)).filter(word => knowable(word) && (!strong(word) || called(word))).map(word => {
  const run = word.split(/[^A-Za-z0-9]+/).reduce((best, one) => one.length > best.length ? one : best);
  return run.length < 4 ? word : run;
}))];
/**
 * The passwords that are written as such in any of these, to be covered where one stands without the word. Not what merely stands near one, nor what comes
 * after a comma: 密码改好了，单号 X. The name of a plan is one only right after the colon. `known`: goes on with these.
 */
export function toldIn(texts: Iterable<string>, known = new Known()): Known {
  const learn = (word: string, sure: boolean): void => { const bare = word.replace(/["'`)\]}>,;:.]+$/, ""); if (knowable(bare) && (sure || !called(bare))) known.add(bare, true); };
  for (const text of texts) {
    for (const part of text.split(/[，。；！？]/)) for (const [from, to] of passwordSpans(part, tellingName)) learn(part.slice(from, to), false);
    for (const word of calledPassword(text)) learn(word, true);
  }
  return known;
}
export { TELLS };
/** As `mask`, for what goes on to `coverTogether`, which looks at what stands around it before the last is added. */
export function maskPart(text: string, known?: Known, command = false): Masked {
  const covered = byThemselves(text, known, command);
  return replaced(covered, nearSpans(covered), () => COVER) as Masked;
}
/** What is added when all else is covered. The other rules tell what a value is by the words beside it, and these cover some of those words: any earlier, and less would be covered in the end. */
function atLast(text: Masked): Masked { return replaced(text, [...handedSpans(text), ...lateSpans(text)], () => COVER) as Masked; }
/** Everything but what is covered for being near. */
function byThemselves(text: string, known?: Known, command = false): string {
  const plain = text.replace(COLOUR, "").replaceAll("\u001b", "␛"), bordered = coverBordered(plain);
  const unshown = command ? tellingLines(bordered) : [], covered = replaced(bordered, [...unshown, ...randomSpans(bordered), ...issuedSpans(bordered), ...passwordSpans(bordered, tellingName), ...(known?.spans(bordered) ?? []), ...namedSpans(bordered)], (length, from) => unshown.some(line => line[0] < from + length && line[1] > from) ? UNSHOWN : COVER);
  return coverWrapped(plain, covered);
}

/** One message of a stretch. `words`: said by someone, not a tool's. `call` and `answers` tie what a tool gave back to what it was asked. `of`: the same for all pieces of one message, said and pasted, in the order written. */
export interface Part { text: Masked; words?: true; call?: string; answers?: string; of?: unknown }
interface Whole { on: Reach; back: number; saidOn: Reach; saidBack: number }
/** The messages of one stretch, each covered once more by what stands around it: the message before and the one after, for words the last words said before, for what a tool gave back its call and the words that led to it. A message in pieces tells those around it as a whole, and what is said in it tells of all that is pasted in it. `ahead`, `next`: the messages on either side of the stretch, only looked at. */
export function coverTogether(parts: readonly Part[], ahead: readonly Part[] = [], next: readonly Part[] = []): Masked[] {
  const all = [...ahead, ...parts, ...next], reach = all.map(part => reachOn(part.text)), back = all.map(part => reachBack(part.text)), asked = new Map<string, Reach>(), told = new Known(); let said: Reach | undefined, led: Reach | undefined, spoke: Whole | undefined;
  const wholes: Whole[] = [], later: number[] = [];
  all.forEach((part, i) => {
    const whole = wholes[i] = i && part.of !== undefined && all[i - 1]!.of === part.of ? wholes[i - 1]! : { on: [0, 0], back: 0, saidOn: [0, 0], saidBack: 0 };
    whole.on = farthest(whole.on, reach[i]); whole.back = Math.max(whole.back, back[i]!);
    if (part.words) { whole.saidOn = farthest(whole.saidOn, reach[i]); whole.saidBack = Math.max(whole.saidBack, back[i]!); }
  });
  for (let i = all.length - 1; i >= 0; i--) later[i] = wholes[i + 1] === wholes[i] ? Math.max(later[i + 1]!, all[i + 1]!.words ? back[i + 1]! : 0) : 0;
  const near = all.map((part, i) => {
    const whole = wholes[i]!, before = farthest(wholes[i - 1] === whole ? reach[i - 1] : wholes[i - 1]?.on, part.words ? said : part.of === undefined ? undefined : whole.saidOn, asked.get(part.answers ?? ""));
    const after = Math.max(wholes[i + 1] === whole ? back[i + 1]! : wholes[i + 1]?.back ?? 0, part.words || part.of === undefined ? later[i]! : whole.saidBack);
    if (part.words) { said = led = spoke === whole ? farthest(said, reach[i]) : reach[i]; spoke = whole; } else if (part.answers && part.of === undefined) led = undefined;
    if (part.call) asked.set(part.call, farthest(reach[i], reachOver(part.text), led));
    return i < ahead.length || i >= ahead.length + parts.length ? [] : nearSpans(part.text, before, after);
  }).slice(ahead.length, ahead.length + parts.length);
  parts.forEach((part, i) => { for (const [from, to] of near[i]!) told.add(part.text.slice(from, to)); });
  return parts.map((part, i) => atLast(replaced(part.text, [...near[i]!, ...told.spans(part.text)], () => COVER) as Masked));
}

/** What was pasted after a line ending in `before`, covered as if it stood on the next line. */
export function maskAfter(before: string, text: string, known?: Known): Masked {
  if (!before) return maskPart(text, known);
  // When the two together are not the line and then the text, where the text begins is not known: the line must not come out with it, nor half of what was broken over both.
  const head = `${byThemselves(before, known)}\n`, both = byThemselves(`${before}\n${text}`, known), rest = both.startsWith(head) ? both.slice(head.length) : `${COVER}\n${both.slice(both.indexOf("\n") + 1 || both.length)}`;
  return replaced(rest, nearSpans(rest), () => COVER) as Masked;
}

/** True when what follows this name is covered whatever it looks like. */
export const tellingName = (name: string): boolean => name.search(NAME) >= 0 || /(?:^|[^A-Za-z])(?:pass|pw|pin|pat|psk)$|passcode$/i.test(name) || /[a-z]Pass$/.test(name);

/** Learns the passwords told in any string of these rows. */
export function knownIn(rows: readonly unknown[]): Known {
  const known = new Known(), walk = (value: unknown, depth: number): void => {
    if (typeof value === "string") { known.learn(value, tellingName); for (const [from, to] of nearSpans(value)) known.add(value.slice(from, to)); }
    else if (value && typeof value === "object" && depth < 14) for (const [key, item] of Object.entries(value)) { if (typeof item === "string" && tellingName(key)) known.learn(`password: ${item}`, tellingName); walk(item, depth + 1); }
  };
  walk(rows, 0); return known;
}

const LABELS = ["name", "key", "label", "id", "field", "header"], VALUES = new Set(["value", "val", "text", "content", "default"]);

/** A parsed value as readable text, each string covered before it is put next to the others. */
export function maskValue(value: unknown, known?: Known, name = "", depth = 0): Masked {
  if (typeof value === "string") return (tellingName(name) && value ? COVER : maskPart(value, known, /^(?:command|cmd)$/i.test(name)));
  if (value === null || typeof value !== "object") return (tellingName(name) && typeof value === "number" && !(COUNTED.test(name) && Math.abs(value) < 1e9) ? COVER : String(value)) as Masked;
  if (depth > 12) return "（套得太深，没往下给）" as Masked;
  const pad = "  ".repeat(depth);
  if (Array.isArray(value)) {
    const [first, second] = value as unknown[];
    if (value.length === 2 && typeof first === "string" && typeof second === "string" && /^[\w-]{1,60}$/.test(first) && tellingName(first)) return `${pad}- ${maskPart(first, known)}\n${pad}- ${COVER}` as Masked; // ["authorization", "X"]
    return value.map(item => `${pad}- ${item !== null && typeof item === "object" ? maskValue(item, known, name, depth + 1).trimStart() : maskValue(item, known, name, depth + 1)}`).join("\n") as Masked;
  }
  const entries = Object.entries(value), told = entries.some(([key, item]) => LABELS.includes(key.toLowerCase()) && typeof item === "string" && tellingName(item));
  return entries.map(([key, item]) => {
    const shown = told && VALUES.has(key.toLowerCase()) && item !== null && typeof item !== "object" ? COVER : maskValue(item, known, tellingName(name) ? name : key, depth + 1);
    return `${pad}${maskPart(key, known)}：${item !== null && typeof item === "object" ? "\n" : ""}${shown}`;
  }).join("\n") as Masked;
}

/** Fixed words of this package. The type keeps record text from taking this way out: it accepts literals only, and no `…${text}` either. */
export function fixed<T extends string>(text: {} extends Record<T, 1> ? never : T): Masked { return text as string as Masked; }
/** Joins pieces that are each safe. */
export function join(pieces: readonly Masked[], between: string): Masked { return pieces.join(between) as Masked; }
/** A number or place this package made itself, let through because all of it fits `shape`; anything else is covered like text. */
export function vouched(text: string, shape: RegExp): Masked { return new RegExp(`^(?:${shape.source})$`, shape.flags).test(text) ? text as Masked : mask(text); }
export function count(value: number): Masked { return String(Math.trunc(value)) as Masked; }

/** Pieces of at most `bytes`, cut between lines where there is one. */
export function pagesOf(body: Masked, bytes: number): Masked[] {
  const pages: string[] = []; let page = "", size = 0;
  for (const line of body.split(/(?<=\n)/)) {
    let rest = line;
    while (rest) {
      const more = Buffer.byteLength(rest);
      if (size + more <= bytes) { page += rest; size += more; break; }
      if (page) { pages.push(page); page = ""; size = 0; continue; }
      let take = Math.floor(bytes / 3); if (/[\ud800-\udbff]/.test(rest[take - 1]!)) take--;
      pages.push(rest.slice(0, take)); rest = rest.slice(take);
    }
  }
  if (page || !pages.length) pages.push(page);
  return pages as Masked[];
}

/** What the host marks as quoted from an earlier message, taken out of what was said with it: `<!-- reply 3 -->` and the `>` lines below. Done on covered text, so that taking it apart changes nothing about what is covered. */
export function quotedIn(said: Masked): { quotes: Masked[]; rest: Masked } {
  const quotes: string[] = [];
  const rest = said.replace(/(?<![^\n])<!-- reply \d{1,9} -->\r?\n((?:>[^\n]*(?:\n|$))+)/g, (_, lines: string) => { quotes.push(lines.replace(/^> ?/gm, "").trim()); return ""; });
  return { quotes: quotes.filter(quote => quote) as Masked[], rest: (quotes.length ? rest.trim() : said) as Masked };
}

export function trimmed(text: Masked): Masked { return text.trim() as Masked; }
/** Cuts after covering, never before: half a key is still a key. */
export function cut(text: Masked, length: number): Masked { return (text.length <= length ? text : `${text.slice(0, length)}…`) as Masked; }
