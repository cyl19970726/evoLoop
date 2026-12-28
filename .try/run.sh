npm run build:packages
mkdir -p out
# 先看它红：撤掉刚修的那一处
git apply -R <<'PATCH'
diff --git a/apps/desktop/src/renderer/pages/agent/rows.ts b/apps/desktop/src/renderer/pages/agent/rows.ts
index 9c71c4ef4..eb9404200 100644
--- a/apps/desktop/src/renderer/pages/agent/rows.ts
+++ b/apps/desktop/src/renderer/pages/agent/rows.ts
@@ -41,7 +41,7 @@ function patched(step: Step): string[] | null {
   // A line the service has cut down to names gives the first and how many: the others stand blank, as ones it keeps back.
   // A name begins with none of what an option, a redirection or a text handed over begins with, and holds none of what joins commands.
   const told = /^apply_patch ([^\s<>|&;'"$`*…-][^<>|&;'"$`…]*?)(?: 等 (\d+) 个)?$/.exec(line);
-  if (told) return [told[1]!, ...Array<string>(Math.max(0, Number(told[2] ?? 1) - 1)).fill("")];
+  if (told) return [told[1]!, ...Array<string>(Math.min(9999, Math.max(0, Number(told[2] ?? 1) - 1))).fill("")];
   const whole = /^apply_patch\s+(?:<<-?\s*(['"]?)(\w+)\1\s+\*\*\* Begin Patch (?:(?!\*\*\* End Patch).)*\*\*\* End Patch\s+\2|(['"])\*\*\* Begin Patch (?:(?!\*\*\* End Patch).)*\*\*\* End Patch\s*\3)$/.exec(line);
   if (!whole) return null;
   // A header begins a line, which here is after a space: one written inside an added line follows its "+".
@@ -72,8 +72,11 @@ export const filesOf = (step: WorkspaceTool): string[] => step.files ? step.file
 /** The files a Turn changed: as many as the service counted, else those its steps name and that went in. Of those kept back it is only known how many one step had. */
 const changedBy = (turn: WorkspaceTurn, steps: readonly WorkspaceTool[]): number => {
   if (turn.diffSummary) return turn.diffSummary.filesChanged;
-  const files = steps.filter(step => !failed(step)).map(filesOf);
-  return new Set(files.flat().filter(Boolean)).size + Math.max(0, ...files.map(names => names.filter(name => !name).length));
+  const done = steps.filter(step => !failed(step)), files = done.map(filesOf);
+  const back = files.map((names, i) => done[i]!.files ? names.filter(name => !name).length : 0);
+  // What a line cut down to names leaves out may be what another step names: such a step only says how many there are at least.
+  const told = files.map((names, i) => !done[i]!.files && names.includes("") ? names.length : 0);
+  return Math.max(new Set(files.flat().filter(Boolean)).size + Math.max(0, ...back), ...told);
 };
 
 export function duration(ms: number): string {
PATCH
if node --import tsx --test apps/desktop/test/rows.test.ts > out/rows-red.txt 2>&1; then echo 本该红; exit 1; fi
grep -E -A8 '^✖|^  AssertionError' out/rows-red.txt | head -30
git checkout -- apps/desktop/src/renderer/pages/agent/rows.ts
npm run typecheck --workspace @evoloop/desktop
npm run lint:hooks
npm run docs:check
node --import tsx --test apps/desktop/test/*.test.ts
node --import tsx --test apps/coordinator/test/own-session-snapshot.test.ts
npm run build
source .try/browser.env
mkdir -p out
node --import tsx --test --test-force-exit apps/workbench/test/desktop-opens-preview-ci-browser.test.ts
for i in 1 2 3 4 5 6; do node --import tsx --test --test-force-exit apps/workbench/test/desktop-opens-preview-ci-browser.test.ts > "out/again-$i.txt" 2>&1 || { cat "out/again-$i.txt"; exit 1; }; done
node --import tsx --test --test-force-exit apps/workbench/test/session-scene-ci-browser.test.ts
node --import tsx --test --test-force-exit apps/workbench/test/desktop-session-ci-browser.test.ts apps/workbench/test/desktop-session-end-ci-browser.test.ts apps/workbench/test/desktop-chat-ci-browser.test.ts apps/workbench/test/desktop-team-ci-browser.test.ts
