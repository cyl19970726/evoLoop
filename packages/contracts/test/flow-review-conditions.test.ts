// Which acceptance conditions ask for the architecture reviewer's verdict. The wording is taken from Tasks registered in
// the development project between 2026-12-01 and 2026-12-20.
import assert from "node:assert/strict";
import test from "node:test";
import { onlyAwaitsReview, reviewStepConditions, verdictConditions } from "../src/flow.js";

test("conditions that ask for the architecture verdict are found by their number", () => {
  for (const text of ["由同头具名架构复审确认", "架构审核对 #696 给出“通过”", "验收席对新头按原任务三项判据复验通过，架构席对新头具名复审通过",
    "新头经独立验收与具名架构复审再走闸门", "并发回归通过；固定新头、CI、具名独立验收与架构通过结果", "五项同头 CI 通过，独立验收及具名架构复审均对应实际新头",
    "正式签交绑定修正 PR 实际头、同头 CI、独立验收和具名架构复审"])
    assert.deepEqual(verdictConditions(`1. 改动可用\n2. ${text}`), [2], text);
});

test("conditions about the product, or that only mention architecture, are left to the check seat", () => {
  for (const text of ["改动可用", "没有架构审核的 PR 被拒", "缺验收、缺架构通过或检查失败的 PR 不被合，原因可读", "没有架构审核通过的测试 PR 被闸门拒绝，原因写明缺架构审核",
    "只改页面文案的 PR 不需要架构审核即可合并", "架构文档写明新表的用途", "架构报告的两组并发交错隔离回归通过"])
    assert.deepEqual([verdictConditions(`1. ${text}`), reviewStepConditions(`1. ${text}`)], [[], []], text);
});

test("a reason that says only that the verdict has not arrived is told from a real failure that mentions architecture", () => {
  for (const text of ["还没有架构复审", "架构还没给结论", "架构席还没给结论，所以这条不能算过", "等架构席给结论", "缺架构审核结论。", "架构复审未完成", "没有架构席的具名复审",
    "本席复验通过，但架构席对新头尚未复审", "架构审核没有结论；第 3 条未满足", "尚无同头具名架构通过结果",
    // Recorded on 2026-12 in the development project: the finished work was sent back for it.
    "本席隔离实测已通过，但读回时无绑定 e06a5343 的同头具名架构通过报告；架构任务 a8d816f9 仍 in_progress 且零交付、零观察。"])
    assert.equal(onlyAwaitsReview(text), true, text);
  for (const text of ["架构文档没写新表用途", "架构文档没有给出新表的用途", "没按架构复审意见修改", "未按架构审核要求补测试", "架构席上次提的问题还没改", "架构审核要求的回归没有跑",
    "架构席要求的测试没有通过", "架构图没有更新", "缺架构文档", "还没有架构复审，而且第二项输出不对", "架构席还没给结论；新头复验失败", "架构席还没给结论，所以新头的输出不对", "新头上复验失败", "违反架构约束：跨模块直接写表", "", "交付的头和任务写的不是同一个"])
    assert.equal(onlyAwaitsReview(text), false, text);
});

test("only a condition that asks for nothing but the architecture verdict is left to the review step; one that also asks a check is mixed", () => {
  const sample = "1. The change works.\n2. 验收席对新头复验通过，架构席对新头具名复审通过。\n3. 由同头具名架构复审确认";
  assert.deepEqual(reviewStepConditions(sample), [3]);
  assert.deepEqual(verdictConditions(sample), [2, 3], "both still ask for the verdict: the review step gives it for each");
  for (const text of ["由同头具名架构复审确认", "经架构审核通过", "架构席具名复审通过。", "架构席对新头具名复审通过", "架构复审通过", "须经架构席审核认可"])
    assert.deepEqual(reviewStepConditions(`1. 改动可用\n2. ${text}`), [2], text);
  // Two seats in one sentence, or the verdict plus anything else to check: the check seat still answers for the condition.
  for (const text of ["架构席复审通过后由验收席确认", "验收席与架构席均通过", "验收席对新头按原任务三项判据复验通过，架构席对新头具名复审通过",
    "新头经独立验收与具名架构复审再走闸门", "五项同头 CI 通过，独立验收及具名架构复审均对应实际新头", "架构复审通过且回归测试全绿",
    "并发回归通过；固定新头、CI、具名独立验收与架构通过结果",
    // 12-22 review of a703fa46: wordings the old block list took for the verdict alone. A number, a Latin letter, a space or a bracket is
    // reason enough to keep the check seat's duty.
    "架构审核对 #696 给出“通过”", "Tests pass 架构席复审通过", "架构席复审通过 dev-check 重跑通过", "业务第 2 项成立 架构审核通过", "五项全绿 架构席复审通过",
    "dev-check 独立重跑 架构席复审通过", "架构席复审通过 需求席核用", "统筹确认范围 架构席复审通过", "架构席复审通过（含 owner 走查）",
    "owner 走查通过 架构席复审通过", "架构席复审通过 用户能看到新入口", "架构席复审通过 the page renders", "真人点一次通过 架构审核通过",
    "架构席复审通过 / 冒烟通过", "架构席复审通过+冒烟通过"]) {
    assert.deepEqual(reviewStepConditions(`1. 改动可用\n2. ${text}`), [], text);
    assert.deepEqual(verdictConditions(`1. 改动可用\n2. ${text}`), [2], text);
  }
});

test("a condition that asks for the verdict alone becomes mixed with anything the allow list does not name added to it", () => {
  for (const pure of ["由同头具名架构复审确认", "架构席对新头具名复审通过", "须经架构席审核认可"]) {
    assert.deepEqual(reviewStepConditions(`1. ${pure}`), [1], pure);
    for (const tail of ["ok", "页面正常", "（见附件）", "v2", "/ 冒烟", "+回归", "且日志干净", "Owner signs"]) {
      for (const text of [`${pure} ${tail}`, `${pure}${tail}`, `${tail} ${pure}`]) {
        assert.deepEqual(reviewStepConditions(`1. ${text}`), [], text);
        assert.deepEqual(verdictConditions(`1. ${text}`), [1], text);
      }
    }
  }
});
