import assert from "node:assert/strict";
import test from "node:test";
import { apart, foundNothing, namedCommand, wordsOf } from "../src/renderer/pages/scene/command-name";

const name = (command: string) => namedCommand(command).name;

test("a command is called by what it does", () => {
  for (const [command, called] of [
    ["TEST_DATABASE_URL=… node --test dist/test/scene-checks.test.js", "测 scene-checks"],
    ["cd apps/coordinator && TEST_DATABASE_URL=x node --test --test-timeout=60000 dist/test/check-record.test.js 2>&1 | tail -20", "测 check-record"],
    ["node --import tsx --test --test-concurrency=2 apps/desktop/test/*.test.ts", "全部测试"],
    ["node --import tsx --test a.test.ts b.test.ts", "测 a 等 2 个"],
    ["npm test", "全部测试"],
    ["npm test -- login", "测 login"],
    ["pnpm -C web run test:unit", "全部测试"],
    ["python3 -m pytest tests/test_room.py -q", "测 test_room"],
    ["cd apps/coordinator && npx tsc -b", "查类型"],
    ["node_modules/.bin/tsc -p apps/desktop/tsconfig.json --noEmit && echo ok", "查类型"],
    ["node_modules/.bin/oxlint -c .oxlintrc.json src", "查写法"],
    ["cd apps/coordinator && npm run build", "打包"],
    ["zsh -lc 'npm run build | tail -5'", "打包"],
    ["python3 - <<'PYEOF'\np = \"src/scene/checks.ts\"\ns = open(p).read()\nopen(p, \"w\").write(s)\nPYEOF", "Python 改 checks.ts"],
    ["python3 - <<'PY'\nprint(1 > 0); print('a.ts')\nPY", "跑一段 Python"],
    ["zsh -lc \"cat > test/scene-checks.test.ts <<'EOF'\nimport x; npm test\nEOF\"", "写测试 scene-checks"],
    ["cat >> src/room.ts <<EOF\nrm -rf x && npm test\nEOF", "写 room.ts"],
    ["grep -rn 'passed' src/scene", "找“passed”"],
    ["rg -n -g '*.ts' \"TOO_MANY\" apps | head", "找“TOO_MANY”"],
    ["ls scripts/ops/", "看文件夹 scripts/ops"],
    ["rg --files apps/desktop/src | rg 'pages|login'", "看文件夹 apps/desktop/src"],
    ["rg --files -g '*.ts'", "看当前文件夹"],
    ["rg --files --sort path --max-depth 2 --iglob '*.ts' apps", "看文件夹 apps"],
    ["rg --sortr modified --files -d 2", "看当前文件夹"],
    ["ls -d apps/*(/)", "看文件夹 apps"],
    ["ls -la", "看当前文件夹"],
    ["sed -n '1,80p' apps/coordinator/src/scene/checks.ts", "读 checks.ts"],
    ["cat README.md", "读 README.md"],
    ["sed -n '/^## 做法/,$p' docs/how.md", "读 how.md"],
    ["sed -i '' 's/a/b/' src/room.ts", "写 room.ts"],
    ["ls apps/test/*.test.ts", "看文件夹 apps/test"],
    ["head -n 40 /tmp/x.log", "读 x.log"],
    // One thing and a check: the check. No check: the last.
    ["npx tsc -b && git status --short", "查类型"],
    ["git add -A; git -C . commit -m 'x'", "git commit"],
    ["echo --- && git log --oneline | head -3", "git log"],
  ] as const) assert.equal(name(command), called, command);
});

test("what cannot be told for sure is said as typed: the program and the first word to it", () => {
  for (const [command, called] of [
    ["npm run db:seed", "npm run db:seed"],
    ["node scripts/docs/cli.js check", "node cli.js check"],
    ["python3 tools/report.py", "python3 report.py"],
    ["curl -s http://localhost:4000/health", "curl localhost:4000/health"],
    ["curl -sS -X POST https://user:pw@example.test/api/a?key=1", "curl example.test/api/a"],
    ["pg_ctl -D var/pg -o \"-p 64452\" start", "pg_ctl start"],
    ["docker -H tcp", "docker"],
    ["node fetch.js HTTPS://user:pw@example.test/a?token=1", "node fetch.js example.test/a"],
    ["true", "true"],
  ] as const) {
    assert.equal(name(command), called, command);
    assert.equal(namedCommand(command).mono, true, command);
  }
});

