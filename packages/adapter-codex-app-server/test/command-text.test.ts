import assert from "node:assert/strict";
import test from "node:test";
import type { RuntimeBinding } from "@evoloop/contracts/runtime";
import { mapFileChanges, mapWebSearch, mapWorkspaceItem, redactSecrets, runningTail, shownText } from "../src/workspace-map.js";

const binding = { nativeThreadId: "thread", sessionId: "session", projectId: "project", cwd: "/project" } as unknown as RuntimeBinding;
/** As the engine writes it down: the line in single quotes behind the shell. */
const engine = (line: string) => `/bin/zsh -lc '${line.replaceAll("'", "'\\''")}'`;
function preview(command: string): string | undefined {
  const item = { id: "command", type: "commandExecution", command, aggregatedOutput: "out", status: "inProgress" }, entry = mapWorkspaceItem(item, "turn", binding, "now", undefined, true);
  if (entry?.kind !== "tool") assert.fail("expected a tool");
  assert.deepEqual([entry.detail?.input, entry.detail?.output], [command, "out"], "opened, it is all there");
  return entry.preview;
}
const starts = (command: string) => { const entry = mapWorkspaceItem({ id: "command", type: "commandExecution", command }, "turn", binding, "now"); return entry?.kind === "tool" ? entry.commandStart : assert.fail("expected a tool"); };
const says = (cases: Array<[line: string, wanted: string]>) => { for (const [line, wanted] of cases) for (const command of [line, engine(line)]) assert.equal(preview(command), wanted, command); };
const update = (name: string, body = "@@\n-a\n+b") => `*** Update File: ${name}\n${body}\n`;
const patch = (files: string, end = "PATCH") => `apply_patch <<'${end}'\n*** Begin Patch\n${files}*** End Patch\n${end}\n`;

test("a patch alone is told by the files it changes", () => says([
  [patch(update("web/cat.css")), "apply_patch cat.css"],
  [`cd /example/private/web && ${patch(update("cat.css"))}`, "apply_patch cat.css"],
  [`set -e\ncd web\n${patch(update("cat.css"))}`, "apply_patch cat.css"],
  [patch(`${update("web/cat.css")}*** Add File: web/new.ts\n+x\n*** Delete File: old.ts\n`), "apply_patch cat.css 等 3 个"],
  [patch(`*** Update File: a.ts\n*** Move to: b.ts\n@@\n-a\n+b\n`), "apply_patch a.ts"],
  [patch(update("a.ts")) + patch(update("b.ts")), "apply_patch a.ts 等 2 个"],
  [patch(update("a.ts")) + patch(update("a.ts")), "apply_patch a.ts"],
  [patch(update("a.ts")).replace("<<'PATCH'", "<<-\"PATCH\" >/dev/null 2>&1"), "apply_patch a.ts"],
  [`cd web || exit 1\n${patch(update("cat.css"))}`, "apply_patch cat.css"],
  [`pushd web\n${patch(update("cat.css"))}popd`, "apply_patch cat.css"],
  [patch(update("cat.css", `@@\n${"+a long line of the page\n".repeat(400)}`)), "apply_patch cat.css"],
]));

test("with a patch in front of it, the other command is the one that is running", () => says([
  [`${patch(update("cat.css"))}npm test`, "npm test"],
  [`cd web && ${patch(update("cat.css"))}\nnpm test 2>&1 | tail -20\n`, "npm test 2>&1 | tail -20"],
  [patch(update("cat.css")).replace("'PATCH'", "'PATCH' && npm test"), "npm test"],
  [`${patch(update("a.ts"))}${patch(update("b.ts"))}npm run lint && npm test`, "npm run lint && npm test"],
  [`git status\n${patch(update("a.ts"))}# now see\nnpm test\ngit diff`, "git status; npm test; git diff"],
  [`${patch(update("a.ts"))}cd web && npm test`, "cd web && npm test"],
  [`${patch(update("a.ts"))}node server.js &`, "node server.js &"],
  [`git status && ${patch(update("a.ts"))}npm test`, "git status; npm test"],
  [`cd web || exit 1\n${patch(update("a.ts"))}npm test`, "npm test"],
  [`node server.js &\n${patch(update("a.ts"))}npm test`, "node server.js & npm test"],
  [`(cd web; ls)\n${patch(update("a.ts"))}npm test`, "(cd web; ls); npm test"],
]));

