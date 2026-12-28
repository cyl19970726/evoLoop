// What the page says of the checks that ran on one and the same code: a later one that passed does not stand for one that did not.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { SceneProcesses } from "@evoloop/contracts/scene";
import { own, projectId, world } from "./scene-world.js";
import { checkOf } from "../src/scene/checks.js";
import { withCheck, type OpenCheck } from "../src/scene/check-record.js";

/** Each step: a line, how it ended, and what is said of the checks after it. All of it on the same code, each line begun in `cwd`. */
function said(steps: Array<[line: string, exit: number, wanted: [string, boolean | null], cwd?: string | null]>): void {
  let open: OpenCheck[] = [];
  for (const [line, exit, wanted, cwd = ""] of steps) {
    const found = checkOf(line, exit); assert.ok(found, line);
    const key = ({ name, to }: { name: string; to: string | null }) => ({ name, dir: cwd === null || to === null ? null : [cwd, to].filter(Boolean).join("/") });
    const now = withCheck(open, { command: found.name, passed: found.passed, ran: found.ran.map(key), others: found.others.map(key) }); open = now.open;
    assert.deepEqual([now.command, now.passed], wanted, `after ${line}`);
  }
}

test("one that did not pass stays until it is run again itself and passes", () => {
  said([["npm test", 1, ["npm test", false]], ["npm run typecheck", 0, ["npm test", false]], ["npm run build", 0, ["npm test", false]], ["npm test", 0, ["npm test", true]], ["npm run build", 0, ["npm run build", true]]]);
  said([["npm test", 1, ["npm test", false]], ["node --test test/cart.test.js", 0, ["npm test", false]], ["npm test -- cart", 0, ["npm test", false]]]);
  // Where only a part is run again, the line that did not pass is still told whole: which of them it was is not known.
  const all = "npm test && npm run typecheck && npm run build";
  said([[all, 1, [all, false]], ["npm run typecheck && npm run build", 0, [all, false]], ["npm test", 0, ["npm test", true]]]);
  said([["npm test", 1, ["npm test", false]], [all, 0, [all, true]]]);
  said([["npm test", 1, ["npm test", false]], ["npm test && git status && npm run build", 0, ["npm run build", true]]]);
  // The latest of those that did not pass, and after it the one before.
  said([["npm test", 1, ["npm test", false]], ["npm run lint", 1, ["npm run lint", false]], ["npm run lint", 0, ["npm test", false]], ["npm test", 0, ["npm test", true]]]);
});

test("nor does one that passed stand for one of which it is not known; what is known to have failed comes first", () => {
  said([["npm test 2>&1 | tail -20", 0, ["npm test", null]], ["npm run build", 0, ["npm test", null]], ["npm test", 0, ["npm test", true]]]);
  said([["npm test", 1, ["npm test", false]], ["npm run lint | tail", 0, ["npm test", false]], ["npm test", 0, ["npm run lint", null]]]);
  // Run again without its end being told, it has not passed.
  said([["npm test", 1, ["npm test", false]], ["npm test | tail", 0, ["npm test", false]]]);
  said([["npm test | tail", 0, ["npm test", null]], ["npm test", 1, ["npm test", false]], ["npm test", 0, ["npm test", true]]]);
});

test("a line of several checks tells how the last came out, and of the others that it is not known", () => {
  said([["npm test; npm run build", 0, ["npm test", null]], ["npm test", 0, ["npm test", true]]]);
  said([["npm test | tail -5; npm run lint | tail -5; npm run build", 0, ["npm run lint", null]]]);
  said([["npm test; npm run build", 1, ["npm run build", false]], ["npm run build", 0, ["npm test", null]]]);
  // Here each had to pass for the next to run.
  for (const line of ["set -e; npm test; npm run build", "set -euo pipefail\nnpm test\nnpm run build"]) said([[line, 0, ["npm run build", true]]]);
  said([["set -e; npm test | tail; npm run build", 0, ["npm test", null]]]);
});

test("the same name in another directory is another check", () => {
  said([["cd web && npm test", 1, ["npm test", false]], ["cd api && npm test", 0, ["npm test", false]], ["npm test", 0, ["npm test", false]], ["npm test", 0, ["npm test", true], "web"]]);
  said([["npm test", 1, ["npm test", false], "web"], ["cd web; npm test", 0, ["npm test", true]]]);
  said([["cd web && npm test", 1, ["npm test", false]], ["(cd api && ls); cd web && npm test", 0, ["npm test", true]]]);
  // Where it is not known in which directory one ran, its name is all there is to go by.
  said([["cd web && npm test", 1, ["npm test", false], null], ["npm test", 0, ["npm test", true], null]]);
  for (const line of ['cd "$WEB" && npm test', "cd - && npm test", "(cd web && npm test)", "pushd web && npm test"]) for (const cwd of ["", "web"]) said([[line, 1, ["npm test", false]], ["npm test", 0, ["npm test", true], cwd]]);
});

test("of very many that did not pass, the latest 100 are kept", () => {
  let open: OpenCheck[] = [];
  for (let i = 0; i < 130; i++) open = withCheck(open, { command: `npm run lint:${i}`, passed: false, ran: [{ name: `npm run lint:${i}`, dir: "" }], others: [] }).open;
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
  run("npm test -- TOKEN=abc", 1); run("cd web && npm test", 0); assert.deepEqual(await check(), ["npm test -- [redacted]", false]);
  run("npm test -- TOKEN=abc", 0); assert.deepEqual(await check(), ["npm test -- [redacted]", true]);
  // Nothing secret is kept: with another token it is the same check. Nor is a directory another one for its second name.
  run("npm test -- TOKEN=abc", 1); run("npm test -- TOKEN=def", 0); assert.deepEqual(await check(), ["npm test -- [redacted]", true]);
  const second = join(w.root, "second-name"); symlinkSync(w.wt, second); run("npm run build", 1, second); run("npm run build", 0); assert.deepEqual(await check(), ["npm run build", true]);
  // Its Turn was stopped while it ran.
  w.said("item/started", id, { id: "open", type: "commandExecution", command: "npm run lint", cwd: w.wt }, own); w.state.scene.onTurn(projectId, own, id, false); assert.deepEqual(await check(), ["npm run lint", null]);
  run("npm run build", 0); assert.deepEqual(await check(), ["npm run lint", null]); run("npm run lint", 0, `${w.wt}/web`); assert.deepEqual(await check(), ["npm run lint", null], "that was another directory"); assert.deepEqual(w.notes, []);
});
