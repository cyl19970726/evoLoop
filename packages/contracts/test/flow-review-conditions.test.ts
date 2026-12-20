// Which acceptance conditions ask for the architecture reviewer's verdict. The wording is taken from Tasks registered in
// the development project between 2026-12-01 and 2026-12-20.
import assert from "node:assert/strict";
import test from "node:test";
import { reviewStepConditions } from "../src/flow.js";

test("conditions that ask for the architecture verdict are found by their number", () => {
  for (const text of ["由同头具名架构复审确认", "架构审核对 #696 给出“通过”", "验收席对新头按原任务三项判据复验通过，架构席对新头具名复审通过",
    "新头经独立验收与具名架构复审再走闸门", "并发回归通过；固定新头、CI、具名独立验收与架构通过结果", "五项同头 CI 通过，独立验收及具名架构复审均对应实际新头",
    "正式签交绑定修正 PR 实际头、同头 CI、独立验收和具名架构复审"])
    assert.deepEqual(reviewStepConditions(`1. 改动可用\n2. ${text}`), [2], text);
});

test("conditions about the product, or that only mention architecture, are left to the check seat", () => {
  for (const text of ["改动可用", "缺验收、缺架构通过或检查失败的 PR 不被合，原因可读", "没有架构审核通过的测试 PR 被闸门拒绝，原因写明缺架构审核",
    "只改页面文案的 PR 不需要架构审核即可合并", "架构文档写明新表的用途", "架构报告的两组并发交错隔离回归通过"])
    assert.deepEqual(reviewStepConditions(`1. ${text}`), [], text);
});
