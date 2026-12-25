import assert from "node:assert/strict";
import { test } from "node:test";
import { answerHint, clarificationQuestion, matchGroupAnswer, mentionsMoney, shortIds, type GroupAnswerCandidate } from "../src/decision-requests/group-answer.ts";

const release: GroupAnswerCandidate = { id: "a1b2c3d4-0000-4000-8000-000000000001", subject: "是否发布这一版", options: ["同意发布", "先不发"], createdAt: "2026-12-21T08:36:00.000Z" };
const review: GroupAnswerCandidate = { id: "e5f60718-0000-4000-8000-000000000002", subject: "核定新的一版", options: ["同意", "退回"], createdAt: "2026-12-21T08:53:00.000Z" };
const free: GroupAnswerCandidate = { id: "0c0ffee1-0000-4000-8000-000000000003", subject: "提醒要不要人跟进", options: [], createdAt: "2026-12-15T02:00:00.000Z" };
/** The one open request, its short id already sent to this group. */
const one = (candidate: GroupAnswerCandidate, text: string, more: Record<string, unknown> = {}) =>
  matchGroupAnswer({ text, candidates: [candidate], pending: null, shown: new Set([candidate.id]), ...more });
const code = (match: ReturnType<typeof matchGroupAnswer>) => (match as { code?: string }).code ?? match.kind;
const answered = (candidate: GroupAnswerCandidate, text: string) => one(candidate, text).kind === "answer";

// ── A reference judge written from the four rules alone; it does not use the implementation. ──
const YES = ["可以", "可以的", "同意", "确认", "好", "好的", "行", "没问题", "就这样", "照办"];
const NO = ["不行", "不可以", "不同意", "不用", "不要", "先别", "算了"];
const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// The judge's own character sets, written out: ASCII space, tab, newline, return and the ideographic space are whitespace; nothing else
// invisible is (NBSP, U+FEFF, U+2028, zero-width characters are noise).
const WS = "[ \\t\\n\\r\\u3000]";
const SEP = "[ \\t\\n\\r\\u3000，,。.！!～~]";
/** Rule 4 at the end: whitespace, at most one closing mark, whitespace. */
const END = `${WS}*(?:[。.！!～~]${WS}*)?$`;
/** Rule 1: at most one short id, at the start or the end. Rule 4: only these separators between pieces and at the end. */
function judge(text: string, body: string, id: string): boolean {
  const ID = `(?:${escape(id)})`;
  return [`^${body}${END}`, `^${ID}${SEP}+${body}${END}`, `^${body}${SEP}+${ID}${END}`].some(shape => new RegExp(shape, "u").test(text));
}
/** Rule 2: a request without options takes one yes word, two yes words, or one no word. */
const NO_OPTIONS_BODY = `(?:${YES.map(escape).join("|")})(?:${SEP}+(?:${YES.map(escape).join("|")}))?|(?:${NO.map(escape).join("|")})`;
const judgeFree = (text: string) => judge(text, `(?:${NO_OPTIONS_BODY})`, "0c0ffee1");
/** Rule 3: a request with options takes its option letter or an option's text exactly. */
const judgeOptions = (text: string) => judge(text, `(?:[ABab]|${release.options.map(escape).join("|")})`, "a1b2c3d4");

const NOISE = ["不", "不同意", "别", "Leader：", "不行：", "[OK]", "[不同意]", "「", "」", "“", "”", "（", "）", "(", ")", "😂", "👍", "但是…", "？", "?", "3", "12", "\n另一句",
  "\u200B", "\u0338", "Ａ", "\uFEFF", "\u00A0", "\u2028", "...", "。。", "～～", "……"];
/** What may follow a piece at the end: whitespace and at most one closing mark. */
const ALLOWED = ["。", " ", "！", "～", ".", "!", "~", "\u3000", "\n", "。 ", " 。"];
const combos = (word: string) => NOISE.flatMap(noise => [noise + word, word + noise, noise + word + noise]);

