import assert from "node:assert/strict";
import { test } from "node:test";
import { decisionReaderBriefSchema } from "../src/decision-requests.ts";

test("a decision reader brief accepts a plain question and at most three one-line facts", () => {
  const brief = { question: "请确定由谁负责，并选择方案 A 或方案 B？", facts: ["需求已登记。", "下午可以执行。", "复核人已就绪。"] };
  assert.deepEqual(decisionReaderBriefSchema.parse(brief), brief);
  assert.equal(decisionReaderBriefSchema.safeParse({ question: brief.question, facts: [] }).success, true);
  assert.equal(decisionReaderBriefSchema.safeParse({ ...brief, facts: [...brief.facts, "第四条。"] }).success, false);
  for (const invalid of ["", "请选择？\n", "请选择？\u2028另一行",
    "查看 https://example.invalid/a", "查看（/p/test/documents）", "查看 ../report.md", "检查 HTTP 409", "检查 MESSAGE_GRANT_MISSING",
    "看 awaiting_release", "核验 63e779f1-1036-43ea-8d07-fd79d1597771", "核验 "+"a".repeat(64)]) {
    assert.equal(decisionReaderBriefSchema.safeParse({ question: invalid, facts: [] }).success, false, invalid);
    assert.equal(decisionReaderBriefSchema.safeParse({ question: brief.question, facts: [invalid] }).success, false, invalid);
  }
  assert.equal(decisionReaderBriefSchema.safeParse({ question: "问".repeat(97), facts: [] }).success, false);
  assert.equal(decisionReaderBriefSchema.safeParse({ question: brief.question, facts: ["字".repeat(101)] }).success, false);
});
