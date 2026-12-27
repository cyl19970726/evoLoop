import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test, { after } from "node:test";
import { pageHeaders, pageProblems, withTheme } from "@evoloop/contracts/published-pages";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import { parseTurnDiff } from "../src/chat-media/diffs.js";
import { sniffImage } from "../src/chat-media/images.js";
import { localImageRefs } from "../src/chat-media/media.js";
import { checkOf, snapshotOf, tailLines } from "../src/chat-media/pull-requests.js";
import { ReadRefusal, readRegularFile } from "../src/chat-media/safe-read.js";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};

test("image type and size come from the header, not the name", () => {
  assert.deepEqual(sniffImage(png(800, 600)), { type: "image/png", width: 800, height: 600 });
  const gif = Buffer.from("GIF89a" + "@\u0001ð\u0000" + "0000", "latin1");
  assert.deepEqual(sniffImage(gif), { type: "image/gif", width: 320, height: 240 });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0x58, 0x03, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(sniffImage(jpeg), { type: "image/jpeg", width: 800, height: 600 });
  const webp = Buffer.alloc(30); webp.write("RIFF", 0); webp.write("WEBP", 8); webp.write("VP8X", 12);
  webp.writeUIntLE(1279, 24, 3); webp.writeUIntLE(719, 27, 3);
  assert.deepEqual(sniffImage(webp), { type: "image/webp", width: 1280, height: 720 });
  assert.equal(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
  assert.equal(sniffImage(Buffer.from("not an image at all, just text of some length")), null);
});

test("reply text yields only local image paths, never URLs", () => {
  const text = "看图 ![a](shots/one.png) 和 ![b](https://example.com/x.png) 还有 /work/dir/two.JPG，以及 [链接](/work/dir/readme.md) data:image/png;base64,AAAA ![c](<with space/three.webp>)";
  assert.deepEqual(localImageRefs(text, "/work/dir"), ["/work/dir/shots/one.png", "/work/dir/with space/three.webp", "/work/dir/two.JPG"]);
  assert.deepEqual(localImageRefs("![x](file:///tmp/s.png?raw=1)", "/work/dir"), ["/tmp/s.png"]);
  assert.equal(localImageRefs(Array.from({ length: 20 }, (_, i) => `![](/a/${i}.png)`).join(" "), "/").length, 8);
});

test("a diff is split per file and counted before anything is cut", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts", "index 111..222 100644", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1,3 +1,4 @@", " keep", "-old line", "+new line", "+another", "\\ No newline at end of file",
    "diff --git a/new.txt b/new.txt", "new file mode 100644", "--- /dev/null", "+++ b/new.txt", "@@ -0,0 +1,2 @@", "+x", "+y",
    "diff --git a/gone.txt b/gone.txt", "deleted file mode 100644", "--- a/gone.txt", "+++ /dev/null", "@@ -1 +0,0 @@", "---- looks like a header", "",
    "diff --git a/old.ts b/moved.ts", "similarity index 90%", "rename from old.ts", "rename to moved.ts", "--- a/old.ts", "+++ b/moved.ts", "@@ -1 +1 @@", "-a", "+b",
  ].join("\n");
  const { summary, files } = parseTurnDiff(diff);
  assert.deepEqual(files.map(f => [f.path, f.change, f.added, f.removed]),
    [["src/a.ts", "update", 2, 1], ["new.txt", "add", 2, 0], ["gone.txt", "delete", 0, 1], ["moved.ts", "rename", 1, 1]]);
  assert.deepEqual(summary, { filesChanged: 4, added: 5, removed: 3, truncated: false });
  assert.ok(files[0]!.patch!.includes("+new line"));
});

test("a plain unified diff without git headers is parsed too", () => {
  const { summary, files } = parseTurnDiff(["--- a/x.txt", "+++ b/x.txt", "@@ -1 +1,2 @@", "-a", "+a", "+b", "--- /dev/null", "+++ b/y.txt", "@@ -0,0 +1 @@", "+z"].join("\n"));
  assert.deepEqual(files.map(f => [f.path, f.change, f.added, f.removed]), [["x.txt", "update", 2, 1], ["y.txt", "add", 1, 0]]);
  assert.equal(summary.filesChanged, 2);
});

