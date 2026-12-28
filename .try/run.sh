# 撤销确认框：新代码上类型、单测、现场和会话页的浏览器测试、文档要绿；旧的那个文件上两条新测试要红。
npm run build >/dev/null 2>&1
npm install --prefix "$RUNNER_TEMP/playwright" --no-save --no-audit --no-fund "$(grep -o 'playwright-core@[0-9.]*' .github/workflows/app.yml | head -1)" >/dev/null 2>&1
export EVOLOOP_BROWSER_TEST_REQUIRED=1 EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE="$RUNNER_TEMP/playwright/node_modules/playwright-core/index.js" EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH="$(command -v google-chrome)"
set +e
npm run typecheck --workspace @evoloop/desktop > /tmp/t.txt 2>&1; a=$?; grep -E "error TS" /tmp/t.txt | head -30
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/u.txt 2>&1; b=$?; grep -E "^ *✖|AssertionError|ℹ (pass|fail) " /tmp/u.txt | head -20
node --import tsx --test --test-concurrency=2 apps/workbench/test/session-scene-ci-browser.test.ts apps/workbench/test/desktop-session-ci-browser.test.ts > /tmp/b.txt 2>&1; c=$?
grep -E "^ *✖|AssertionError|TimeoutError|ℹ (pass|fail) |^ *actual|^ *expected|\.test\.ts:[0-9]+" /tmp/b.txt | grep -v node_modules | head -80
npm run docs:check > /tmp/d.txt 2>&1; d=$?; tail -5 /tmp/d.txt
git fetch -q --depth=60 origin main; git checkout -q ec4cc74c7ce2b6367a5362606a91c34219ec46b2 -- apps/desktop/src/renderer/pages/scene/Changes.tsx || { echo "base not there"; exit 2; }
node --import tsx --test --test-name-pattern="open box|cannot be undone any more|a press" apps/workbench/test/session-scene-ci-browser.test.ts > /tmp/o.txt 2>&1; o=$?
grep -E "^ *✖|ℹ (pass|fail) |TimeoutError" /tmp/o.txt | head -16
cat >> apps/workbench/test/session-scene-ci-browser.test.ts <<'TS'

test("probe the tooltip on the old code", { skip, timeout: 60_000 }, async t => {
  const why = "没看清它开的命令停没停，先不给撤销，过一会儿再看", no = { available: false, reason: why, restore: null };
  const page = await open(t, scene({}, { "changes:uncommitted": changes([css], { undo: no }) }));
  const button = page.getByRole("button", { name: "撤销本轮" });
  const box = (await button.boundingBox())!, press = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const say = async (name: string) => { await new Promise(done => setTimeout(done, 700)); console.log("PROBE", name, await page.getByRole("tooltip").count()); };
  await press(); await say("pointer press");
  await changed(page, no, { tree: "tree-2" }); await say("after a re-read");
  await page.mouse.move(5, 5); await say("pointer left");
  await press(); await say("second press");
  await press(); await say("third press, pointer not moved");
  await button.evaluate((element: HTMLElement) => element.click()); await say("script click");
});
TS
node --import tsx --test --test-name-pattern="probe the tooltip" apps/workbench/test/session-scene-ci-browser.test.ts 2>&1 | grep -E "PROBE|ℹ (pass|fail) |Error" | head -12
echo "typecheck=$a unit=$b browser=$c docs=$d old=$o (old 应当非 0)"; [ "$a$b$c$d" = 0000 ] && [ "$o" != 0 ]
