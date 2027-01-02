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
  const { steps } = kept(), read = (file: string | null, line: number | null) => steps.stepOf({ ...at, file, line }), rows = (n: number) => "x\n".repeat(n);
  steps.see(ran("a", "git diff HEAD", "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -10,2 +10,3 @@\n x\n+y\n z\n")); steps.see(ran("b", "sed -n \"1,50p\" src/b.ts && cat ./src/c.ts", rows(90))); steps.see(ran("c", "nl -ba src/b.ts | sed -n \"200,260p\"", rows(61))); steps.see(ran("d", "cat src/b.ts | head", rows(10))); steps.see(ran("e", "rg money src/b.ts", rows(3)));
  assert.deepEqual([read("src/a.ts", 12), read("src/a.ts", 13), read("src/b.ts", 50), read("src/b.ts", 201), read("src/b.ts", 100), read("src/b.ts", null), read("src/c.ts", 40), read("src/c.ts", 9_999), read("src/d.ts", 1), read(null, null)], [1, null, 2, 3, null, 3, 2, null, null, null]);
  steps.see({ ...ran("f", "x"), nativeKind: "toolCall", name: "Read file", preview: "src/b.ts", detail: null }, { shown: { file: "src/b.ts", from: 880, to: 1_000 } }); steps.see({ ...ran("g", "x"), nativeKind: "toolCall", name: "Read file", preview: "src/b.ts", detail: null }, { shown: { file: "src/b.ts", from: 1, to: 50 } });
  assert.deepEqual([read("src/b.ts", 900), read("src/b.ts", 20), read("src/b.ts", 1_001)], [6, 7, null], "a read of some lines is not one of the whole file"); await steps.end();
});

test("what a command showed is only said where that is sure", () => {
  const rows = "x\n".repeat(400), head = "--- a/a.ts\n+++ b/a.ts\n", none = ["cd apps/desktop && cat package.json", "sed -n '1,400p' a.ts | grep import", "sed -n '1,400p' a.ts | head -5", "cat > a.ts <<'EOF'\nx\nEOF", "cat a.ts > b.ts", "cat x.ts || cat a.ts", "cat $(ls) a.ts", "cat *.ts", "sed 's/a/b/' a.ts", "sed -i -n '1,5p' a.ts", "cat a.ts b.ts | sed -n '1,5p'", "sed -n '1,5p' a.ts b.ts", "grep -q x a.ts && cat a.ts; echo no", "npm test # later; cat a.ts", "rg \"|\" c.ts || cat a.ts", `cat a.ts # ${"长".repeat(5_000)}`];
  for (const command of none) assert.deepEqual(seenIn(command, rows), [], command.slice(0, 60));
  assert.deepEqual(seenIn("npm test && cat a.ts", "not ok\n", { failed: true }), [], "it may not have come to it"); assert.deepEqual(seenIn("cat a.ts", ""), []);
  assert.deepEqual(seenIn("sed -n '1,3p;10,12p' a.ts 2>/dev/null; sed -n 7p 'b c.ts'", "x\n".repeat(7)), [{ file: "a.ts", from: 1, to: 3 }, { file: "a.ts", from: 10, to: 12 }, { file: "b c.ts", from: 7, to: 7 }]);
  // Row by row: two rows of thirty, what was taken away, and a row that only looks like the name of a file.
  assert.deepEqual(seenIn("git diff | head -5", `${head}@@ -270,30 +270,30 @@\n x\n y\n`), [{ file: "a.ts", from: 270, to: 271 }]);
  assert.deepEqual(seenIn("git diff", `${head}@@ -1,3 +1,3 @@\n x\n--- old\n+++ new\n y\n\\ No newline at end of file\n@@ -9 +9 @@\n-a\n+b\n`), [{ file: "a.ts", from: 1, to: 3 }, { file: "a.ts", from: 9, to: 9 }]);
  assert.deepEqual(seenIn("git diff", `${head}@@ -1,9 +1,9 @@\n x\n…（太长，中间的没有留下）\n y\n@@ -290,1 +290,1 @@\n z\ndiff --git a/c.ts b/c.ts\n--- a/c.ts\n+++ b/c.ts\n@@ -5 +5 @@\n-a\n+b\n`), [{ file: "a.ts", from: 1, to: 1 }, { file: "c.ts", from: 5, to: 5 }], "after the cut it is not known whose rows they are");
  for (const command of ["git diff | grep '^[@+]'", "git diff --stat; git diff | grep '^[@+]'", "git diff -R", "cd apps && git diff --relative"]) assert.deepEqual(seenIn(command, `${head}@@ -1 +1 @@\n-a\n+b\n`), [], command);
  assert.deepEqual(seenIn("cat a.ts", `${"x\n".repeat(100)}…（太长，中间的没有留下）\n${"x\n".repeat(100)}`), [{ file: "a.ts", from: 1, to: 100 }]); assert.deepEqual(seenIn("cat a.ts; cat b.ts", "x\n…（太长，中间的没有留下）\nx\n"), []);
  assert.deepEqual([seenIn("rg ';' c.ts; cat a.ts", "x\n"), seenIn("cd . && cat ../a.ts", "x\n", { from: "apps/desktop/" }), seenIn("cat a.ts", "x\n", { from: null })], [[{ file: "a.ts", from: 1, to: 1 }], [{ file: "apps/a.ts", from: 1, to: 1 }], []]);
  const start = Date.now(); seenIn("git ".repeat(50_000), ""); seenIn("git '".repeat(790), ""); assert.ok(Date.now() - start < 500, "a long command holds nothing up");
});

