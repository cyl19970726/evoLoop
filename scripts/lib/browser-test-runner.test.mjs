import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "./browser-tests.mjs";

function runFixture(t, sources) {
  const dir = mkdtempSync(join(tmpdir(), "browser-runner-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "run.mjs");
  const runner = new URL("./browser-test-runner.mjs", import.meta.url);
  writeFileSync(entry, `
    import { runBrowserTests } from ${JSON.stringify(runner.href)};
    process.exitCode = await runBrowserTests(process.argv.slice(2), {
      testTimeout: 1500,
      fileTimeout: 4000,
    }) ? 0 : 1;
  `);
  const files = sources.map(([name, source]) => {
    const file = join(dir, name + ".mjs");
    writeFileSync(file, `import assert from "node:assert/strict";\nimport { test } from "node:test";\n${source}`);
    return file;
  });
  // The new process is the test runner, rather than a child test file of this suite.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [entry, ...files], { cwd: repoRoot, env, encoding: "utf8", timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test("the browser runner executes all supplied files and propagates assertion failures", t => {
  const passingFile = ["passing", 'test("neighbor still executes", () => {});'];
  assert.equal(runFixture(t, [passingFile]).status, 0);
  const result = runFixture(t, [
    ["failing", 'test("browser assertion fails", () => assert.fail("synthetic assertion"));'],
    passingFile,
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /browser assertion fails/);
  assert.match(result.stdout, /synthetic assertion/);
  assert.match(result.stdout, /neighbor still executes/);
});

test("a no-response test is named and its live handle cannot keep the browser runner open", t => {
  const result = runFixture(t, [["stalled-response", `
    test("browser never receives the response", async () => {
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    });
  `]]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /browser never receives the response/);
  assert.match(result.stdout, /test timed out after 1500ms/);
  assert.match(result.stderr, /did not exit within 4000 ms: .*stalled-response\.mjs/);
});

test("a test file that reports a pass but stays open still fails the browser run", t => {
  const result = runFixture(t, [["unclosed-handle", 'test("assertions complete", () => { setInterval(() => {}, 1000); });']]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /assertions complete/);
  assert.match(result.stderr, /did not exit within 4000 ms: .*unclosed-handle\.mjs/);
});
