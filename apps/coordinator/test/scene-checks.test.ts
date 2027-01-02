import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkOf, innerCommand, readOf } from "../src/scene/checks.js";
import { listServices, nameOf } from "../src/scene/processes.js";

test("a check is known by the program or script it runs, not by a word somewhere in the line", () => {
  for (const command of ["npm test", "npm run typecheck", "pnpm -s lint", "yarn build", "npx vitest run", "CI=1 npm test -- login", "cd web && npm test", "(cd web && npm test)", "make check", "cargo build --release",
    "go test ./...", "python -m pytest -q", "node --test a.mjs", "./scripts/check.sh", "npm run lint && npm test > out.log 2>&1", "uv run pytest", "bundle exec rake test", "pnpm exec eslint .", "npm test 2>&1", "eslint .", "command eslint .", "command -p eslint .", "bash scripts/build.sh", "bash -e scripts/test.sh", "node test.js -p 3"])
    assert.equal(checkOf(command, 0)?.passed, true, command);
  for (const command of ["git checkout main", "cat login.test.ts", "rg 'npm test' docs", "test -f a", "[ -f build ]", "ls build", "npm install", "echo test", "git commit -m 'fix the build; npm test'", "rm -rf build", "node server.js", "command -v eslint", "command -V xmllint; ls", "command -pv eslint"])
    assert.equal(checkOf(command, 0), null, command);
});
test("checks whose program does not have it in its name, that are told where to run, or for how long", () => {
  for (const command of ["npx tsc --noEmit", "tsc -p .", "npx vue-tsc", "pnpm exec tsc", "npx jest cart", "npx mocha", "mypy .", "pyright", "npx prettier --check .", "black --check .", "ruff check .", "npx biome check", "npx playwright test", "npx vite build", "npx next build", "go vet ./...", "cargo clippy", "python manage.py test",
    "npm t", "pnpm t", "npm --prefix web test", "npm -C web run lint", "npm -w web test", "npm --workspace web test", "npm --workspace=web test", "pnpm --filter web test", "pnpm -F web test", "pnpm -C web test", "pnpm --dir web run build", "pnpm -w test", "yarn --cwd web test", "yarn workspace web test", "yarn workspaces run test", "bun --cwd web test"])
    assert.deepEqual([checkOf(command, 0), checkOf(command, 1)].map(found => found && [found.name, found.passed]), [[command, true], [command, false]], command);
  for (const command of ["timeout 60 npm test", "timeout -k 5 60s npm test", "timeout -s KILL --foreground 60 npm test", "timeout --signal KILL 60 npm test", "timeout --kill-after 5 60 npm test", "timeout --signal=KILL 60 npm test", "gtimeout 1m npm test", "cd web && timeout 60 npm test"]) assert.deepEqual([checkOf(command, 1)?.name, checkOf(command, 1)?.passed], ["npm test", false], command);
  for (const command of ["tsc --version", "npx tsc --init", "eslint --help", "npx vitest --version", "npm install jest", "npm i -D prettier", "npx prettier --write .", "ruff format .", "npx vite", "npx vite preview", "npx playwright install", "npx next dev", "go run .", "cargo run", "python manage.py migrate", "npm --prefix test install", "pnpm --filter test dev",
    "yarn workspace test start", "yarn workspace test", "npm -w build start", "timeout 60 git pull", "timeout 60", "timeout", "npm --prefix", "npm --prefix test", "cat tsc", "which tsc", "yarn t", "yarn tsc --version", "python -m mypy --version", "python -m http.server"])
    assert.equal(checkOf(command, 0), null, command);
  for (const command of ["pnpm tsc --noEmit", "yarn tsc", "yarn jest cart", "pnpm vite build", "python -m mypy .", "ruff format --check .", "npx prettier -c .", "npx jest -w 2", "mypy -v .", "flake8 -v"]) assert.equal(checkOf(command, 1)?.passed, false, command);
});
test("one that only asks, cleans up or goes on watching checks nothing; of a script of one's own the words are its own", () => {
  for (const command of ["npx tsc -v", "tsc -h", "npx tsc --showConfig", "npx tsc -b --clean", "npx tsc -w", "tsc --watch", "npx jest --listTests", "npx jest --clearCache", "npx jest -v", "npx jest --watchAll", "mypy -V", "rubocop -V", "rspec --init", "cargo test --help", "npx eslint --init",
    "ruff format src tests", "ruff format test_api.py", "npx biome format --write tests", "npx vite preview --outDir build", "npx vite --mode test", "vite --config vite.test.config.ts", "npx vite --outDir build", "npx ng generate component checkout", "npx playwright show-report test-report", "npx next start"]) {
    assert.equal(checkOf(command, 0), null, command); assert.deepEqual([checkOf(`${command}; npm test`, 0)?.name, checkOf(`${command}; npm test`, 0)?.others], ["npm test", []], command);
  }
  for (const command of ["./build.sh --version 1.2.3", "./build.sh --version", "node scripts/build.mjs --version 1.2.3", "python scripts/build.py --version 2.0", "bash test.sh --init", "bash test.sh --help", "cargo test -- --help", "make build --version 3"]) assert.equal(checkOf(command, 1)?.passed, false, command);
});
test("a program that is not there has checked nothing, though it is one that is told what to check, or sets the time for another", () => {
  for (const command of ["ruff check .", "biome check .", "vite build", "next build", "playwright test", "tsc", "timeout 60 pytest"]) { assert.equal(checkOf(command, 127), null, command); assert.equal(checkOf(command, 1)?.passed, false, command); }
  // It may be `timeout` that is not there, or something in the script.
  for (const command of ["timeout 60 npm test", "timeout 60 npx tsc --noEmit", "npm run lint && timeout 60 npm test"]) { assert.equal(checkOf(command, 127)?.passed, null, command); assert.equal(checkOf(command, 1)?.passed, false, command); }
  // One of several was not there: which, and whether another did not pass, is not told.
  for (const command of ["tsc --noEmit && npm test", "ruff check . && pytest", "npm test && ruff check ."]) { assert.equal(checkOf(command, 127)?.passed, null, command); assert.equal(checkOf(command, 1)?.passed, false, command); }
  for (const command of ["npx tsc", "npx tsc --noEmit && npm test"]) assert.equal(checkOf(command, 127)?.passed, false, command);
});
test("the exit code counts only where it is the check's own", () => {
  assert.deepEqual(["npm test", "cd web && npm test", "npm run build && npm test", "set -o pipefail; npm test | tail -5"].map(c => checkOf(c, 1)?.passed), [false, false, false, false]);
  for (const command of ["npm test | tail -20", "npm test 2>&1 | grep fail", "npm test || true", "npm test; echo done", "npm test &", "npm test\necho done", "npm test |& tee out"])
    for (const exit of [0, 1]) assert.equal(checkOf(command, exit)?.passed, null, command);
  assert.equal(checkOf("git pull && npm test", 1)?.passed, null, "it may never have run");
});
const patch = "apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: a.md\n+it's done; run `npm test` | then \"this\n+npm test\n*** End Patch\nPATCH\n";
test("a check in a long command has its own name, and its own result only where the exit code is its", () => {
  const told = (command: string) => [0, 1].map(exit => { const found = checkOf(command, exit); return found && [found.name, found.passed]; });
  const own = (name: string) => [[name, true], [name, false]], unsure = (name: string) => [[name, null], [name, null]], ended = (name: string) => [[name, true], [name, null]];
  for (const [command, wanted] of [
    [`${patch}npm test`, own("npm test")], [`cd web\n${patch}\n\nnpm test 2>&1\n`, own("npm test")], [`git status && npm test`, ended("npm test")], [`cd web && npm test`, own("npm test")],
    [patch.replace("'PATCH'", "'PATCH' && npm test"), ended("npm test")], [patch.replace("<<'PATCH'", "<<-PATCH &&").replace("\nPATCH\n", "\n\tPATCH\n") + "npm test", ended("npm test")],
    ["npm test; echo ok", unsure("npm test")], ["npm test | tail", unsure("npm test")], [`npm test && ${patch}`, ended("npm test")], [`${patch}npm test\ngit status`, unsure("npm test")],
    // What stands after `&&` only runs once the check passed: all ending well says so of the check too. One that failed may be either.
    ["npm test && git diff --check", ended("npm test")], ["cd web && npm run lint && npm test && git status && git diff", ended("npm run lint && npm test")], ["npm test && git diff | cat", ended("npm test")], ["npm test && git status 2>&1", ended("npm test")],
    ["npm test && git status || echo no", unsure("npm test")], ["npm test && git status; echo ok", unsure("npm test")], ["npm test && git status\ngit diff", unsure("npm test")], ["npm test && git status &", unsure("npm test")], ["npm test | tail && git status", unsure("npm test")],
    ["npm test && (git status; true)", unsure("npm test")], ["(npm test && git status) | cat", unsure("npm test")], ["(cd web && npm test && git status)", unsure("npm test")], ["npm test && cat out.log", ended("npm test")], ["git pull || npm test && git status", unsure("npm test")], ["! npm test && git status", unsure("npm test")], ["if npm test && git status; then ls; fi", unsure("npm test")],
    // Nothing in a text is a command.
    [patch, [null, null]], [`cat > a.sh <<EOF\nnpm test\nEOF`, [null, null]], [`cat <<A <<'B'\nnpm test\nA\nnpm test\nB\ngit status`, [null, null]], [`echo 'a\nnpm test'`, [null, null]], ["git status # npm test", [null, null]],
    [`git commit -m "$(cat <<'EOF'\nit's "fixed\nnpm test\nEOF\n)"`, [null, null]], ["echo $(git pull; npm test)", [null, null]], ["echo `git pull; npm test`", [null, null]], ["node -e 'test()'", [null, null]], ["cat <<< x\nnpm test", own("npm test")],
    ["git status # it's fine\nnpm test # again; or not", own("npm test")],
    // Several checks, each of which had to pass, are named together: any of them may be the one that failed.
    ["npm run lint && npm test", own("npm run lint && npm test")], ["npm run lint && cd web && npm test > out.log 2>&1", own("npm run lint && npm test")],
    ["npm run lint; npm test", own("npm test")], ["npm run lint && git pull && npm test", ended("npm test")],
    // It may never have run, or something before it may have ended the line.
    ["git pull || npm test", [["npm test", null], ["npm test", false]]], ["git pull || npm run lint && npm test", ended("npm test")], ["git pull || exit 0; npm test", unsure("npm test")], ["git pull || exit 1\nnpm test", ended("npm test")],
    ["set -e\ngit pull\nnpm test", ended("npm test")], ["set -euo pipefail\ncd web\nnpm test", own("npm test")], ["git pull && (cd web; npm test)", ended("npm test")], ["git pull || (cd web; npm test)", unsure("npm test")],
    ["npm test 'and more", unsure("npm test 'and more")], ["if true; then\nnpm test\nfi", unsure("npm test")],
    ["CI=1 npm test -- 'a b' >out.log", own("npm test -- 'a b'")], ["time npx vitest run", own("npx vitest run")], ["npm test>out.log", own("npm test")], ["sh -c 'npm test; echo ok'", [null, null]], ["bash -lc 'npm test; echo ok' && git status", [null, null]], ["npm test <<A -- x\ny\nA", own("npm test -- x")],
  ] as const) assert.deepEqual(told(command), wanted, command);
});
test("a check that may never have run, or whose result something else may have turned round, is not said to have passed", () => {
  const told = (command: string) => [0, 1].map(exit => { const found = checkOf(command, exit); return found && [found.name, found.passed]; });
  const own = [["npm test", true], ["npm test", false]], unsure = [["npm test", null], ["npm test", null]], ended = [["npm test", true], ["npm test", null]], none = [null, null];
  for (const [command, wanted] of [
    // A line that goes on in the next one.
    ["cd web && \\\n  npm test", own], ["cd web &&\\\nnpm test", own], ["git pull && \\\n  npm test", ended], ["npm \\\n  test", own], ["\\\nnpm te\\\nst", own], ["git pull &\\\n& npm test", unsure],
    ["npm run lint && \\\n  npm test", [["npm run lint && npm test", true], ["npm run lint && npm test", false]]],
    // Turned round, or ended before it.
    ["! npm test", unsure], ["! (cd web; npm test)", unsure], ["!(cd web; npm test)", unsure], ["case $x in a) exit 0;; esac\nnpm test", unsure], ["eval 'exit 0'\nnpm test", unsure], ["trap 'exit 0' EXIT; npm test", unsure],
    ["exec git pull\nnpm test", unsure], ["exec > out.log 2>&1\nnpm test", own], ["exec npm test", own], ["exec npm run lint; npm test", unsure], ["pnpm exec tsc && npm test", [["pnpm exec tsc && npm test", true], ["pnpm exec tsc && npm test", false]]], ["case $x in a) ls;; b) exec ls;; esac\nnpm test", unsure], ["git pull || return\nnpm test", unsure], ["git pull || exit 256\nnpm test", unsure], ["[ ! -d web ] && npm test", ended],
    // pipefail
    ["set -o pipefail; npm test | tail", own], ["set -euo pipefail\ncd web\nnpm test | tail", own], ["cd web && set -o pipefail && npm test | tail", own], ["set -o pipefail; npm test | grep fail", ended], ["set -o pipefail\nset +o pipefail\nnpm test | tail", unsure],
    ["(set -o pipefail); npm test | tail", unsure], ["false && set -o pipefail; npm test | tail", unsure], ["if false; then\nset -o pipefail\nfi\nnpm test | tail", unsure], ["set -- pipefail; npm test | tail", unsure], ["(set -o pipefail; git pull | npm test)", ended],
    // A function is only told, a list only kept, and zsh has more ways to leave a command behind.
    ["t() (\nnpm test\n)", unsure], ["function t {\nnpm test\n}", unsure], ["t () { npm test; }", none], ["args=(npm test)", none], ["args+=(\nnpm test\n)", none], ["npm test &|", unsure], ["npm test &!", unsure],
    ["{ npm test; }", unsure], ["if npm test; then echo ok; fi", unsure], ["for i in 1 2; do npm test; done", unsure], ["[[ $x =~ ^(a|b)$ ]] && npm test", ended], ["echo $'it\\'s' && npm test", ended],
    // Any brackets, an `if` or a `[[` in the line: `&&` may join something else than commands that all ran.
    ["npm test\n[[ -f package.json && -f scripts/test.sh ]] && ls scripts", unsure], ["(cd web && npm test && [[ -d dist ]])\n[[ -f package.json ]] && ls", unsure], ["(cd web && [[ -f package.json ]]) && npm test", ended], ["[[ ( -f a )]] && npm test", ended],
    ["((cd web) && npm test)", own], ["[[ -f a && -d build ]] && npm test && ls", unsure], ["npm test && [[ -f a || -d build ]]", unsure], ["true || { cd web && npm test && ls }", unsure], ["cd web && if (true && npm test && ls) then (ls) else (ls) fi", unsure], ["(( a > 1 )) && npm test && ls", unsure],
    ["[[ -f package.json && -d build ]] && ls build", none], ["[[ -f package.json && -d build ]]", none], ["if [[ ! -d web ||\n -d build ]]; then ls; fi", none],
  ] as const) assert.deepEqual(told(command), wanted, command);
});
test("a command of any length and depth is read soon, or not at all", () => {
  const deep = `echo ${'"$('.repeat(5_000)}x${')"'.repeat(5_000)}`, began = Date.now();
  assert.equal(checkOf(`${"uv run ".repeat(20_000)}pytest`, 0), null); assert.equal(checkOf("uv run uv run pytest", 0)?.passed, true);
  assert.notEqual(checkOf(`${deep}; npm test`, 0)?.passed, true); assert.equal(checkOf(`${"npm test && ".repeat(20_000)}npm test`, 0)?.passed ?? null, null);
  for (const text of ["(", "<<", "$(", "'", "\\\n", "npx ", "a=", "<<A\n", "\"`"]) checkOf(`${text.repeat(100_000)} npm test`, 0);
  for (const text of ["'a'", "\\a", "a", "'a"]) innerCommand(`zsh -lc '${text.repeat(300_000)}' `);
  assert.ok(Date.now() - began < 5_000);
});
test("the command inside a login shell", () => {
  assert.equal(innerCommand("/bin/zsh -lc 'npm test -- '\\''a b'\\'''"), "npm test -- 'a b'");
  assert.equal(innerCommand('bash -lc "echo \\"$HOME\\" && npm test"'), 'echo "$HOME" && npm test');
  assert.equal(innerCommand("npm test"), "npm test");
  assert.equal(innerCommand(`/bin/zsh -lc "cat <<'A'\n"'$x\nA\nnpm test'`), "cat <<'A'\n$x\nA\nnpm test", "quoted in pieces");
  assert.equal(innerCommand("sh -c 'npm test' | tail"), "sh -c 'npm test' | tail");
});
test("a service's name says what runs, never its arguments", () => {
  assert.deepEqual(["node /a/node_modules/.bin/vite --token abc", "/usr/bin/python3 -m http.server 80", "node server.js KEY=1", "/opt/x/postgres -D /d"].map(nameOf), ["vite", "http.server", "server", "postgres"]);
});
test("a run of node --test tells its tally at the end of its output, for lines whose exit code is another command's or not reported", () => {
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  const fail = ["✔ works", "✖ breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  const tallied = (output: string | null) => readOf("npm test | tail", 0, output);
  assert.equal(tallied(null), null);
  assert.equal(tallied("all good here"), null);
  assert.equal(tallied(pass), true);
  assert.equal(tallied(fail), false);
  // "ℹ pass 0" with "ℹ fail 0" is no run that passed: nothing is said.
  assert.equal(tallied(["ℹ pass 0", "ℹ fail 0", "ℹ cancelled 0", "ℹ duration_ms 1.5"].join("\n")), null);
  // What came well after the tally, or an echo of such a line far from the end, is another command's text: not read.
  assert.equal(tallied([fail, ...Array.from({ length: 20 }, (_, at) => `cleanup ${at}`)].join("\n")), null);
  assert.equal(tallied(["ℹ pass 9", ...Array.from({ length: 20 }, (_, at) => `cleanup ${at}`), "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ duration_ms 2.0"].join("\n")), true);
  // The exit code spoke: the output does not overrule it, in either direction.
  assert.equal(checkOf("npm test", 1, true, null, pass)?.passed, false);
  assert.equal(checkOf("npm test", 0, true, null, fail)?.passed, true);
  // `npm test | tail` ends as tail does, and `npm test; echo done` as echo does: the tally settles what the code cannot, and the line is said to have passed.
  assert.equal(checkOf("npm test | tail", 0, true, null, fail)?.line, false);
  assert.equal(readOf("npm test | tail", 0, pass), true);
  assert.equal(checkOf("npm test; echo done", 0, true, null, fail)?.line, false);
  assert.equal(readOf("npm test; echo done", 0, pass), true);
  assert.equal(checkOf("npm test | tail", 0)?.passed, null);
  assert.equal(checkOf("node --import tsx --test", 0, true, null, pass)?.passed, true);
  // No code reported: only the output is read, never a code guessed as 0 — that would say "passed" of a run that failed.
  assert.equal(readOf("npm test", null, pass), true);
  assert.equal(readOf("npm test", null, fail), false);
  assert.equal(readOf("npm test", null, null), null);
  assert.equal(readOf("npm test | tail", null, fail), false);
  assert.equal(readOf("npm test", 0, fail), true);
  assert.equal(readOf("npm test", 1, pass), false);
  assert.equal(readOf("ls -l", 0, fail), null, "no check in the line: the tally is not its say");
});
test("a failed run's tally counts though it stands far from the end: node names its failing tests right after the summary", () => {
  // What node --test itself printed for tests made to fail (paths sanitized), as it ran: `node --test demo/check/fail.test.mjs | tail -40` shows the summary
  // and then the "✖ failing tests:" part, and that part is longer than the few last lines the tally is looked for in.
  const oneFail = `✔ works (0.487916ms)
✖ breaks (0.374791ms)
ℹ tests 2
ℹ suites 0
ℹ pass 1
ℹ fail 1
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 44.570375

✖ failing tests:

test at fail.test.mjs:5:1
✖ breaks (0.374791ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:

  41 !== 42

      at TestContext.<anonymous> (file:///demo/check/fail.test.mjs:5:31)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.processPendingSubtests (node:internal/test_runner/test:974:18)
      at Test.postRun (node:internal/test_runner/test:1542:19)
      at Test.run (node:internal/test_runner/test:1467:12)
      at async startSubtestAfterBootstrap (node:internal/test_runner/harness:387:3) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 41,
    expected: 42,
    operator: 'strictEqual',
    diff: 'simple'
  }`;
  // Several fail and the errors are long; the nested subtest's failure is among them.
  const manyFail = `✖ first breaks (0.88225ms)
✖ second breaks (0.097416ms)
✖ third breaks (0.154291ms)
▶ group
  ✔ inner works (0.202959ms)
  ✖ inner breaks (0.368416ms)
✖ group (0.889417ms)
ℹ tests 6
ℹ suites 0
ℹ pass 1
ℹ fail 5
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 35.848208

✖ failing tests:

test at multi.test.mjs:4:1
✖ first breaks (0.88225ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
+ actual - expected

  {
    a: 1,
    b: [
      1,
      2,
+     3
-     4
    ]
  }

      at TestContext.<anonymous> (file:///demo/check/multi.test.mjs:4:37)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.start (node:internal/test_runner/test:1262:17)
      at startSubtestAfterBootstrap (node:internal/test_runner/harness:387:17) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: { a: 1, b: [ 1, 2, 3 ] },
    expected: { a: 1, b: [ 1, 2, 4 ] },
    operator: 'deepStrictEqual',
    diff: 'simple'
  }

test at multi.test.mjs:5:1
✖ second breaks (0.097416ms)
  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /longer expected text/. Input:

  'short text'

      at TestContext.<anonymous> (file:///demo/check/multi.test.mjs:5:38)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.processPendingSubtests (node:internal/test_runner/test:974:18)
      at Test.postRun (node:internal/test_runner/test:1542:19)
      at Test.run (node:internal/test_runner/test:1467:12)
      at async startSubtestAfterBootstrap (node:internal/test_runner/harness:387:3) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 'short text',
    expected: /longer expected text/,
    operator: 'match',
    diff: 'simple'
  }

test at multi.test.mjs:6:1
✖ third breaks (0.154291ms)
  AssertionError [ERR_ASSERTION]: The input did not match the regular expression /bam/. Input:

  'Error: boom'

      at TestContext.<anonymous> (file:///demo/check/multi.test.mjs:6:37)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.processPendingSubtests (node:internal/test_runner/test:974:18)
      at Test.postRun (node:internal/test_runner/test:1542:19)
      at Test.run (node:internal/test_runner/test:1467:12)
      at async Test.processPendingSubtests (node:internal/test_runner/test:974:7) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: Error: boom
        at file:///demo/check/multi.test.mjs:6:58
        at getActual (node:assert:611:5)
        at strict.throws (node:assert:759:24)
        at TestContext.<anonymous> (file:///demo/check/multi.test.mjs:6:37)
        at Test.runInAsyncScope (node:async_hooks:227:14)
        at Test.run (node:internal/test_runner/test:1402:25)
        at Test.processPendingSubtests (node:internal/test_runner/test:974:18)
        at Test.postRun (node:internal/test_runner/test:1542:19)
        at Test.run (node:internal/test_runner/test:1467:12)
        at async Test.processPendingSubtests (node:internal/test_runner/test:974:7),
    expected: /bam/,
    operator: 'throws',
    diff: 'simple'
  }

test at nested.test.mjs:6:11
✖ inner breaks (0.368416ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
+ actual - expected

+ 'actual'
- 'expected'

      at TestContext.<anonymous> (file:///demo/check/nested.test.mjs:6:47)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.start (node:internal/test_runner/test:1262:17)
      at TestContext.test (node:internal/test_runner/test:400:20)
      at TestContext.<anonymous> (file:///demo/check/nested.test.mjs:6:11)
      at async Test.run (node:internal/test_runner/test:1409:7)
      at async startSubtestAfterBootstrap (node:internal/test_runner/harness:387:3) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 'actual',
    expected: 'expected',
    operator: 'strictEqual',
    diff: 'simple'
  }`;
  // A failing nested subtest of its own: "✖ group" stands between the runs and the summary.
  const nestedFail = `▶ group
  ✔ inner works (0.193666ms)
  ✖ inner breaks (0.355333ms)
✖ group (0.855583ms)
ℹ tests 3
ℹ suites 0
ℹ pass 1
ℹ fail 2
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 35.1065

✖ failing tests:

test at nested.test.mjs:6:11
✖ inner breaks (0.355333ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
+ actual - expected

+ 'actual'
- 'expected'

      at TestContext.<anonymous> (file:///demo/check/nested.test.mjs:6:47)
      at Test.runInAsyncScope (node:async_hooks:227:14)
      at Test.run (node:internal/test_runner/test:1402:25)
      at Test.start (node:internal/test_runner/test:1262:17)
      at TestContext.test (node:internal/test_runner/test:400:20)
      at TestContext.<anonymous> (file:///demo/check/nested.test.mjs:6:11)
      at async Test.run (node:internal/test_runner/test:1409:7)
      at async startSubtestAfterBootstrap (node:internal/test_runner/harness:387:3) {
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 'actual',
    expected: 'expected',
    operator: 'strictEqual',
    diff: 'simple'
  }`;
  const tallied = (output: string | null) => readOf("node --test demo/check/fail.test.mjs | tail -40", 0, output);
  // The summary is followed — past the few last lines looked at — by node naming its own failing tests: it is said, and it is said failed.
  assert.equal(tallied(oneFail), false, "one fails");
  assert.equal(tallied(manyFail), false, "several fail with long errors");
  assert.equal(tallied(nestedFail), false, "a nested subtest fails");
  // What another command printed after the failing part cannot change that the run failed, and this way of reading says "failed" only — never "passed".
  assert.equal(tallied(`${manyFail}\n✔ the next command's line passed\n`), false);
  // What stands after the summary without that "✖ failing tests:" is another command's text: not read, as before.
  const summary = oneFail.slice(0, oneFail.indexOf("\n\n✖ failing tests:"));
  assert.equal(tallied([summary, ...Array.from({ length: 20 }, (_, at) => `cleanup ${at}`)].join("\n")), null);
  // A run that passed is not told of this way: its tally is looked for near the end, as before.
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  assert.equal(tallied([pass, ...Array.from({ length: 20 }, (_, at) => `cleanup ${at}`)].join("\n")), null);
  // The summary cut away (`| tail -8`): nothing is said, as before.
  assert.equal(tallied(oneFail.split("\n").slice(-8).join("\n")), null);
});
test("a tally speaks only for the test run that printed it, and one check settles the whole line: any failed fails it, any unknown makes it unknown", () => {
  const aPass = ["✔ a", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4.2"].join("\n");
  const aFail = ["✔ a", "✖ a breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4.2"].join("\n");
  const bPass = ["✔ b", "ℹ pass 3", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 6.3"].join("\n");
  const tscOut = "src/a.ts:3:5 - error TS2322: Type 'number' is not assignable to type 'string'.";
  // The test passed and tsc reported errors; the line ends well. The tally is the test's say, never tsc's; tsc is not known, so the line is not known.
  assert.equal(checkOf("node --test a | tail -5; npx tsc --noEmit | tail", 0, true, null, `${aPass}\n${tscOut}`)?.passed, null);
  assert.equal(readOf("node --test a | tail -5; npx tsc --noEmit | tail", null, `${aPass}\n${tscOut}`), null);
  // Two test runs on one line: the first tally is the first run's, the last the last's. One failed fails the line.
  assert.equal(checkOf("node --test a | tail; node --test b | tail", 0, true, null, `${aFail}\n${bPass}`)?.line, false);
  assert.equal(readOf("node --test a | tail; node --test b | tail", null, `${aFail}\n${bPass}`), false);
  // Only when every check passed is the line said to have passed.
  assert.equal(readOf("node --test a | tail; node --test b | tail", 0, `${aPass}\n${bPass}`), true);
  assert.equal(checkOf("node --test a | tail; node --test b | tail", 0, true, null, `${aPass}\n${aFail}`)?.line, false);
  // One that ends well: the last check's own verdict stands (the lint passed); the line, asked whole, is not known while the test before it is not.
  assert.equal(checkOf("npm test; npm run lint", 0)?.passed, true);
  assert.equal(readOf("npm test; npm run lint", 0), null);
  // The lint's own code says it passed — its own verdict; the test's tally says it failed: one failed fails the line.
  assert.equal(checkOf("npm test; npm run lint", 0, true, null, aFail)?.passed, true);
  assert.equal(checkOf("npm test; npm run lint", 0, true, null, aFail)?.line, false);
});
test("a tally is only a test run's own say: lint, typecheck, build and check are no test runs, and when the pairs and the test runs do not match, none is read", () => {
  const aPass = ["✔ a", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 4.2"].join("\n");
  const bPass = ["✔ b", "ℹ pass 3", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 6.3"].join("\n");
  const lintOut = ["src/a.ts:1:1 error Missing semicolon", "src/b.ts:2:3 error No default export", "12 errors in all"].join("\n");
  // The lint reported errors and the test passed. The tally is the test's own say, never the lint's: the lint is not known, so the line is not.
  const out = `${lintOut}\n${bPass}`;
  assert.equal(readOf("npm run lint | tail; node --test b | tail", 0, out), null);
  const settled = checkOf("npm run lint | tail; node --test b | tail", 0, true, null, out)!;
  assert.deepEqual(settled.ran.map(one => [one.name, one.passed]), [["node --test b", true]]);
  assert.deepEqual(settled.others.map(one => [one.name, one.passed]), [["npm run lint", null]]);
  // a's tally was cut away by tail -2: one pair for two test runs — none is read, both are not known.
  assert.equal(readOf("node --test a | tail -2; node --test b | tail", 0, bPass), null);
  const cut = checkOf("node --test a | tail -2; node --test b | tail", 0, true, null, bPass)!;
  assert.ok([...cut.ran, ...cut.others].every(one => one.passed === null), "no pair is read when the counts do not agree");
  // An old log's tally is no say of the lint: no test run stands in the line, so the pair settles nothing.
  assert.equal(readOf("cat old.log; npm run lint | tail", 0, aPass), null);
  assert.deepEqual(checkOf("cat old.log; npm run lint | tail", 0, true, null, aPass)!.ran.map(one => [one.name, one.passed]), [["npm run lint", null]]);
});
test("a run that cancelled a test has not passed, and a tally without its cancelled count says nothing", () => {
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  // A test that timed out fails with "ℹ fail 0" and "ℹ cancelled 1": not passed, though no failure is counted.
  const cancelled = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 1", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 5012.4"].join("\n");
  assert.equal(readOf("npm test | tail", 0, cancelled), false);
  assert.equal(readOf("npm test", null, cancelled), false, "with no code reported, the run's own say is what is read");
  // Without the cancelled count the tally says nothing, though the counts look like a pass.
  const noCount = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ duration_ms 8.928"].join("\n");
  assert.equal(readOf("npm test | tail", 0, noCount), null);
  assert.equal(checkOf("npm test | tail", 0, true, null, noCount)?.line, null);
  assert.equal(readOf("npm test | tail", 0, pass), true, "with the cancelled count a pass is a pass");
});
test("a complete zero-test tally makes a successful exit inconclusive for its own test run", () => {
  const skipped = "ℹ pass 0\nℹ fail 0\nℹ cancelled 0\nℹ skipped 2\nℹ todo 0\nℹ duration_ms 4.2";
  const result = checkOf("npm test", 0, true, null, skipped)!;
  assert.deepEqual([result.passed, result.line, result.ran[0]!.passed], [null, null, null]);
  const chain = checkOf("npm test && npm run build", 0, true, null, skipped)!;
  assert.deepEqual([chain.line, ...chain.ran.map(one => one.passed)], [null, null, true]);
  assert.equal(readOf("npm test", 1, skipped), false);
  assert.equal(readOf("npm test", 0, skipped.replace("ℹ cancelled 0\n", "")), true);
  assert.equal(readOf("npm test --workspaces", 0, skipped), true);
  assert.equal(readOf("npm run lint", 0, skipped), true);
});
test("a check that runs over and over is only believed when it failed: a pipe may have kept only the last run's tally", () => {
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  const fail = ["✔ works", "✖ breaks", "ℹ pass 2", "ℹ fail 1", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  // Run straight, the exit code speaks for every workspace: it says passed, and that stands.
  assert.equal(checkOf("npm test --workspaces", 0)?.passed, true);
  assert.equal(checkOf("npm test -ws", 0)?.passed, true);
  assert.equal(checkOf("pnpm -r test", 0)?.passed, true);
  assert.equal(checkOf("npm test --workspaces=true", 0)?.passed, true);
  assert.equal(checkOf("turbo test", 0)?.passed, true);
  assert.equal(checkOf("nx test", 0)?.passed, true);
  // Each of these runs the test more than once: in a loop, through xargs or find -exec, or in every workspace. "passed" is not to be believed; "failed" is.
  for (const line of ["for i in 1 2; do npm test; done", "while :; do npm test; done", "npm test --workspaces | tail", "npm test --workspaces=true | tail", "npm test -ws | tail", "pnpm -r test | tail", "npm test | tail; xargs -n1 node --test < list", "npm test; find . -name '*.test.js' -exec node --test {} +", "turbo test | tail", "nx test | tail"])
    assert.equal(readOf(line, 0, pass), null, line);
  for (const line of ["for i in 1 2; do npm test; done", "npm test --workspaces | tail"])
    assert.equal(readOf(line, 0, fail), false, line);
});
test("what the runner printed after the tally says the run failed: the line has not passed though the counts say nothing failed", () => {
  const pass = ["✔ works", "ℹ pass 1", "ℹ fail 0", "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", "ℹ duration_ms 8.928"].join("\n");
  // `npm test | tail` ends as tail does; what npm printed after the tally says the script failed.
  const npmError = `${pass}\nnpm error Lifecycle script \`test\` failed with error code 1\nnpm error errno 1\nnpm error A complete log of this run can be found in the npm debug log.`;
  assert.equal(readOf("npm test | tail", 0, npmError), false);
  const lifecycle = `${pass}\nnpm error code ELIFECYCLE`;
  assert.equal(readOf("npm test | tail", 0, lifecycle), false);
  const pnpmError = `${pass}\n ERR_PNPM_RECURSIVE_FAIL  ERROR  Command failed with exit code 1`;
  assert.equal(readOf("npm test | tail", 0, pnpmError), false);
  // Indented, older npm, a FAILED line, a failures: count — each says the run failed though the counts do not.
  const indented = `${pass}\n  npm error code 1`;
  assert.equal(readOf("npm test | tail", 0, indented), false);
  const npmErr = `${pass}\nnpm ERR! Test failed. See above for more details.`;
  assert.equal(readOf("npm test | tail", 0, npmErr), false);
  const failedLine = `${pass}\n FAILED  test/e2e`;
  assert.equal(readOf("npm test | tail", 0, failedLine), false);
  const failures = `${pass}\nIntegration test failures: 2`;
  assert.equal(readOf("npm test | tail", 0, failures), false);
  // A zero or none count, and a "Failed to" that is not a FAILED line, say nothing: the run has passed.
  assert.equal(readOf("npm test | tail", 0, `${pass}\nTest failures: 0`), true);
  assert.equal(readOf("npm test | tail", 0, `${pass}\nfailures: none`), true);
  assert.equal(readOf("npm test | tail", 0, `${pass}\nFailed to load source map for x`), true);
  assert.equal(readOf("npm test | tail", 0, pass), true, "a tally with nothing after it is its run's own say");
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