test("a file is named from where the command ran", async () => {
  const { steps } = kept(), read = (file: string) => steps.stepOf({ ...at, file, line: 1 });
  steps.see(ran("a", "cat package.json", "x\n"), { cwd: real }); steps.see(ran("b", "cat package.json", "x\n"), { cwd: `${copy}/apps/desktop` }); steps.see(ran("c", "cat package.json", "x\n"), { cwd: null }); steps.see(ran("d", "cat package.json", "x\n"), { cwd: "/tmp" });
  assert.deepEqual([read("package.json"), read("apps/desktop/package.json")], [1, 2]);
  steps.see(ran("e", `cat ${real}/package.json`, "x\n"), { cwd: `${real}/apps` }); assert.deepEqual([read("package.json"), read("apps/package.json")], [1, null]); steps.see(ran("f", `cd ${real} && cat package.json`, "x\n"), { cwd: real }); assert.equal(read("package.json"), 6); await steps.end();
});

test("a command that was not let run showed nothing and tried nothing; one that ends in dots is found as it stands", async () => {
  const { steps } = kept(); steps.see(ran("a", "cat a.ts", "x\n")); steps.see(ran("b", "cat a.ts", null, "declined")); steps.see(ran("c", "node 试.mjs", null, "declined")); steps.see(ran("d", "go test ./...")); steps.see(ran("e", "go test ./pkg/a"));
  assert.equal(steps.stepOf({ ...at, file: "a.ts", line: 1 }), 1); assert.equal(steps.stepOf({ ...at, tried: true, ran: "node 试.mjs" }), null); assert.equal(steps.stepOf({ ...at, tried: true, ran: "go test ./..." }), 4); await steps.end();
});

test("once it is over nothing is said to run, however late that is written; half a character holds no step up", async () => {
  const held: (() => void)[] = [], rows = new Map<number, OwnSessionReviewStepRecord>();
  const steps = new ReviewSteps(async all => { const now = structuredClone(all) as OwnSessionReviewStepRecord[]; if (!held.length) await new Promise<void>(go => { held.push(go); }); for (const one of now) rows.set(one.step.n, one); }, copy, 0, "2027-01-02T10:00:00.000Z");
  steps.see(ran("a", "sleep 9 \ud83d", null, "running")); await new Promise(go => { setTimeout(go, 1_200); }); assert.equal(held.length, 1, "it is being written"); const over = steps.end(); held[0]!(); await over;
  const { step } = rows.get(1)!; assert.equal(step.kind === "entry" && step.entry.kind === "tool" && step.entry.state, "unknown"); assert.doesNotMatch(JSON.stringify([...rows.values()]), /\\ud83d/);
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
