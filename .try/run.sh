source .try/browser.env
npm run build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
r=0
npm run typecheck --workspace @evoloop/desktop > /tmp/tsc.log 2>&1 || { tail -30 /tmp/tsc.log; r=1; }
echo "类型查过"
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/unit.log 2>&1 || r=1
{ grep -E "^ℹ (pass|fail)" /tmp/unit.log || true; } | tr '\n' ' '; echo " desktop-unit"; awk '/failing tests/{f=1} f' /tmp/unit.log | grep -v "^ *at " | head -120 | cut -c1-260 || true
for t in ${ONLY:-apps/workbench/test/desktop-task-ci-browser.test.ts apps/workbench/test/desktop-team-work-ci-browser.test.ts}; do
  n=$(basename $t .test.ts)
  timeout 600 node --import tsx --test $t > /tmp/$n.log 2>&1 || { r=1; echo "#### $n"; awk '/failing tests/{f=1} f' /tmp/$n.log | grep -v "^ *at " | grep -E "✖|Error|waiting for|expected|actual|assert|to be|AssertionError" | head -200 | cut -c1-260 || true; }
  { grep -E "^ℹ (pass|fail)" /tmp/$n.log || true; } | tr '\n' ' '; echo " $n"
done
exit $r
