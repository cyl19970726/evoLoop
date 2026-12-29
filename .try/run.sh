npm run build:packages > /dev/null
npm run typecheck -w @evoloop/desktop
npm run lint:hooks
npm run docs:check
node --import tsx --test apps/desktop/test/*.test.ts > /dev/null
# 退掉最后一处改动：新加的一条应当红
git apply -R <<'PATCH'
diff --git a/apps/desktop/src/renderer/pages/scene/Preview.tsx b/apps/desktop/src/renderer/pages/scene/Preview.tsx
index 6dcad5818..ca7c08ee5 100644
--- a/apps/desktop/src/renderer/pages/scene/Preview.tsx
+++ b/apps/desktop/src/renderer/pages/scene/Preview.tsx
@@ -47,7 +47,8 @@ function useOpenAgain(state: PreviewState | null, processes: SceneProcesses | nu
 
 /** A file's words as the page that shows it was loaded with, by session and path, while the window lives. `late`: first read only after a Turn had
  * begun since the load, so they may be the new ones. */
-const loadedWords = new Map<string, { loadedAt: number; words: string; late: boolean }>();
+const loadedWords = new Map<string, { loadedAt: number; asked: number; words: string; late: boolean }>();
+let asks = 0;
 /**
  * A file shown is looked at itself once the work is over: what wrote it may not have said so (a command that patches and goes on to something else,
  * where there is no repository to ask). Answers the change seen so since the page was loaded, by this computer's clock: of the Turn that began
@@ -63,13 +64,16 @@ function useFileChanged(sessionId: string, state: PreviewState | null, turns: Sc
     if (path === null || loadedAt === null) return;
     const key = `${sessionId}:${path}`;
     let gone = false;
+    const asked = ++asks;
     void io.fileNow?.(path).then(file => {
-      if (gone || !file || file.kind !== "text" && file.kind !== "html") return;
+      if (!file || file.kind !== "text" && file.kind !== "html") return;
       const words = `${file.byteSize}\n${file.text}`;
       let was = loadedWords.get(key);
-      if (was?.loadedAt !== loadedAt) loadedWords.set(key, was = { loadedAt, words, late: began !== null && began > loadedAt });
+      // What was asked first of this load is nearest what the page got: it counts even where its answer comes after the page has moved on.
+      if (!was || was.loadedAt < loadedAt || was.loadedAt === loadedAt && was.asked > asked)
+        loadedWords.set(key, was = { loadedAt, asked, words, late: began !== null && began > loadedAt });
       // At work, a change half made is not read into the page.
-      if (working) return;
+      if (gone || working) return;
       if (was.words !== words) setFound({ loadedAt, at: Date.now() });
       else if (was.late) setFound({ loadedAt, at: Date.now(), unsure: true });
     });
PATCH
npm run build > /dev/null
source .try/browser.env
mkdir -p out
if node --import tsx --test --test-force-exit apps/workbench/test/desktop-preview-files-ci-browser.test.ts > out/red.txt 2>&1; then echo 本该红; exit 1; fi
grep -E '^  ✖|^ℹ (tests|pass|fail)' out/red.txt | sort | uniq | head -20
git checkout -- apps/desktop/src
npm run build > /dev/null
source .try/browser.env
mkdir -p out
node --import tsx --test --test-force-exit --test-concurrency=2 apps/workbench/test/desktop-*browser.test.ts apps/workbench/test/session-scene-ci-browser.test.ts > out/all.txt 2>&1 || { grep -E '✖|^ℹ (tests|pass|fail)|AssertionError|Timeout [0-9]+ms|waiting for|test at |actual|expected|at [0-9]{3,4}' out/all.txt | head -60; exit 1; }
grep -E '^ℹ (tests|pass|fail)' out/all.txt
for i in 1 2 3; do
  node --import tsx --test --test-force-exit apps/workbench/test/desktop-{preview-files,opens-preview,narrow,preview-fresh}-ci-browser.test.ts > "out/again-$i.txt" 2>&1 || { grep -E '✖|^ℹ (tests|pass|fail)|AssertionError|Timeout [0-9]+ms|waiting for|actual|expected' "out/again-$i.txt" | head -40; exit 1; }
  echo "第 $i 遍过了"
done
