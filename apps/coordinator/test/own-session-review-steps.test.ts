import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { OwnSessionReviewStepRecord } from "@evoloop/contracts/own-session-store";
import type { WorkspaceEntry, WorkspaceTool } from "@evoloop/contracts/session-timeline";
import { ReviewSteps, seenIn } from "../src/own-sessions/review-steps.js";

const copy = mkdtempSync(join(tmpdir(), "evoloop-steps-")), real = realpathSync(copy);
after(() => rmSync(copy, { recursive: true, force: true }));
const base = (id: string) => ({ id, turnId: "t", nativeItemId: id, author: { kind: "session" as const, id: "t", label: "Agent" }, origin: null, occurredAt: null, observedAt: "2027-01-02T10:00:00.000Z", freshness: "persisted" as const, truncated: false });
const ran = (id: string, command: string, output: string | null = "", state: WorkspaceTool["state"] = "completed"): WorkspaceTool => ({ ...base(id), nativeKind: "commandExecution", kind: "tool", name: "Command", summary: "Command", preview: command, state, durationMs: 20, exitCode: state === "completed" ? 0 : null,
  detailAvailable: true, detailReason: null, detail: { input: `/bin/zsh -lc '${command}'`, output, error: null, resources: [] } });
const said = (id: string, body: string): WorkspaceEntry => ({ ...base(id), nativeKind: "agentMessage", kind: "message", role: "assistant", phase: "commentary", body, clientId: null, state: "completed" });
/** Where the steps go; it can be told to fail. */
function kept(soFar = 0) {
  const rows = new Map<number, OwnSessionReviewStepRecord>(), switches = { fails: (_: readonly OwnSessionReviewStepRecord[]): boolean => false };
  const steps = new ReviewSteps(async all => { if (switches.fails(all)) throw new Error("no"); for (const one of JSON.parse(JSON.stringify(all)) as OwnSessionReviewStepRecord[]) rows.set(one.step.n, one); }, copy, soFar, "2027-01-02T10:00:00.000Z");
  return { steps, switches, rows, entry: (n: number) => { const step = rows.get(n)!.step; assert.equal(step.kind, "entry"); return (step as Extract<typeof step, { kind: "entry" }>).entry as WorkspaceTool; } };
}
const at = { ran: null, tried: false, file: null, line: null };

test("a step is the same one from its beginning to its end; what it was given and wrote is apart, without credentials and without where the copy was", async () => {
  const { steps, rows, entry } = kept();
  steps.see(said("a", "先看看。")); steps.see(ran("b", `cd ${real} && cat ${copy}/src/a.ts`, null, "running"));
  steps.see(ran("b", `cd ${real} && cat ${copy}/src/a.ts`, `${real}/src/a.ts\nAPI_KEY=abcdef123456\n`)); steps.see(said("c", "```json\n{\"findings\":[],\"untried\":[]}\n```"));
  steps.see(ran("d", "sh -c \"echo 1\" | node -e \"2\"")); await steps.end();
  assert.deepEqual([...rows.keys()], [1, 2, 3], "the answer itself is no step"); assert.equal(entry(3).preview, "sh -c \"echo 1\" | node -e \"2\"");
  const row = entry(2); assert.deepEqual([row.state, row.preview, "detail" in row], ["completed", "cd . && cat src/a.ts", false]);
  assert.deepEqual(rows.get(2)!.detail!.detail, { input: "cd . && cat src/a.ts", output: "src/a.ts\n[redacted]\n", error: null, resources: [] });
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /evoloop-steps-|abcdef123456/);
});

test("of a long output the two ends are kept, and a credential the cut goes through is not", async () => {
  const { steps, rows } = kept(), secret = `sk-${"a1".repeat(30)}`, long = `开头\n${"x".repeat(1_980)}${secret}\n${"中间一行\n".repeat(20_000)}${secret} 最后一行\n`;
  steps.see(ran("a", "npm test", long)); await steps.end();
  const { detail, truncated } = rows.get(1)!.detail!; assert.equal(truncated, true); assert.ok(detail!.output!.length < 9_000); assert.match(detail!.output!, /^开头[\s\S]*中间的没有留下[\s\S]*最后一行\n$/); assert.doesNotMatch(JSON.stringify(rows.get(1)), /a1a1a1/);
});