test("large patches are dropped but still counted, and the turn says so", () => {
  const big = "diff --git a/big.txt b/big.txt\n--- a/big.txt\n+++ b/big.txt\n@@ -1 +1 @@\n" + Array.from({ length: 5000 }, (_, i) => `+line number ${i} with some padding text`).join("\n");
  const { summary, files } = parseTurnDiff(big + "\ndiff --git a/s.txt b/s.txt\n--- a/s.txt\n+++ b/s.txt\n@@ -1 +1 @@\n-a\n+b");
  assert.equal(files[0]!.patch, null);
  assert.equal(files[0]!.patchTruncated, true);
  assert.equal(files[0]!.added, 5000);
  assert.equal(files[1]!.patch === null, false);
  assert.equal(summary.truncated, true);
  const many = Array.from({ length: 230 }, (_, i) => `diff --git a/f${i} b/f${i}\n--- a/f${i}\n+++ b/f${i}\n@@ -1 +1 @@\n-a\n+b`).join("\n");
  const m = parseTurnDiff(many);
  assert.equal(m.files.length, 200);
  assert.equal(m.summary.filesChanged, 230);
  assert.equal(m.summary.added, 230);
  assert.equal(m.summary.truncated, true);
});

test("page checks refuse what the page origin would block, and the theme is injected first", () => {
  assert.deepEqual(pageProblems("<html><head><style>body{color:var(--fg)}</style></head><body><img src='data:image/png;base64,AAAA'></body></html>"), []);
  const bad = pageProblems("<base href='/'><iframe src='x'></iframe><form action='/x'></form><img src='https://e.com/a.png'><meta http-equiv='refresh' content='0;url=x'>");
  assert.equal(bad.length, 5);
  assert.ok(pageProblems("x".repeat(600 * 1024)).some(p => p.includes("上限")));
  assert.ok(pageProblems("<link rel=stylesheet href='//cdn.example/x.css'>").length === 1);
  assert.ok(withTheme("<html><head><title>t</title></head><body>b</body></html>").startsWith("<html><head><style id=\"evoloop-theme\">"));
  assert.ok(withTheme("<p>fragment</p>").startsWith("<style id=\"evoloop-theme\">"));
  const headers = pageHeaders("https://workbench.example");
  const csp = headers["content-security-policy"]!;
  for (const part of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors https://workbench.example", "sandbox allow-scripts"])
    assert.ok(csp.includes(part), part);
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["x-content-type-options"], "nosniff");
});

test("in its frame, a page says that the reader is scrolling on it: only that, at most ten times a second, and only for a real hand", () => {
  const script = /<script>([\s\S]*?)<\/script>/.exec(withTheme("<p>fragment</p>"))![1]!;
  const inside = (framed: boolean) => {
    const heard = new Map<string, (event: { isTrusted: boolean }) => void>(), options: unknown[] = [], sent: unknown[] = [];
    let now = 0;
    const window = {};
    const globals: Record<string, unknown> = { window, parent: framed ? { postMessage: (...message: unknown[]) => sent.push(message) } : window, performance: { now: () => now },
      addEventListener: (kind: string, listener: (event: { isTrusted: boolean }) => void, how: unknown) => { heard.set(kind, listener); options.push(how); } };
    runInNewContext(script, globals);
    // A page may call something of its own `parent`, a tree or a graph for one: what was there when the page began is what is told.
    globals.parent = {}; globals.performance = null;
    const move = (kind: string, at: number, isTrusted = true) => { now = at; heard.get(kind)?.({ isTrusted }); };
    return { heard, options, sent, move };
  };
  const page = inside(true);
  assert.deepEqual([...page.heard.keys()].sort(), ["touchmove", "wheel"]);
  // Heard before the page's own handlers can stop it, and never holding the scroll back.
  assert.deepEqual(JSON.parse(JSON.stringify(page.options)), [{ capture: true, passive: true }, { capture: true, passive: true }]);
  page.move("wheel", 5); page.move("wheel", 50); page.move("touchmove", 104); page.move("touchmove", 105); page.move("wheel", 300, false);
  assert.deepEqual(JSON.parse(JSON.stringify(page.sent)), [[{ type: "evoloop-scrolling" }, "*"], [{ type: "evoloop-scrolling" }, "*"]]);
  // Opened by itself (the command line's preview), there is nobody around to tell.
  assert.equal(inside(false).heard.size, 0);
});

