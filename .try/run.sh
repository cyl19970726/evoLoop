source .try/browser.env
npm run build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
npm run typecheck --workspace @evoloop/desktop > /tmp/tsc.log 2>&1 || { tail -30 /tmp/tsc.log; exit 1; }
npm run typecheck > /tmp/tsc-all.log 2>&1 || { grep -E "error TS" /tmp/tsc-all.log | head -30; }
echo "类型过了"
r=0
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/unit.log 2>&1 || r=1
grep -E "^ℹ (pass|fail)" /tmp/unit.log | tr '\n' ' '; echo " desktop-unit"; awk '/failing tests/{f=1} f' /tmp/unit.log | grep -v "^ *at " | head -200 | cut -c1-260 || true
for t in apps/workbench/test/desktop-*.test.ts apps/workbench/test/session-scene-ci-browser.test.ts; do
  n=$(basename $t .test.ts)
  timeout 600 node --import tsx --test $t > /tmp/$n.log 2>&1 || { r=1; echo "#### $n"; awk '/failing tests/{f=1} f' /tmp/$n.log | grep -v "^ *at " | grep -E "✖|Error|waiting for|expected|actual|assert|to be|AssertionError" | head -300 | cut -c1-260 || true; }
  { grep -E "^ℹ (pass|fail)" /tmp/$n.log || true; } | tr '\n' ' '; echo " $n"
done
exit $r
