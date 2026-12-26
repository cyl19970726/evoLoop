import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { runCli } from "../src/application.ts";
import { preparePage } from "../src/page.ts";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
async function run(args: string[], env: Record<string, string | undefined> = {}) {
  let stdout = "", stderr = "";
  const code = await runCli(args, env, { stdout: text => { stdout += text; }, stderr: text => { stderr += text; } });
  return { code, stdout, stderr };
}
const chrome = process.env.EVOLOOP_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

test("local images and fonts are bundled as data addresses; anything outside the page directory is reported, not read", async () => {
  // The page lies one level down: what it points at outside its own directory is removed with the rest.
  const root = await mkdtemp(join(tmpdir(), "page-")), dir = join(root, "page");
  after(() => rm(root, { recursive: true, force: true }));
  await mkdir(dir);
  await mkdir(join(dir, "img"));
  await writeFile(join(dir, "img", "a.png"), png);
  await writeFile(join(dir, "..", "outside-secret.png"), png).catch(() => undefined);
  await writeFile(join(dir, "p.html"), `<html><head><style>.x{background:url(img/a.png)}</style></head><body>
    <img src="img/a.png"><img src='./img/a.png'><img src="missing.png"><img src="../outside-secret.png"><img src="https://example.com/x.png"><img src="data:image/png;base64,AAAA"></body></html>`);
  const page = await preparePage(join(dir, "p.html"));
  assert.equal(page.bundled, 1, "the same file is read once");
  assert.equal((page.html.match(/data:image\/png;base64,iVBOR/g) ?? []).length, 3);
  assert.ok(page.missing.some(m => m.startsWith("missing.png")));
  assert.ok(page.missing.some(m => m.startsWith("../outside-secret.png") && m.includes("之外")));
  assert.ok(page.problems.some(p => p.includes("外部地址")), "an external address is a problem the author must fix");
});

test("publish bundles, measures nothing it was told, and posts the page to the Session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "page-"));
  after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "a.png"), png);
  await writeFile(join(dir, "ok.html"), `<html><body><img src="a.png"><p>数字</p></body></html>`);
  await writeFile(join(dir, "bad.html"), `<iframe src="x"></iframe>`);
  const project = "00000000-0000-4000-8000-000000000001", session = "00000000-0000-4000-8000-000000000002";
  const calls: Array<{ url: string; body: any }> = [];
  const fetch = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ id: "p", title: "t", height: 300, token: "x", path: "/p/x", url: null }), { status: 201 });
  });
  const env = { EVOLOOP_TOKEN: "fixture", EVOLOOP_PROJECT: project };
  try {
    const ok = await run(["page", "publish", join(dir, "ok.html"), "--session", session, "--title", "本周数字", "--height", "300"], env);
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(new URL(calls[0]!.url).pathname, `/api/projects/${project}/sessions/${session}/pages`);
    assert.equal(calls[0]!.body.title, "本周数字");
    assert.equal(calls[0]!.body.height, 300);
    assert.ok(calls[0]!.body.html.includes("data:image/png;base64,"), "the image travels inside the page");
    assert.equal(JSON.parse(ok.stdout).bundledAssets, 1);
    const bad = await run(["page", "publish", join(dir, "bad.html"), "--session", session, "--title", "x", "--height", "10"], env);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /iframe/);
    assert.equal(calls.length, 1, "a page the server would refuse is not sent");
    assert.equal((await run(["page", "publish", join(dir, "ok.html"), "--session", session, "--height", "10"], env)).code, 2);
    assert.equal((await run(["page", "preview", join(dir, "ok.html"), "--width", "10"])).code, 2);
    assert.equal((await run(["page", "preview", join(dir, "ok.html"), "--theme", "sepia"])).code, 2);
  } finally { fetch.mock.restore(); }
});

test("preview renders under the page policy and reports height, console and missing images", { skip: !existsSync(chrome) }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "page-"));
  after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "p.html"), `<html><body><div style="height:500px;background:var(--surface)">box</div>
    <img src="nope.png"><script>console.log("hello from page"); fetch("https://example.com/").catch(e => console.log("blocked"));</script></body></html>`);
  const out = join(dir, "shot.png");
  const result = await run(["page", "preview", join(dir, "p.html"), "--out", out, "--theme", "dark"]);
  assert.equal(result.code, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.ok(body.contentHeight >= 500 && body.contentHeight < 700, String(body.contentHeight));
  assert.ok(body.console.some((m: { text: string }) => m.text.includes("hello from page")));
  assert.ok(body.console.some((m: { text: string }) => m.text.includes("blocked") || /Content Security Policy|violates/i.test(m.text)), JSON.stringify(body.console));
  assert.ok(body.missingImages.some((s: string) => s.includes("nope.png")));
  assert.equal((await readFile(out)).subarray(1, 4).toString(), "PNG");
});