test("the same thing run again is the same, whatever stood around it; another is not", () => {
  const key = (command: string) => namedCommand(command).key;
  const first = key("cd apps/coordinator && node --test dist/test/a.test.js");
  for (const same of ["node --test dist/test/a.test.js 2>&1 | tail -5", "TEST_DATABASE_URL=y timeout 60 node --test dist/test/a.test.js > /tmp/a.log", "zsh -lc 'cd x && node --test dist/test/a.test.js'"]) assert.equal(key(same), first, same);
  for (const other of ["node --test dist/test/b.test.js", "node --test --test-name-pattern=x dist/test/a.test.js"]) assert.notEqual(key(other), first, other);
  assert.notEqual(key("cat > a.ts <<EOF\none\nEOF"), key("cat > a.ts <<EOF\ntwo\nEOF"));
});

test("two under one name say which folder", () => {
  const called = (commands: string[]) => apart(commands.map(namedCommand)).map(item => item.name);
  assert.deepEqual(called(["node --test web/index.test.js", "node --test api/index.test.js", "node --test web/index.test.js 2>&1"]), ["测 web/index", "测 api/index", "测 web/index"]);
  assert.deepEqual(called(["npm test", "cd x && npm test"]), ["全部测试", "全部测试"]);
  // The same folder tells nothing apart: not written.
  assert.deepEqual(called(["node --test t/a.test.js", "node --test --test-timeout=9 t/a.test.js"]), ["测 a", "测 a"]);
});

// The list's command is the service's short one: a tab for each new line, `…` on a line of its own where it is not the line to run, 110 characters.
const short = (text: string) => { const lines = text.split("\n").join("\t"), most = Array.from(lines).slice(0, 110).join(""); return most.length < lines.length || !text.includes("\n") ? `${most}\t…` : most; };

test("the service's short command is read by its lines", () => {
  for (const [command, called] of [
    ["cd apps/coordinator\nnpm test", "全部测试"],
    ["node --test dist/test/a.test.js\t…", "测 a"],
    ["cat > src/room.ts <<'EOF'\none\nEOF", "写 room.ts"],
    ["python3 - <<'PY'\np = \"a.ts\"\nopen(p, \"w\").write(1)\nPY", "Python 改 a.ts"],
  ] as const) assert.equal(name(command.endsWith("\t…") ? command : command.split("\n").join("\t")), called, command);
});

test("of one that was cut, only what does not hang on the rest is said, and it is no other one's run again", () => {
  const folder = "a-folder-with-a-long-name/".repeat(5);
  for (const [command, called] of [
    [`node --test ${folder}one.test.js`, "node"],
    [`cat ${folder}room.ts`, "cat"],
    [`npm test -- ${folder}login`, "npm test"],
    [`npx tsc -p ${folder}tsconfig.json`, "查类型"],
    [`node --test a.test.js 2>&1 | grep -v ${"x".repeat(120)}`, "测 a"],
    [`cat > src/room.ts <<'EOF'\n${"x".repeat(200)}\nEOF`, "写 room.ts"],
    [`python3 -c '${"x = 1; ".repeat(30)}'`, "跑一段 Python"],
  ] as const) {
    assert.equal(name(short(command)), called, command);
    assert.equal(namedCommand(short(command)).cut, true, command);
  }
  assert.equal(namedCommand(short("ls")).cut, false);
});

test("what a line gets fed, and what it is piped through, makes it another", () => {
  const key = (command: string) => namedCommand(command).key;
  for (const [one, other] of [
    ["psql < a.sql", "psql < b.sql"], ["psql <<< 'select 1'", "psql <<< 'select 2'"],
    ["curl -s x | python3 a.py", "curl -s x | python3 b.py"], ["cat <<EOF | psql\none\nEOF", "cat <<EOF | psql\ntwo\nEOF"],
    ["npm test", "npm test | grep fail"],
  ] as const) assert.notEqual(key(one), key(other), one);
  assert.equal(key("npm test | tee /tmp/a.log | tail -5"), key("npm test"));
});

