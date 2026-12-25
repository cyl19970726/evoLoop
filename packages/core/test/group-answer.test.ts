import assert from "node:assert/strict";
import { test } from "node:test";
import { answerPart, asksBack, clarificationQuestion, matchGroupAnswer, mentionsMoney, namedRequests, optionOf, shortIds, type GroupAnswerCandidate } from "../src/decision-requests/group-answer.ts";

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
  assert.deepEqual(one(free, "不需要"), { kind: "answer", requestId: free.id, answer: "不需要", resolves: null });
});

test("a letter is an option only of a request that offers options, A to Z alike; affirmations do not pick an option", () => {
  assert.equal(code(one(free, "A")), "LETTER_WITHOUT_OPTIONS");
  assert.equal(code(one(free, "K")), "LETTER_WITHOUT_OPTIONS", "K–Z are letters too");
  assert.equal(code(one(free, "ｚ")), "LETTER_WITHOUT_OPTIONS");
  assert.match((one(free, "Y") as { message: string }).message, /完整的话/, "Y alone is refused, a full sentence is asked for");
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
  for (const answered of ["那就A吧", "可以", "好的[OK]", "不需要了。", "好的呢", "可以的呢", "不不不，先别发", "没有没有，不用", "要不要都行", "同意 不 用改", "没什么"]) {
    assert.equal(asksBack(answered), false, answered);
    assert.equal(code(one(free, answered)), "answer", answered);
  }
  assert.equal(code(one(free, "那就这样吧")), "answer");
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
  for (const money of ["自动扣款 PHP16,250", "另给PHP1400服务费", "USD 280 归属待核", "退 150元", "约 200 美元", "¥50", "补 CNY200"]) assert.equal(mentionsMoney(money), true, money);
  for (const plain of ["群 2780–2797 的邀请受阻", "原单 7b0870e0", "共 2 Premium", "12-16 当天", "游标 4101", "#3143 报告", "第 36 版"]) assert.equal(mentionsMoney(plain), false, plain);
});
