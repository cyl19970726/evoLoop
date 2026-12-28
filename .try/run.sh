# 任务页“放着没动”那一条：新的浏览器测试、单测、类型、文档。
npm run build >/dev/null 2>&1
npm install --prefix "$RUNNER_TEMP/playwright" --no-save --no-audit --no-fund "$(grep -o 'playwright-core@[0-9.]*' .github/workflows/app.yml | head -1)" >/dev/null 2>&1
export EVOLOOP_BROWSER_TEST_REQUIRED=1 EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE="$RUNNER_TEMP/playwright/node_modules/playwright-core/index.js" EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH="$(command -v google-chrome)"
set +e
npm run typecheck --workspace @evoloop/desktop > /tmp/t.txt 2>&1; a=$?; grep -E "error TS" /tmp/t.txt | head -30
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/u.txt 2>&1; b=$?; grep -E "^ *✖|AssertionError|ℹ (pass|fail) " /tmp/u.txt | head -20
node --import tsx --test apps/workbench/test/desktop-task-left-alone-ci-browser.test.ts > /tmp/b.txt 2>&1; c=$?
grep -E "^ *✖|AssertionError|TimeoutError|ℹ (pass|fail) |^ *actual|^ *expected|\.test\.ts:[0-9]+" /tmp/b.txt | grep -v node_modules | head -40
echo "typecheck=$a unit=$b browser=$c"; [ "$a$b$c" = 000 ]
