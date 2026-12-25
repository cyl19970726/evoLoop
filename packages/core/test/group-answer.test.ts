import assert from "node:assert/strict";
import { test } from "node:test";
import { answerPart, clarificationQuestion, matchGroupAnswer, namedRequests, optionOf, shortIds, type GroupAnswerCandidate } from "../src/decision-requests/group-answer.ts";

const release: GroupAnswerCandidate = { id: "a1b2c3d4-0000-4000-8000-000000000001", subject: "是否发布这一版", options: ["同意发布", "先不发"], createdAt: "2026-12-21T08:36:00.000Z" };
const review: GroupAnswerCandidate = { id: "e5f60718-0000-4000-8000-000000000002", subject: "核定新的一版", options: ["同意", "退回"], createdAt: "2026-12-21T08:53:00.000Z" };
const free: GroupAnswerCandidate = { id: "0c0ffee1-0000-4000-8000-000000000003", subject: "提醒要不要人跟进", options: [], createdAt: "2026-12-15T02:00:00.000Z" };

test("one open request: a bare letter picks its option, free words answer a request without options", () => {
  assert.deepEqual(matchGroupAnswer({ text: "A", candidates: [release], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  assert.deepEqual(matchGroupAnswer({ text: "选 B。", candidates: [release], pending: null }), { kind: "answer", requestId: release.id, answer: "先不发", resolves: null });
  assert.deepEqual(matchGroupAnswer({ text: "Ａ", candidates: [release], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null }, "full-width letter");
  assert.deepEqual(matchGroupAnswer({ text: "同意发布", candidates: [release], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null }, "the option's own words");
  assert.deepEqual(matchGroupAnswer({ text: "不需要", candidates: [free], pending: null }), { kind: "answer", requestId: free.id, answer: "不需要", resolves: null });
});

test("a letter is an option only of a request that offers options; affirmations do not pick an option", () => {
  assert.equal((matchGroupAnswer({ text: "A", candidates: [free], pending: null }) as { code: string }).code, "LETTER_WITHOUT_OPTIONS");
  assert.equal((matchGroupAnswer({ text: "可以", candidates: [release], pending: null }) as { code: string }).code, "ANSWER_NOT_AN_OPTION");
  assert.equal((matchGroupAnswer({ text: "C", candidates: [release], pending: null }) as { code: string }).code, "ANSWER_NOT_AN_OPTION", "a letter past the options");
  assert.equal(optionOf("b", release.options), "先不发");
});

test("two open requests and no short id: one question listing both, nothing picked", () => {
  const match = matchGroupAnswer({ text: "A", candidates: [release, review], pending: null });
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
  assert.match(asked, /另有 3 条没列出/);
});

test("the recorder's request reference is checked, never used to break a tie", () => {
  assert.equal(matchGroupAnswer({ text: "A", candidates: [release, review], pending: null, requestRef: "a1b2c3d4" }).kind, "clarify");
  assert.equal((matchGroupAnswer({ text: "A", candidates: [release], pending: null, requestRef: "e5f60718" }) as { code: string }).code, "REQUEST_MISMATCH");
  assert.equal(matchGroupAnswer({ text: "A", candidates: [release], pending: null, requestRef: "a1b2c3d4" }).kind, "answer");
});

test("a short id names the request; the reply to the question takes the answer that waited", () => {
  assert.deepEqual(matchGroupAnswer({ text: "a1b2c3d4 A", candidates: [release, review], pending: null }), { kind: "answer", requestId: release.id, answer: "同意发布", resolves: null });
  const pending = { claimId: "c-1", candidateIds: [release.id, review.id], answerText: "B" };
  assert.deepEqual(matchGroupAnswer({ text: "e5f60718", candidates: [release, review], pending }), { kind: "answer", requestId: review.id, answer: "退回", resolves: pending });
  assert.deepEqual(matchGroupAnswer({ text: "e5f60718 A", candidates: [release, review], pending }), { kind: "answer", requestId: review.id, answer: "同意", resolves: pending }, "its own answer counts");
  assert.equal((matchGroupAnswer({ text: "deadbeef A", candidates: [release, review], pending: null }) as { code: string }).code, "NAMED_REQUEST_NOT_OPEN");
  assert.equal(matchGroupAnswer({ text: "a1b2c3d4 e5f60718 A", candidates: [release, review], pending: null }).kind, "clarify", "two named: still one question");
  assert.equal((matchGroupAnswer({ text: "a1b2c3d4", candidates: [release, review], pending: null }) as { code: string }).code, "NO_ANSWER_TEXT");
});

test("order numbers are not request ids; nothing open is refused", () => {
  const { named, rest, unknown } = namedRequests("单号 20261222 可以", [free]);
  assert.deepEqual([named, unknown], [[], false]);
  assert.equal(answerPart(rest), "单号 20261222 可以");
  assert.equal((matchGroupAnswer({ text: "A", candidates: [], pending: null }) as { code: string }).code, "NO_OPEN_REQUEST");
});

test("short ids are 8 hex digits, longer only where two requests share them", () => {
  const ids = ["a1b2c3d4-1111-4000-8000-000000000001", "a1b2c3d4-2222-4000-8000-000000000002", "1de80b4f-0000-4000-8000-000000000003"];
  assert.deepEqual([...shortIds(ids).values()], ["a1b2c3d41", "a1b2c3d42", "1de80b4f"]);
});
