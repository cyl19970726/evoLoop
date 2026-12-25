import assert from "node:assert/strict";
import { test } from "node:test";
import { answerPart, asksBack, clarificationQuestion, clearAnswer, matchGroupAnswer, mentionsMoney, namedRequests, optionOf, shortIds, type GroupAnswerCandidate } from "../src/decision-requests/group-answer.ts";

const release: GroupAnswerCandidate = { id: "a1b2c3d4-0000-4000-8000-000000000001", subject: "是否发布这一版", options: ["同意发布", "先不发"], createdAt: "2026-12-21T08:36:00.000Z" };
const review: GroupAnswerCandidate = { id: "e5f60718-0000-4000-8000-000000000002", subject: "核定新的一版", options: ["同意", "退回"], createdAt: "2026-12-21T08:53:00.000Z" };
const free: GroupAnswerCandidate = { id: "0c0ffee1-0000-4000-8000-000000000003", subject: "提醒要不要人跟进", options: [], createdAt: "2026-12-15T02:00:00.000Z" };
/** The one open request, its short id already sent to this group. */
const one = (candidate: GroupAnswerCandidate, text: string, more: Record<string, unknown> = {}) =>
  matchGroupAnswer({ text, candidates: [candidate], pending: null, shown: new Set([candidate.id]), ...more });
const code = (match: ReturnType<typeof matchGroupAnswer>) => (match as { code?: string }).code ?? match.kind;

test("one open request shown in this group: a bare letter picks its option, free words answer a request without options", () => {
  assert.deepEqual(one(release, "A"), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  assert.deepEqual(one(release, "选 B。"), { kind: "answer", requestId: release.id, answer: "先不发", resolves: null });
  assert.deepEqual(one(release, "Ａ"), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null }, "full-width letter");
  assert.deepEqual(one(release, "同意发布"), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null }, "the option's own words");
  assert.deepEqual(one(free, "不用"), { kind: "answer", requestId: free.id, answer: "不用", resolves: null });
});

test("a letter is an option only of a request that offers options, A to Z alike; affirmations do not pick an option", () => {
  assert.equal(code(one(free, "A")), "LETTER_WITHOUT_OPTIONS");
  assert.equal(code(one(free, "K")), "LETTER_WITHOUT_OPTIONS", "K–Z are letters too");
  assert.equal(code(one(free, "ｚ")), "LETTER_WITHOUT_OPTIONS");
  assert.match((one(free, "Y") as { message: string }).message, /“可以”或“不行”/, "Y alone is refused; a clear 可以 or 不行 is asked for");
  assert.equal(code(one(release, "可以")), "ANSWER_NOT_AN_OPTION");
  assert.equal(code(one(release, "C")), "ANSWER_NOT_AN_OPTION", "a letter past the options");
  assert.equal(code(one(release, "Q")), "ANSWER_NOT_AN_OPTION");
  assert.equal(optionOf("b", release.options), "先不发");
});

test("a question is never an answer", () => {
  assert.equal(code(one(free, "可以？")), "NOT_AN_ANSWER");
  assert.equal(code(one(free, "可以吗")), "NOT_AN_ANSWER");
  assert.equal(code(one(free, "可以吗？")), "NOT_AN_ANSWER");
  assert.equal(code(one(release, "A?")), "NOT_AN_ANSWER");
  assert.equal(code(one(free, `${free.id.slice(0, 8)} 这个要怎么办么`)), "NOT_AN_ANSWER");
  for (const asked of ["可以吗。", "可以吗～", "可以吗[疑问]", "行不行", "能不能下周再说", "要不要先问下财务", "是不是还没到账", "有没有别的办法", "那B呢", "好不好呀？",
    "可以吗😂", "可以吗）", "啥意思", "什么时候发", "怎么", "为什么", "哪", "我想想", "等等", "再说"])
    assert.equal(code(one(free, asked)), "NOT_AN_ANSWER", asked);
  // Not questions, and still no answer: a request without options takes only a clear yes or no.
  for (const said of ["那就A吧", "好的呢", "可以的呢", "不不不，先别发", "没有没有，不用", "要不要都行", "同意 不 用改", "没什么"]) assert.equal(asksBack(said), false, said);
});

