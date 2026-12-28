// The preview beside a session: its page is read again after a Turn changed files, unless somebody is at it; a reply's link to a file of the
// working directory opens it. See desktop-pages-harness.ts; the native view is not here, only what the page asks of it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push, stood } from "./desktop-pages-harness";

const session = (n: number, title: string) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
  title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "working", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: at(1), version: 1 });
const nothing = { port: null, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: null, usedAt: null };
const own = { "resource:ownOptions": read({ allowed: true, reason: null, repositories: [], models: [], terminal: false }),
  "resource:ownSessions": read([session(1, "做个小店页面")]), preview: nothing };

const asked = words("q", "开个服务");
const edit = { id: "e1", turnId: "t1", nativeItemId: "e1", kind: "tool", name: "File change", summary: "Changed index.html", preview: "index.html", state: "completed",
  exitCode: null, durationMs: 1, occurredAt: at(1), origin: null, files: [{ path: "index.html", kind: "update", added: 1, removed: 1 }] };
const command = { id: "c1", turnId: "t1", nativeItemId: "c1", kind: "tool", name: "Command", summary: "Command", preview: "sed -i s/a/b/ index.html", state: "completed",
  exitCode: 0, durationMs: 1, occurredAt: at(1), origin: null };
const chat = (running: boolean, ...more: unknown[]) => chatOf([asked, ...more], [turn(running ? { state: "running", completedAt: null } : {})], { session: running ? "working" : "idle" });
const listening = { commands: [], unavailable: null, check: null, asOf: at(10), services: [{ pid: 1, name: "node", port: 3000, since: at(-30), by: "session" }] };
const changes = (files: unknown[], turnId = "t1") => ({ range: "turn", turnId, base: null, branch: null, files, truncated: false, asOf: at(2), tree: null, unavailable: null, undo: { available: false, reason: "", restore: null } });