test("a text given with << is not in the preview, whatever command it is for", () => says([
  ["cat > web/cat.css <<'EOF'\nbody { color: red }\nEOF\n", "cat > web/cat.css"],
  ["cat <<EOF > a.sh\nnpm test\nEOF\nnpm run lint", "cat > a.sh; npm run lint"],
  ["python3 - <<'PY' | head\nprint(1)\nPY", "python3 - | head"],
  ["cat >| a.sh <<'EOF'\nx\nEOF\nexec 3<&0", "cat >| a.sh; exec 3<&0"],
  ["python3 /dev/fd/3 3<<'PY'\nprint(1)\nPY", "python3 3"],
  ["cat > a <<EOF\none \\\nEOF\nEOF\nls", "cat > a; ls"],
  ["cat <<A <<'B' > both\none\nA\ntwo\nB\nls", "cat > both; ls"],
  ["git commit -m \"$(cat <<'EOF'\nit's \"fixed\nEOF\n)\" && git push", "git commit -m \"…\" && git push"],
  ["if true; then\ncat > a <<EOF\nx\nEOF\nfi", "if true; then cat > a fi"],
  ["(cd web && cat > a <<EOF\nx\nEOF\n)", "(cd web && cat > a)"],
  [patch(update("a.ts")).replace("'PATCH'", "'PATCH' || exit 1") + "npm test", "apply_patch || exit 1; npm test"],
  ["apply_patch <<'P' | tail -1\n*** Begin Patch\n*** Update File: a\n*** End Patch\nP", "apply_patch | tail -1"],
]));

test("what stands in a text neither ends it nor counts as a command or a file", () => says([
  [patch(update("a.md", "@@\n+cat <<EOF > b\n+PATCH\n PATCH\n+*** Update File: other.md\n+it's `npm test` \"$(\n+EOF")), "apply_patch a.md"],
  [`${patch(update("a.md", "@@\n+apply_patch <<'PATCH'\n+*** Begin Patch\n+PATCH"))}npm test`, "npm test"],
  ["cat > notes.md <<'EOF'\napply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: a.md\nPATCH\nEOF", "cat > notes.md"],
]));

test("long commands are still cut, after the text is gone", () => {
  const long = `node ${"argument ".repeat(40)}`.trim();
  assert.equal(preview(engine(`${patch(update("a.ts"))}${long}`)), preview(engine(long)));
  assert.equal(Array.from(preview(engine(`${patch(update("a.ts"))}${long}`)) ?? "").length, 111);
});

test("the engine may write the line in double quotes, or in several pieces", () => {
  const line = `${patch(update("a.ts", "@@\n+it's \"$x\" `y`"))}npm test`;
  assert.equal(preview(`/bin/bash -lc "${line.replace(/["\\$`]/g, "\\$&")}"`), "npm test");
  assert.equal(preview(`bash -lc ${line.split("'").map(part => `'${part}'`).join(`"'"`)}`), "npm test");
});

test("what is not surely read stays as it was", () => says([
  ["apply_patch <<'PATCH'\n*** Begin Patch\n*** Update File: a.ts", "apply_patch <<'PATCH' *** Begin Patch *** Update File: a.ts"],
  ["cat <<EOF 'open\nx\nEOF", "cat <<EOF 'open x EOF"],
  ["case $x in a) cat <<EOF\nx\nEOF\n;; esac", "case $x in a) cat <<EOF x EOF ;; esac"],
  ["echo $((1<<4)) && npm test", "echo $((1<<4)) && npm test"],
  ["git status\nnpm test # both", "git status npm test # both"],
  ["cat <<< x\nnpm test", "cat <<< x npm test"],
  ["cat > a <<EOF\nx\nEOF\necho `cat <<E\ny\nE\n`", "cat > a <<EOF x EOF echo `cat <<E y E `"],
  ["cat > a <<EOF\nx\nEOF\necho \"`cat <<E\ny\nE\n`\"", "cat > a <<EOF x EOF echo \"`cat <<E y E `\""],
]));

