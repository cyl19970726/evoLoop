# 检查那行和今天页的假数据截图，放进 out/。
set -e
# 那台机器没有中文字体。
sudo apt-get update -qq && sudo apt-get install -y -qq fonts-noto-cjk >/dev/null
npm run build
npm install --prefix "$RUNNER_TEMP/playwright" --no-save --no-audit --no-fund "$(grep -o 'playwright-core@[0-9.]*' .github/workflows/app.yml | head -1)"
export EVOLOOP_BROWSER_TEST_REQUIRED=1 EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE="$RUNNER_TEMP/playwright/node_modules/playwright-core/index.js" EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH="$(command -v google-chrome)"
mkdir -p out
cat > apps/workbench/test/zz-shots.test.ts <<'TS'
import { test } from "node:test";
import { at, read, uuid, words, turn, chatOf, open, pages, toToday } from "./desktop-pages-harness";

const session = (n: number, title: string) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`, title, mode: "branch_new",
  repository: { id: "r", name: "示例仓库" }, branch: "fix/sample", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null, firstMessage: null, activity: "working",
  waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(1), version: 1 });
const options = read({ allowed: true, reason: null, repositories: [], models: [], terminal: false });
const resources = { "resource:ownOptions": options, "resource:ownSessions": read([session(5, "示例：值日表改两处")]) };
const chat = () => chatOf([words("q", "把周末两行换个底色")], [turn()]);
const file = { path: "src/table.css", change: "update", added: 1, removed: 1, patch: "@@ -1,2 +1,2 @@\n .row {}\n-.weekend {}\n+.weekend { background: #fdf0e0; }\n", patchTruncated: false };
const changes = { range: "uncommitted", base: "main", branch: "fix/sample", files: [file], truncated: false, asOf: at(2), tree: "tree-1", unavailable: null,
  undo: { available: true, turnId: "t1", files: 1, kept: [], paths: ["src/table.css"], running: [] } };
const command = "node --import tsx --test --test-name-pattern='weekend rows keep their own background' tests/table.test.ts";
const processes = (check: unknown) => ({ commands: [], services: [], unavailable: null, asOf: at(2), check });

test("pictures", async t => {
  const dist = await pages();
  for (const [name, check] of [["1-check-failed", { command, passed: false, staleSinceChange: false }], ["3-check-not-run", { command, passed: true, staleSinceChange: true }]] as const) {
    const { page } = await open(t, dist, { chat: chat(), resources, sceneReads: { changes, processes: processes(check) } });
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /值日表/ }).click();
    const side = page.getByRole("region", { name: "现场" });
    if (!await side.count()) await page.getByRole("button", { name: "打开右边" }).click();
    await side.getByText(check.staleSinceChange ? "没跑检查" : "检查没过", { exact: true }).waitFor();
    await page.waitForTimeout(1500);
    await page.screenshot({ animations: "disabled", path: `out/${name}.png` });
    if (check.staleSinceChange) continue;
    await side.getByRole("button", { name: "检查没过", exact: true }).click();
    await side.getByText(command, { exact: true }).waitFor();
    await page.waitForTimeout(1500);
    await page.screenshot({ animations: "disabled", path: "out/2-check-command.png" });
  }
  const { page } = await open(t, dist, { clock: at(20), chat: chat(), resources: { ...resources, "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false, tasks: [] }) } });
  await page.setViewportSize({ width: 1440, height: 800 });
  await toToday(page);
  await page.getByRole("region", { name: "正在做" }).getByText("值日表改两处").waitFor();
  await page.waitForTimeout(1500);
    await page.screenshot({ animations: "disabled", path: "out/4-today.png" });
});
TS
node --import tsx --test apps/workbench/test/zz-shots.test.ts
ls -la out
rm apps/workbench/test/zz-shots.test.ts
