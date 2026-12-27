# 走单几处小的：类型、单测、改到的几份浏览器用例。
source .try/browser.env
npm run build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
r=0
npm run typecheck --workspace @evoloop/desktop > /tmp/tsc.log 2>&1 || { tail -20 /tmp/tsc.log; r=1; }
echo "类型查过"
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/unit.log 2>&1 || r=1
{ grep -E "^ℹ (pass|fail)" /tmp/unit.log || true; } | tr '\n' ' '; echo " desktop-unit"; awk '/failing tests/{f=1} f' /tmp/unit.log | grep -v "^ *at .*node" | head -60 | cut -c1-240 || true
for n in desktop-attach desktop-chat-stop-card desktop-task session-scene desktop-chat; do
  timeout 600 node --import tsx --test apps/workbench/test/$n-ci-browser.test.ts > /tmp/$n.log 2>&1 || { r=1; echo "#### $n"; awk '/failing tests/{f=1} f' /tmp/$n.log | grep -v "^ *at .*node" | grep -E "✖|Error|waiting for|expected|actual|test\.ts:[0-9]+" | head -40 | cut -c1-240 || true; }
  { grep -E "^ℹ (pass|fail)" /tmp/$n.log || true; } | tr '\n' ' '; echo " $n"
done
exit $r
