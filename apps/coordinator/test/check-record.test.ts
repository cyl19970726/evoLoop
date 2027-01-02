// What the page says of the checks that ran on one and the same code: a later one that passed does not stand for one that did not.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { SceneProcesses } from "@evoloop/contracts/scene";
import type { RuntimeEvent } from "@evoloop/contracts/runtime";
import type { SessionTimelinePage, WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import { own, projectId, team, who, world } from "./scene-world.js";
import { sceneWorld } from "./scene-fixture.js";
import { createScene, followRuntimes } from "../src/scene/compose.js";
import type { SceneService } from "../src/scene/service.js";
import { checkOf, shellOf } from "../src/scene/checks.js";
import { placed, withCheck, type OpenCheck } from "../src/scene/check-record.js";

/** Each step: a line, how it ended, and what is said of the checks after it. All of it on the same code, each line begun in `cwd` below the working tree; null: not known. */
async function said(steps: Array<[line: string, exit: number, wanted: [string, boolean | null], cwd?: string | null]>): Promise<void> {
  let open: OpenCheck[] = [];
  for (const [line, exit, wanted, cwd = ""] of steps) {
    const found = checkOf(line, exit); assert.ok(found, line);
    const keys = (all: typeof found.ran) => Promise.all(all.map(one => placed(one, cwd === null ? null : join("/tree", cwd), one.passed === true, async path => path.startsWith("/tree/none") ? null : path === "/tree/second-name" ? "/tree/web" : path)));
    const ran = (await keys(found.ran)).map((key, i) => ({ ...key, passed: found.ran[i]!.passed })), others = (await keys(found.others)).map((key, i) => ({ ...key, passed: found.others[i]!.passed }));
    const now = withCheck(open, { command: found.name, passed: found.passed, ran, others }); open = now.open;
    assert.deepEqual([now.command, now.passed], wanted, `after ${line}`);
  }
}

test("one that did not pass stays until it is run again itself and passes", async () => {
  await said([["npm test", 1, ["npm test", false]], ["npm run typecheck", 0, ["npm test", false]], ["npm run build", 0, ["npm test", false]], ["npm test", 0, ["npm test", true]], ["npm run build", 0, ["npm run build", true]]]);
  await said([["npm test", 1, ["npm test", false]], ["node --test test/cart.test.js", 0, ["npm test", false]], ["npm test -- cart", 0, ["npm test", false]]]);
  const file = "node --import tsx --test a.test.ts";
  await said([[file, 1, [file, false]], [`TEST_DATABASE_URL=x ${file}`, 0, [file, true]]]);
  await said([[`TMPDIR=/old ${file}`, 1, [file, false]], [`TMPDIR=/new ${file}`, 0, [file, true]]]);
  // Where only a part is run again, the line that did not pass is still told whole: which of them it was is not known.
  const all = "npm test && npm run typecheck && npm run build";
  await said([[all, 1, [all, false]], ["npm run typecheck && npm run build", 0, [all, false]], ["npm test", 0, ["npm test", true]]]);
  await said([["npm test", 1, ["npm test", false]], [all, 0, [all, true]]]);
  await said([["npm test", 1, ["npm test", false]], ["npm test && git status && npm run build", 0, ["npm run build", true]]]);
  // The latest of those that did not pass, and after it the one before.
  await said([["npm test", 1, ["npm test", false]], ["npm run lint", 1, ["npm run lint", false]], ["npm run lint", 0, ["npm test", false]], ["npm test", 0, ["npm test", true]]]);
});

test("on the same code a whole Node test file passing clears a failed selection in that file, but not the reverse", async () => {
  const node = "node --import tsx --test", file = "test/cart.test.ts";
  const whole = `${node} ${file}`;
  const selected = `${node} --test-name-pattern='adds an item|removes an item' ${file}`;

  await said([[whole, 1, [whole, false]], [selected, 0, [whole, false]]]);
  await said([
    [selected, 1, [selected, false]],
    [`${node} test/checkout.test.ts`, 0, [selected, false]],
    [whole, 0, [selected, false], null],
    [whole, 0, [selected, false], "other"],
    [`${node} --test-only ${file}`, 0, [selected, false]],
    [`${node} --test-skip-pattern='adds an item' ${file}`, 0, [selected, false]],
    [`${node} --test-shard=1/2 ${file}`, 0, [selected, false]],
    [`NODE_OPTIONS=--test-only ${whole}`, 0, [selected, false]],
    [`node --test ${file}`, 0, [selected, false]],
    [`${node} "$FILE"`, 0, [selected, false]],
    [`${whole} | tail`, 0, [selected, false]],
    [whole, 0, [whole, true]],
  ]);
  const separate = `${node} --test-name-pattern 'adds an item' ./${file}`;
  await said([[separate, 1, [separate, false], "web"], [`cd web && ${whole}`, 0, [whole, true]]]);
  const several = `${selected} test/checkout.test.ts`;
  await said([[several, 1, [several, false]], [whole, 0, [several, false]]]);
  await said([[`NODE_OPTIONS=--require=other-setup ${selected}`, 1, [selected, false]], [whole, 0, [selected, false]]]);
  await said([[`${selected} <(cat test/checkout.test.ts)`, 1, [selected, false]], [whole, 0, [selected, false]]]);
});

test("a passing whole Node test file settles a filtered run whose exit code came from a pipe", async () => {
  const whole = "node --import tsx --test test/cart.test.ts";
  const selected = "node --import tsx --test --test-name-pattern='adds an item' test/cart.test.ts";
  await said([[`${selected} | tail`, 0, [selected, null]], [`TMPDIR=/different ${whole}`, 0, [selected, null]], [whole, 0, [whole, true]]]);
});

test("a whole Node test file can cover a failed selection with the same test timeout", async () => {
  const whole = "node --import tsx --test --test-timeout=400000 test/cart.test.ts";
  const selected = "node --import tsx --test --test-timeout=400000 --test-name-pattern='adds an item' test/cart.test.ts";
  await said([[selected, 1, [selected, false]], [whole.replace("400000", "200000"), 0, [selected, false]], [whole, 0, [whole, true]]]);
});

test("in the service: an all-skipped Node test file leaves earlier failures open", async t => {
  const file = "test/cart.test.mjs";
  const w = await world(t, { [file]: `
import assert from "node:assert/strict";
import test from "node:test";
const mode = process.env.SCENE_CHECK_TEST_MODE;
test("adds an item", { skip: mode === "skip" }, () => assert.notEqual(mode, "fail"));
test("removes an item", { skip: mode === "skip" }, () => {});
` });
  const node = ["--test", "--test-reporter=spec"], whole = `node ${node.join(" ")} ${file}`;
  const selected = `node ${node.join(" ")} --test-name-pattern='adds an item' ${file}`;
  let count = 0;
  const run = async (mode: "skip" | "fail" | "pass", filtered = false) => {
    const item = { id: `test-${++count}`, type: "commandExecution", command: filtered ? selected : whole, cwd: w.wt };
    const env = { ...process.env, SCENE_CHECK_TEST_MODE: mode };
    delete env.NODE_TEST_CONTEXT;
    w.said("item/started", "turn", item, own);
    const result = spawnSync(process.execPath, [...node, ...(filtered ? ["--test-name-pattern=adds an item"] : []), file], { cwd: w.wt, env, encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, mode === "fail" ? 1 : 0, result.stderr);
    if (mode === "skip") assert.match(result.stdout, /ℹ pass 0\s+ℹ fail 0\s+ℹ cancelled 0\s+ℹ skipped 2/);
    w.said("item/completed", "turn", { ...item, status: result.status ? "failed" : "completed", exitCode: result.status, aggregatedOutput: result.stdout }, own);
    await w.state.scene.uncommitted(w.wt);
    const { status, body } = await w.get<SceneProcesses>("processes");
    assert.equal(status, 200);
    return body.check;
  };
  const failed = { command: selected, passed: false, staleSinceChange: false };
  assert.deepEqual(await run("fail", true), failed);
  assert.deepEqual(await run("skip"), failed, "the whole file exited 0 after skipping both tests");
  assert.deepEqual(await run("pass"), { command: whole, passed: true, staleSinceChange: false });
  const wholeFailed = { command: whole, passed: false, staleSinceChange: false };
  assert.deepEqual(await run("fail"), wholeFailed);
  assert.deepEqual(await run("skip"), wholeFailed, "an all-skipped rerun of the same command keeps the failure too");
  assert.deepEqual(await run("pass"), { command: whole, passed: true, staleSinceChange: false });
  assert.deepEqual(await run("skip"), { command: whole, passed: null, staleSinceChange: false });
  assert.deepEqual(w.notes, []);
});

test("in the service: whole-file coverage requires exactly the same inline environment after a restart", async t => {
  const file = "test/购物车.test.ts", w = await world(t, { [file]: "" });
  const env = 'EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE="$PWD/.local/x/index.js" EVOLOOP_BROWSER_TEST_REQUIRED=1 TMPDIR="$PWD/.local"';
  const whole = `node --import tsx --test ${file}`;
  const selected = `node --import tsx --test --test-name-pattern='a|b' ${file}`;
  let count = 0;
  const run = async (command: string, exitCode: number) => {
    const item = { id: `env${++count}`, type: "commandExecution", command, cwd: w.wt };
    w.said("item/started", "turn", item, own);
    w.said("item/completed", "turn", { ...item, status: exitCode ? "failed" : "completed", exitCode }, own);
    await w.state.scene.uncommitted(w.wt);
    const { status, body } = await w.get<SceneProcesses>("processes");
    assert.equal(status, 200);
    return body.check;
  };
  const failed = { command: selected, passed: false, staleSinceChange: false };
  assert.deepEqual(await run(`${env} ${selected}`, 1), failed);
  w.restart();
  assert.deepEqual(await run(whole, 0), failed);
  assert.deepEqual(await run(`${env.replace('/x/', '/y/')} ${whole}`, 0), failed);
  assert.deepEqual(await run(`${env} ${whole}`, 0), { command: whole, passed: true, staleSinceChange: false });
  assert.deepEqual(await run(`${env} ${selected}`, 1), failed);
  assert.deepEqual(await run(`${env.replace("REQUIRED=1", "REQUIRED=0")} ${selected}`, 0), { command: selected, passed: true, staleSinceChange: false });
});

test("nor does one that passed stand for one of which it is not known; what is known to have failed comes first", async () => {
  await said([["npm test 2>&1 | tail -20", 0, ["npm test", null]], ["npm run build", 0, ["npm test", null]], ["npm test", 0, ["npm test", true]]]);
  await said([["npm test", 1, ["npm test", false]], ["npm run lint | tail", 0, ["npm test", false]], ["npm test", 0, ["npm run lint", null]]]);
  // Run again without its end being told, it has not passed.
  await said([["npm test", 1, ["npm test", false]], ["npm test | tail", 0, ["npm test", false]]]);
  await said([["npm test | tail", 0, ["npm test", null]], ["npm test", 1, ["npm test", false]], ["npm test", 0, ["npm test", true]]]);
});

test("a line of several checks tells how the last came out, and of the others that it is not known", async () => {
  await said([["npm test; npm run build", 0, ["npm test", null]], ["npm test", 0, ["npm test", true]]]);
  await said([["npm test | tail -5; npm run lint | tail -5; npm run build", 0, ["npm run lint", null]]]);
  await said([["npm test; npm run build", 1, ["npm run build", false]], ["npm run build", 0, ["npm test", null]]]);
  // Here each had to pass for the next to run.
  for (const line of ["set -e; npm test; npm run build", "set -euo pipefail\nnpm test\nnpm run build"]) await said([[line, 0, ["npm run build", true]]]);
  // What goes into a pipe may have failed.
  for (const line of ["npm run lint && npm test | ls | npm run build", "set -e; npm run lint && npm test | npm run build", "npm run lint && (npm test && ls) | npm run build", "ls | (npm run lint && npm test && (ls)) | npm run build"])
    assert.ok(checkOf(line, 0)!.others.some(({ name }) => name === "npm test"), line);
  // Nor where it is not sure that the first had to pass, or ran at all.
  for (const line of ["set -e; npm test | tail; npm run build", "false && set -e; npm test; npm run build", "set -e; if npm test; then ls; fi; npm run build", "ls x || npm test && git status && npm run build"]) await said([[line, 0, ["npm test", null]]]);
});

test("where `set -e` does not hold, what stands before the last one may have failed", () => {
  const line = "set -e\nnpm test\nnpm run build", named = (all: Array<{ name: string }>) => all.map(({ name }) => name);
  for (const [errexit, ran, others] of [[true, ["npm test", "npm run build"], []], [false, ["npm run build"], ["npm test"]]] as const) { const found = checkOf(line, 0, errexit)!; assert.deepEqual([named(found.ran), named(found.others)], [ran, others]); }
  assert.deepEqual(named(checkOf("npm test && npm run build", 0, false)!.ran), ["npm test", "npm run build"], "`&&` holds everywhere");
});

test("the same name in another directory is another check", async () => {
  await said([["cd web && npm test", 1, ["npm test", false]], ["cd api && npm test", 0, ["npm test", false]], ["npm test", 0, ["npm test", false]], ["npm test", 0, ["npm test", true], "web"]]);
  await said([["npm test", 1, ["npm test", false], "web"], ["cd web; npm test", 0, ["npm test", true]]]);
  await said([["cd web && npm test", 1, ["npm test", false]], ["(cd api && ls); cd web && npm test", 0, ["npm test", true]]]);
  const web = ["(cd web && npm test)", "( cd web; npm test )", "cd web && (npm test)", "(cd api && ls); (cd web && npm test)", "pushd web && npm test", "cd web || exit 1; npm test", "cd web || exit 1\nnpm test", "ls && cd web && npm test", "cd ./api/../web/ && npm test",
    "cd /tree/web && npm test", "cd $X && cd /tree/second-name && npm test", "ls | cat; cd web; npm test", "sleep 1 & cd web; npm test", "ls && (cd web; npm test)"];
  for (const line of web) for (const [cwd, ends] of [["", false], ["api", false], ["web", true]] as const) await said([["npm test", 1, ["npm test", false], cwd], [line, 0, ["npm test", ends]]]);
});

test("where one ran is not known: what is known of the path decides, and else its name", async () => {
  // Claude does not tell where a line begins: one may have gone somewhere before. `web` and `api` are two directories wherever that is.
  for (const [failed, passes, ends] of [["cd web && npm test", "cd api && npm test", false], ["(cd web && npm test)", "(cd ../api && npm test)", false], ["cd web && npm test", "npm test", true], ["npm test", "cd /tree/web && npm test", true], ["cd web && npm test", "cd ../web && npm test", true],
    ["cd /tree/web && npm test", "cd /tree/api && npm test", false], ["cd /tree/apps/web && npm test", "cd web && npm test", true], ["cd /tree/second-name && npm test", "cd web && npm test", true], ["cd /tree/cobweb && npm test", "cd web && npm test", false], ["cd apps/web && npm test", "cd web && npm test", true], ["cd web && npm test", "cd apps/web && npm test", true]] as const)
    await said([[failed, 1, ["npm test", false], null], [passes, 0, ["npm test", ends], null]]);
  // The end of the path is told by the line itself.
  for (const line of ['cd "$ROOT/web" && npm test', 'cd "$(git rev-parse --show-toplevel)/web" && npm test', "cd ~/tree/web && npm test", "cd $A/b/../web && npm test", "cd $A && cd ../web && npm test"])
    for (const [cwd, ends] of [["", false], ["api", false], ["web", true]] as const) await said([[line, 1, ["npm test", false]], ["npm test", 0, ["npm test", ends], cwd]]);
  // Nothing of it is: also where a `cd` may not have run, or more than once.
  for (const line of ['cd "$WEB" && npm test', 'cd "$(dirname a/b)" && npm test', "cd - && npm test", "cd && npm test", "cd web api && npm test", "popd && npm test", "cd a || cd b; npm test", "cd web || ls; npm test", "ls && cd web; npm test", "ls || cd web && npm test", "ls | cd web; npm test", "command cd web; npm test",
    "if ls; then ls; cd web; fi; npm test", "for d in 1 2; do ls; cd web; done; npm test", "(ls) && cd web; npm test"])
    for (const cwd of ["", "web", "api"]) await said([["npm test", 1, ["npm test", false], cwd], [line, 0, ["npm test", true]]]);
  // A directory that is gone by now: one that passed ran there, and that is no other one. One that failed may never have got there.
  for (const cwd of ["", "web"]) await said([["npm test", 1, ["npm test", false], cwd], ["cd none && npm test && cd - && rm -r none", 0, ["npm test", false]], ["npm test", 0, ["npm test", true], cwd]]);
  await said([["cd none; npm test", 1, ["npm test", false]], ["npm test", 0, ["npm test", true]]]);
  // In a loop the `cd` below holds for the next round.
  await said([["for d in 1 2; do npm run lint; cd web; done; npm test", 0, ["npm run lint", null]], ["npm run lint", 0, ["npm run lint", true], "web"]]);
});

test("what is left running in the background may have gone there by itself: in bash all of `a && b &`, in zsh only `b`", () => {
  const web = "web", here = "", lost = null;
  for (const [line, zsh, bash, either] of [["cd web && npm run dev & npm test", web, here, lost], ["cd web && (ls; npm run dev) & npm test", web, here, lost], ["cd web && ls | cat & npm test", web, here, lost], ["cd web && cd api & npm test", web, here, lost], ["cd web && cd api && ls & npm test", lost, here, lost],
    ["cd web & npm test", here, here, here], ["cd web | cat & npm test", here, here, here], ["ls && cd web & npm test", here, here, here], ["(cd web && ls) & npm test", here, here, here], ["cd web; npm run dev & npm test", web, web, web], ["cd web && (npm run dev &) && npm test", web, web, web], ["cd api && ls & cd /web && npm test", "/web", "/web", "/web"], ["cd web && npm test & ls", web, web, web]] as const)
    for (const [shell, to] of [["zsh", zsh], ["bash", bash], ["sh", bash], [null, either]] as const) { const found = checkOf(line, 0, true, shell)!, one = [...found.ran, ...found.others][0]!; assert.deepEqual([one.to, one.sure], to === null ? ["", false] : [to, true], `${shell}: ${line}`); }
  assert.deepEqual(["/bin/zsh -lc 'npm test'", "bash -c \"npm test\"", "/bin/sh -c 'npm test'", "npm test", "zsh run.sh"].map(shellOf), ["zsh", "bash", "sh", null, null]);
});

test("a program that is not there has checked nothing", () => {
  assert.equal(checkOf("python -m pytest", 127), null); assert.equal(checkOf("cd web && pytest", 127), null);
  // Here it may be a line inside it that was not found.
  for (const line of ["npm test", "make check", "./bin/check", "bash test.sh", "npx eslint .", "uv run pytest", "python -m pytest"]) assert.equal(checkOf(line, line.startsWith("python") ? 1 : 127)?.passed, false, line);
  // Of the one before it is not known.
  assert.deepEqual(checkOf("npm test; pytest", 127)?.others.map(({ name }) => name), ["npm test"]);
});

test("of very many that did not pass, the latest 100 are kept", () => {
  let open: OpenCheck[] = [];
  for (let i = 0; i < 130; i++) open = withCheck(open, { command: `npm run lint:${i}`, passed: false, ran: [{ name: `npm run lint:${i}`, dir: "", whole: true }], others: [] }).open;
  assert.deepEqual([open.length, open[0]!.command, open.at(-1)!.command], [100, "npm run lint:30", "npm run lint:129"]);
});

test("in the service: on the same code a check that passes does not cover one that did not; once the code changes it is counted anew; also after a restart", async t => {
  const w = await world(t), id = "turn"; let n = 0;
  const check = async () => { await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body; assert.deepEqual(Object.keys(check!).sort(), ["command", "passed", "staleSinceChange"]); return [check!.command, check!.passed]; };
  const run = (command: string, exitCode: number, cwd = w.wt) => { const item = { id: `c${++n}`, type: "commandExecution", command, cwd }; w.said("item/started", id, item, own); w.said("item/completed", id, { ...item, status: exitCode ? "failed" : "completed", exitCode }, own); };
  run("npm test", 1); run("npm run build", 0); assert.deepEqual(await check(), ["npm test", false]);
  w.restart(); assert.deepEqual(await check(), ["npm test", false]);
  run("npm run lint", 0); assert.deepEqual(await check(), ["npm test", false]);
  w.put("web/a.txt", "changed\n"); run("npm run build", 0); assert.deepEqual(await check(), ["npm run build", true], "the code is another one");
  run("npm test", 1, `${w.wt}/web`); run("npm test", 0); assert.deepEqual(await check(), ["npm test", false], "that was another directory");
  run("npm test -- TOKEN=abc", 1); run("npm test", 0, `${w.wt}/web`); assert.deepEqual(await check(), ["npm test -- [redacted]", false]);
  run("npm test -- TOKEN=abc", 0); assert.deepEqual(await check(), ["npm test -- [redacted]", true]);
  // Nothing secret is kept: with another token it is the same check. Nor is a directory another one for its second name.
  run("npm test -- TOKEN=abc", 1); run("npm test -- TOKEN=def", 0); assert.deepEqual(await check(), ["npm test -- [redacted]", true]);
  const second = join(w.root, "second-name"); symlinkSync(w.wt, second); run("npm run build", 1, second); run("npm run build", 0); assert.deepEqual(await check(), ["npm run build", true]);
  // A record of an earlier version has no list of them, and one that cannot be read is none.
  const place = (w.state.scene as unknown as { place(worktree: string): { dir: string; shadow: { commit(tree: string, data: unknown): Promise<string>; setRef(name: string, commit: string): Promise<void>; run(args: string[], options?: { input: string }): Promise<{ text: string }>; look<T>(use: (view: { snapshot(): Promise<{ tree: string }> }) => Promise<T>): Promise<T>; refs(prefix: string): Promise<Array<{ commit: string }>> } } }).place(w.wt), { shadow, dir } = place;
  const record = async (data: unknown) => shadow.setRef("refs/check", await shadow.commit((await shadow.run(["mktree"], { input: "" })).text.trim(), data)), { tree } = await shadow.look(view => view.snapshot());
  await record({ tree, command: "npm test && npm run lint", passed: false }); run("npm run build", 0); assert.deepEqual(await check(), ["npm test && npm run lint", false]);
  run("npm run lint", 0, `${w.wt}/web`); assert.deepEqual(await check(), ["npm test && npm run lint", false]); run("npm test", 0); assert.deepEqual(await check(), ["npm test", true]);
  await record({ tree, command: "npm test", passed: true }); run("npm run build", 0); assert.deepEqual(await check(), ["npm run build", true]);
  const none = (await shadow.run(["mktree"], { input: "" })).text.trim(); await shadow.setRef("refs/check", (await shadow.run(["commit-tree", none, "-m", "cut o"])).text.trim());
  run("npm run lint", 0); assert.deepEqual(await check(), ["npm run lint", true]);
  // Nor is there one where the machine lost its power as it was written: the next check is kept again.
  const { commit } = (await shadow.refs("refs/check"))[0]!, object = execFileSync("find", [dir, "-path", `*/${commit.slice(0, 2)}/${commit.slice(2)}`], { encoding: "utf8" }).trim(); rmSync(object); writeFileSync(object, "");
  assert.equal((await w.get<SceneProcesses>("processes")).status, 200);
  // Another check: said again within the same second it would be the very same commit, which Git does not write anew.
  run("npm run typecheck", 0); assert.deepEqual(await check(), ["npm run typecheck", true]);
  // Where the record cannot be got at, nothing is said over it.
  run("npm test", 1); assert.deepEqual(await check(), ["npm test", false]);
  const refs = shadow.refs.bind(shadow); shadow.refs = async prefix => { if (prefix === "refs/check") throw new Error("git took too long"); return refs(prefix); };
  run("npm run build", 0); await w.state.scene.uncommitted(w.wt); shadow.refs = refs; assert.deepEqual(await check(), ["npm test", false]); assert.match(w.notes.splice(0).join(), /^a check was not kept: .*git took too long$/);
  run("npm test", 0);
  // One that was passed by is not told as the latest when its Turn ends.
  const long = { id: "long", type: "commandExecution", command: "npm run build && npm run preview", cwd: w.wt }; w.said("item/started", id, long, own); run("npm test", 0); w.state.scene.onTurn(projectId, own, id, false); assert.deepEqual(await check(), ["npm test", true]);
  // Its Turn was stopped while it ran.
  w.said("item/started", id, { id: "open", type: "commandExecution", command: "npm run lint", cwd: w.wt }, own); w.state.scene.onTurn(projectId, own, id, false); assert.deepEqual(await check(), ["npm run lint", null]);
  run("npm run build", 0); assert.deepEqual(await check(), ["npm run lint", null]); run("npm run lint", 0, `${w.wt}/web`); assert.deepEqual(await check(), ["npm run lint", null], "that was another directory"); assert.deepEqual(w.notes, []);
});

test("in the service: a check of the state before, put beside the code to compare with, says nothing of the code; whatever may be the code does", async t => {
  const w = await world(t), id = "turn"; let n = 0;
  const check = async () => { await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body; return check && [check.command, check.passed]; };
  const run = (command: string, exitCode: number, more: object = {}) => { const item = { id: `c${++n}`, type: "commandExecution", command, cwd: w.wt, ...more }; w.said("item/started", id, item, own); w.said("item/completed", id, { ...item, status: exitCode ? "failed" : "completed", exitCode }, own); };
  const files = ["web/test/a.test.js", "api/test/a.test.js", "dist/web/test/a.test.js", "dist/package.json", ".local/try/package.json", ".local/try.test.js", ".local/web/test/a.test.js", "web/test.sh", "node_modules/a.js", ".local/look/before.log", ".local/look/before.tap", "package.json", "tsconfig.json"];
  w.put(".gitignore", ".local/\ndist/\n"); for (const file of files) w.put(file, "");
  const copy = ".local/look/before", put = (dir: string) => { for (const file of ["web/test/a.test.js", "package.json"]) w.put(`${dir}/${file}`, ""); };
  put(copy); put("web/part"); put(".local/tree"); put(".local/other"); w.put(".local/bare/web/test/a.test.js", "");
  // Before anybody said that this is a copy, it is none.
  run(`node --test ${copy}/web/test/a.test.js`, 1); assert.deepEqual(await check(), [`node --test ${copy}/web/test/a.test.js`, false]); run(`node --test ${copy}/web/test/a.test.js`, 0);
  run(`mkdir -p ${copy} && git archive HEAD web package.json | tar -x -C ${copy}`, 0); run("git worktree add --detach .local/tree HEAD", 0); run("git clone -q --depth 1 . .local/other", 0); run("git archive HEAD web | tar -xC .local/bare", 0); run("git archive HEAD | tar -xC web/part", 0); run("git archive HEAD | tar -x -C .", 0); assert.deepEqual(w.notes, []);
  // Not surely one: made elsewhere in the archive, packed and not unpacked, unpacked from a file, or on a line that may have gone on without it.
  for (const [n, line] of ["git archive --prefix=web/ HEAD | tar -x -C DIR", "git archive HEAD | tar -c -C DIR .", "git archive -o /tmp/a.tar HEAD && tar -xf /tmp/a.tar -C DIR", "git archive HEAD | cat && tar -xf /tmp/b.tar -C DIR", "git archive HEAD | tar -x -C dist -C ../DIR", "git -C web worktree add DIR HEAD",
    "git worktree add DIR HEAD || true", "git worktree add DIR HEAD; true", "(git worktree add DIR HEAD)", "if true; then git worktree add DIR HEAD; fi", "git worktree add DIR HEAD &"].entries()) { const dir = `.local/unsure${n}`; put(dir); run(line.replace("DIR", dir), 0);
    const it = `node --test ${dir}/web/test/a.test.js`; run(it, 1); assert.deepEqual(await check(), [it, false], line); run(it, 0); }
  put(".local/failed"); run("git worktree add .local/failed HEAD", 128); run("node --test .local/failed/web/test/a.test.js", 1); assert.deepEqual(await check(), ["node --test .local/failed/web/test/a.test.js", false]); run("node --test .local/failed/web/test/a.test.js", 0);
  run("npm test", 0); const passed = ["npm test", true];
  for (const line of [`node --test ${copy}/web/test/a.test.js`, `X=1 node --import tsx --test --test-name-pattern 'two looking' ./${copy}/web/test/*.test.js`, `node --test ${w.wt}/${copy}/web/test/a.test.js`, `cd ${copy} && npm test`, `cd ${copy} && node --test web/test/a.test.js`,
    `cd ${copy}/web && npm run lint`, `npx tsc -p ${copy}/tsconfig.json`, `cd ${copy} && npm test web/test/a.test.js`, `PATH=/opt/bin:$PATH NODE_PATH=${w.wt}/node_modules DB=postgres://a@b/c /usr/bin/env node -r ./.local/try.test.js --test ${copy}/web/test/a.test.js`, "node --test .local/tree/web/test/a.test.js", "cd .local/other && npm test", `cd ${copy} && node --test --test-name-pattern='a/b|$c' --test-reporter=spec --test-reporter-destination=../before.log web/test/a.test.js`,
    `node --test --test-reporter tap --test-reporter-destination .local/look/before.tap ${copy}/web/test/a.test.js`, `node --import ./.local/try.test.js --test ${copy}/web/test/a.test.js`]) { run(line, 1); assert.deepEqual(await check(), passed, line); }
  // Whatever may be the code is the code: what was built from it, one's own script beside it, a part of the tree that was written over, and one the line does not tell the place of.
  for (const line of ["node --test dist/web/test/a.test.js", "node --test dist/web/test/*.test.js", "cd dist && npm test", "cd .local/try && npm test", "node --test .local/try.test.js", "node --test .local/web/test/a.test.js", "node --test web/part/web/test/a.test.js",
    `node --test web/ ${copy}/web/test/a.test.js`, `node --test web ${copy}/web/test/a.test.js`, `prettier --check package.json ${copy}/package.json`, `node --test ${copy}/web/test/a.test.js missing/b.test.js`, `node --test "$DIR/a.test.js" ${copy}/web/test/a.test.js`,
    `cd "$ROOT/web" && node --test ../api/test/a.test.js`, `cd "$ROOT" && node --test ${copy}/web/test/a.test.js`, `node --test ':!x/a.test.js' web/test/a.test.js`, `npx tsc -p tsconfig.json --outDir ${copy}/dist`, `npx tsc --outDir ${copy}/dist`,
    // What an option was given with `=`, or what it writes, reports or keeps; a script of the code run on the copy; and a copy without a package of its own, where npm goes on to that of the code.
    `npx eslint --config=./tsconfig.json ${copy}/web/test/a.test.js`, `npx vitest run --root=web ${copy}/web/test/a.test.js`, `npx eslint --cache-location ${copy}/x`, `npx eslint --report web ${copy}/web/test/a.test.js`, `./web/test/a.test.js ${copy}/web/test/a.test.js`,
    `node --test ${copy}/{web,../../../web}/test/a.test.js`, "cd .local/bare && npm test",
    // A script of the project looks at what is written in it, whatever else it is given; and what is said beside a file may still lead back to the code.
    `npm test -- ${copy}/web/test/a.test.js ${copy}/web/test/b.test.js`, `npm run lint ${copy}/web`, `pnpm test ${copy}/web/test/a.test.js`, `make lint ${copy}/web`, "cd .local/bare && npm test web/test/a.test.js",
    `cd ${copy} && npx vitest run -r ../../../web`, `cd ${copy} && ${w.wt}/web/test.sh`, `cd ${copy} && make test ROOT=../../../web`, `cd ${copy} && make -C../../../web test`, `cd ${copy} && npx --prefix=../../../web vitest run`]) { run(line, 1); const name = line.replace(/^cd .*? && /, ""); assert.deepEqual(await check(), [name, false], line); run(line, 0); assert.deepEqual(await check(), [name, true], line); }
  // Both in one line, and it did not pass: which of them is not known, unless they say it themselves.
  const both = `node --test ${copy}/web/test/a.test.js && node --test web/test/a.test.js`, tally = (pass: number, fail: number) => `ℹ tests ${pass + fail}\nℹ suites 0\nℹ pass ${pass}\nℹ fail ${fail}\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 5\n`;
  run(both, 1); assert.deepEqual(await check(), [both, null]); run("node --test web/test/a.test.js", 0); run(both, 1, { aggregatedOutput: tally(2, 0) + tally(1, 1) }); assert.deepEqual(await check(), [both, false]); run("node --test web/test/a.test.js", 0);
  // What passed is named, and not what did not and is no concern of this code.
  run(`node --test web/test/a.test.js | cat; node --test ${copy}/web/test/a.test.js`, 1, { aggregatedOutput: tally(2, 0) + tally(1, 1) }); assert.deepEqual(await check(), ["node --test web/test/a.test.js", true]);
  run(`node --test web/test/a.test.js && node --test ${copy}/web/test/a.test.js | tail -5`, 0, { aggregatedOutput: tally(2, 0) + tally(1, 1) }); assert.deepEqual(await check(), ["node --test web/test/a.test.js", true]);
  { const line = `cd ${copy} && ROOT=../../../web npm test`; run(line, 1); assert.deepEqual(await check(), ["npm test", false]); run(line, 0); }
  // Another directory in the place of a copy is none.
  rmSync(join(w.wt, copy), { recursive: true }); put(copy); run(`node --test ${copy}/web/test/a.test.js`, 1); assert.deepEqual(await check(), [`node --test ${copy}/web/test/a.test.js`, false]); run(`node --test ${copy}/web/test/a.test.js`, 0);
  // However long a path is, it is only one that is not known.
  for (const line of [`node --test ${"a/".repeat(90_000)}b.test.js`, `node --test ${"*".repeat(100_000)}'\r'/b.test.js`]) { const from = Date.now(); run(line, 1); assert.equal((await check())![1], false); run(line, 0); assert.ok(Date.now() - from < 10_000); }
  assert.deepEqual(w.notes, []);
});

test("in the service: a check outside the working tree says nothing of it, nor does Claude's `set -e`", async t => {
  const w = await world(t), id = "turn"; let n = 0;
  const check = async () => { await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body; return check && [check.command, check.passed]; };
  const run = (command: string, exitCode: number, more: object = {}) => { const item = { id: `c${++n}`, type: "commandExecution", command, cwd: w.wt, ...more }; w.said("item/started", id, item, own); w.said("item/completed", id, { ...item, status: exitCode ? "failed" : "completed", exitCode }, own); };
  // The second begins as the working tree does.
  const base = join(w.root, "base"), beside = `${w.wt}-base`; mkdirSync(base, { recursive: true }); mkdirSync(beside); symlinkSync(w.wt, join(w.root, "second-name"));
  // The base of the branch, looked at beside this one, and gone again before its line ended.
  run("npm test", 1); run("git worktree add ../gone main && cd ../gone && npm test && cd - && git worktree remove ../gone", 0); assert.deepEqual(await check(), ["npm test", false]);
  run(`cd ${base} && npm test`, 0); assert.deepEqual(await check(), ["npm test", false]);
  run("npm test", 0); run(`cd ${base} && npm test`, 1); assert.deepEqual(await check(), ["npm test", true], "it did not pass there");
  run(`cd ${beside} && npm test`, 1); assert.deepEqual(await check(), ["npm test", true]);
  // Nor is it the latest, or one that has to pass; nothing at all is known where only such ran.
  run(`cd ${base} && npm run lint`, 0); assert.deepEqual(await check(), ["npm test", true]);
  w.put("web/a.txt", "changed\n"); run(`cd ${base} && npm run lint`, 1); assert.deepEqual(await check(), ["npm test", true]); run(`npm test | tail; cd ${base} && npm run lint`, 1); assert.deepEqual(await check(), ["npm test", null]); run("npm test", 0); assert.deepEqual(await check(), ["npm test", true]);
  // Gone, but of this working tree: by the name it was written under, or its first one.
  run("mkdir made && cd made && npm test && cd .. && rm -r made", 0); run(`cd ${w.wt}/made && npm run lint && cd .. && rm -r made`, 0); assert.deepEqual(await check(), ["npm run lint", true]);
  // The working tree may itself be told under its second name.
  const place = (w.state.scene as unknown as { place(worktree: string): { worktree: string } }).place(w.wt), second = join(w.root, "second-name"); place.worktree = second;
  run("npm run build", 0, { cwd: second }); assert.deepEqual(await check(), ["npm run build", true]);
  run("mkdir made && cd made && npm test && cd .. && rm -r made", 0, { cwd: second }); assert.deepEqual(await check(), ["npm test", true]); place.worktree = w.wt;
  // Of a line that went to both only what ran here.
  run(`npm run lint && cd ${base} && npm run lint`, 1); assert.deepEqual(await check(), ["npm run lint && npm run lint", null], "which of the two is not known"); run("npm run lint", 0, { cwd: join(w.root, "second-name") }); assert.deepEqual(await check(), ["npm run lint", true]);
  run(`npm run lint && cd ${base} && npm run lint`, 0); assert.deepEqual(await check(), ["npm run lint && npm run lint", true]);
  // Where the engine tells which shell it was.
  run("npm test", 1); run("/bin/zsh -lc 'cd web && npm run dev & npm test'", 0); assert.deepEqual(await check(), ["npm test", false]); run("/bin/bash -lc 'cd web && npm run dev & npm test'", 0); assert.deepEqual(await check(), ["npm test", true]);
  run("npm test", 1, { errexit: false }); run("set -e\nnpm test\nnpm run build", 0, { errexit: false }); assert.deepEqual(await check(), ["npm test", false]);
  run("set -e\nnpm test\nnpm run build", 0); assert.deepEqual(await check(), ["npm run build", true]); assert.deepEqual(w.notes, []);
});

test("in the service: a check's verdict stays with its own check when another of the line ran outside the working tree", async t => {
  const w = await world(t), id = "turn"; let n = 0;
  const check = async () => { await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body; return check && [check.command, check.passed]; };
  const run = (command: string, exitCode: number, more: object = {}) => { const item = { id: `c${++n}`, type: "commandExecution", command, cwd: w.wt, ...more }; w.said("item/started", id, item, own); w.said("item/completed", id, { ...item, status: exitCode ? "failed" : "completed", exitCode }, own); };
  const base = join(w.root, "base"); mkdirSync(base, { recursive: true });
  // The lint ran outside and says nothing of this tree; the test's tally and the build's own code settle their own checks, not the ones beside them.
  const pass = ["✔ b", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 6.3"].join("\n");
  run(`cd ${base} && npm run lint; cd ${w.wt} && npm test | tail; npm run build`, 0, { aggregatedOutput: pass });
  assert.deepEqual(await check(), ["npm run build", true]);
  assert.deepEqual(w.notes, []);
});

test("in the service: a check that is not known keeps its own name, and a run the tally says passed is not read as stopped", async t => {
  const w = await world(t), id = "turn"; let n = 0;
  const check = async () => { await w.state.scene.uncommitted(w.wt); const { check } = (await w.get<SceneProcesses>("processes")).body; return check && [check.command, check.passed]; };
  const run = (command: string, exitCode: number, more: object = {}) => { const item = { id: `c${++n}`, type: "commandExecution", command, cwd: w.wt, ...more }; w.said("item/started", id, item, own); w.said("item/completed", id, { ...item, status: exitCode ? "failed" : "completed", exitCode }, own); };
  const aFail = ["✔ a", "✖ a breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4.2"].join("\n");
  const bPass = ["✔ b", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 6.3"].join("\n");
  // The test's tally says it failed though the line ended well: the failure is kept under the test's own name.
  run("npm test | tail", 0, { aggregatedOutput: aFail });
  assert.deepEqual(await check(), ["npm test", false]);
  // A signal ended the line after the run had told its tally: that is not "stopped", and the run that passed is the latest check.
  run("npm test | tail", 143, { aggregatedOutput: bPass });
  assert.deepEqual(await check(), ["npm test", true]);
  // The test's tally says it failed; the lint after it is not known. The failure is the test's, not the lint's.
  run("npm test; npm run lint | tail", 0, { aggregatedOutput: aFail });
  assert.deepEqual(await check(), ["npm test", false]);
  assert.deepEqual(w.notes, []);
});

test("in the service: a finished command's page entry keeps no output; how its line came out is told to the list from what the service remembers of its end", async t => {
  const repo = sceneWorld(t), copies = join(repo.root, "copies"), notes: string[] = [];
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  const fail = ["✔ works", "✖ breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  // The timeline as it gives a command once it is done: the start of the command, and no detail and no output tail.
  const at = (id: string, command: string): WorkspaceEntry => ({ id, turnId: "turn", nativeItemId: id, kind: "tool", nativeKind: "commandExecution", name: "Command", summary: "Command", preview: command, commandStart: command,
    state: "completed", durationMs: 1, exitCode: 0, detailAvailable: false, detailReason: null, author: { kind: "session", id: "s", label: "Agent" }, origin: null, occurredAt: null, observedAt: "2026-12-24T00:00:00.000Z", freshness: "persisted", truncated: false });
  const entries = [at("c1", "node --test demo/check/ | tail -12"), at("c2", "node --test demo/check/ | tail -12"), at("c3", "node --test demo/other/ | tail -12")];
  const pool = { query: async (text: string) => ({ rows: text.startsWith("SELECT cwd") ? [{ cwd: repo.wt }] : [] }) } as never;
  const make = () => createScene(pool,
    () => ({ page: async (_principal: Principal, _projectId: string, key: string) => ({ entries: key.includes(team) ? [at("t1", "node --test demo/check/ | tail -12")] : entries, turns: [] }) as SessionTimelinePage }),
    () => ({ read: async () => ({ available: false, reason: "没有记录" }) as never }),
    { root: copies, own: (p: string, id: string) => p === projectId && id === own ? { worktree: repo.wt, base: "main" } : null,
      ownDirectories: () => [], isOwner: async () => true, canWrite: () => true, lock: () => () => {}, redact: (text: string) => text, now: () => new Date().toISOString(), note: (words: string) => { notes.push(words); } });
  let scene = make();
  t.after(() => scene.close());
  const on = { event: [] as Array<(event: RuntimeEvent) => void> };
  // The runtime's words go to the service there is now, as the adapter sends them: the service is replaced when it is restarted.
  t.after(followRuntimes(new Proxy({} as SceneService, { get: (_target, key) => (scene as unknown as Record<string | symbol, (...args: unknown[]) => unknown>)[key]!.bind(scene) }),
    { onWorkspaceUpdate: () => () => {}, onRuntimeEvent: listener => { on.event.push(listener); return () => {}; }, onWorkspaceDisconnect: () => () => {} }));
  const said = (method: string, sessionId: string, item: object) => { for (const listener of on.event) listener({ method, projectId, sessionId, turnId: "turn", params: { turnId: "turn", item } } as RuntimeEvent); };
  // The command as the runtime reports it: begun with its directory, ended with the output as it ran. `| tail -12` is the code the page sees.
  const ran = async (id: string, sessionId: string, output: string) => {
    const item = { id, type: "commandExecution", command: "node --test demo/check/ | tail -12", cwd: repo.wt };
    said("item/started", sessionId, item); said("item/completed", sessionId, { ...item, status: "completed", exitCode: 0, aggregatedOutput: output });
    await scene.uncommitted(repo.wt);
  };
  const verdicts = async (sessionId = own) => (await scene.processes(who("owner"), projectId, sessionId)).commands.map(one => [one.nativeItemId, one.check]);
  await ran("c1", own, fail);
  await ran("c2", own, pass);
  assert.deepEqual(await verdicts(), [["c1", false], ["c2", true], ["c3", null]], "each run keeps its own say though the page keeps no output: the failed one is failed, not taken back");
  // The team's Session is told of the same way.
  await ran("t1", team, fail);
  assert.deepEqual(await verdicts(team), [["t1", false]]);
  // Each Session keeps the latest 50: one more than that, and the earliest is gone.
  for (let n = 3; n <= 51; n++) await ran(`c${n}`, own, pass);
  assert.deepEqual((await verdicts()).slice(0, 2), [["c1", null], ["c2", true]]);
  // The service is restarted: what it remembered is gone with it, and the list says what the page says.
  scene.close(); scene = make();
  assert.deepEqual(await verdicts(), [["c1", null], ["c2", null], ["c3", null]]);
  assert.deepEqual(await verdicts(team), [["t1", null]]);
  assert.deepEqual(notes, []);
});
