// Goes into every unit test file, with `--import`. When all its tests are over and the file does not exit, it says which file it is and what it still holds,
// and is red. `node --test --test-timeout` ends a test and not its file: one that left a service open kept the run going until CI cancelled it (#991).
import { writeSync } from "node:fs";
import { after } from "node:test";

// Taken now: a test may put its own clock in place.
const { setTimeout } = globalThis, file = process.argv[1], seconds = Number(process.env.LEFT_OPEN_SECONDS ?? 60);
// Only in the test file itself: a program that a test starts with the same options has an output of its own.
if (process.env.NODE_TEST_CONTEXT && /\.test\.m?[jt]s$/.test(file)) after(() => {
  setTimeout(() => {
    writeSync(2, `\n✖ 测试都完了 ${seconds} 秒还没退出：${file}（还留着：${[...new Set(process.getActiveResourcesInfo())].join("、")}）\n`);
    process.exit(1);
  }, seconds * 1000).unref();
});