test("a request without options takes only a whole reply of clear yes or no words; anything else closes nothing", () => {
  for (const yes of ["可以", "可以的", "好的[OK]", "好的呢", "可以的呢", "好好好", "同意。", "确认👍", "行吧", "就这样吧", "没问题", "照办", "好的，可以", "Leader：可以"])
    assert.deepEqual([code(one(free, yes)), clearAnswer(yes)], ["answer", "yes"], yes);
  for (const no of ["不行", "不用了", "不用不用", "不同意", "不可以", "不要", "先别", "算了吧"])
    assert.deepEqual([code(one(free, no)), clearAnswer(no)], ["answer", "no"], no);
  for (const unclear of ["稍等", "我看看", "可以不", "是吧", "A还是B", "怎么都行", "可以，但是……", "好的吧？", "好的，不用", "那就A吧", "那就这样吧", "不需要人工跟进",
    "不不不，先别发", "没有没有，不用", "要不要都行", "同意 不 用改", "没什么"]) {
    const match = one(free, unclear);
    assert.equal(code(match), "NOT_AN_ANSWER", unclear);
    assert.match((match as { message: string }).message, /“可以”或“不行”|问话/, unclear);
  }
  assert.equal(clearAnswer("可以，但是……"), null);
});

test("two open requests and a clear yes with no short id: one question, nothing closed; an unclear reply is not even asked about", () => {
  const other: GroupAnswerCandidate = { ...free, id: "1f2e3d4c-0000-4000-8000-000000000004", createdAt: "2026-12-16T02:00:00.000Z" };
  const both = new Set([free.id, other.id]);
  assert.equal(matchGroupAnswer({ text: "可以", candidates: [free, other], pending: null, shown: both }).kind, "clarify");
  assert.equal(code(matchGroupAnswer({ text: "我看看", candidates: [free, other], pending: null, shown: both })), "NOT_AN_ANSWER");
});

test("a yes or no maps onto options only when the two options are themselves a clear yes and a clear no", () => {
  const yesNo: GroupAnswerCandidate = { ...free, options: ["同意", "不同意"] };
  assert.deepEqual(one(yesNo, "可以"), { kind: "answer", requestId: yesNo.id, answer: "同意", resolves: null });
  assert.deepEqual(one(yesNo, "不行"), { kind: "answer", requestId: yesNo.id, answer: "不同意", resolves: null });
  assert.equal(code(one(yesNo, "我看看")), "ANSWER_NOT_AN_OPTION");
  assert.equal(code(one(release, "可以")), "ANSWER_NOT_AN_OPTION", "同意发布 / 先不发 are not a plain yes and no");
});

test("one open request whose short id this group was never sent: one question, nothing taken", () => {
  const match = matchGroupAnswer({ text: "可以", candidates: [free], pending: null, shown: new Set() });
  assert.equal(match.kind, "clarify");
  assert.equal(match.kind === "clarify" && match.candidateIds.join(), free.id);
  assert.equal(matchGroupAnswer({ text: "可以", candidates: [free], pending: null }).kind, "clarify", "nothing shown: ask");
  assert.equal(code(matchGroupAnswer({ text: `${free.id.slice(0, 8)} 可以`, candidates: [free], pending: null })), "answer", "naming it needs no showing");
});

test("two open requests and no short id: one question listing both, nothing picked", () => {
  const match = matchGroupAnswer({ text: "A", candidates: [release, review], pending: null, shown: new Set([release.id, review.id]) });
  assert.equal(match.kind, "clarify");
  if (match.kind !== "clarify") return;
  assert.deepEqual(match.candidateIds.sort(), [release.id, review.id].sort());
  assert.equal(match.answerText, "A");
  assert.match(match.question, /^是指哪一条？/);
  assert.match(match.question, /e5f60718 核定新的一版\na1b2c3d4/, "newest first, each with its short id");
  assert.ok(match.question.split("\n").length <= 5, "fits the send gate's five lines");
  const many = Array.from({ length: 7 }, (_, i) => ({ ...free, id: `${i}0000000-0000-4000-8000-00000000000${i}`, createdAt: `2026-12-1${i}T00:00:00.000Z` }));
  const asked = clarificationQuestion(many);
  assert.equal(asked.split("\n").length, 5);
  assert.match(asked, /另有 3 条没列出）/);
  assert.doesNotMatch(asked, /也可以回/, "short ids it does not show are not offered");
});

test("the recorder's request reference is checked, never used to break a tie; an empty one is refused", () => {
  assert.equal(matchGroupAnswer({ text: "A", candidates: [release, review], pending: null, requestRef: "a1b2c3d4", shown: new Set([release.id, review.id]) }).kind, "clarify");
  assert.equal(code(one(release, "A", { requestRef: "e5f60718" })), "REQUEST_MISMATCH");
  assert.equal(code(one(release, "A", { requestRef: "a1b2c3d4" })), "answer");
  assert.equal(code(one(release, "A", { requestRef: "--------" })), "INVALID_REQUEST_REF");
  assert.equal(code(one(release, "A", { requestRef: "" })), "INVALID_REQUEST_REF");
});