test("a preview that leaves something out comes with how the command starts, lines and all, so that two that differ can be told apart and none is run from its preview", () => {
  const line = "cat > web/cat.css <<'EOF'\nbody { color: red }\n\n  TOKEN=abc\nEOF";
  for (const command of [line, engine(line)]) assert.equal(starts(command), "cat > web/cat.css <<'EOF'\nbody { color: red }\n[redacted]\nEOF");
  assert.notEqual(starts(patch(update("a.ts", "+one"))), starts(patch(update("a.ts", "+two"))));
  const long = starts(`cat > ${"a".repeat(200)} <<EOF\nx\nEOF`)!;
  assert.deepEqual([Array.from(long).length, long.slice(-2)], [112, "\n…"], "cut before its first line ends, it still is no line to run");
  assert.equal(starts(`GH_TOKEN="$(cat <<'E'\nx\nE\n)" ./deploy.sh`), "[redacted] ./deploy.sh\n…", "never one line, which could be run again");
});

test("a preview that is not the command itself comes with how it starts, so that nothing else is run in its place", () => {
  for (const command of ["npm test", "git log --oneline | head -3", "echo 'a b' && ls src"]) for (const said of [command, engine(command), `/bin/zsh -lc ${JSON.stringify(command)}`]) assert.equal(starts(said), undefined, said);
  // Two lines in one are another command: `rm` would take the words after it for files.
  assert.equal(starts(engine("rm -rf dist\nnpm run build")), "rm -rf dist\nnpm run build");
  // A path told by its last name, a credential, spaces that are not told, and what is cut off.
  for (const [command, wanted] of [["cat /example/private/notes.md", "cat notes.md\n…"], ["cd /example/private/web && npm test", "cd web && npm test\n…"], ["GH_TOKEN=abc ./deploy.sh", "[redacted] ./deploy.sh\n…"],
    ["echo 'a  b'", "echo 'a b'\n…"], [`rm -rf ${"a".repeat(200)}`, `rm -rf ${"a".repeat(103)}\n…`]] as const) for (const said of [command, engine(command)]) assert.equal(starts(said), wanted, said);
  // Run in another directory than the Session's, it is another command where a terminal opens.
  const below = (cwd?: string) => { const entry = mapWorkspaceItem({ id: "command", type: "commandExecution", command: "rm -rf dist", cwd }, "turn", binding, "now"); return entry?.kind === "tool" ? [entry.preview, entry.commandStart] : assert.fail("expected a tool"); };
  assert.deepEqual([below(), below("/project"), below("/project/"), below("/project/web"), below("/other")], [["rm -rf dist", undefined], ["rm -rf dist", undefined], ["rm -rf dist", undefined], ["rm -rf dist", "rm -rf dist\n…"], ["rm -rf dist", "rm -rf dist\n…"]]);
});

test("a line nobody would write is read in no time", () => {
  const from = performance.now();
  for (const where of [" >>a", " 2>>a", " >a", " >>>a", " &>a"]) preview(`apply_patch <<E${where.repeat(10_000)} x\n*** Begin Patch\nE`);
  assert.ok(performance.now() - from < 5_000);
});

test("a key with something invisible in it is told as well", () => {
  const key = `ghp_${"aB3".repeat(12)}`; for (const at of [2, 9]) assert.doesNotMatch(preview(engine(`echo ${key.slice(0, at)}\u200B${key.slice(at)}`))!, /hp_|aB3/);
});

const part = "aB3".repeat(12), none = (text: string) => assert.doesNotMatch(text, /aB3/, JSON.stringify(text.slice(0, 200)));
const credentials = [`ghp_${part}`, `sk-proj-${part}`, `Bearer ${part}`, `eyJ${part}.${part}.${part}`, `AKIA${"Z9".repeat(8)}`, `xoxb-${part}`, `github_pat_${part}`, `API_KEY=${part}`, `postgres://me:${part}@db`];
const unseen = ["\u200B", "\u2060", "\u00AD", "\uFE0F", "\u200D", "\0", "\u0007", "\x1b[32m", "\x1b[0m\u200B", "\x1b]0;title\u0007", "\x1b(B", "\x1b7", "\x1bc", "\x1b[K", "\x1b[32m\x1b]8;;https://a.b\x1b\\"];

