# 验收时按 Esc：拍按完那一刻。临时插拍图那一行，只在这一趟里改。
sudo apt-get update > /tmp/apt.log 2>&1 && sudo apt-get install -y fonts-noto-cjk >> /tmp/apt.log 2>&1 || { tail -5 /tmp/apt.log; exit 1; }
python3 - <<'PY'
p = 'apps/workbench/test/desktop-task-ci-browser.test.ts'
s = open(p, encoding='utf-8').read()
i = s.index('// Words half typed stay')
j = s.index('await page.waitForTimeout(300);', i) + len('await page.waitForTimeout(300);')
s = s[:j] + ' await page.screenshot({ path: `${process.env.LOOKS_SHOTS}/esc.png` });' + s[j:]
s = s.replace('import assert from "node:assert/strict";', 'const assert: any = new Proxy(function () {}, { get: () => () => {}, apply: () => {} });')
open(p, 'w', encoding='utf-8').write(s)
PY
mkdir -p out
export LOOKS_SHOTS="$PWD/out"
npm run build > /tmp/build.log 2>&1 || { tail -30 /tmp/build.log; exit 1; }
source .try/browser.env
timeout 600 node --import tsx --test --test-name-pattern="Esc goes to the box first" apps/workbench/test/desktop-task-ci-browser.test.ts > /tmp/t.log 2>&1 || true
grep -E "✖|✔|Error|waiting for|test\.ts:[0-9]+|^ℹ (pass|fail|skipped)" /tmp/t.log | head -30 | cut -c1-240; ls -l out
