import assert from "node:assert/strict";
import test from "node:test";
import { saysWhatWasSeen, writeWhatWasSeen } from "../src/live-use.js";

test("a short sentence that says what was on the screen is taken", () => {
  for (const seen of ["列表出来了", "返回 200", "按钮变灰", "弹出确认框", "页面打开了", "金额是 0", "标题正确", "没有报错",
    "可以正常打开订单页", "白屏", "返回 200 OK", "支付测试通过"])
    assert.equal(saysWhatWasSeen(seen), true, seen);
});

test("a verdict with nothing seen is not taken: nothing, or one character, is left once the stock phrases are off", () => {
  for (const seen of [undefined, "", "好", "ok", "通过", "通过了", "已验证通过", "pass ✓", "见上", "见上面", "好的，OK。", "没问题，通过",
    "没有任何问题", "没有问题了", "已经确认过", "功能测试全部完成", "测试通过", "验收通过", "功能正常", "全部通过", "已确认，确认无误。"])
    assert.equal(saysWhatWasSeen(seen), false, String(seen));
  assert.doesNotMatch(writeWhatWasSeen, /6 个字/);
});