test("what nobody sees hides no credential, before one, after one or in the middle, also not where the text itself stays as it was", () => {
  for (const key of credentials) for (const gap of unseen) for (const before of ["", "word", "令牌", "a "]) {
    const middle = key.length - 14, texts = [`${before}${gap}${key}${gap}`, `${before && `${before} `}${key.slice(0, middle)}${gap}${key.slice(middle)}`, ...key.startsWith("API") ? [`API_KEY=${gap}${part}${gap}`] : []];
    for (const text of texts) for (const shown of [shownText(text, 500), redactSecrets(text)]) { none(shown); assert.doesNotMatch(shown, /Z9/); assert.match(shown, /\[redacted\]/, JSON.stringify(text)); }
  }
  // Also inside of what a terminal is told, with another one beside it or not, and where its first letter would end that.
  for (const key of credentials) for (const text of [`\x1b]0;${key}\x07`, `\x1b]8;;https://a.b/?q=${key} \x1b\\link`, `\x1b]0;${key.slice(0, 12)}\u200B${key.slice(12)}`, `\x1b]0;${key.slice(0, 12)}\u200B${key.slice(12)}\x07`, `\x1b]0;${key}`, `\x1b[${key}`, `\x1b[1;32${key}`, `\x9b${key}`, `\x1b(${key}`, `\x1b${key}`])
    for (const whole of [text, `${text} TOKEN=abc`, `TOKEN=abc ${text}`]) for (const shown of [shownText(whole, 500), redactSecrets(whole)]) { none(shown); assert.doesNotMatch(shown, /Z9/, JSON.stringify(whole)); }
  for (const text of ["\x1b]0;title\x07a\x1b(B", "\x1b[32mpassed\x1b[0m", "\uFEFFimport a", "👨‍💻 ☀️ می‌خواهم", "a\0b"]) assert.equal(redactSecrets(text), text);
});

test("a shown text is cut last: no half of a credential, and nothing else is lost", () => {
  const key = `ghp_${part}`, none = (text: string) => assert.doesNotMatch(text, /ghp_|aB3/, text.slice(-80));
  for (const text of [`${"x".repeat(485)} ${key}`, `done\r${key}`]) none(shownText(text, 500));
  // The cut that keeps a very long text quick may not leave half of one either, also where little is left before it.
  none(shownText(`${"\u200B".repeat(19_980)} ${key}`, 500)); none(shownText(`${`A_TOKEN=${"z".repeat(300)} `.repeat(64)}${" ".repeat(224)}${key}`, 20_000)); none(shownText(`A_TOKEN=${"z".repeat(11_970)};${key}${"y".repeat(9000)}`, 500));
  assert.equal(shownText("一\r\n二\t三\r四  五\n\n六\r", 500), "一\n二\t三 四  五\n\n六"); assert.equal(shownText("abc", 2), "ab"); assert.equal(shownText("👨‍👩‍👧 ☀️ می‌خواهم \x1b[32m好\x1b[0m", 500), "👨‍👩‍👧 ☀️ می‌خواهم 好");
  for (const text of ["laughs_abcdefghijklmnopqrstuv", "task-abcdefghijklmnopq"]) assert.equal(shownText(text, 500), text);
  assert.equal(shownText("run --token=abc", 500), "run --[redacted]"); none(shownText(`${"z".repeat(300)}_TOKEN=${part}`, 5000));
  none(JSON.stringify(mapWebSearch({ type: "webSearch", query: `${"y".repeat(290)} ${key}`, action: { type: "openPage" } })));
  // A file cut in the middle of one keeps no half of it, and what was cut is said. One without a blank in another script is not lost.
  const diff = (text: string) => { const [file] = mapFileChanges([{ path: "/p/a.env", kind: { type: "update" }, diff: text }], "/p", true).files; assert.equal(file!.diffTruncated, true); return file!.diff!; };
  const cut = diff(`+${"line\n+".repeat(3331)}${" ".repeat(20_000 - 1 - 6 * 3331 - 9)}${key}\n`); none(cut); assert.ok(cut.length > 19_900);
  assert.ok(diff(`@@ -1 +1 @@\n+${"字".repeat(9000)}`).length > 6000);
  const began = performance.now(); for (const long of ["a-", "eyJ", "://", "a_TOKEN", "gh", "x", "ghs_1_", "0f", "\u200B", "a\u200B", "\x1b[", "\x1b]"]) shownText(long.repeat(20_000 / long.length), 500); assert.ok(performance.now() - began < 1000);
});

