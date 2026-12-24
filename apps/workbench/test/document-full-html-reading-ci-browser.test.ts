// Regression against the built workbench. The HTML and image are synthetic and self-contained.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { mkdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

// srcdoc inherits the workbench policy. The measuring script must also work under the deployed script-src.
const workbenchCsp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data:; frame-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'";
const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const dist = resolve(process.env.EVOLOOP_BROWSER_TEST_DIST ?? resolve(import.meta.dirname, "../dist"));
// The private source is never copied into Git. Set both variables to retain private screenshots and geometry.
const shots = process.env.EVOLOOP_DOCUMENT_SCREENSHOT_DIR;
const realSource = process.env.EVOLOOP_HTML_READING_ORIGINAL_SOURCE;
const realArtifactDir = process.env.EVOLOOP_HTML_READING_ARTIFACT_DIR;
const projectId = "99000001-0000-4000-8000-000000000001";
const documentId = "99000002-0000-4000-8000-000000000002";
const fixedId = "99000003-0000-4000-8000-000000000003";
const currentId = "99000004-0000-4000-8000-000000000004";
const stamp = "2026-11-02T00:00:00.000Z";
const returnHash = `/p/${projectId}/documents`;
const fixedRoute = `/p/${projectId}/documents/${documentId}?revision=${fixedId}&return=${encodeURIComponent(returnHash)}`;
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=";
const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>
  body{margin:0;padding:28px;font:17px/1.7 sans-serif;color:#172b53} section{min-height:1060px} @media(max-width:400px){section{min-height:1140px}}
  h2{margin:0 0 20px} img{display:block;width:240px;height:140px;object-fit:cover}
  </style></head><body><section id="first"><h2>FIXED-FIRST</h2><p>完整 HTML 阅读起点</p><a href="#end">跳到末段</a><img src="assets/chart.png" alt="第一张图">
  <script>document.body.dataset.authorScript = "ran"</script></section>
  <section id="middle"><h2>FIXED-MIDDLE</h2><img id="report-image" src="assets/chart.png" alt="报告图表"></section>
  <section id="last"><h2>FIXED-LAST</h2><img src="assets/chart.png" alt="第三张图"></section>
  <p id="end">完整 HTML 阅读终点</p></body></html>`;
const revision = (id: string, version: number, body: string) => ({ projectId, documentId, id, version,
  previousRevisionId: version === 1 ? null : fixedId, format: "html", mediaType: "text/html", originalName: "report.html",
  body: null, payloadRef: id, contentHash: (version === 1 ? "a" : "b").repeat(64), entrypoint: "report.html",
  assetsManifest: [{ path: "assets/chart.png", blobId: id, contentHash: "c".repeat(64), size: 68, mediaType: "image/png" }],
  author: "fixture", actorId: "fixture", reason: "HTML 阅读回归", createdAt: stamp, fixtureBody: body });
const fixed = revision(fixedId, 1, html);
const current = revision(currentId, 2, html.replaceAll("FIXED-", "CURRENT-"));
const document = { projectId, id: documentId, version: 2, title: "长 HTML 报告", kind: "report", status: "published",
  currentRevisionId: currentId, adoptedRevisionId: currentId, primaryTaskId: null, origin: null };

test("a long fixed HTML document follows page scrolling and keeps its original and revision controls in the information panel", {
  skip: !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE",
}, async t => {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const reads: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${projectId}`;
      let value: unknown = { items: [], nextCursor: null }, status = 200;
      if (url.pathname === "/api/session") value = { principal: { actorId: "fixture", projectIds: [projectId], permissions: [] }, capabilities: {} };
      else if (url.pathname === root) value = { id: projectId, title: "HTML 阅读测试", createdAt: stamp };
      else if (url.pathname === `${root}/documents/${documentId}`) value = { document, current, adopted: current };
      else if (url.pathname === `${root}/documents/${documentId}/tasks`) value = { items: [], nextCursor: null };
      else if (url.pathname === `${root}/documents`) value = { items: [], nextCursor: null, total: 0 };
      else if (url.pathname.startsWith(`${root}/documents/${documentId}/revisions/`)) {
        const id = url.pathname.split("/")[7];
        reads.push(`${id}${url.pathname.endsWith("/original") ? ":original" : ""}`);
        const selected = id === fixedId ? fixed : id === currentId ? current : null;
        if (!selected) { status = 404; value = { message: "revision absent" }; }
        else if (url.pathname.endsWith("/original")) value = { status: "available", revision: selected,
          body: selected.fixtureBody, assets: [{ path: "assets/chart.png", mediaType: "image/png", base64: png }] };
        else value = selected;
      }
      else if (url.pathname === `${root}/runtime`) value = { available: false, error: null, allowedCwds: [], grants: [] };
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname.startsWith(`${root}/references/`)) value = [];
      else if (url.pathname === `${root}/orchestration/work-status`) value = { items: [] };
      // The shell's 待我处理 count reads it; an unreadable answer would put a notice above the reader this test measures.
      else if (url.pathname === `${root}/impacts`) value = [];
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    const file = join(dist, /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    try { const body = await readFile(file); res.writeHead(200, { "content-security-policy": workbenchCsp, "x-content-type-options": "nosniff", "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
    ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(async () => { await browser.close(); await new Promise<void>(done => server.close(() => done())); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const page = await browser.newPage({ viewport: { width: 1201, height: 819 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${base}${fixedRoute}`);
  await page.getByLabel("访问令牌").fill("fixture-token");
  await page.getByRole("button", { name: "进入", exact: true }).click();
  await page.getByRole("heading", { name: document.title, exact: true }).waitFor();
  const iframe = page.locator('iframe[data-report-measured="true"]');
  await iframe.waitFor();
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts", "the measuring frame has no same-origin access");
  assert.equal(await iframe.evaluate((el: HTMLIFrameElement) => el.contentDocument), null);
  const frame = await iframe.contentFrame();
  assert.ok(frame, "sandboxed HTML frame is present");
  await frame.locator("#last").waitFor();
  assert.equal(await frame.locator("script").count(), 1, "only the measuring script remains");
  assert.equal(await frame.locator("body").getAttribute("data-author-script"), null);
  assert.equal(await frame.locator("img").count(), 3);
  assert.equal(await frame.locator("#first h2").innerText(), "FIXED-FIRST");
  assert.equal(await frame.locator("#middle h2").innerText(), "FIXED-MIDDLE");
  assert.equal(await frame.locator("#last h2").innerText(), "FIXED-LAST");
  assert.equal(await frame.locator("#report-image").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0), true);
  // A fixed historical link stays on its revision, says so while reading, and offers the current one.
  await page.getByText(/你在读固定的历史版本/).waitFor();
  assert.equal(await page.getByRole("link", { name: "查看当前版" }).getAttribute("href"), `/p/${projectId}/documents/${documentId}?revision=${currentId}`);
  assert.equal(await frame.locator("body").getByText("CURRENT-FIRST").count(), 0);

  const toggle = page.getByRole("button", { name: "版本与来源" });
  const facts = page.getByRole("region", { name: "文档版本、来源与关联" });
  const reader = page.getByRole("region", { name: "文档完整正文" });
  const original = facts.getByText(/^原件信息、HTML 原文与配套资源/);
  const revise = facts.getByText("修订与发布", { exact: true });
  // What the outer page saw, read back only when an anchor does not move it: whether it was still scrolling, where the press landed, and what
  // the report sent. A press the report received is followed by its anchor message; a press on IFRAME never reached the report.
  await page.evaluate(() => {
    const scene = { moving: false, seen: [] as string[] };
    (window as unknown as { scene: typeof scene }).scene = scene;
    addEventListener("scroll", event => { if (event.target === document) scene.moving = true; }, true);
    for (const type of ["scrollend", "pointerdown", "message"]) addEventListener(type, event => {
      const { data, clientX, clientY } = event as MessageEvent & PointerEvent;
      if (type === "scrollend" && event.target !== document || type === "message" && !String(data?.type).startsWith("evoloop-report-")) return;
      if (type === "scrollend") scene.moving = false;
      const what = type === "message" ? `${data.type} ${data.height ?? data.offset}`
        : type === "pointerdown" ? `pointerdown on ${(event.target as Element).tagName} at ${Math.round(clientX)},${Math.round(clientY)}` : type;
      scene.seen.push(`${Math.round(performance.now())}ms y=${Math.round(scrollY)} ${what}`);
      if (scene.seen.length > 40) scene.seen.shift();
    }, true);
  });
  // While the drawer is open nothing under it takes the pointer, the report's frame included.
  const closeDrawer = async () => {
    await page.getByRole("button", { name: "关闭右栏" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  };
  // The report is another process, and the browser sends a press into it by what this page last drew: right after the page changed around the
  // frame (a drawer closed, a scrollTo, a new frame height) the press lands on the iframe element and the report never gets it. Playwright waits
  // for a still element inside the frame only, so it does not wait for that. So wait for the thing itself: move the pointer over the target until
  // the report says the pointer is on it. Only the pointer is moved again; the press is made once, so a press the product drops still fails.
  const pointerInReport = async (target: typeof frame, at: string) => {
    await target.scrollIntoViewIfNeeded();
    await target.evaluate((el: Element) => {
      const report = window as unknown as { pointed: boolean };
      report.pointed = false;
      el.addEventListener("pointermove", () => { report.pointed = true; }, { once: true });
    });
    const giveUp = Date.now() + 30_000;
    for (let nudge = 0; !await target.evaluate(() => (window as unknown as { pointed: boolean }).pointed); nudge ^= 1) {
      assert.ok(Date.now() < giveUp, `the pointer never reached the report (${at})`);
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2 + nudge, box.y + box.height / 2);
    }
  };
  // Every press into the report goes through here.
  const followAnchor = async (at: string) => {
    const link = frame.getByRole("link", { name: "跳到末段" });
    await pointerInReport(link, at);
    const before = await page.evaluate(() => (window as unknown as { scene: { moving: boolean } }).scene.moving);
    await link.click();
    try { await page.waitForFunction(() => scrollY > 1000); }
    catch (error) {
      const scene = await page.evaluate(() => {
        const box = document.querySelector<HTMLIFrameElement>("iframe[data-report-frame]");
        return { scrollY, pageHeight: document.scrollingElement!.scrollHeight, frameTop: box?.getBoundingClientRect().top, frameHeight: box?.clientHeight,
          ...(window as unknown as { scene: { moving: boolean; seen: string[] } }).scene };
      });
      throw new Error(`the anchor did not move the page (${at}); still scrolling when clicked: ${before}; ${JSON.stringify(scene, null, 1)}`, { cause: error });
    }
  };
  for (const [width, height] of [[1440, 900], [390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(expected => (document.querySelector<HTMLIFrameElement>("iframe[data-report-frame]")?.clientHeight ?? 0) >= expected,
      width === 390 ? 3420 : 3180);
    await page.evaluate(() => scrollTo(0, 0));
    if (shots) await page.screenshot({ path: join(shots, `html-${width}-first.png`) });
    const top = await iframe.boundingBox();
    assert.ok(top && top.height > height * 3);
    const wheelY = Math.round((top.y + height) / 2);
    await page.mouse.move(Math.round(top.x + top.width / 2), wheelY);
    for (let i = 0; i < 8; i++) {
      const before = await page.evaluate(() => scrollY);
      const max = await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight);
      if (before >= max - 1) break;
      await page.mouse.wheel(0, Math.round(height * 0.7));
      await page.waitForFunction(previous => scrollY > previous, before);
    }
    await page.waitForFunction(() => scrollY >= document.scrollingElement!.scrollHeight - innerHeight - 1);
    // The last line is in view before the wheel's smooth scroll is over. What is left of it goes on from wherever scrollTo puts the page, so the
    // report would still be moving under the anchor click below. The report is another process: a click on it while the outer page moves can land
    // on the iframe element instead, and Playwright, which looks for a still element inside the frame only, takes that for a click.
    await page.waitForFunction(() => !(window as unknown as { scene: { moving: boolean } }).scene.moving);
    const end = await frame.locator("#end").boundingBox();
    assert.ok(end && end.y >= 0 && end.y + end.height <= height, `last line is visible at ${width}: ${JSON.stringify(end)}`);
    assert.deepEqual(await frame.locator("body").evaluate(() => ({
      y: scrollY, extra: document.documentElement.scrollHeight - innerHeight,
    })), { y: 0, extra: 0 }, "no vertical scroll in the report");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await reader.locator("xpath=following-sibling::*").count(), 0, "the reader is the last item in this page");
    if (shots) await page.screenshot({ path: join(shots, `html-${width}-last.png`) });
    await page.evaluate(() => scrollTo(0, 0));

    if (!await facts.isVisible()) await toggle.click();
    await facts.waitFor();
    assert.equal(await page.getByRole("dialog").count(), width === 390 ? 1 : 0);
    assert.equal(await original.evaluate(el => el.closest("details")!.open), false);
    assert.equal(await revise.evaluate(el => el.closest("details")!.open), false);
    await revise.scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({ path: join(shots, `html-${width}-info.png`) });
    await original.click();
    await facts.getByText("查看 HTML 原文", { exact: true }).click();
    const source = facts.locator("pre").filter({ hasText: "FIXED-LAST" });
    assert.equal(await source.isVisible(), true);
    const originalDownload = page.waitForEvent("download");
    await facts.getByRole("button", { name: "下载原件", exact: true }).click();
    const originalFile = await originalDownload;
    assert.equal(originalFile.suggestedFilename(), "report.html");
    assert.match(await readFile((await originalFile.path())!, "utf8"), /完整 HTML 阅读终点/);
    const assetDownload = page.waitForEvent("download");
    await facts.getByRole("button", { name: "下载", exact: true }).click();
    const assetFile = await assetDownload;
    assert.equal(assetFile.suggestedFilename(), "chart.png");
    assert.deepEqual(await readFile((await assetFile.path())!), Buffer.from(png, "base64"));
    await facts.getByText("查看 HTML 原文", { exact: true }).click();
    await original.click();
    await revise.click();
    await facts.getByText("当前版已经发布；要更新，先保存新的修订。").waitFor();
    await revise.click();
    if (width === 390) await closeDrawer();
    await followAnchor(`${width} wide`);
    const landing = await frame.locator("#end").boundingBox();
    assert.ok(landing && landing.y < (width === 390 ? height - 70 : height) && landing.y + landing.height > 0, "a report anchor scrolls the outer page");
    assert.equal(await frame.locator("body").evaluate(() => scrollY), 0);
    assert.equal(await frame.locator("#end").evaluate(el => el === document.activeElement), true);
  }
  // An anchor clicked while the frame's measured height is behind its content (the report has just reflowed and its new height is on the
  // way) still moves the page: it is not dropped because it lies below the last measured height (CI run 51398917770, attempt 1).
  await page.evaluate(() => scrollTo(0, 0));
  await page.evaluate(() => { const frame = document.querySelector<HTMLIFrameElement>("iframe[data-report-frame]")!; frame.style.height = `${frame.clientHeight - 120}px`; });
  await followAnchor("frame 120 px short");
  const reach = await iframe.boundingBox();
  assert.ok(reach && reach.y + reach.height > 0 && reach.y + reach.height <= 900, `the page moves as far as the frame reaches: ${JSON.stringify(reach)}`);
  assert.ok(reads.includes(fixedId) && reads.includes(`${fixedId}:original`) && !reads.includes(`${currentId}:original`), `fixed revision reads: ${reads.join(", ")}`);
  assert.deepEqual(errors, []);
  const back = page.locator(".document-reading-backlinks").getByRole("link", { name: /^返回/ });
  assert.equal(await back.getAttribute("href"), returnHash);
  await back.click();
  assert.equal(await page.evaluate(() => (location.pathname + location.search)), returnHash);
});

test("optional real HTML original keeps all its registered images and last line readable", {
  skip: !modulePath || !realSource ? "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE and EVOLOOP_HTML_READING_ORIGINAL_SOURCE" : false,
}, async t => {
  const source = resolve(realSource!);
  const output = realArtifactDir ? resolve(realArtifactDir) : null;
  if (output) assert.ok(output.startsWith("/private/tmp/"), "real-original evidence must stay under /private/tmp");
  const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8")) as {
    revision: { projectId: string; documentId: string; id: string; format: string; contentHash: string; entrypoint?: string;
      assetsManifest: Array<{ path: string; contentHash: string; mediaType: string; size: number }> };
  };
  const entrypoint = manifest.revision.entrypoint ?? "report.html";
  assert.match(entrypoint, /^[a-z0-9-]+\.html$/i, "read only the exported fixture entrypoint");
  const original = await readFile(join(source, entrypoint));
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  assert.equal(manifest.revision.format, "html");
  assert.equal(digest(original), manifest.revision.contentHash, "HTML bytes match the fixed source manifest");
  assert.ok(manifest.revision.assetsManifest.length >= 3, "the real fixture includes several images");
  const assets = await Promise.all(manifest.revision.assetsManifest.map(async asset => {
    assert.match(asset.path, /^(?:assets|current|target)\/[a-z0-9-]+\.png$/i, "read only a local fixture PNG");
    assert.equal(asset.mediaType, "image/png");
    const data = await readFile(join(source, asset.path));
    assert.equal(data.length, asset.size, `${asset.path} size`);
    assert.equal(digest(data), asset.contentHash, `${asset.path} hash`);
    return { path: asset.path, mediaType: asset.mediaType, base64: data.toString("base64") };
  }));
  const { projectId: realProjectId, documentId: realDocumentId, id: realRevisionId } = manifest.revision;
  const title = "团队页：统筹安排、职责、复盘三页合成一页，侧栏收成六个入口";
  const realDocument = { projectId: realProjectId, id: realDocumentId, version: 1, title, kind: "report", status: "published",
    currentRevisionId: realRevisionId, adoptedRevisionId: realRevisionId, primaryTaskId: null, origin: null };
  const reads: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.startsWith("/api/")) {
      const root = `/api/projects/${realProjectId}`;
      let value: unknown = { items: [], nextCursor: null }, status = 200;
      if (url.pathname === "/api/session") value = { principal: { actorId: "fixture", projectIds: [realProjectId], permissions: [] }, capabilities: {} };
      else if (url.pathname === root) value = { id: realProjectId, title: "实景原件测试", createdAt: stamp };
      else if (url.pathname === `${root}/documents/${realDocumentId}`) value = { document: realDocument, current: manifest.revision, adopted: manifest.revision };
      else if (url.pathname === `${root}/documents/${realDocumentId}/tasks`) value = { items: [], nextCursor: null };
      else if (url.pathname === `${root}/documents`) value = { items: [], nextCursor: null, total: 0 };
      else if (url.pathname === `${root}/documents/${realDocumentId}/revisions/${realRevisionId}`) {
        reads.push("revision"); value = manifest.revision;
      } else if (url.pathname === `${root}/documents/${realDocumentId}/revisions/${realRevisionId}/original`) {
        reads.push("original"); value = { status: "available", revision: manifest.revision, body: original.toString("utf8"), assets };
      } else if (url.pathname === `${root}/runtime`) value = { available: false, error: null, allowedCwds: [], grants: [] };
      else if (url.pathname === `${root}/runtime/runs` || url.pathname === `${root}/runtime/sessions` || url.pathname.startsWith(`${root}/references/`)) value = [];
      else if (url.pathname === `${root}/orchestration/work-status`) value = { items: [] };
      else { status = 404; value = { message: "fixture route absent" }; }
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); return;
    }
    const file = join(dist, /^\/(?:$|p\/|ui$)/.test(url.pathname) ? "index.html" : url.pathname);
    try { const body = await readFile(file); res.writeHead(200, { "content-security-policy": workbenchCsp, "x-content-type-options": "nosniff", "content-type": ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" } as Record<string, string>)[extname(file)] ?? "application/octet-stream" }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const browser = await chromium.launch({ headless: true, ...(process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH
    ? { executablePath: process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH } : {}) });
  t.after(async () => { await browser.close(); await new Promise<void>(done => server.close(() => done())); });
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const route = `/p/${realProjectId}/documents/${realDocumentId}?revision=${realRevisionId}`;
  const report: Array<Record<string, unknown>> = [];
  if (output) await mkdir(output, { recursive: true, mode: 0o700 });
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`${base}${route}`);
    await page.getByLabel("访问令牌").fill("fixture-token");
    await page.getByRole("button", { name: "进入", exact: true }).click();
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    const iframe = page.locator('iframe[data-report-measured="true"]');
    await iframe.waitFor();
    const frame = await iframe.contentFrame();
    assert.ok(frame);
    const images = frame.locator("img");
    assert.equal(await images.count(), assets.length);
    const decoded = await images.first().evaluate(async () => Promise.all(Array.from(document.images, async image => {
      await image.decode();
      const bounds = image.getBoundingClientRect();
      return { width: image.naturalWidth, height: image.naturalHeight, left: bounds.left, right: bounds.right, viewport: innerWidth };
    })));
    assert.ok(decoded.every(image => image.width > 0 && image.height > 0));
    assert.ok(decoded.every(image => image.left >= 0 && image.right <= image.viewport + 1), "all real images fit the reading width");
    const box = await iframe.boundingBox();
    assert.ok(box && box.height > height * 3);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (output) await page.screenshot({ path: join(output, `${width}x${height}-first.png`) });
    await images.nth(Math.floor(assets.length / 2)).scrollIntoViewIfNeeded();
    if (output) await page.screenshot({ path: join(output, `${width}x${height}-middle.png`) });
    for (const image of await images.all()) {
      await image.scrollIntoViewIfNeeded();
      const imageBox = await image.boundingBox();
      assert.ok(imageBox && imageBox.y < height && imageBox.y + imageBox.height > 55);
    }
    await page.evaluate(() => scrollTo(0, document.scrollingElement!.scrollHeight));
    const last = await frame.locator("body").evaluate(body => {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let text: Text | null = null;
      while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) text = walker.currentNode as Text;
      const range = new Range();
      range.selectNodeContents(text!);
      const rect = range.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, internalScroll: scrollY, internalOverflow: document.documentElement.scrollHeight - innerHeight };
    });
    const outer = await page.evaluate(() => scrollY);
    assert.ok(outer > 0 && last.internalScroll === 0 && last.internalOverflow === 0);
    const bottomOfLastLine = box.y - outer + last.bottom;
    assert.ok(bottomOfLastLine > 55 && bottomOfLastLine <= (width === 390 ? height - 70 : height));
    if (output) await page.screenshot({ path: join(output, `${width}x${height}-last.png`) });
    await page.evaluate(() => scrollTo(0, 0));
    const facts = page.getByRole("region", { name: "文档版本、来源与关联" });
    if (!await facts.isVisible()) await page.getByRole("button", { name: "版本与来源" }).click();
    await facts.getByText("修订与发布", { exact: true }).scrollIntoViewIfNeeded();
    if (output) await page.screenshot({ path: join(output, `${width}x${height}-info.png`) });
    report.push({ viewport: `${width}x${height}`, fixedRevision: realRevisionId,
      sourceSha256: manifest.revision.contentHash, frameHeight: box.height, outer, last, bottomOfLastLine, images: decoded });
    assert.deepEqual(errors, []);
    console.log(`real HTML reading ${width}x${height}: ${assets.length} images, ${box.height}px frame, last line at ${bottomOfLastLine}px`);
    await page.close();
  }
  if (output) await writeFile(join(output, "geometry.json"), JSON.stringify({ reads, report }, null, 2), { mode: 0o600 });
  assert.ok(reads.filter(read => read === "revision").length >= 2 && reads.filter(read => read === "original").length >= 2,
    `both windows read the fixed revision and original: ${reads.join(", ")}`);
});
