// What the check says to the one who drew.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tellFaults } from "../src/picture/check.mjs";

test("the same fault in many places is one line that says how many and where; others stay one by one", () => {
  const pale = (n, at) => ({ file: `${n}.dc.html`, n, kind: "看不清", say: `“${at}” 对比只有 2.3，要 4.5`, el: "0.1", like: "#aaaaaa 的字在 #ffffff 上，对比只有 2.3，要 4.5", at });
  const lines = tellFaults([pale(1, "甲"), { file: "1.dc.html", n: 1, kind: "切断", say: "“长” 被切掉了一截" }, pale(1, "乙"), pale(3, "丙"), { ...pale(3, "丁"), like: "#bbbbbb 的字在 #ffffff 上，对比只有 1.9，要 4.5" }]);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^看不清：#aaaaaa .*一共 3 处，在第 1、3 块；比如第 1 块（1\.dc\.html，元素 0\.1）“甲”$/);
  assert.match(lines[1], /第 1 块（1\.dc\.html） 切断：“长” 被切掉了一截/);
  assert.match(lines[2], /第 3 块（3\.dc\.html，元素 0\.1） 看不清：“丁”/);
});