test("a short id names the request; a reply to the question takes the waiting answer only when exactly one waits", () => {
  assert.deepEqual(matchGroupAnswer({ text: "a1b2c3d4 A", candidates: [release, review], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  const pending = { claimId: "c-1", candidateIds: [release.id, review.id], answerTexts: ["B"] };
  assert.deepEqual(matchGroupAnswer({ text: "e5f60718", candidates: [release, review], pending }), { kind: "answer", requestId: review.id, answer: "退回", resolves: pending });
  assert.deepEqual(matchGroupAnswer({ text: "e5f60718 A", candidates: [release, review], pending }), { kind: "answer", requestId: review.id, answer: "同意", resolves: pending }, "its own answer counts");
  const two = { claimId: "c-1", candidateIds: [release.id, review.id], answerTexts: ["A", "B"] };
  assert.equal(code(matchGroupAnswer({ text: "e5f60718", candidates: [release, review], pending: two })), "PENDING_ANSWERS_DIFFER", "two different answers wait: never the latest");
  assert.equal(code(matchGroupAnswer({ text: "e5f60718 B", candidates: [release, review], pending: two })), "answer", "短号 + 答案 settles it");
  assert.equal(code(matchGroupAnswer({ text: "deadbeef A", candidates: [release, review], pending: null })), "NAMED_REQUEST_NOT_OPEN");
  assert.equal(matchGroupAnswer({ text: "a1b2c3d4 e5f60718 A", candidates: [release, review], pending: null }).kind, "clarify", "two named: still one question");
  assert.equal(code(matchGroupAnswer({ text: "a1b2c3d4", candidates: [release, review], pending: null })), "NO_ANSWER_TEXT");
});

test("a message without its own time answers only by naming its request", () => {
  assert.equal(code(one(free, "可以", { timeKnown: false })), "MESSAGE_TIME_UNKNOWN");
  assert.equal(code(one(free, `${free.id.slice(0, 8)} 可以`, { timeKnown: false })), "answer");
});

test("digits that name another request of the project are never plain text; other digits are", () => {
  const closed = "20261222-0000-4000-8000-0000000000aa";
  assert.equal(code(one(free, "20261222 可以", { others: [closed] })), "NAMED_REQUEST_NOT_OPEN");
  const { named, rest, unknown } = namedRequests("单号 20261223 可以", [free], [closed]);
  assert.deepEqual([named, unknown], [[], false]);
  assert.equal(answerPart(rest), "单号 20261223 可以");
  assert.equal(code(matchGroupAnswer({ text: "A", candidates: [], pending: null })), "NO_OPEN_REQUEST");
});

test("short ids are 8 hex digits, longer only where two requests share them", () => {
  const ids = ["a1b2c3d4-1111-4000-8000-000000000001", "a1b2c3d4-2222-4000-8000-000000000002", "1de80b4f-0000-4000-8000-000000000003"];
  assert.deepEqual([...shortIds(ids).values()], ["a1b2c3d41", "a1b2c3d42", "1de80b4f"]);
});

test("an amount of money is a currency next to a number; order numbers, cursors, counts and dates are not", () => {
  for (const money of ["自动扣款 PHP 1,234", "另给PHP321服务费", "USD 77 归属待核", "退 66元", "约 55 美元", "¥44", "补 CNY33"]) assert.equal(mentionsMoney(money), true, money);
  for (const plain of ["群 101–118 的邀请受阻", "原单 0a1b2c3d", "共 3 个号", "11-30 当天", "游标 7001", "#5501 报告", "第 9 版"]) assert.equal(mentionsMoney(plain), false, plain);
  for (const money of ["300块", "三百元", "五十美元", "两块", "€20", "£15", "20$", "50刀", "200 pesos", "1 peso", "P500", "USDT 100", "100USDT", "500円",
    "金额：300", "服务费: 50", "费用：12", "价格:99", "退款：8", "US$5"]) assert.equal(mentionsMoney(money), true, money);
  for (const plain of ["USD1234X", "CNY2024A", "EUR2024Q1", "元旦", "3 元素", "一个元组", "P1 优先级", "P2"]) assert.equal(mentionsMoney(plain), false, plain);
});
