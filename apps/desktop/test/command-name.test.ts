import assert from "node:assert/strict";
import test from "node:test";
import { apart, namedCommand } from "../src/renderer/pages/scene/command-name";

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
    ["pg_ctl -D var/pg -o \"-p 64452\" start", "pg_ctl var/pg"],
    ["npm run db:seed", "npm run db:seed"],
    ["node scripts/docs/cli.js check", "node cli.js check"],
    ["python3 tools/report.py", "python3 report.py"],
    ["curl -s http://localhost:4000/health", "curl http://localhost:4000/health"],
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
