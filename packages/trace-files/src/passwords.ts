// Short passwords. They have no look of their own; only what stands beside them tells: a word before, an account in front, a column head above, a command around.
// Gives back where they are; `mask.ts` covers them.

export type Span = [from: number, to: number];

const SAID = "密[ \\t　]?[码碼]|口令|验证码|兑换码|激活码|解锁码|授权码|恢复码|动态码|安全码|提取码|PIN ?码|パスワード|暗証番号|비밀번호";
const TYPED = "password|passcode|passphrase|passwd|pwd|contraseña|mot de passe|passwort|kennwort|senha|hasło|пароль|mật khẩu|รหัสผ่าน";
const ACCOUNT = "账号|帐号|用户名?|邮箱|手机号?|user(?:name)?|account|login|e-?mail|admin|root";
const WORD = "[\\x21-\\x7e]{3,200}", LEAD = "[“「【\"'`*]{0,3}", QUOTED = "\"[^\"\\n]{1,300}\"|'[^'\\n]{1,300}'|[^\\s|]{1,300}";
// An address, or what someone wrote in its place: <邮箱>, [email], Ab…@example.com.
const EMAIL = "(?:(?<![\\w.+-])[\\w.+-]{0,64}(?:…|\\.{3}|\\*{2,8})?@[\\w-]{1,63}(?:\\.[\\w-]{1,63}){0,4}\\.[A-Za-z]{2,24}|[<\\[（(](?:邮箱|账号|e-?mail|mail)[>\\]）)])";
export const ADDRESS = new RegExp(EMAIL, "i");

