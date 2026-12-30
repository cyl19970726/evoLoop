npm run build
source .try/browser.env
set +e
node --import tsx --test apps/workbench/test/desktop-*-ci-browser.test.ts apps/workbench/test/session-scene-ci-browser.test.ts > out/desktop.log 2>&1
echo "exit $?"
grep -E "✖|ℹ (tests|pass|fail)|AssertionError|Timeout|    at .*desktop-" out/desktop.log | head -150
node --import tsx --test $(ls apps/desktop/test/*.test.ts) > out/unit.log 2>&1
echo "unit exit $?"
grep -E "✖|ℹ (tests|pass|fail)" out/unit.log | head -30
