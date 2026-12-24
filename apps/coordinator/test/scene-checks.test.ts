import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkOf, innerCommand } from "../src/scene/checks.js";
import { listServices, nameOf } from "../src/scene/processes.js";

test("a check is known by the program or script it runs, not by a word somewhere in the line", () => {
  for (const command of ["npm test", "npm run typecheck", "pnpm -s lint", "yarn build", "npx vitest run", "CI=1 npm test -- login", "cd web && npm test", "(cd web && npm test)", "make check", "cargo build --release",
    "go test ./...", "python -m pytest -q", "node --test a.mjs", "./scripts/check.sh", "npm run lint && npm test > out.log 2>&1", "uv run pytest", "npm test 2>&1", "eslint .", "bash scripts/build.sh"])
    assert.deepEqual(checkOf(command, 0), { passed: true }, command);
  for (const command of ["git checkout main", "cat login.test.ts", "rg 'npm test' docs", "test -f a", "[ -f build ]", "ls build", "npm install", "echo test", "git commit -m 'fix the build; npm test'", "rm -rf build", "node server.js"])
    assert.equal(checkOf(command, 0), null, command);
});
test("the exit code counts only where it is the check's own", () => {
  assert.deepEqual(["npm test", "cd web && npm test", "npm run build && npm test", "set -o pipefail; npm test | tail -5"].map(c => checkOf(c, 1)?.passed), [false, false, false, false]);
  for (const command of ["npm test | tail -20", "npm test 2>&1 | grep fail", "npm test || true", "npm test; echo done", "npm test &", "npm test\necho done", "npm test |& tee out"])
    for (const exit of [0, 1]) assert.deepEqual(checkOf(command, exit), { passed: null }, command);
  assert.deepEqual(checkOf("git pull && npm test", 1), { passed: null }, "it may never have run");
});
test("the command inside a login shell", () => {
  assert.equal(innerCommand("/bin/zsh -lc 'npm test -- '\\''a b'\\'''"), "npm test -- 'a b'");
  assert.equal(innerCommand('bash -lc "echo \\"$HOME\\" && npm test"'), 'echo "$HOME" && npm test');
  assert.equal(innerCommand("npm test"), "npm test");
});
test("a service's name says what runs, never its arguments", () => {
  assert.deepEqual(["node /a/node_modules/.bin/vite --token abc", "/usr/bin/python3 -m http.server 80", "node server.js KEY=1", "/opt/x/postgres -D /d"].map(nameOf), ["vite", "http.server", "server", "postgres"]);
});
test("only what listens from inside this working tree is its own", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "scene-ports-"))), children: ReturnType<typeof spawn>[] = [];
  t.after(() => { for (const child of children) child.kill("SIGKILL"); rmSync(root, { recursive: true, force: true }); });
  for (const dir of ["wt/web", "wt-2", "wt/inner/.git"]) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, "serve.mjs"), "import{createServer}from'node:http';const s=createServer();s.listen(0,'127.0.0.1',()=>console.log(s.address().port));");
  // Through a shell that goes away at once, as an engine's command does: the service's parent is then nobody it knows.
  const serve = async (cwd: string, direct = false, script = "serve.mjs") => {
    const child = direct ? spawn(process.execPath, [join(root, script)], { cwd, stdio: ["ignore", "pipe", "ignore"] }) : spawn("/bin/sh", ["-c", `"${process.execPath}" "${join(root, script)}" & wait`], { cwd, stdio: ["ignore", "pipe", "ignore"], detached: true });
    if (!direct) t.after(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } });
    children.push(child); return Number(String((await once(child.stdout!, "data"))[0]));
  };
  const [own] = await Promise.all([serve(join(root, "wt/web")), serve(join(root, "wt-2")), serve(join(root, "wt/inner")), serve(join(root, "wt"), true)]);
  const found = await listServices(join(root, "wt"));
  if (!found) return t.skip("no lsof here");
  assert.deepEqual(found.map(s => [s.port, s.name, s.by]), [[own, "serve", "session"]]);
  assert.ok(Math.abs(Date.now() - Date.parse(found[0]!.since)) < 60_000);
  // As a service without LANG sees it: the directory's name must come back as it is, not as \xe5….
  const saved = ["LANG", "LC_ALL", "LC_CTYPE"].map(name => [name, process.env[name]] as const); for (const [name] of saved) delete process.env[name];
  t.after(() => { for (const [name, value] of saved) if (value !== undefined) process.env[name] = value; });
  mkdirSync(join(root, "工作 树/网页"), { recursive: true }); writeFileSync(join(root, "预览.mjs"), readFileSync(join(root, "serve.mjs")));
  const port = await serve(join(root, "工作 树/网页"), false, "预览.mjs");
  assert.deepEqual((await listServices(join(root, "工作 树")))!.map(s => [s.port, s.name]), [[port, "预览"]]);
});