// Links, paths, flags, days, times, versions, files, names of algorithms and amounts with a unit: letters and digits together, and still no password.
export const ORDINARY = /^(?:[a-z][\w+.-]*:\/\/|[.~]{0,2}\/|--?[a-z]{2}|#\d+$|\$[({A-Z_])|^\d{4}-\d\d(?:-\d\d)?(?!\d)|^\d{1,2}:\d\d|^v?\d+(?:\.\d+)+$|^[\w./-]+\.(?:[cm]?[jt]sx?|json|jsonl|md|ya?ml|env|txt|log|sh|py|sql|html|css|toml|png|jpe?g|pdf|csv|swift)$|^(?:sha|md|utf|base|aes|bcrypt|argon|oauth|http)-?\d+$|^\d+(?:px|ms|s|m|h|d|kb|mb|gb|%|rem|em)$/i;
const NOTHING = /^(?:string|number|boolean|null|undefined|true|false|unknown|any|none|void|never|required|optional|missing|empty|wrong|invalid|hidden|unset)\b/i;

const digits = (word: string): boolean => /^\d{4,}$/.test(word);
const mixed = (word: string): boolean => word.length >= 4 && !ORDINARY.test(word) && /[A-Za-z]/.test(word) && /[\d!@#$%^&*?+=]/.test(word);
const like = (word: string): boolean => digits(word) || mixed(word);
const plain = (word: string): boolean => /^[A-Za-z][A-Za-z_-]{5,}$/.test(word) && !NOTHING.test(word);
const always = (word: string): boolean => !/^["'`]?\$/.test(word);
const spoken = (word: string): boolean => !NOTHING.test(word) && always(word);

/** One no ordinary word, name or number looks like. Such a word, once seen as a password, is one wherever it stands. */
export function strong(word: string): boolean {
  if (word.length < 6 || word.length > 40 || !/^[\w!@#$%^&*?+.~-]+$/.test(word) || ORDINARY.test(word)) return false;
  return Number(/[a-z]/.test(word)) + Number(/[A-Z]/.test(word)) + Number(/\d/.test(word)) + Number(/[!@#$%^&*?+~]/.test(word)) >= 3 && /[A-Za-z]/.test(word) && /\d|[!#$%^&*?+~]/.test(word) && !/\.[a-z]{2,4}$/.test(word.split("@")[1] ?? "");
}

interface Rule { find: RegExp; when(word: string): boolean }
const rule = (find: string, when: Rule["when"]): Rule => ({ find: new RegExp(find, "dgi"), when });
const RULES: Rule[] = [
  // 密码是 X, 密码改成了 X, 密码 X, 密码暂时用 X, X 是密码
  rule(`(?:${SAID})(?:[（(][^（）()\\n]{0,30}[）)])?[^\\x00-\\x7f，。；：、\\n]{0,4}(?:是|为|[改换设置]成了?|->|→)[ \\t]{0,8}${LEAD}(?<v>${WORD})`, spoken),
  rule(`(?:${SAID})[ \\t]{0,8}${LEAD}(?<v>${WORD})`, word => like(word) || plain(word)),
  rule(`(?:${SAID})[^\\x00-\\x7f：、\\n]{1,8}[ \\t]{0,8}${LEAD}(?<v>${WORD})`, like),
  rule(`(?<![\\x21-\\x7e])(?<v>[\\x21-\\x7e]{4,64})[ \\t]{0,4}(?:就?是|为)[^\\x00-\\x7f，。；\\n]{0,8}(?:${SAID})`, like),
  // password X, password is X, password for box X, password has been set to X, use X as the password
  rule(`(?<![A-Za-z])(?:${TYPED}|pin|pass)[ \\t]+(?:(?:is|was|es|est|ist|é|:)[ \\t]+)?${LEAD}(?<v>${WORD})`, like),
  rule(`(?<![A-Za-z])(?:${TYPED}|pass)[ \\t]+(?:for|of|to|on)[ \\t]+\\S{1,40}[ \\t]+(?:is[ \\t]+)?${LEAD}(?<v>${WORD})`, like),
  rule(`(?<![A-Za-z])(?:${TYPED}|pass|code)(?:[ \\t]+[a-z]{2,8}){1,5}[ \\t]+${LEAD}(?<v>${WORD})`, strong),
  rule(`(?:one-time|verification|security|2fa|login|your) code(?: is|:)?[ \\t]+(?<v>[A-Z\\d][A-Z\\d-]{3,15})(?![\\w-])`, word => /\d{3}/.test(word)),
  rule(`\\b(?:use|with)[ \\t]+${LEAD}(?<v>[\\x21-\\x7e]{4,64})[ \\t]+as[ \\t]+(?:the[ \\t]+|your[ \\t]+)?(?:${TYPED})`, word => like(word) || plain(word)),
  rule(`(?<v>(?:G-)?\\d{4,8})[ \\t]{1,4}(?:is[ \\t]+your\\b[^\\n]{0,40}code|是(?:你|您)的[^\\n]{0,8}(?:${SAID}))`, always),
  // The name before a colon is covered with the other names; here so that it is known again elsewhere.
  rule(`(?:${SAID}|${TYPED}|pass|pw)["'\`*]{0,3}[ \\t]{0,8}[:：=][ \\t]{0,8}${LEAD}(?<v>${WORD})`, strong),
  // The name on one line and the value alone on the next.
  rule(`(?:${SAID}|(?<![A-Za-z])(?:${TYPED}))[ \\t]{0,8}(?:[（(][^（）()\\n]{0,30}[）)])?[:：]?[ \\t]{0,8}(?:\\r?\\n[ \\t]{0,40}){1,3}(?<v>${WORD})(?=[ \\t]{0,8}(?:\\r?\\n|$))`, word => like(word) || plain(word)),
  // An account and its password told together: 账号/密码：a / X, credentials: admin / X, admin:X
  rule(`(?:${ACCOUNT})[ \\t]{0,8}[/／和及与、&,|+][ \\t]{0,8}(?:${SAID}|${TYPED}|pass|pw)[ \\t]{0,8}(?:[:：=]|是|为)[ \\t]{0,8}(?<v>[^\\n。；]{3,200})`, word => /[\x21-\x7e]{3}/.test(word) && !NOTHING.test(word)),
  rule(`(?:账密|(?:${ACCOUNT})(?:${SAID})|credentials?|creds|login)[ \\t]{0,8}[:：]?[ \\t]{0,8}[\\w.@+-]{2,64}[ \\t]{0,8}[/:：|,， \\t][ \\t]{0,8}${LEAD}(?<v>${WORD})`, like),
  // What follows a mail address, on the line or alone on the next, a line number between them or not.
  rule(`${EMAIL}[*\`"'】>)]{0,3}(?:[ \\t]{0,4}[和跟][ \\t]{0,4}|[ \\t]{0,8}(?:\\r?\\n(?:[ \\t]{0,8}\\d{1,6}(?:\\t|→))?|[|│/,，;；:：、]|-{2,6}>?|=>|→)[ \\t]{0,8}|[ \\t]{1,8}|(?=【)){1,3}${LEAD}(?=(?<v>${WORD}))`, word => word.length >= 5 && !word.includes("/") && !/^[^@]+@[^@]+\.[a-z]{2,24}\W*$/i.test(word) && !/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(word) && like(word)),
  // Commands that take one in the open.
  rule(`\\bhtpasswd\\b[^\\n|;&]{0,200}?[ \\t]-[a-z]{0,8}b[a-z]{0,8}[ \\t]+\\S{1,200}[ \\t]+\\S{1,200}[ \\t]+(?<v>\\S{1,200})`, always),
  rule(`\\b(?:echo|printf)[ \\t]+(?:-[a-z]+[ \\t]+)?(?<v>${QUOTED})[ \\t]*\\|[ \\t]*[^\\n|]{0,200}?(?:\\bsudo\\b[^\\n|]{0,40}[ \\t]-S\\b|\\blogin\\b|--with-token\\b|--password-stdin\\b|\\b(?:ch)?passwd\\b)`, always),
  rule(`\\bsecurity[ \\t]+(?:(?:add|set)-[a-z]+-password\\b[^\\n]{0,300}?[ \\t]-w|unlock-keychain\\b[^\\n]{0,100}?[ \\t]-p)[ \\t]+(?<v>${QUOTED})`, always),
  rule(`\\b(?:docker[ \\t]+login|mongo(?:sh|dump|restore)?|zip|7z\\w?|openssl|ldap\\w+)\\b[^\\n|;&]{0,200}?[ \\t]-(?:p|w|k)[ \\t]*(?<v>${QUOTED})`, word => like(word.replace(/^["']|["']$/g, ""))),
  rule(`\\bgh[ \\t]+secret[ \\t]+set\\b[^\\n|;&]{0,200}?[ \\t](?:-b|--body)[ \\t=]+(?<v>${QUOTED})|--from-literal=[\\w.-]{1,80}=(?<w>${QUOTED})`, always),
  rule(`\\b(?:requirepass|masterauth)[ \\t]+(?<v>\\S{1,200})`, always),
  rule(`\\bsend(?:_user)?[ \\t]+(?:--[ \\t]+)?\\\\*"(?<v>[^"\\\\\\n]{1,200})\\\\+[rn]\\\\*"`, always),
  // Code: fill("#password", "X"), getenv("DB_PASSWORD", "X"), process.env.PASS || "X", setPassword("X"), login("admin", "X"), password: String = "X"
  rule(`["'][^"'\\n]{0,40}(?:${TYPED}|密码|secret|token|_pass)[^"'\\n]{0,20}["'][ \\t]*,[ \\t]*["'](?<v>[^"'\\n]{4,200})["']`, like),
  rule(`(?:${TYPED}|secret|token|pass)\\w{0,20}[ \\t]*(?:\\|\\||\\?\\?|\\(|:[ \\t]*\\w+\\??[ \\t]*=)[ \\t]*["'](?<v>[^"'\\n]{4,200})["']`, like),
  rule(`\\b(?:login|auth|signin|authenticate)\\w{0,20}[ \\t]*=?[ \\t]*\\([ \\t]*["'][^"'\\n]{1,80}["'][ \\t]*,[ \\t]*["'](?<v>[^"'\\n]{4,200})["']`, like),
  // Words that open a wallet.
  rule(`(?:助记词|mnemonic|(?:seed|recovery)[ -](?:phrase|words))[^a-z\\n]{1,12}(?:is[ \\t]+)?(?<v>[a-z]{3,8}(?:[ ,]+[a-z]{3,8}){11,23})`, always),
];

/** Looked for only once everything else is covered: see `atLast` in `mask.ts`. An archive opened, and the words that open a wallet when they stand one to a line or have numbers, some of them covered by now. */
const LATE: Rule[] = [
  rule(`\\bunzip\\b[^\\n|;&]{0,200}?[ \\t]-P[ \\t]*(?<v>${QUOTED})`, word => like(word.replace(/^["']|["']$/g, ""))),
  rule(`(?:助记词|mnemonic|(?:seed|recovery)[ -](?:phrase|words))[^a-z]{1,16}(?:is[ \\t]+(?:\\d[^a-z]{1,4})?)?(?<v>[a-z]{3,8}(?:[\\s,，、]+(?:\\d{1,2}[.、)）:：]?\\s*)?(?:[a-z]{3,8}|⟦遮住了⟧)){11,23})`, always),
];

/** Text kept inside another text writes its line ends as `\\n`. Here they are line ends again, at the same places. */
export const unescaped = (text: string): string => text.replace(/(?<!\\)\\+[nr]|<w?br[ \t]{0,4}\/?>/g, sign => "\n".padStart(sign.length)).replace(/(?<!\\)\\+t/g, sign => "\t".padStart(sign.length));

/** `telling` says whether a name is one whose value is covered. */
export function passwordSpans(text: string, telling: (name: string) => boolean): Span[] {
  const open = unescaped(text);
  return open === text ? spansIn(text, telling) : [...spansIn(text, telling), ...spansIn(open, telling)];
}
export function lateSpans(text: string): Span[] { const open = unescaped(text); return open === text ? ruled(text, LATE) : [...ruled(text, LATE), ...ruled(open, LATE)]; }
function spansIn(text: string, telling: (name: string) => boolean): Span[] {
  const spans = ruled(text, RULES);
  blocks(text, telling, spans); columns(text, telling, spans);
  return spans;
}
function ruled(text: string, rules: readonly Rule[]): Span[] {
  const spans: Span[] = [];
  for (const { find, when } of rules) for (const hit of text.matchAll(find)) {
    const [from, to] = (hit.indices!.groups!.v ?? hit.indices!.groups!.w)!, word = text.slice(from, to).replace(/<\/?[A-Za-z][^]*$/, "").replace(/["'`,;|)\]}>。】]{1,4}$/, "");
    if (word && when(word)) spans.push([from, from + word.length]);
  }
  return spans;
}

/** What models, plans and devices are called: letters and a short number. Pro20x, Claude4.5, GPT-5.6-Sol, iPhone15Pro. A password can be of this shape too, and then only what is said of it tells. */
export const CALLED = /^[a-z]{2,12}[-_]?\d{1,2}(?:\.\d{1,2})?(?:[-_]?(?:x|k|b|pro|plus|max|mini|ultra|air|sol|team)){0,2}$/i;
/** Letters with a number or a sign among them, and no name, link, file or address: once somebody says that it is a password, it can be known again elsewhere. */
export const knowable = (word: string): boolean => word.length >= 6 && word.length <= 40 && mixed(word) && !CALLED.test(word) && !ADDRESS.test(word);
/** What stands after the colon where a password is spoken of, whatever is said in between: 密码是：X, 密码（新）：X, password is: X. */
export const saidWords = (text: string): string[] => [...text.matchAll(new RegExp(`(?:${SAID}|${TYPED})[^\\n:：]{0,12}[:：][ \\t　]*${LEAD}(${WORD})`, "gi"))].map(hit => hit[1]!);

/** `password: >-` with the value on the lines below, further in than the name. */
function blocks(text: string, telling: (name: string) => boolean, spans: Span[]): void {
  for (const hit of text.matchAll(/(?<=^|\n)([ \t]{0,80})(?:- )?["']?([\w.-]{1,80}|[\u4e00-\u9fff]{1,12})["']?[ \t]*:[ \t]*[|>][-+\d]{0,2}[ \t]*\r?\n(?<v>\1[ \t]+[^\n]*(?:\n\1[ \t]+[^\n]*)*)/dg))
    if (telling(hit[2]!)) spans.push(hit.indices!.groups!.v!);
}

/** A table or a list with a head: what stands below 密码 or `token`, for as long as the lines keep the same number of cells. */
function columns(text: string, telling: (name: string) => boolean, spans: Span[]): void {
  let heads: { cell: number; password: boolean }[] = [], mark = "", width = 0, at = 0;
  for (const line of text.split("\n")) {
    const cells = heads.length ? line.split(mark) : [];
    if (heads.length && cells.length === width) {
      let from = at;
      cells.forEach((cell, i) => {
        const head = heads.find(item => item.cell === i), word = cell.replace(/^[\s"'`*]+|[\s"'`*]+$/g, "");
        if (head && word && (mixed(word) || plain(word) || (head.password && digits(word)))) { const start = from + cell.indexOf(word); spans.push([start, start + word.length]); }
        from += cell.length + 1;
      });
    } else if (!heads.length || !/^[\s+|│├┼┤─═-]+$/.test(line)) {
      heads = [];
      if (line.length <= 2000 && telling(line)) for (mark of ["|", "│", "\t", ","]) {
        const names = line.split(mark); width = names.length; if (width < 2) continue;
        heads = names.flatMap((name, cell) => { const word = name.replace(/["'`*]/g, "").trim(); return /^[\w\u4e00-\u9fff -]{2,24}$/.test(word) && telling(word) ? [{ cell, password: new RegExp(`${SAID}|${TYPED}`, "i").test(word) }] : []; });
        if (heads.length) break;
      }
    }
    at += line.length + 1;
  }
  // A row that names what is in its next cell: | 密码 | X |
  for (const hit of text.matchAll(/[|│][ \t*`]{0,8}([\w\u4e00-\u9fff -]{2,24}?)[ \t*`]{0,8}[|│][ \t*`]{0,8}(?<v>[\x21-\x7b\x7d\x7e]{4,200}?)[ \t*`]{0,8}(?=[|│])/dg)) {
    const [from, to] = hit.indices!.groups!.v!, word = text.slice(from, to);
    if (telling(hit[1]!) && (mixed(word) || digits(word))) spans.push([from, to]);
  }
}

/** Passwords told apart in one opened stretch, covered wherever else they stand in it, beside no word that tells. Only those that look like nothing else: a number or a plain word would take ordinary text with it. Held in memory only. */
export class Known {
  private readonly words = new Set<string>();
  /** `sure`: it was told to be one, whatever it looks like. */
  add(word: string, sure = false): void { if (sure || strong(word)) this.words.add(word); }

  learn(text: string, telling: (name: string) => boolean): void {
    if (/@|邮箱|密|口令|码|碼|pass|pwd|pw|cred|login|auth/i.test(text)) for (const [from, to] of passwordSpans(text, telling)) this.add(text.slice(from, to));
  }

  spans(text: string): Span[] {
    const spans: Span[] = [];
    for (const word of this.words) for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) spans.push([at, at + word.length]);
    return spans;
  }
}