test("the implementation and the reference judge agree on every word with every noise fragment; noise is never an answer", () => {
  let checked = 0;
  for (const word of [...YES, ...NO, "好的，可以", "可以 好"]) {
    for (const text of combos(word)) {
      const exact = judgeFree(text);
      assert.equal(answered(free, text), exact, JSON.stringify(text));
      // A fragment that turns the word into another listed word (不 + 行 is 不行) is that word, not noise; anything else is no answer.
      if (exact) assert.ok([...YES, ...NO].includes(text.replace(/[\s，,。.！!～~]+$/u, "")), JSON.stringify(text));
      checked++;
    }
    for (const text of [word, ...ALLOWED.map(sep => word + sep), `0c0ffee1 ${word}`, `${word} 0c0ffee1`, `0c0ffee1，${word}。`]) {
      assert.equal(judgeFree(text), true, JSON.stringify(text));
      assert.equal(answered(free, text), true, JSON.stringify(text));
    }
  }
  for (const word of ["A", "B", ...release.options]) {
    for (const text of combos(word)) {
      assert.equal(answered(release, text), judgeOptions(text), JSON.stringify(text));
      assert.equal(judgeOptions(text), false, JSON.stringify(text));
    }
    for (const text of [word, `${word}。`, `a1b2c3d4 ${word}`, `${word} a1b2c3d4`]) assert.equal(answered(release, text), true, JSON.stringify(text));
  }
  assert.ok(checked > 1000, `${checked} cases`);
});

test("every sentence misjudged in the five review rounds is no answer", () => {
  for (const said of ["可以？", "可以吗", "可以吗。", "可以吗～", "可以吗[疑问]", "行不行", "能不能下周再说", "要不要先问下财务", "是不是还没到账", "有没有别的办法",
    "那B呢", "好不好呀？", "可以吗😂", "可以吗）", "啥意思", "什么时候发", "怎么", "为什么", "哪", "我想想", "等等", "再说", "好的呢", "可以的呢", "不不不，先别发",
    "没有没有，不用", "要不要都行", "同意 不 用改", "没什么", "稍等", "我看看", "可以不", "是吧", "A还是B", "怎么都行", "可以，但是……", "好的吧？", "好的，不用",
    "那就A吧", "那就这样吧", "不需要人工跟进", "不需要了。", "不用了", "行吧", "就这样吧", "算了吧", "好好好", "不用不用", "好的[OK]", "可以[OK]", "确认👍", "Leader：可以",
    "不同意：可以", "不行：可以", "不用：可以", "不：可以", "先别付款：可以", "要先问财务：可以", "等我确认：好", "可以吗：可以", "可以：不行", "可以[不同意]",
    "好的[不要]", "可以[别付钱]", "可以[先问财务]", "「可以」", "“可以”", "选 B。", "Ａ", " 可以", "可以...", "可以。。。。。。", "好～～～", "可以……", "可以，", "。 0c0ffee1",
    "\uFEFF可以", "可以\u00A0", "可\u200B以", "可以\u2028"])
    assert.notEqual(one(free, said).kind, "answer", said);
  // With options, only the letter or an option's exact text: no yes or no is mapped onto options that happen to read like yes and no.
  const yesNo: GroupAnswerCandidate = { ...free, options: ["同意", "不同意"] };
  for (const said of ["可以", "不行", "不同意：可以", "同意。不", "A还是B", "选A"]) assert.notEqual(one(yesNo, said).kind, "answer", said);
  assert.deepEqual(one(yesNo, "不同意"), { kind: "answer", requestId: yesNo.id, answer: "不同意", resolves: null });
  assert.deepEqual(one(yesNo, "a"), { kind: "answer", requestId: yesNo.id, answer: "同意", resolves: null });
});

