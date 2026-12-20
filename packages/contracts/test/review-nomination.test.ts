import assert from "node:assert/strict";
import test from "node:test";
import { reviewNomination } from "../src/session-messages.js";

const ref = (text: string) => { const r = reviewNomination(text); return r && "ref" in r ? r.ref : null; };
const problem = (text: string) => { const r = reviewNomination(text); return r && "problem" in r ? r.problem : null; };

test("one line of a message names the PR; everything around it is ordinary text", () => {
  for (const text of ["要求架构审核 local/duration#1", "  要求架构审核  local/duration#1 \t",
    "要求架构审核 local/duration#1\r\n\r\n当前 Delivery：f888ac00\r\n按 Task 要求只核说明和代码是否一致。",
    "验收席已经开始。\n\n要求架构审核 local/duration#1\n说明写在下面。",
    "要求架构审核 local/duration#1\n再写一遍：\n要求架构审核 local/duration#1"])
    assert.equal(ref(text), "local/duration#1", text);
});

test("a line that opens like a nomination but names nothing is a problem that quotes the line", () => {
  for (const line of ["要求架构审核 local/duration#1，交付 f888ac00", "要求架构审核：local/duration#1", "要求架构审核local/duration#1", "要求架构审核 Local/Duration#1",
    "要求架构审核 #714", "要求架构审核 PR 714", "要求架构审核 https://github.com/a/b/pull/7", "要求架构审核 a/b#07", "要求架构审核 a/b#7 b/c#8",
    "- 要求架构审核 a/b#7", "1. 要求架构审核 a/b#7", "**要求架构审核 a/b#7**", "`要求架构审核 a/b#7`", "请要求架构审核 a/b#7", "要求架构审核", "要求架构审核（a/b#7）"])
    assert.ok(problem(`先说一句。\n${line}\n再说一句。`)?.includes(line), line);
  assert.match(problem("要求架构审核 a/b#1\n要求架构审核 a/b#2")!, /只能点名一个 PR.*a\/b#1、a\/b#2/);
  // A good line does not hide a bad one: whoever wrote the second line believes it nominated too.
  assert.ok(problem("要求架构审核 a/b#1\n要求架构审核 a/b#2，交付 x"));
});

test("a full-width or no-break space is named: the line looks right and would otherwise silently nominate nothing", () => {
  for (const line of ["要求架构审核\u3000a/b#7", "要求架构审核\u00a0a/b#7", "\u3000\u3000要求架构审核 a/b#7", "要求架构审核 a/b#7\u3000"])
    assert.match(problem(`先说一句。\n${line}\n再说一句。`)!, /全角空格或不间断空格/, JSON.stringify(line));
  assert.doesNotMatch(problem("要求架构审核：a/b#7")!, /全角空格/);
});

test("mentioning a nomination is not one", () => {
  for (const text of ["已向架构席发送“要求架构审核 local/duration#1”，等结论。", "要求架构审核的任务还有三件。", "> 要求架构审核 local/duration#1",
    "统筹会要求架构审核 a/b#7", "架构审核 a/b#7 通过", "普通消息"])
    assert.equal(reviewNomination(text), null, text);
});
