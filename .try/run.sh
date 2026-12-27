# 样子并主线后：类型、单测、任务页和团队几页、改到过的几份。
source .try/browser.env
npm run build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
r=0
npm run typecheck --workspace @evoloop/desktop > /tmp/tsc.log 2>&1 || { tail -30 /tmp/tsc.log; r=1; }
echo "类型查过"
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/unit.log 2>&1 || r=1
{ grep -E "^ℹ (pass|fail)" /tmp/unit.log || true; } | tr '\n' ' '; echo " desktop-unit"; awk '/failing tests/{f=1} f' /tmp/unit.log | grep -v "^ *at " | head -60 | cut -c1-240 || true
for t in apps/workbench/test/desktop-*ci-browser.test.ts apps/workbench/test/session-scene-ci-browser.test.ts; do
  n=$(basename $t .test.ts)
  timeout 600 node --import tsx --test $t > /tmp/$n.log 2>&1 || { r=1; echo "#### $n"; awk '/failing tests/{f=1} f' /tmp/$n.log | grep -v "^ *at .*node" | grep -E "✖|Error|waiting for|expected|actual|test\.ts:[0-9]+" | head -40 | cut -c1-240 || true; }
  { grep -E "^ℹ fail [1-9]" /tmp/$n.log || true; } | tr '\n' ' '
done
echo "跑完"
exit $r
