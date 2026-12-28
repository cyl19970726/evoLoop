# 下一个小 PR：类型、桌面单测、文档检查、相关浏览器用例。
sudo apt-get update > /tmp/apt.log 2>&1 && sudo apt-get install -y fonts-noto-cjk >> /tmp/apt.log 2>&1 || { tail -5 /tmp/apt.log; exit 1; }
npm run build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
source .try/browser.env
r=0
npm run typecheck --workspace @evoloop/desktop > /tmp/tsc.log 2>&1 || { r=1; echo "== 类型"; tail -20 /tmp/tsc.log; }
node --import tsx --test apps/desktop/test/*.test.ts > /tmp/unit.log 2>&1 || { r=1; echo "== 单测"; { awk '/failing tests/{f=1} f' /tmp/unit.log | grep -v "^ *at .*node" | grep -E "✖|Error|expected|actual|test\.ts:[0-9]+" || true; } | head -20 | cut -c1-240; }
{ grep -E "^ℹ (pass|fail)" /tmp/unit.log || true; } | tr '\n' ' '; echo " 单测"
npm run test:docs > /tmp/docs.log 2>&1 || { r=1; tail -20 /tmp/docs.log; }
for f in today team-work team team-heard team-squad team-squads team-abilities task task-around task-parts task-typed task-drawing task-merge troubles unchecked session work zone attach chat; do
  [ -f apps/workbench/test/desktop-$f-ci-browser.test.ts ] || continue
  timeout 1200 node --import tsx --test apps/workbench/test/desktop-$f-ci-browser.test.ts > /tmp/$f.log 2>&1 || { r=1; echo "== $f 失败"; { awk '/failing tests/{f=1} f' /tmp/$f.log | grep -v "^ *at .*node" | grep -E "✖|Error|expected|actual|test\.ts:[0-9]+|timed out|waited" || true; } | head -30 | cut -c1-240; }
  { grep -E "^ℹ (pass|fail)" /tmp/$f.log || true; } | tr '\n' ' '; echo " $f"
done
exit $r
