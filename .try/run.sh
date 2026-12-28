# 换型号窄处：HEAD~2 的旧源码上会话页测试应当红；改完桌面端浏览器测试、类型、单测、文档检查过。
set -e
npm run build
npm install --prefix "$RUNNER_TEMP/playwright" --no-save --no-audit --no-fund "$(grep -o 'playwright-core@[0-9.]*' .github/workflows/app.yml | head -1)"
export EVOLOOP_BROWSER_TEST_REQUIRED=1 EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE="$RUNNER_TEMP/playwright/node_modules/playwright-core/index.js" EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH="$(command -v google-chrome)"
git fetch -q --depth=8 origin "$GITHUB_REF"
git checkout -q HEAD~2 -- apps/desktop/src
echo "== 改之前应当红"
if node --import tsx --test apps/workbench/test/desktop-session-ci-browser.test.ts > /tmp/red.txt 2>&1; then echo "red: 改之前绿了"; exit 1; fi
if grep -q "Transform failed" /tmp/red.txt; then echo "red: 是编译不过"; exit 1; fi
grep -E "^ *✖|AssertionError|ℹ (pass|fail) " /tmp/red.txt | head -16
git checkout -q HEAD -- apps/desktop/src
node --import tsx --test --test-concurrency=3 apps/workbench/test/desktop-*-browser.test.ts apps/workbench/test/session-scene-ci-browser.test.ts
npm run typecheck --workspace @evoloop/desktop
node --import tsx --test apps/desktop/test/*.test.ts
npm run docs:check