test("what it changed in the copy is kept as the change", async () => {
  const { steps, rows, entry } = kept();
  steps.see({ ...ran("a", "x"), nativeKind: "fileChange", name: "File change", detail: { input: "[raw]", output: null, error: null, resources: [] }, files: [{ path: "a.ts", kind: "update", added: 1, removed: 0, diff: `+${"长".repeat(9_000)}` }] }); await steps.end();
  assert.deepEqual(entry(1).files, [{ path: "a.ts", kind: "update", added: 1, removed: 0 }]); const whole = rows.get(1)!.detail!;
  assert.deepEqual([whole.files![0]!.diff!.length, whole.files![0]!.diffTruncated, whole.detail!.input, whole.truncated], [8_000, true, null, true]);
});

test("what was found goes to the step that is the one it names, and to none where that is not sure", async () => {
  const { steps } = kept(), tried = (ran: string | null) => steps.stepOf({ ...at, tried: true, ran });
  steps.see(ran("a", "npm test -- money")); steps.see(ran("b", `cd ${real}/apps && node 试.mjs -5`)); steps.see(ran("c", "npm test -- other")); steps.see(ran("d", "npm test -- money")); steps.see(ran("e", "node 还在跑.mjs", null, "running"));
  assert.equal(tried("npm test -- money"), 4, "the last time"); assert.equal(tried("`node 试.mjs  -5`"), 2); assert.equal(tried(`cd ${copy}/apps && node 试.mjs -5`), 2); assert.equal(tried("$ cd apps && node 试…"), 2);
  for (const not of ["npm test", "node", "node 别的.mjs", "node 还在跑.mjs", "", null]) assert.equal(tried(not), null, String(not));
  await steps.end();
});

test("what was only read goes to where those lines were seen last, in the file or in the diff; a part of a file that does not have them is not it", async () => {
  const { steps } = kept(), read = (file: string | null, line: number | null) => steps.stepOf({ ...at, file, line });
  steps.see(ran("a", "git diff HEAD", "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,2 +10,3 @@\n x\n+y\n z\n")); steps.see(ran("b", "sed -n \"1,50p\" src/b.ts && cat ./src/c.ts")); steps.see(ran("c", "nl -ba src/b.ts | sed -n \"200,260p\"")); steps.see(ran("d", "cat src/b.ts | head")); steps.see(ran("e", "rg money src/b.ts"));
  assert.deepEqual([read("src/a.ts", 12), read("src/a.ts", 13), read("src/b.ts", 50), read("src/b.ts", 201), read("src/b.ts", 100), read("src/b.ts", null), read("src/c.ts", 9_999), read("src/d.ts", 1), read(null, null)], [1, null, 2, 3, null, 3, 2, null, null]);
  assert.deepEqual(seenIn("git diff --stat", " src/a.ts | 2 +-\n"), []); await steps.end();
});

test("begun again after the service was, it goes on counting, and says where", async () => {
  const { steps, rows } = kept(7); steps.see(ran("a", "npm test")); await steps.end();
  assert.deepEqual([...rows.values()].map(({ step }) => [step.n, step.kind]), [[8, "again"], [9, "entry"]]);
});

test("what cannot be written holds nothing up, is tried again, and is missing where it stood when it never could be", async () => {
  const { steps, rows, switches } = kept(); let fails = 2; const warn = console.warn; console.warn = () => undefined;
  try {
    switches.fails = () => fails-- > 0; for (const id of ["a", "b", "c", "d"]) steps.see(ran(id, `echo ${id}`)); await steps.end();
    assert.equal(rows.size, 4 - 1 + 1, "once all together, once the first alone"); assert.deepEqual(rows.get(1)!.step, { n: 1, kind: "missing", count: 1 });
    switches.fails = all => all.some(one => one.step.kind === "entry" && ["e", "f"].includes(one.step.entry.id)); for (const id of ["e", "f", "g"]) steps.see(ran(id, `echo ${id}`)); await steps.end();
    assert.deepEqual(rows.get(5)!.step, { n: 5, kind: "missing", count: 2 }); assert.equal(rows.has(6), false); assert.equal(rows.get(7)!.step.kind, "entry");
  } finally { console.warn = warn; }
});

test("a review without end does not fill the disk: the results go first, then the steps, and both are said", async () => {
  const { steps, rows, entry } = kept(); for (let n = 1; n <= 1_200; n++) steps.see(ran(`c${n}`, `echo ${n}`, "x ".repeat(3_500))); await steps.end();
  assert.ok(JSON.stringify([...rows.values()]).length < 4_000_000); assert.equal(entry(1).detailAvailable, true); assert.deepEqual([entry(1_000).detailAvailable, rows.get(1_000)!.detail], [false, null]); assert.match(entry(1_000).detailReason!, /没有存/);
  assert.deepEqual([rows.size, rows.get(1_001)!.step], [1_001, { n: 1_001, kind: "missing", count: 200 }]);
});