test("a page's own words and scripts stay as written: what is added goes only where the document begins", () => {
  // Neither `<header>` nor a `<head>` written out in a script is the page's head: a `</script>` put there would cut that script off.
  for (const page of ["<div id=a></div><script>a.innerHTML=`<header>Title</header>`</script>", "<script>const shell = '<head><title></title></head>';</script>"]) {
    assert.ok(withTheme(page).endsWith(page), page);
    assert.ok(withTheme(page).startsWith('<style id="evoloop-theme">'), page);
  }
  const whole = '<!doctype html>\n<!-- <head> -->\n<html lang="zh">\n<head data-x><meta charset="utf-8"></head><body></body></html>';
  assert.ok(withTheme(whole).startsWith('<!doctype html>\n<!-- <head> -->\n<html lang="zh">\n<head data-x><style id="evoloop-theme">'));
  assert.ok(withTheme("<html><body></body></html>").startsWith('<html><head><style id="evoloop-theme">'));
  // A `>` inside an attribute does not end the tag, and what may stand before a doctype is passed over as a browser does.
  for (const opened of ['<!doctype html><html class="[&>p]:mt-4"><head data-a=\'>\'>', '<?xml version="1.0"?>\n<!DOCTYPE html>\n<html><head>', "<!--> <!doctype html><html><head>",
    "<!-- a --!><!doctype html><html><head>",
    // A quote opens a value only after `=`: anywhere else it is a letter like any other.
    "<html data-a=it's><head>"]) assert.ok(withTheme(`${opened}</head></html>`).startsWith(`${opened}<style id="evoloop-theme">`), opened);
  assert.ok(withTheme("<html><head data-a=it's><meta charset=\"utf-8\"><script>const a='<b>';</script>").startsWith("<html><head data-a=it's><style id=\"evoloop-theme\">"));
  // Nothing is put before a doctype: it would be read as none.
  assert.ok(withTheme('<!doctype html><meta charset="utf-8"><p>x</p>').startsWith('<!doctype html><style id="evoloop-theme">'));
  // The command line's preview puts its policy in the same place, ahead of the rest.
  assert.ok(withTheme("<html><head></head></html>", "<meta policy>").startsWith('<html><head><meta policy><style id="evoloop-theme">'));
});