test("what a running command wrote shows no part of a credential, wherever its pieces are cut, and all of the rest", () => {
  const run = (pieces: string[], most = 4000) => { let before = ""; const shown = pieces.map(piece => { const next = runningTail(before, piece, most); before = next.written; return next; }); assert.ok(before.length <= 16_000); return shown; };
  for (const key of credentials) for (const size of [1, 3, 11, 26, 60]) {
    const text = `building\n${key}\ndone\n`, all = run(text.match(new RegExp(`[^]{1,${size}}`, "g"))!); for (const { shown } of all) { none(shown); assert.doesNotMatch(shown, /Z9Z9/); } assert.match(all.at(-1)!.shown, /^building\n.*\[redacted\].*\ndone\n$/);
    // Where the end that is kept begins in the middle of one.
    for (const { shown } of run([key, ..."line\n".repeat(3300).match(/[^]{1,777}/g)!])) none(shown); for (const lost of [0, 9, 30]) none(run([`${key}${"\n".repeat(16_000 - key.length + lost)}`])[0]!.shown);
  }
  // Colors before it and in the middle, a value in quotes with a blank, an address in another script, one in capitals: nothing of any while it comes.
  const halves = (text: string) => { for (const size of [1, 2, 7, 19]) for (const { shown } of run(text.match(new RegExp(`[^]{1,${size}}`, "gu"))!)) none(shown); };
  for (const key of credentials) for (const gap of unseen) { halves(`ok ${gap}${key}${gap}\nend\n`); halves(`ok ${key.slice(0, 2)}${gap}${key.slice(2, 14)}${gap}${key.slice(14)}\n`); }
  for (const text of [`PASSWORD="my ${part}; ${part}"\n`, `A_SECRET='${part} & ${part}' x`, `postgres://用户:密${part}@db\n`, `SK-${part}\n`]) halves(text);
  for (const { shown } of run([`ghp_${part.slice(0, 9)}\x1b]0;my title\x1b`, `\\${part}\n`])) none(shown);
  assert.doesNotMatch(run(["postgres://me:99887766", "5544@db"])[0]!.shown, /99/); none(run([`${"a".repeat(8180)} ghp_${part.slice(0, 9)}`]).at(-1)!.shown);
  const lost = runningTail("", `${"a".repeat(8180)} ghp_${part.slice(0, 7)}`, 4000, true); none(runningTail(lost.written, "\nnext", 4000).shown); assert.match(runningTail(lost.written, "\nnext", 4000).shown, /…\nnext$/);
  none(run([`Bearer ${part}\n${`A_TOKEN=${"z".repeat(300)}\n`.repeat(52)}`])[0]!.shown); assert.equal(run(["\x1b[32m✓\x1b[0m good\x1b[3"])[0]!.shown, "✓ good"); assert.equal(run([`X_TOKEN='\n${"line\n".repeat(200)}`])[0]!.shown.includes("line"), true);
  for (const text of ["http://localhost:3000", "http://localhost:3000/a", "task-force", "a b", "十".repeat(3)]) assert.equal(run([text])[0]!.shown, text);
  assert.deepEqual(run(["x".repeat(5000)], 4000).map(({ shown, cut }) => [shown.length, cut]), [[4000, true]]); const wide = run(["y".repeat(12_000), "y".repeat(12_000)], 4000)[1]!; assert.deepEqual([wide.shown.length, wide.cut], [4000, true]);
});