test("some of the tests are not all of them, and asking about a program is no check", () => {
  for (const [command, called] of [
    ["pytest -k login", "测“login”"], ["npm test -- -t login", "测“login”"], ["jest --testNamePattern=login", "测“login”"],
    ["node --test --test-name-pattern=login", "测“login”"], ["go test ./pkg/room", "测 room"], ["go test ./...", "全部测试"], ["go test ./pkg/...", "测 pkg"],
    ["bun test ./src/a.test.ts", "测 a"], ["go test -count 1 ./...", "全部测试"], ["go test -timeout 30s ./pkg/room", "测 room"], ["mocha -t 5000", "全部测试"], ["pnpm test login", "测 login"], ["yarn run test:unit login", "测 login"], ["pytest -k login tests/test_room.py", "测 test_room"],
    ["tsc --version", "tsc --version"], ["jest --init", "jest --init"], ["pytest --collect-only", "pytest --collect-only"],
    ["ls -t scripts", "看文件夹 scripts"], ["env -u NODE_OPTIONS npm test", "全部测试"], ["nice -n 10 npm test", "全部测试"], ["pnpm -w test", "全部测试"],
    ["zsh -lc 'npm run build' | head", "打包"], ["git commit -m \"$(cat <<'EOF'\nit's done\nEOF\n)\" && npm test", "全部测试"],
  ] as const) assert.equal(name(command), called, command);
  assert.equal(namedCommand("zsh -lc 'cat a.log' | python3 x.py").name, "python3 x.py");
});

test("a search that found nothing did not fail, where the exit code is surely its own", () => {
  for (const command of ["grep -rn passed src", "cd apps && rg -n TODO", "zsh -lc 'grep x a.txt'", "bash -lc \"git -C web grep x\"", "cat a | grep x", "git -C web log | grep x", "grep x a && echo found", "rg x | grep -v y"]) assert.equal(foundNothing(command, 1), true, command);
  for (const command of ["npm test", "grep x a | head", "grep x a; test -f b", "git commit -m grep", "! grep x a", "zsh -lc '! grep x a'", "cd a\t! grep x b", "time ! grep x a", "{ ! grep x a; }", "grep x a && npm test",
    "test -f a && grep x a", "[ -d dist ] && grep -r x dist", "source .env && grep x a", "set -o pipefail; cat a | grep x", "node migrate.js 2>&1 | grep -i done", "curl -sf https://example.test/health | grep ok",
    "v=$(cat nofile) && grep x a", "v=\"$(cat nofile)\" && grep x a", "git push 2>&1 | grep main", `grep ${"x".repeat(130)} a\t…`]) assert.equal(foundNothing(command, 1), false, command);
  assert.equal(foundNothing("grep x a", 2), false);
  assert.equal(foundNothing("grep x a", null), false);
});

test("where the whole command is given, it is told and named by that", () => {
  // The short text stops in what is set for the program; the whole one says what is run.
  const command = "TMPDIR=\"$PWD/.local/tmp-current\" BROWSER_TEST_REQUIRED=1 BROWSER_TEST_PLAYWRIGHT_MODULE=…", text = `${command.slice(0, -1)}"$PWD/x.js" node --test a.test.ts`;
  assert.equal(namedCommand(wordsOf({ command, text })).name, "测 a");
  // Real lines and tabs of it stay, and a mark in it is only a mark.
  const written = "cat <<-END > notes.md\n\tone …\n\tEND\nrg -n '\\basked\\b' src";
  assert.deepEqual(wordsOf({ command: "cat <<-END > notes.md\t…", text: written }), { text: written, cut: false });
  assert.equal(namedCommand(wordsOf({ command: "rg x", text: "rg -n '\\basked\\b' src" })).name, "找“\\basked\\b”");
  // Not all of it was given: it is no other one's run again, and how it ended is not read off it.
  const part = wordsOf({ command: "grep -rn word src", text: "grep -rn word src", textCut: true });
  assert.deepEqual([part.cut, namedCommand(part).cut, foundNothing(part, 1)], [true, true, false]);
  assert.equal(foundNothing(wordsOf({ command: "grep -rn word src …", text: "grep -rn word src" }), 1), true);
});