test("the desktop pages: the preview beside a session stays fresh", { skip, timeout: 180_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  async function entered(t: Parameters<typeof open>[0], kept: Record<string, unknown> = {}, reads: Record<string, unknown> = {}) {
    const opened = await open(t, dist, { chat: chat(true), resources: own, sceneReads: { processes: listening, ...reads } }), { page } = opened;
    await page.evaluate((text: string) => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => { const answer = await request(name, input); return name === "place.read" ? { ok: true, value: { text } } : answer; };
    }, JSON.stringify({ open: true, wide: false, tab: "preview", pointed: null, ...kept }));
    await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: /做个小店页面/ }).click();
    await page.getByRole("heading", { name: "做个小店页面" }).waitFor({ timeout: 5_000 });
    await page.getByText("开个服务").waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "processes"), undefined, { timeout: 5_000 });
    await settle(page);
    return opened;
  }
  async function settle(page: any) {
    await stood(page);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  /** The view's page as the main process tells it; a time is this moment on the page's own clock. */
  async function shows(page: any, more: Record<string, unknown> = {}, times: Array<"loadedAt" | "usedAt"> = ["loadedAt"]) {
    const now: number = await page.evaluate(() => Date.now());
    const state = { port: 3000, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: null, usedAt: null, ...Object.fromEntries(times.map(name => [name, now])), ...more };
    await push(page, "preview", state);
    await settle(page);
    await page.waitForTimeout(5);
    return state;
  }
  async function says(page: any, running: boolean, ...more: unknown[]) {
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(running, ...more)) });
    await settle(page);
    await page.waitForTimeout(5);
  }
  const marked = (page: any) => page.getByRole("button", { name: "重新读取，改过了" });
  const reloads = async (sent: (name: string) => Promise<any[]>) => (await sent("preview.reload")).length;

  await t.test("after a Turn that changed a file the page is read again, once", async t => {
    const { page, sent } = await entered(t);
    await shows(page);
    await says(page, true, edit);
    assert.equal(await reloads(sent), 0, "not while it runs");
    await says(page, false, edit);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
    await says(page, false, edit);
    assert.equal(await reloads(sent), 1);
    assert.equal((await sent("preview.reload"))[0].itself, true, "said to be the client's own");
    assert.equal(await marked(page).count(), 0);
  });

  await t.test("a page loaded after the change, and a Turn that changed nothing, read nothing again", async t => {
    const { page, sent } = await entered(t);
    await says(page, true, edit);
    await shows(page);
    await says(page, false, edit);
    assert.equal(await reloads(sent), 0);
  });

  await t.test("a page clicked or typed in during the Turn is left, with a mark on the button until it is read again", async t => {
    const { page, sent } = await entered(t);
    const before = await shows(page);
    await says(page, true, edit);
    await shows(page, { loadedAt: before.loadedAt }, ["usedAt"]);
    await says(page, false, edit);
    await marked(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
    await marked(page).click();
    assert.equal(await reloads(sent), 1);
    await shows(page);
    await marked(page).waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("what was typed before the Turn began is not lost to its change", async t => {
    const { page, sent } = await entered(t);
    await shows(page, { usedAt: 1, typedAt: 1 });
    await says(page, true, edit);
    await says(page, false, edit);
    await marked(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
  });

  await t.test("a service started again on the same port does not read a page typed into", async t => {
    const { page, sent } = await entered(t, {}, { processes: { ...listening, services: [{ ...listening.services[0], since: at(10) }] } });
    await shows(page, { loadedAt: Date.now() - 60_000, usedAt: 1, typedAt: 1 }, []);
    await page.waitForTimeout(300);
    assert.equal(await reloads(sent), 0);
    // With nothing typed in it, it is.
    await shows(page, { loadedAt: Date.now() - 50_000 }, []);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("what another tool wrote, as a helper of the agent's does, is asked about too", async t => {
    const helper = { ...command, id: "h1", nativeItemId: "h1", name: "Task", summary: "Task", preview: "改首页" };
    const { page } = await entered(t, {}, { "changes:turn": changes([{ path: "index.html", kind: "modified", added: 1, removed: 1 }]) });
    await shows(page);
    await says(page, true, helper);
    await says(page, false, helper);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("with an element picked and not yet sent the page is left, and marked", async t => {
    const picked = { kind: "preview", label: "button", where: ["http://localhost:3000/"], quote: "" };
    const { page, sent } = await entered(t, { pointed: picked });
    await shows(page);
    await says(page, true, edit);
    await says(page, false, edit);
    await marked(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
  });

  await t.test("a Turn that ended while another tab was up is read again on coming back to the preview", async t => {
    const { page, sent } = await entered(t);
    const before = await shows(page);
    await page.getByRole("tab", { name: "改动" }).click();
    await says(page, true, edit);
    await says(page, false, edit);
    assert.equal(await reloads(sent), 0);
    await page.getByRole("tab", { name: /预览/ }).click();
    // The main process tells whoever watches anew what the view shows; this bridge keeps nothing.
    await shows(page, { loadedAt: before.loadedAt }, []);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("where only a command ran, the service is asked what changed", async t => {
    const { page } = await entered(t, {}, { "changes:turn": changes([{ path: "index.html", kind: "modified", added: 1, removed: 1 }]) });
    await shows(page);
    await says(page, true, command);
    await says(page, false, command);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.reload"), undefined, { timeout: 5_000 });
  });

  await t.test("a command that changed nothing reads nothing again", async t => {
    const { page, sent } = await entered(t, {}, { "changes:turn": changes([]) });
    await shows(page);
    await says(page, true, command);
    await says(page, false, command);
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.range === "turn"), undefined, { timeout: 5_000 });
    await settle(page);
    assert.equal(await reloads(sent), 0);
  });

  const second = { ...edit, id: "e2", turnId: "t2", nativeItemId: "e2" };
  const later = (running: boolean) => turn({ id: "t2", startedAt: at(3), ...running ? { state: "running", completedAt: null } : {} });
  const holds = async (page: any, entries: unknown[], turns: unknown[]) => {
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([asked, ...entries], turns)) });
    await settle(page);
    await page.waitForTimeout(5);
  };
  const maybe = (page: any) => page.getByRole("button", { name: "重新读取，可能改过了" });

  await t.test("two Turns end while the preview is away: what was typed during the first still counts", async t => {
    const { page, sent } = await entered(t);
    const before = await shows(page);
    await says(page, true, edit);
    const used = await shows(page, { loadedAt: before.loadedAt }, ["usedAt"]);
    await page.getByRole("tab", { name: "改动" }).click();
    await says(page, false, edit);
    await holds(page, [edit, second], [turn(), later(true)]);
    await holds(page, [edit, second], [turn(), later(false)]);
    await page.getByRole("tab", { name: /预览/ }).click();
    await shows(page, { loadedAt: before.loadedAt, usedAt: used.usedAt }, []);
    await marked(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
  });

  await t.test("where the service cannot tell what a command changed, the button says it may be behind", async t => {
    const { page, sent } = await entered(t, {}, { "changes:turn": { ...changes([]), unavailable: "找不到这一轮开始时的样子" } });
    await shows(page);
    await says(page, true, command);
    await says(page, false, command);
    await maybe(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
  });

  await t.test("an answer about a later Turn does not say the earlier one changed nothing", async t => {
    const { page, sent } = await entered(t, {}, { "changes:turn": changes([]) });
    await shows(page);
    await says(page, true, command);
    await holds(page, [command], [turn(), later(false)]);
    await maybe(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
  });

  await t.test("an answer about a Turn the page has not heard of yet does not say this one changed nothing", async t => {
    const { page, sent } = await entered(t, {}, { "changes:turn": changes([], "t2") });
    await shows(page);
    await says(page, true, command);
    await says(page, false, command);
    await maybe(page).waitFor({ timeout: 5_000 });
    assert.equal(await reloads(sent), 0);
  });

  const replies = "[看页面](/work/shop/index.html)、[说明](/work/shop/docs/notes.md:3)、[别处的](/work/shop-other/a.md)、[出去的](/work/shop/../a.md)";
  const answer = { ...words("a", replies), role: "assistant" };
  const tree = { items: [], truncated: false, root: "/work/shop" };
  const button = (page: any, name: string) => page.getByRole("button", { name, exact: true });

  await t.test("a full path into the working directory opens the file: a web page in the preview, another among the files", async t => {
    const { page, sent } = await entered(t, { tab: "changes" }, { tree });
    await says(page, false, edit, answer);
    await button(page, "说明").click();
    await page.getByRole("tab", { name: "文件", selected: true }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "scene.read" && item[1].read.name === "file" && item[1].read.path === "docs/notes.md"), undefined, { timeout: 5_000 });
    await button(page, "看页面").click();
    await page.getByRole("tab", { name: /预览/, selected: true }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go" && item[1].port === 0 && item[1].path === "/index.html"), undefined, { timeout: 5_000 });
    assert.equal(await button(page, "别处的").count(), 0);
    assert.equal(await button(page, "出去的").count(), 0);
    assert.equal((await sent("scene.read")).filter(input => input.read.name === "tree" && input.read.path === "").length >= 1, true);
  });

  await t.test("where the service does not say where it works, a full path stays words", async t => {
    const { page } = await entered(t, { tab: "changes" });
    await says(page, false, edit, answer);
    await page.getByText("看页面").waitFor({ timeout: 5_000 });
    await page.waitForTimeout(500);
    assert.equal(await button(page, "看页面").count(), 0);
  });

  await t.test("a page opened by itself is not loaded over the one already there, a link pressed is", async t => {
    const { page, sent } = await entered(t);
    await shows(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(true, { ...words("a", "开好了：[看页面](http://localhost:3000/)"), role: "assistant" })) });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "preview.go"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("preview.go")).map(input => [input.port, input.keep]), [[3000, true]]);
    await page.getByRole("link", { name: "看页面" }).click();
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "preview.go").length === 2, undefined, { timeout: 5_000 });
    assert.equal((await sent("preview.go"))[1].keep, undefined);
  });

  await t.test("picking says what to press, and pressing the button again calls it off", async t => {
    const { page } = await entered(t);
    await shows(page);
    const pick = page.getByRole("button", { name: "选取元素" }), picking = page.getByRole("button", { name: "点一下要改的地方" });
    await pick.click();
    await picking.waitFor({ timeout: 5_000 });
    assert.equal(await picking.getAttribute("aria-pressed"), "true");
    assert.match(await picking.innerText(), /点一下要改的地方/);
    await picking.click();
    await pick.waitFor({ timeout: 5_000 });
    assert.equal(await pick.getAttribute("aria-pressed"), "false");
  });

  /** What runs has changed: the service says so, and the page reads it again. */
  async function serving(page: any, processes: unknown) {
    await page.evaluate((value: unknown) => { (window as any).sceneReads.processes = value; }, processes);
    await push(page, "scene", { what: ["processes"] });
    await settle(page);
    await page.waitForTimeout(100);
  }
  const gone = { ...listening, services: [] };

  await t.test("a server that stopped can be asked for again: one button, and none for a page that fails while its server listens", async t => {
    const { page, sent } = await entered(t);
    const start = page.getByRole("button", { name: "让它开起来" }), again = page.getByRole("button", { name: "重读" });
    await shows(page, { state: "failed", message: "这个页面崩了。" });
    await again.waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 0);
    await serving(page, gone);
    await start.waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 1);
    await start.click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(input => input.content), ["把能在预览里看的服务开起来，开好告诉我地址。"]);
  });

  const other = { ...listening, services: [{ ...listening.services[0]!, pid: 2, port: 4000 }] };
  const start = (page: any) => page.getByRole("button", { name: "让它开起来" });

  await t.test("while another server listens, the button says which one stopped; none for a port never seen here, or for a list that could not be read", async t => {
    const { page, sent } = await entered(t);
    await shows(page);
    await shows(page, { port: 5173, state: "failed", message: "没有服务在听，或这个端口不是这个会话起的。" });
    await serving(page, other);
    assert.equal(await start(page).count(), 0);
    await shows(page, { state: "failed", message: "打不开这个地址。" });
    await start(page).waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).fails = { "scene.read": { code: "UNAVAILABLE", message: "读不到。" } }; });
    await push(page, "scene", { what: ["processes"] });
    await settle(page);
    await page.waitForTimeout(100);
    assert.equal(await start(page).count(), 0, "not on the strength of an old list");
    await page.evaluate(() => { (window as any).fails = undefined; });
    await serving(page, other);
    await start(page).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(input => input.content), ["把 localhost:3000 的服务重新开起来，开好告诉我地址。"]);
  });

  await t.test("why it could not be asked is still said after the page has tried again by itself", async t => {
    const { page } = await entered(t);
    await shows(page);
    // The one beside 重读, which is taken down while the page is read again: the address is one the person said.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(true, { ...words("a", "[看页面](http://localhost:3000/)"), role: "assistant" })) });
    await page.getByRole("link", { name: "看页面" }).click();
    await shows(page, { state: "failed", message: "打不开这个地址。" });
    await serving(page, gone);
    await page.evaluate(() => { (window as any).fails = { "chat.send": { code: "UNAVAILABLE", message: "现在送不出去。" } }; });
    await start(page).click();
    await page.getByText("现在送不出去。").waitFor({ timeout: 5_000 });
    await shows(page, { state: "loading" });
    await shows(page, { state: "failed", message: "打不开这个地址。" });
    await page.getByText("现在送不出去。").waitFor({ timeout: 5_000 });
    // Once the page has been read, what went wrong before is over.
    await shows(page);
    await shows(page, { state: "failed", message: "打不开这个地址。" });
    await start(page).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("现在送不出去。").count(), 0);
  });

  await t.test("with the address said by the person, the button stands beside reading again", async t => {
    const { page, sent } = await entered(t);
    await shows(page);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat(true, { ...words("a", "[看页面](http://localhost:3000/)"), role: "assistant" })) });
    await page.getByRole("link", { name: "看页面" }).click();
    await shows(page, { state: "failed", message: "打不开这个地址。" });
    await serving(page, gone);
    await page.getByRole("button", { name: "让它开起来" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "让它开起来" }).count(), 1);
    assert.equal(await page.getByRole("button", { name: "重读" }).count(), 1);
    // Said by the person, the page stays on that port with nothing listening: the button names it.
    await page.getByRole("button", { name: "让它开起来" }).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(input => input.content), ["把 localhost:3000 的服务重新开起来，开好告诉我地址。"]);
    // A file that cannot be read is no server to start.
    await shows(page, { port: 0, path: "/index.html", state: "failed", message: "读不到这个文件。" });
    assert.equal(await page.getByRole("button", { name: "让它开起来" }).count(), 0);
  });
});