test("keys are told by their shape as well, and what only looks like one stays", () => {
  const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3", "SflKxwRJSMeKKF2QT4"].join("."), made = (start: string, n: number) => start + "aB3".repeat(20).slice(0, n);
  for (const key of [made("ghp_", 36), made("gho_", 36), made("github_pat_", 40), `AKIA${"A1B2".repeat(4)}`, made("xoxb-", 24), jwt, `ghs_123456_${jwt}`, `ASIA${"A1B2".repeat(4)}`]) assert.equal(redactSecrets(`用 ${key} 登录`), "用 [redacted] 登录");
  assert.equal(redactSecrets("连 postgres://me:p4ss@db/x 和 https://a.example/b@c"), "连 postgres://me:[redacted]@db/x 和 https://a.example/b@c"); assert.equal(redactSecrets(redactSecrets("x://u:p@h")), "x://u:[redacted]@h");
  assert.equal(redactSecrets("redis://:p4ss@h"), "redis://:[redacted]@h"); assert.equal(redactSecrets("AWS_SECRET_ACCESS_KEY=abc/def+1 x"), "[redacted] x");
  for (const plain of ["ghp_short", "http://127.0.0.1:4318/a@b", `{"url":"http://127.0.0.1:4318","mail":"me@b.example"}`, "eyJ.a.b", "xoxb"]) assert.equal(redactSecrets(plain), plain);
  const began = performance.now(); for (const long of ["eyJ".repeat(700), "://".repeat(700), "a-".repeat(1000), `://${":".repeat(2000)}`]) redactSecrets(long); assert.ok(performance.now() - began < 1000);
});

test("for the terminal's list a command is there as it was written, without the shell and without credentials, and it is said when it was cut", () => {
  const whole = (command: string) => { const entry = mapWorkspaceItem({ id: "command", type: "commandExecution", command }, "turn", binding, "now", undefined, false, undefined, true); return entry?.kind === "tool" ? [entry.commandText, entry.commandTextCut] : assert.fail("expected a tool"); };
  const named = `${Array.from({ length: 12 }, (_, n) => `SETTING_${n}=/example/private/place-${n}`).join(" ")} npm run build`;
  assert.deepEqual([whole(named), whole(engine(named))], [[named, undefined], [named, undefined]]);
  assert.deepEqual(whole(engine("cat > a.css <<'EOF'\nbody { color: red }\nEOF")), ["cat > a.css <<'EOF'\nbody { color: red }\nEOF", undefined]);
  assert.deepEqual(whole("API_TOKEN=abcdef123 curl https://me:pass@example.invalid"), ["[redacted] curl https://me:[redacted]@example.invalid", undefined]);
  // What is cut was cleaned before: a credential that lies across the cut leaves no half behind.
  const across = `echo ${"a".repeat(1_990)} sk-${"b".repeat(60)}`, [text, cut] = whole(across);
  assert.equal(cut, true); assert.ok((text as string).length <= 2_000 && !(text as string).includes("sk-"), String(text).slice(-40));
  // However the shell was handed it, it is read as it was written: with a quote quoted, what a credential is would no longer be seen.
  const line = `export DB_PASSWORD="abc;def ghi" && awk '{print $1}' notes.txt`, clean = "export [redacted] && awk '{print $1}' notes.txt";
  const handed = [engine(line), `/bin/zsh -lc "${line.replace(/["\\$`]/g, "\\$&")}"`, `/bin/zsh -lc ${line.split("'").map(part => `'${part}'`).join(`"'"`)}`];
  for (const command of handed) { assert.deepEqual(whole(command), [clean, undefined], command); assert.doesNotMatch(`${preview(command)}${starts(command)}`, /abc|def|ghi/, command); }
  assert.deepEqual(whole(`/bin/zsh -lc 'DB_PASSWORD='"'"'abc def ghi'"'"' run'`), ["[redacted] run", undefined]);
  assert.deepEqual(whole(`echo ${"a".repeat(1_994)}😀`), [`echo ${"a".repeat(1_994)}`, true], "no half of a character");
  assert.equal(whole(`echo ${"a".repeat(1_995)}`)[1], undefined); assert.equal(whole(`echo ${"a".repeat(1_996)}`)[1], true);
});
