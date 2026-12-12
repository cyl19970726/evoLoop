import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { summarize } from "../examples/agency/daily.mjs";

const input = JSON.parse(await readFile(new URL("../examples/agency/day.json", import.meta.url), "utf8"));
test("the agency example groups evidence without closing cases or filing duplicate developer tasks", () => {
  const [a,b,c] = input.items;
  const report = summarize(input);
  assert.deepEqual(summarize({ ...input, items: [c,b,a] }), report);
  assert.equal(report.issues.length, 2);
  assert.equal(report.issues[0].urgent, true);
  assert.deepEqual(report.issues[0].next, { verify: [c.caseTaskId] });
  assert.deepEqual(report.issues[1].next, { dev: [a.caseTaskId], reproduce: [b.caseTaskId] });
  const again = summarize({ ...input, items: [{ ...c, state: "verified" },
    { ...c, caseTaskId: b.caseTaskId, devTaskId: a.caseTaskId, state: "reopened" }] });
  assert.equal(again.issues[0].reconcileDuplicates, true);
  assert.deepEqual(again.issues[0].next, { dev: [b.caseTaskId], reportBack: [c.caseTaskId] });
});
test("no arbitrary chat payload, duplicate case state or retest without a developer reference", () => {
  const [a] = input.items;
  for (const items of [[{ ...a, text: "raw chat" }], [a,a], [{ ...a, state: "retest" }]])
    assert.throws(() => summarize({ ...input, items }));
});