test("PR numbers and checks map from what the host reports", () => {
  assert.equal(pullRequestNumberOf("https://github.com/o/r/pull/483"), 483);
  assert.equal(pullRequestNumberOf("https://github.com/o/r/pull/483/files"), 483);
  assert.equal(pullRequestNumberOf(" #12 "), 12);
  assert.equal(pullRequestNumberOf("https://github.com/o/r/issues/5"), null);
  assert.deepEqual(checkOf({ __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/o/r/actions/runs/9/job/1" }),
    { name: "unit", status: "failure", detailsUrl: "https://github.com/o/r/actions/runs/9/job/1" });
  assert.equal(checkOf({ __typename: "CheckRun", name: "x", status: "IN_PROGRESS" }).status, "pending");
  assert.equal(checkOf({ __typename: "CheckRun", name: "x", status: "COMPLETED", conclusion: "SKIPPED" }).status, "skipped");
  assert.equal(checkOf({ __typename: "CheckRun", name: "x", status: "COMPLETED", conclusion: "CANCELLED" }).status, "cancelled");
  assert.equal(checkOf({ __typename: "StatusContext", context: "ci/x", state: "SUCCESS", targetUrl: "u" }).status, "success");
  assert.equal(checkOf({ __typename: "StatusContext", context: "ci/x", state: "ERROR" }).status, "failure");
  const said = { title: "修好了", url: "https://github.com/o/r/pull/9", state: "MERGED", mergedAt: "2026-12-01T04:00:00Z", headRefName: "fix/x", baseRefName: "main", headRefOid: "abc", commits: [{}, {}],
    statusCheckRollup: [{ __typename: "StatusContext", context: "ci/x", state: "SUCCESS" }] };
  assert.deepEqual(snapshotOf(9, said), { number: 9, title: "修好了", url: "https://github.com/o/r/pull/9", state: "merged", mergedAt: "2026-12-01T04:00:00Z", headBranch: "fix/x", baseBranch: "main", headSha: "abc",
    commitCount: 2, checks: [{ name: "ci/x", detailsUrl: null, status: "success" }] });
  assert.deepEqual([snapshotOf(9, { ...said, state: "OPEN", mergedAt: null }).mergedAt, snapshotOf(9, { ...said, state: "CLOSED", mergedAt: undefined }).mergedAt], [null, null]);
  const tail = tailLines(Array.from({ length: 100 }, (_, i) => `job\tstep\t2026-01-01T00:00:00Z line ${i}`).join("\n"));
  assert.equal(tail.length, 40);
  assert.ok(tail.at(-1)!.endsWith("line 99"));
});

test("a file read stays inside the root even through links, and says why it refused", async () => {
  const root = await mkdtemp(join(tmpdir(), "media-root-"));
  after(() => rm(root, { recursive: true, force: true }));
  const outside = await mkdtemp(join(tmpdir(), "media-outside-"));
  after(() => rm(outside, { recursive: true, force: true }));
  await mkdir(join(root, "sub"));
  await writeFile(join(root, "sub", "a.txt"), "hello");
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(outside, join(root, "link"));
  await symlink(join(outside, "secret.txt"), join(root, "file-link"));
  assert.equal((await readRegularFile("sub/a.txt", root, 100, "refuse")).bytes.toString(), "hello");
  assert.equal((await readRegularFile(join(root, "sub", "a.txt"), root, 3, "truncate")).truncated, true);
  const refused = async (path: string, code: string) => assert.rejects(readRegularFile(path, root, 100, "refuse"), (e: unknown) => e instanceof ReadRefusal && e.code === code && !e.message.includes(outside));
  await refused("../" + outside.split("/").pop() + "/secret.txt", "OUTSIDE_ROOT");
  await refused(join(outside, "secret.txt"), "OUTSIDE_ROOT");
  await refused("link/secret.txt", "OUTSIDE_ROOT");
  await refused("file-link", "OUTSIDE_ROOT");
  await refused("sub", "NOT_REGULAR");
  await refused("missing.txt", "NOT_FOUND");
  await assert.rejects(readRegularFile("sub/a.txt", root, 2, "refuse"), (e: unknown) => e instanceof ReadRefusal && e.code === "TOO_LARGE");
  // Without a root (an image the agent viewed itself) only absolute paths are accepted.
  assert.equal((await readRegularFile(join(outside, "secret.txt"), null, 100, "refuse")).bytes.toString(), "secret");
  await assert.rejects(readRegularFile("relative.png", null, 100, "refuse"), ReadRefusal);
});

test("a named pipe or device is refused before it is opened, so a read cannot hang the process", async () => {
  const root = await mkdtemp(join(tmpdir(), "media-fifo-"));
  after(() => rm(root, { recursive: true, force: true }));
  execFileSync("mkfifo", [join(root, "shot.png")]);
  const within = (ms: number, p: Promise<unknown>) => Promise.race([p.then(() => "done", (e: unknown) => e), new Promise(resolve => setTimeout(() => resolve("HUNG"), ms))]);
  for (const [path, limitRoot] of [[join(root, "shot.png"), root], ["shot.png", root], [join(root, "shot.png"), null], ["/dev/zero", null]] as const) {
    const outcome = await within(2000, readRegularFile(path, limitRoot, 100, "refuse"));
    assert.ok(outcome instanceof ReadRefusal && outcome.code === "NOT_REGULAR", `${path} (${limitRoot ? "root" : "no root"}): ${String(outcome)}`);
  }
});
