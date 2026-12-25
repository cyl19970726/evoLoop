import { relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";

export async function runBrowserTests(files, { cwd = process.cwd(), testTimeout = 240_000, fileTimeout = 360_000 } = {}) {
  const controller = new AbortController();
  const activeFiles = new Map(), startedAt = new Map(), took = new Map();
  let timedOut = false;
  let passed = false;
  const tests = run({
    files,
    cwd,
    concurrency: true,
    isolation: "process",
    execArgv: ["--import", "tsx"],
    timeout: testTimeout,
    signal: controller.signal,
  });

  // Node's test timeout reports a named case. A file can still keep its process
  // alive after that report, or stall before it reports any cases.
  tests.on("test:dequeue", ({ file, entryFile }) => {
    if (!file || entryFile) return;
    if (!startedAt.has(file)) startedAt.set(file, Date.now());
    activeFiles.set(file, setTimeout(() => {
      timedOut = true;
      console.error(`Browser test file did not exit within ${fileTimeout} ms: ${relative(cwd, file)}`);
      controller.abort();
    }, fileTimeout));
  });
  tests.on("test:complete", ({ file, entryFile }) => {
    if (!file || entryFile) return;
    clearTimeout(activeFiles.get(file));
    took.set(file, Date.now() - startedAt.get(file));
    activeFiles.delete(file);
  });
  tests.on("test:summary", ({ file, success, counts }) => {
    if (!file) passed = success && counts.tests > 0;
  });

  try {
    await pipeline(tests.compose(spec), process.stdout, { end: false });
  } finally {
    for (const timer of activeFiles.values()) clearTimeout(timer);
  }
  // In the shape of browser-test-times.json, to be copied there when the CI groups drift apart.
  const seconds = [...took].map(([file, ms]) => [relative(cwd, file), Math.max(1, Math.round(ms / 1000))]).sort();
  console.log(`browser test file seconds: ${JSON.stringify(Object.fromEntries(seconds))}`);
  return passed && !timedOut;
}