test("what is answered: the list words exactly, two yes words, the option letter or text; the answer is recorded as written", () => {
  assert.deepEqual(one(free, "可以。"), { kind: "answer", requestId: free.id, answer: "可以", resolves: null });
  assert.deepEqual(one(free, "好的，可以"), { kind: "answer", requestId: free.id, answer: "好的，可以", resolves: null });
  assert.deepEqual(one(free, "不同意！"), { kind: "answer", requestId: free.id, answer: "不同意", resolves: null });
  assert.deepEqual(one(release, "B"), { kind: "answer", requestId: release.id, answer: "先不发", resolves: null });
  assert.deepEqual(one(release, "同意发布"), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  assert.equal(code(one(release, "C")), "ANSWER_NOT_AN_OPTION", "a letter past the options");
  assert.equal(code(one(free, "K")), "LETTER_WITHOUT_OPTIONS");
  assert.equal(code(one(free, "不行 可以")), "NOT_AN_ANSWER", "a no and a yes together");
  assert.equal(code(one(free, "不行，不行")), "NOT_AN_ANSWER", "no is exactly one word");
});

test("a refused attempt carries one hint; a question carries none; with options the hint asks for the short id and a letter", () => {
  const unclear = one(free, "我看看");
  assert.deepEqual([code(unclear), (unclear as { hint?: string }).hint], ["NOT_AN_ANSWER", answerHint([free])]);
  assert.match(answerHint([free]), /“可以”或“不行”/);
  for (const asked of ["可以吗", "可以？", "那B呢", "行吗？"]) {
    const match = one(free, asked);
    assert.deepEqual([code(match), (match as { hint?: string }).hint], ["QUESTION_NOT_ANSWER", undefined], asked);
  }
  const optioned = one(release, "可以");
  assert.equal(code(optioned), "ANSWER_NOT_AN_OPTION");
  assert.equal((optioned as { hint?: string }).hint, "这条没法记成答复：请回短号加选项字母，例如“a1b2c3d4 A”；也可以在 evoLoop 里答。", "not 可以 or 不行 again");
  assert.match(answerHint([free, release]), /a1b2c3d4 A/);
});

test("one open request whose short id this group was never sent: one question, nothing taken", () => {
  const match = matchGroupAnswer({ text: "可以", candidates: [free], pending: null, shown: new Set() });
  assert.equal(match.kind, "clarify");
  assert.equal(match.kind === "clarify" && match.candidateIds.join(), free.id);
  assert.equal(code(matchGroupAnswer({ text: "0c0ffee1 可以", candidates: [free], pending: null })), "answer", "naming it needs no showing");
});

test("two open requests and no short id: one question listing both, nothing picked; an unclear reply is not even asked about", () => {
  const match = matchGroupAnswer({ text: "A", candidates: [release, review], pending: null, shown: new Set([release.id, review.id]) });
  assert.equal(match.kind, "clarify");
  if (match.kind !== "clarify") return;
  assert.deepEqual(match.candidateIds.sort(), [release.id, review.id].sort());
  assert.equal(match.answerText, "A");
  assert.match(match.question, /e5f60718 核定新的一版\na1b2c3d4/, "newest first, each with its short id");
  assert.ok(match.question.split("\n").length <= 5, "fits the send gate's five lines");
  const other: GroupAnswerCandidate = { ...free, id: "1f2e3d4c-0000-4000-8000-000000000004", createdAt: "2026-12-16T02:00:00.000Z" };
  assert.equal(matchGroupAnswer({ text: "可以", candidates: [free, other], pending: null, shown: new Set([free.id, other.id]) }).kind, "clarify", "a clear yes, two requests: nothing closed");
  assert.equal(code(matchGroupAnswer({ text: "我看看", candidates: [free, other], pending: null, shown: new Set([free.id, other.id]) })), "NOT_AN_ANSWER");
  const many = Array.from({ length: 7 }, (_, i) => ({ ...free, id: `${i}0000000-0000-4000-8000-00000000000${i}`, createdAt: `2026-12-1${i}T00:00:00.000Z` }));
  const asked = clarificationQuestion(many);
  assert.equal(asked.split("\n").length, 5);
  assert.match(asked, /另有 3 条没列出）/);
});

test("short ids: at most one, at the start or the end; one naming nothing open is refused; a reply to the question takes the waiting answer only when exactly one waits", () => {
  assert.deepEqual(matchGroupAnswer({ text: "a1b2c3d4 A", candidates: [release, review], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  assert.deepEqual(matchGroupAnswer({ text: "A a1b2c3d4", candidates: [release, review], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  assert.equal(code(matchGroupAnswer({ text: "a1b2c3d4 A e5f60718", candidates: [release, review], pending: null })), "NOT_AN_ANSWER", "two short ids");
  assert.equal(code(matchGroupAnswer({ text: "A a1b2c3d4 。", candidates: [release, review], pending: null })), "answer");
  assert.equal(code(matchGroupAnswer({ text: "deadbeef A", candidates: [release, review], pending: null })), "NAMED_REQUEST_NOT_OPEN");
  assert.equal(code(matchGroupAnswer({ text: "20261222 可以", candidates: [free], pending: null })), "NAMED_REQUEST_NOT_OPEN", "eight digits are a short id piece");
  const pending = { claimId: "c-1", candidateIds: [release.id, review.id], answerTexts: ["B"] };
  assert.deepEqual(matchGroupAnswer({ text: "e5f60718", candidates: [release, review], pending }), { kind: "answer", requestId: review.id, answer: "退回", resolves: pending });
  assert.deepEqual(matchGroupAnswer({ text: "e5f60718 A", candidates: [release, review], pending }), { kind: "answer", requestId: review.id, answer: "同意", resolves: pending });
  const two = { claimId: "c-1", candidateIds: [release.id, review.id], answerTexts: ["A", "B"] };
  assert.equal(code(matchGroupAnswer({ text: "e5f60718", candidates: [release, review], pending: two })), "PENDING_ANSWERS_DIFFER");
  assert.equal(code(matchGroupAnswer({ text: "a1b2c3d4", candidates: [release, review], pending: null })), "NO_ANSWER_TEXT");
});

test("the recorder's request reference is checked, never used to break a tie; an empty one is refused", () => {
  assert.equal(matchGroupAnswer({ text: "A", candidates: [release, review], pending: null, requestRef: "a1b2c3d4", shown: new Set([release.id, review.id]) }).kind, "clarify");
  assert.equal(code(one(release, "A", { requestRef: "e5f60718" })), "REQUEST_MISMATCH");
  assert.equal(code(one(release, "A", { requestRef: "a1b2c3d4" })), "answer");
  assert.equal(code(one(release, "A", { requestRef: "--------" })), "INVALID_REQUEST_REF");
});

test("a message without its own time answers only by naming its request; nothing open is refused", () => {
  assert.equal(code(one(free, "可以", { timeKnown: false })), "MESSAGE_TIME_UNKNOWN");
  assert.equal(code(one(free, "0c0ffee1 可以", { timeKnown: false })), "answer");
  assert.equal(code(matchGroupAnswer({ text: "可以", candidates: [], pending: null })), "NO_OPEN_REQUEST");
});

test("short ids are 8 hex digits, longer only where two requests share them", () => {
  const ids = ["a1b2c3d4-1111-4000-8000-000000000001", "a1b2c3d4-2222-4000-8000-000000000002", "1de80b4f-0000-4000-8000-000000000003"];
  assert.deepEqual([...shortIds(ids).values()], ["a1b2c3d41", "a1b2c3d42", "1de80b4f"]);
});

test("an amount of money is a currency next to a number; order numbers, cursors, counts and dates are not", () => {
  for (const money of ["自动扣款 PHP 1,234", "另给PHP321服务费", "USD 77 归属待核", "退 66元", "约 55 美元", "¥44", "补 CNY33", "300块", "三百元", "€20", "£15", "50刀",
    "200 pesos", "P500", "USDT 100", "100USDT", "500円", "金额：300", "服务费: 50", "US$5"]) assert.equal(mentionsMoney(money), true, money);
  for (const plain of ["群 101–118 的邀请受阻", "原单 0a1b2c3d", "共 3 个号", "11-30 当天", "游标 7001", "#5501 报告", "第 9 版", "USD1234X", "CNY2024A", "元旦", "3 元素",
    "一个元组", "P1 优先级", "P2"]) assert.equal(mentionsMoney(plain), false, plain);
});

test("an option whose text is a single letter is taken only as text, never by position", () => {
  const swapped: GroupAnswerCandidate = { ...free, options: ["B", "A"] };
  assert.deepEqual(one(swapped, "A"), { kind: "answer", requestId: swapped.id, answer: "A", resolves: null });
  assert.deepEqual(one(swapped, "B"), { kind: "answer", requestId: swapped.id, answer: "B", resolves: null });
  const mixed: GroupAnswerCandidate = { ...free, options: ["拒绝", "Y"] };
  assert.equal(code(one(mixed, "A")), "ANSWER_NOT_AN_OPTION", "A is not 拒绝 here");
  assert.deepEqual(one(mixed, "Y"), { kind: "answer", requestId: mixed.id, answer: "Y", resolves: null });
  assert.deepEqual(one(mixed, "拒绝"), { kind: "answer", requestId: mixed.id, answer: "拒绝", resolves: null });
});

test("a message far longer than any answer is no answer, before any parsing", () => {
  const long = "可以".repeat(10_000);
  assert.equal(long.length, 20_000);
  assert.equal(code(one(free, long)), "NOT_AN_ANSWER");
  assert.equal(code(one(release, "可以" + " ".repeat(20_000))), "NOT_AN_ANSWER");
  assert.equal(code(one(free, "0c0ffee1-0000-4000-8000-000000000003 可以，好的。")), "answer", "a whole id and two yes words still fit");
});
