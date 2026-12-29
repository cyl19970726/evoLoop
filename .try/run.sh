npm run build:packages > /dev/null
npm run typecheck -w @evoloop/desktop
npm run lint:hooks
npm run docs:check
node --import tsx --test apps/desktop/test/*.test.ts > /dev/null
npm run build > /dev/null
source .try/browser.env
mkdir -p out
node --import tsx --test --test-force-exit --test-concurrency=2 apps/workbench/test/desktop-*browser.test.ts apps/workbench/test/session-scene-ci-browser.test.ts > out/all.txt 2>&1 || { grep -E '✖|^ℹ (tests|pass|fail)|AssertionError|Timeout [0-9]+ms|waiting for|test at |actual|expected|at [0-9]{3,4}' out/all.txt | head -60; exit 1; }
grep -E '^ℹ (tests|pass|fail)' out/all.txt
for i in 1 2 3; do
  node --import tsx --test --test-force-exit apps/workbench/test/desktop-{preview-files,opens-preview,narrow,preview-fresh}-ci-browser.test.ts > "out/again-$i.txt" 2>&1 || { grep -E '✖|^ℹ (tests|pass|fail)|AssertionError|Timeout [0-9]+ms|waiting for|actual|expected' "out/again-$i.txt" | head -40; exit 1; }
  echo "第 $i 遍过了"
done
