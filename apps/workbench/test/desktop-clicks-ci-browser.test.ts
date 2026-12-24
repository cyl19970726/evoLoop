// The desktop client's pages, clicked in a real browser. The pages reach the main process only through `window.evoloop`, so a stand-in
// for it is all they need: what they ask is written down, and what they see is made up here. It lives with the workbench's tests because
// that is where CI's browser job looks. Needs EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const skip = !modulePath && !required && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";
const repo = resolve(import.meta.dirname, "../../..");

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sessionId = uuid(200), sessionKey = `owned:${sessionId}`, taskId = uuid(300);
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 8, minute)).toISOString();
const read = (data: unknown) => ({ data, readAt: at(59), freshness: "current", error: null });
/** The goal map that says one Task of no goal waits for the person: what the list shows it from. */
const waitingMap = () => ({ asOf: "2026-01-15T04:00:00.000Z", today: "2026-01-15", timeZone: "UTC", goals: [], stages: [], truncated: false,
  tasks: [{ id: taskId, title: "把导出改对", goalId: null, stageId: null, place: "waiting_you", since: null, waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: true,
    closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });
const step = (n: number, turnId = "t1") => ({ id: `s${n}`, turnId, nativeItemId: `n${n}`, kind: "tool", name: "Command", summary: "Command", preview: `step ${n}`, state: "completed", exitCode: 0, durationMs: 1000, occurredAt: at(1), origin: null });
const words = (id: string, body: string, turnId = "t1") => ({ id, turnId, nativeItemId: id, kind: "message", role: "input", phase: "unknown", state: "completed", body, occurredAt: at(0), origin: null, clientId: null, author: { kind: "actor", id: "owner", label: "owner" }, freshness: "persisted", truncated: false });
const turn = (more: Record<string, unknown> = {}) => ({ id: "t1", state: "completed", failure: null, startedAt: at(0), completedAt: at(2), origin: null, ...more });
const chatOf = (entries: unknown[], turns: unknown[], more: Record<string, unknown> = {}) =>
  ({ title: "开发甲", segments: [{ sessionKey, handover: null, entries, turns }], older: "end", outgoing: [], session: "idle", ...more });

interface Scene { chat: unknown; decisions?: unknown[]; recovery?: unknown; resources?: Record<string, unknown>; /** The page's clock starts here. */ clock?: string;
  /** What is written down on this machine when the pages come up, and what the service says became of an operation. */ drafts?: Record<string, string>; standings?: Record<string, unknown>;
  /** The Document handed in: its words, and the pictures attached to that revision. */ handed?: { words: string; pictures: Array<{ path: string; bytes: number[] }> } }

/** The stand-in for `window.evoloop`, as the text of a function: what the test runner adds to compiled functions does not exist in the page. */
const bridge = `function (given) {
  const listeners = new Map(), sent = [];
  const keyOf = topic => topic.kind === "resource" ? "resource:" + topic.ref.name + (topic.ref.id ? ":" + topic.ref.id : "") : topic.kind;
  const drafts = new Map(Object.entries(given.drafts || {}));
  // One answer for each request of the bridge's contract (shared/bridge.ts) that the pages send. A name that is not here fails the test by name.
  const nothingBack = () => null;
  const answers = {
    "draft.read": input => ({ text: drafts.get(input.key) || "" }),
    "draft.under": input => ({ drafts: [...drafts].filter(([key]) => key.startsWith(input.prefix)).map(([key, text]) => ({ key, text })) }),
    "draft.write": input => { if (input.text) drafts.set(input.key, input.text); else drafts.delete(input.key); return null; },
    "operation.look": input => (given.standings || {})[input.operationId] || window.standing || { state: "pending" },
    "operation.dismiss": nothingBack,
    "task.pictures": () => ({ pictures: [], unread: false, unlisted: false, problem: null }),
    "document.words": () => ({ words: (given.handed && given.handed.words) || "这是交来的那一版。", html: false, whole: true }),
    "document.pictures": () => ({ pictures: ((given.handed && given.handed.pictures) || []).map(item => ({ path: item.path, mediaType: "image/png", bytes: new Uint8Array(item.bytes), problem: null, evidence: false, side: null })), unread: false, unlisted: false, problem: null }),
    "place.read": () => ({ text: null }),
    "place.write": nothingBack,
    "account.dismissNotice": nothingBack,
    "storage.acknowledge": nothingBack,
    "space.select": nothingBack,
    "link.retry": nothingBack,
    "network.back": nothingBack,
    "resource.refresh": nothingBack,
    "chat.older": nothingBack,
    "chat.away": nothingBack,
    "chat.withdraw": nothingBack,
    "chat.retry": nothingBack,
    "chat.edit": () => ({ text: "" }),
    "chat.send": () => {
      const ids = { operationId: crypto.randomUUID(), messageId: crypto.randomUUID() };
      // Held until the test says how the service answered.
      return window.hold ? new Promise(done => { window.answer = more => done(Object.assign(ids, more)); }) : ids;
    },
    "external.open": () => null,
    "account.logout": () => window.signOut,
    "chat.media": () => ({ bytes: new Uint8Array(0), mediaType: "image/png" }),
    "command.run": () => window.slow ? new Promise(done => { window.answerCommand = done; }) : window.refuse ? { status: "rejected", operationId: crypto.randomUUID(), error: window.refuse, currentVersion: null } : window.lost ? { status: "unconfirmed", operationId: "lost-1" } : { status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() },
  };
  window.sent = sent;
  window.push = (key, message) => { for (const listener of listeners.get(key) || []) listener(message); };
  window.evoloop = {
    request: async (name, input) => {
      sent.push([name, input]);
      if (name === "external.open" && !input.url.startsWith("https:")) return { ok: false, error: { code: "INVALID_REQUEST", message: "没有这个请求。" } };
      if (!Object.hasOwn(answers, name)) {
        const why = "假桥没有登记这个请求：" + name;
        setTimeout(() => { throw new Error(why); });
        return { ok: false, error: { code: "INVALID_REQUEST", message: why } };
      }
      return { ok: true, value: await answers[name](input) };
    },
    subscribe: (topic, listener) => {
      const key = keyOf(topic);
      (window.subscribed ||= []).push(key);
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(listener);
      queueMicrotask(() => listener(given.topics[key] === undefined ? given.nothing : given.topics[key]));
      return () => { listeners.get(key).delete(listener); };
    },
  };
}`;

/** Every card has stood still long enough to take a press. */
const stood = (page: any) => page.waitForFunction(() => !document.querySelector("[data-settling]"), undefined, { timeout: 3_000 });

const opened = new WeakMap<TestContext, { closing: Array<() => unknown>; problems: string[] }>();
/**
 * What a test has opened, and what went wrong on its pages. Everything is closed before anything is asserted, in one hook: a hook that throws
 * stops the ones after it, and a browser left open keeps the process alive until the whole run is cut off.
 */
function held(t: TestContext) {
  const known = opened.get(t);
  if (known) return known;
  const mine = { closing: [] as Array<() => unknown>, problems: [] as string[] };
  opened.set(t, mine);
  t.after(async () => {
    await Promise.allSettled(mine.closing.map(async close => close()));
    assert.deepEqual(mine.problems, []);
  });
  return mine;
}

/** The built pages in a browser, signed in to one project with one agent, on that agent's page. */
async function open(t: TestContext, dist: string, scene: Scene) {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
  const server = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://127.0.0.1").pathname;
    try {
      const body = await readFile(join(dist, path === "/" ? "index.html" : path));
      response.writeHead(200, { "content-type": types[extname(path === "/" ? "index.html" : path)] ?? "application/octet-stream" }); response.end(body);
    } catch { response.writeHead(404); response.end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const { closing, problems } = held(t);
  closing.push(() => server.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); closing.push(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (error: Error) => problems.push(error.message));
  const spaceId = "a".repeat(32);
  const topics: Record<string, unknown> = {
    app: { spaces: [{ id: spaceId, origin: "http://127.0.0.1", projectId: uuid(1), projectTitle: "示例项目", actorId: "owner" }], currentId: spaceId, waiting: {}, notice: null, storage: null },
    link: { state: "online", chat: true },
    operations: [],
    chat: { kind: "snapshot", snapshot: read(scene.chat) },
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] }] }),
    "resource:decisions": read({ items: scene.decisions ?? [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] }),
    "resource:me": read({ mayRelease: true, mayMessage: true }),
    // Read where the pages count what waits. Today lists the Tasks that wait from here too, and gives no number before it is read.
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], tasks: [], truncated: false }),
    "resource:zone": read({ timeZone: "Asia/Shanghai" }),
    [`resource:recovery:${sessionId}`]: read(scene.recovery ?? { gate: null, hold: null }),
    [`resource:inputs:${sessionId}`]: read([]),
    ...scene.resources,
  };
  const nothing = { data: null, readAt: null, freshness: "checking", error: null };
  if (scene.clock) await page.clock.install({ time: new Date(scene.clock) });
  await page.addInitScript(`(${bridge})(${JSON.stringify({ topics, nothing, drafts: scene.drafts, standings: scene.standings, handed: scene.handed })})`);
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
  await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor();
  await stood(page);
  const sent = (name: string): Promise<any[]> => page.evaluate((wanted: string) => (window as any).sent.filter((item: any) => item[0] === wanted).map((item: any) => item[1]), name);
  return { page, sent };
}

let building: Promise<string> | null = null;
after(async () => { if (building) await rm(await building, { recursive: true, force: true }); });
/** The pages, built once for every group here. */
function pages(): Promise<string> {
  return building ??= (async () => {
    const dist = await mkdtemp(join(tmpdir(), "evoloop-desktop-pages-"));
    const { build } = await import("vite");
    await build({ configFile: join(repo, "apps/desktop/vite.config.mjs"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
    return dist;
  })();
}

const gate = (phase: string) => ({ phase, causeId: uuid(9), causeState: "failed", version: 3, resumeMessageId: null, failureCategory: "connection_lost" });
const stopped = (canRelease: boolean) => ({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease } });
const failedChat = () => chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
const push = (page: any, key: string, message: unknown) => page.evaluate(([k, m]: [string, unknown]) => (window as any).push(k, m), [key, message]);
const decided = (items: unknown[]) => read({ items, observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] });
const request = (options: string[]) => ({ kind: "decision_request", id: uuid(400), title: "搜索框放哪里", detail: "搜索框放哪里", proposedBy: "开发甲", at: at(3), taskId: null, options, version: 1, sessionId });
const toToday = async (page: any) => { await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click(); await stood(page); };

// Today with one stopped agent, and a Task under way that is its.
const stoppedDay = (recovery: unknown, tasks = [{ id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress" }]) => ({
  chat: failedChat(), recovery, resources: {
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }),
    "resource:openWork": read({ tasks, more: false }),
    "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
  }, clock: "2026-01-01T09:00:00Z" });

test("the desktop pages: a stopped agent is released, and go on is said once", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();


  await t.test("no release is offered without the service's word that it would do something", async t => {
    for (const recovery of [stopped(false), { gate: gate("blocked"), hold: null }]) {
      const { page } = await open(t, dist, { chat: failedChat(), recovery });
      await page.getByRole("status").filter({ hasText: "现在发的话先排着" }).waitFor({ timeout: 5_000 });
      assert.equal(await page.getByRole("button", { name: "让它接着做" }).count(), 0);
      if (!recovery.hold) await page.getByRole("status").filter({ hasText: "连不上模型" }).first().waitFor({ timeout: 5_000 });
    }
  });

  await t.test("a row that cannot be read is said beside what is wrong with the disk, until the person says they know", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    const app = { spaces: [{ id: "a".repeat(32), origin: "http://127.0.0.1", projectId: uuid(1), projectTitle: "示例项目", actorId: "owner" }], currentId: "a".repeat(32), waiting: {}, notice: null };
    await push(page, "app", { ...app, storage: { code: "STORAGE_FULL", message: "磁盘满了。" }, unreadable: { code: "STORAGE_UNREAD", message: "有一条读不出来。" } });
    await page.getByRole("alert").filter({ hasText: "磁盘满了。" }).waitFor({ timeout: 5_000 });
    await page.getByRole("alert").filter({ hasText: "有一条读不出来。" }).getByRole("button", { name: "知道了" }).click();
    assert.equal((await sent("storage.acknowledge")).length, 1);
    await push(page, "app", { ...app, storage: null });
    await page.getByText("有一条读不出来。").waitFor({ state: "detached", timeout: 5_000 });
    // Not written yet: it stands there with nothing to wave it away.
    await push(page, "app", { ...app, storage: null, unreadable: { code: "STORAGE_UNWRITTEN", message: "一条没能写回。" } });
    await page.getByRole("alert").filter({ hasText: "一条没能写回。" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("button", { name: "知道了" }).count(), 0);
  });

  await t.test("what was left before its answer is cleared once it is known to have gone through, and only then", async t => {
    const gone = `task-out:${taskId}:${uuid(301)}:opinion`, still = `task-out:${taskId}:${uuid(302)}:opinion`;
    const done = `task-done:${taskId}:${uuid(301)}:opinion`;
    const kept = (operationId: string) => JSON.stringify({ operationId, said: ["要第二版"] });
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]),
      drafts: { [gone]: kept(uuid(501)), [still]: kept(uuid(502)) }, standings: { [uuid(501)]: { state: "applied" } } });
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), gone, { timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.deepEqual([...new Set((await sent("operation.look")).map(asked => asked.operationId))].sort(), [uuid(501), uuid(502)]);
    // The one that went through is remembered as taken, until a reading has it; of the other nothing is written.
    const written = async () => (await sent("draft.write")).filter(item => item.key.startsWith("task-")).map(item => [item.key, item.text]);
    assert.deepEqual(await written(), [[done, kept(uuid(501))], [gone, ""]]);
    // No page is on this Task: it is read here all the same, and the record goes once the reading has what was said.
    const resource = `resource:task:${taskId}`;
    await page.waitForFunction((key: string) => (window as any).subscribed.includes(key), resource, { timeout: 5_000 });
    await push(page, resource, read({ task: { id: taskId, state: "in_progress" }, revision: { id: "rev" },
      observations: [{ id: uuid(700), deliveryId: uuid(301), observer: "owner" }] }));
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), done, { timeout: 5_000 });
  });

  await t.test("a release nobody confirmed still says go on, once the stop is seen to be gone", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await page.getByRole("button", { name: "让它接着做" }).first().click();
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    await page.evaluate((snapshot: unknown) => (window as any).push("resource:recovery:00000000-0000-4000-8000-000000000200", snapshot), read({ gate: gate("open"), hold: null }));
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  const recoveryKey = `resource:recovery:${sessionId}`;
  const release = async (page: any) => { await page.getByRole("button", { name: "让它接着做" }).first().waitFor(); await stood(page); await page.getByRole("button", { name: "让它接着做" }).first().click(); };

  await t.test("a second press that goes through after an unanswered one says go on once", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await page.evaluate("window.lost = false");
    await release(page);
    await page.getByText("可以接着做了").waitFor({ timeout: 5_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.waitForTimeout(500);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  await t.test("a release whose answer comes after the stop is gone says go on right then, once", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.slow = true");
    await release(page);
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    // With the stop gone the card of the failed Turn has its own buttons.
    await page.getByRole("button", { name: "换一种办法" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0, "not before the release has been answered");
    await page.evaluate(`window.answerCommand({ status: "unconfirmed", operationId: "lost-1" })`);
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 2_000 });
    await push(page, recoveryKey, { ...read({ gate: gate("open"), hold: null }), readAt: at(58) });
    await page.waitForTimeout(300);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  await t.test("saying go on by the card while a release is still unanswered is not said again", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.slow = true");
    await release(page);
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByRole("button", { name: "换一种办法" }).waitFor({ timeout: 5_000 });
    await release(page);
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await page.waitForTimeout(500);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["接着刚才停下的地方做完。"]);
  });

  await t.test("a release the service never heard of: checking is no longer said, and a later release by somebody else says nothing", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "unconfirmed", error: null }]);
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await push(page, "operations", []);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ state: "detached", timeout: 5_000 });
    // The reading it asks for a moment later is the one that counts.
    const before = (await sent("resource.refresh")).length;
    await page.waitForFunction((n: number) => (window as any).sent.filter(([name]: [string]) => name === "resource.refresh").length > n, before, { timeout: 8_000 });
    await push(page, recoveryKey, { ...read(stopped(true)), readAt: at(58) });
    await push(page, recoveryKey, { ...read({ gate: gate("open"), hold: null }), readAt: at(57) });
    await page.waitForTimeout(500);
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("a release later found to be refused says why and says nothing to the agent", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "unconfirmed", error: null }]);
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await push(page, "operations", [{ operationId: "lost-1", type: "runtime.session.recovery.resume", createdAt: at(1), state: "refused", error: { code: "SESSION_BUSY", message: "busy" } }]);
    await page.getByText("还有没结束的运行，现在放不了。").first().waitFor({ timeout: 5_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.waitForTimeout(500);
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("a release not sent for want of a connection stops saying so once it is back", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await push(page, "link", { state: "offline" });
    await page.evaluate("window.refuse = { code: 'OFFLINE', message: '现在连不上服务，没有发送。' }");
    await release(page);
    await page.getByText("没能让它接着做：现在连不上服务，没有发送。").first().waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "online", chat: true });
    await page.getByText("没能让它接着做：现在连不上服务，没有发送。").first().waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("once go on was said for the person, the card says released and offers no second go", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.lost = true");
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByText("可以接着做了").waitFor({ timeout: 3_000 });
    for (const name of ["让它接着做", "换一种办法"]) assert.equal(await page.getByRole("button", { name }).count(), 0, name);
    assert.equal((await sent("chat.send")).length, 1);
  });

  await t.test("doing it another way while a release is unanswered takes the place of go on", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true) });
    await page.evaluate("window.slow = true");
    await release(page);
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await stood(page);
    await page.getByRole("button", { name: "换一种办法" }).click();
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await page.waitForTimeout(500);
    assert.deepEqual((await sent("chat.send")).map(said => said.content), ["换一种办法做，先用一句话说打算怎么做。"]);
  });

  await t.test("ten minutes after the press nothing is said for the person any more: it is left to them", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), clock: "2026-01-01T09:00:00Z" });
    await page.evaluate("window.lost = true");
    await release(page);
    await page.getByText("还没确认它收到，正在核对。").first().waitFor({ timeout: 5_000 });
    await page.clock.fastForward("11:00");
    await push(page, recoveryKey, read({ gate: gate("open"), hold: null }));
    await page.getByRole("button", { name: "让它接着做" }).waitFor({ timeout: 5_000 });
    await page.clock.fastForward("00:05");
    assert.equal((await sent("chat.send")).length, 0);
  });

  await t.test("releasing a stopped Session releases that stop, then says go on; what is half written stays", async t => {
    const failure = { category: "connection_lost", summary: "lost", message: "stream disconnected" };
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "failed", failure })], { session: "blocked" }),
      recovery: stopped(true) });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("打了一半的话");
    await page.getByRole("button", { name: "让它接着做" }).first().click();
    await page.getByText("可以接着做了").waitFor();
    const [command] = await sent("command.run"), [said] = await sent("chat.send");
    assert.deepEqual([command.command.type, command.command.expectedVersion, command.command.expectedCauseId], ["runtime.session.recovery.resume", 3, uuid(9)]);
    assert.equal(said.content, "接着刚才停下的地方做完。");
    assert.notEqual(said.fromBox, true);
    assert.equal(await box.inputValue(), "打了一半的话");
  });
});

test("the desktop pages: question cards, words sent, and today's stopped agents", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("what is typed on an agent's page without a click goes into the box, all of it, and chooses nothing", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下"), step(1)], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" }), here = () => box.evaluate((element: Element) => element === document.activeElement);
    await page.getByRole("region", { name: "需要你选择" }).waitFor();
    assert.equal(await here(), true, "the box has the focus from the start");
    await page.keyboard.type("2点前给我");
    assert.equal(await box.inputValue(), "2点前给我");
    // A press on what takes no typing gives the focus back, so an input method is composing there when the first key comes.
    for (const at of [page.getByText("看一下"), page.getByRole("button", { name: /跑了/ }), page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ })]) {
      await at.click();
      await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA", undefined, { timeout: 2_000 });
    }
    // And a key that still arrives elsewhere is not lost.
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.type("3好");
    assert.equal(await box.inputValue(), "2点前给我3好");
    assert.equal((await sent("command.run")).length, 0);
    await page.getByText("看一下").dblclick();
    await page.waitForTimeout(100);
    assert.notEqual(await page.evaluate(() => window.getSelection()!.toString()), "", "what is selected to be copied stays selected");
  });

  await t.test("a number key chooses only while a question's card has the focus, on its agent's page and on today's", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.waitFor();
    await page.keyboard.press("1");
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("2");
    assert.equal((await sent("command.run")).length, 0, "outside the card a number does nothing");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 3_000 });
    assert.equal((await sent("command.run"))[0].command.answer, "页头右侧");
  });

  await t.test("a request with options takes a press or a number in its card, and nothing typed into a box", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await card.waitFor();
    assert.equal(await card.getByRole("textbox").count(), 0, "no answer of one's own where the service takes only the options");
    await box.focus();
    await page.keyboard.press("1");
    await box.fill("");
    await page.keyboard.press("2");
    assert.equal((await sent("command.run")).length, 0, "a number typed into the box chooses nothing");

    await card.getByRole("button", { name: "都不合适，跟它说一句" }).click();
    await card.getByRole("textbox").fill("放到侧栏里");
    await page.keyboard.press("1");
    await page.evaluate("window.hold = true");
    await stood(page);
    await card.getByRole("button", { name: "发给它" }).click();
    await card.getByText("正在发").waitFor();
    assert.equal(await card.getByText("说给它了").count(), 0, "not said before the service has answered");
    await page.evaluate(() => { const window_ = window as any; window_.standing = { state: "refused", error: { code: "SESSION_CLOSED", message: "这个会话已经关了" } }; window_.answer({}); });
    await card.getByText("没发出去：它的对话已经关闭，不能再收消息。").waitFor();
    assert.equal(await card.getByRole("textbox").inputValue(), "放到侧栏里1", "the words are still there");
    await stood(page);
    await card.getByRole("button", { name: "发给它" }).click();
    await page.evaluate(() => { const window_ = window as any; window_.standing = { state: "applied" }; window_.answer({}); });
    await card.getByText("说给它了").waitFor();
    const [said] = await sent("chat.send");
    assert.deepEqual([said.target, said.content, typeof said.operationId], [{ sessionKey }, "关于“搜索框放哪里”：放到侧栏里1", "string"]);
    assert.equal((await sent("command.run")).length, 0, "the request stays open");

    await card.getByText("搜索框放哪里").click();
    await card.evaluate((element: HTMLElement) => element.dispatchEvent(new KeyboardEvent("keydown", { key: "2", isComposing: true, bubbles: true })));
    assert.equal((await sent("command.run")).length, 0, "a word being chosen is not a number key");
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"));
    const [command] = await sent("command.run");
    assert.deepEqual([command.command.type, command.command.answer], ["decision.request.answer", "页头右侧"]);
  });

  await t.test("an answer nobody can confirm does not leave the card stuck once the question of it is settled", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), first = card.getByRole("button", { name: /页面顶部/ });
    await page.evaluate("window.lost = true");
    await first.click();
    await card.getByText("还没确认收到，正在核对。").waitFor();
    await page.evaluate(() => (window as any).push("operations", [{ operationId: "lost-1", type: "decision.request.answer", createdAt: "", state: "unconfirmed" }]));
    assert.equal(await first.isDisabled(), true, "still being asked about");
    await page.evaluate(() => (window as any).push("operations", []));
    // Not at once: the card that goes away by itself is given its time.
    await page.waitForTimeout(3000);
    assert.equal(await first.isDisabled(), true);
    await card.getByText("还没确认收到，可以再选一次。").waitFor({ timeout: 6_000 });
    assert.equal(await first.isDisabled(), false);
    await page.evaluate("window.lost = false");
    await first.click();
    assert.equal((await sent("command.run")).length, 2);
  });

  await t.test("an answer later found to be refused opens the card again and says why, once", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), first = card.getByRole("button", { name: /页面顶部/ });
    await page.evaluate("window.lost = true");
    await first.click();
    await card.getByText("还没确认收到，正在核对。").waitFor();
    await push(page, "operations", [{ operationId: "lost-1", type: "decision.request.answer", createdAt: at(1), state: "refused", error: { code: "VERSION_CONFLICT", message: "decision request changed" } }]);
    await card.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 3_000 });
    assert.equal(await first.isDisabled(), false);
    assert.deepEqual((await sent("operation.dismiss")).map(item => item.operationId), ["lost-1"]);
  });

  await t.test("an operation found refused later is said below the page in Chinese, not in the service's English", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    await push(page, "operations", [{ operationId: "x", type: "session.message.cancel", createdAt: at(1), state: "refused", error: { code: "VERSION_CONFLICT", message: "session message changed" } }]);
    const line = page.getByRole("alert").filter({ hasText: "撤回消息没有成功" });
    await line.waitFor({ timeout: 5_000 });
    assert.match(await line.innerText(), /没有成功：情况刚变了，看一眼再试/);
    assert.doesNotMatch(await line.innerText(), /session message changed/);
  });

  await t.test("today: a stopped agent the person can set going waits for them, at the top, and in the sidebar's number", async t => {
    const { page, sent } = await open(t, dist, stoppedDay(stopped(true)));
    await toToday(page);
    const waiting = page.getByRole("region", { name: "等你" }), card = waiting.getByRole("region", { name: "开发甲停住了" });
    await card.waitFor({ timeout: 3_000 });
    await card.getByRole("heading", { name: "开发甲 停住了：连不上模型" }).waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("没有等你的事").count(), 0);
    assert.match(await page.getByRole("navigation", { name: "入口" }).innerText(), /今天\s*1/);
    // The name opens its chat.
    await card.getByRole("button", { name: "让它接着做" }).waitFor({ timeout: 3_000 });
    await stood(page);
    await card.getByRole("button", { name: "开发甲" }).click();
    await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 3_000 });
    await toToday(page);
    await card.getByRole("button", { name: "让它接着做" }).waitFor({ timeout: 3_000 });
    await stood(page);
    await card.getByRole("button", { name: "让它接着做" }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 3_000 });
    assert.equal((await sent("command.run"))[0].command.type, "runtime.session.recovery.resume");
    assert.equal((await sent("chat.send"))[0].content, "接着刚才停下的地方做完。");
  });

  await t.test("today: a stop nobody here can end, or whose reason is not read, draws no tick and says how many are stopped", async t => {
    for (const [recovery, said] of [
      [{ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "模型服务一时没有容量，会话暂停着，会自动恢复。", canRelease: false } }, "模型服务一时没有容量，它暂停着，会自动恢复。"],
      [{ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: null } }, "服务版本旧，这里没法让它接着做，请先升级服务"],
      [{ gate: gate("blocked"), hold: null, unread: true }, "没读到原因"],
    ] as const) {
      const { page } = await open(t, dist, stoppedDay(recovery));
      await toToday(page);
      await page.getByText("1 个停住了").waitFor({ timeout: 3_000 });
      await page.getByText(said).waitFor({ timeout: 3_000 });
      assert.equal(await page.getByText("没有等你的事").count(), 0);
      assert.equal(await page.getByRole("button", { name: "让它接着做" }).count(), 0);
      assert.doesNotMatch(await page.getByRole("navigation", { name: "入口" }).innerText(), /[0-9]/);
    }
  });

  await t.test("today: the number beside 正在做 is what is listed, with how many of them stand and for whom", async t => {
    const other = { id: uuid(301), title: "补一条验收", owner: uuid(101), state: "in_progress" };
    const { page } = await open(t, dist, stoppedDay({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease: false } },
      [{ id: taskId, title: "把导出改对", owner: uuid(100), state: "in_progress" }, other]));
    await toToday(page);
    const doing = page.getByRole("region", { name: "正在做" });
    await doing.getByText("把导出改对").waitFor({ timeout: 3_000 });
    assert.match(await doing.getByRole("button", { name: /把导出改对/ }).innerText(), /开发甲 · 停住了/);
    assert.match(await doing.getByRole("heading").innerText(), /正在做\s*2 件\s*开发甲停住了，其中 1 件停着/);
    assert.match(await page.getByText("1 个停住了").locator("..").innerText(), /在做\s*2/);
  });

  await t.test("what a release takes up again is what the stopped Turn began with, not the last thing put into it", async t => {
    const chat = chatOf([words("q", "把导出跑过"), step(1), words("q2", "顺便看下日志"), step(2)],
      [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
    const { page } = await open(t, dist, { chat, recovery: stopped(true) });
    await page.getByRole("region", { name: "这一轮停了" }).getByText("点了以后让它接着做「把导出跑过」。").waitFor({ timeout: 3_000 });
  });

  await t.test("words withdrawn while the agent is stopped leave a line, as they do while it is busy", async t => {
    const messageId = uuid(70);
    const held = chatOf([words("q", "看一下")], [turn()], { outgoing: [{ operationId: messageId, messageId, content: "停住后要撤回的", createdAt: at(30), state: "waiting", held: true, error: { code: "SEAT_HELD", message: "会话停住了，要放行。" } }] });
    const { page, sent } = await open(t, dist, { chat: held, resources: {
      "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { seatId: uuid(5) }, sessionId, state: "idle", sessionIds: [sessionId] }] }) } });
    // Nothing on this page sets it going, so none is asked for.
    await page.getByText("排队中：它停着").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "撤回" }).click();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "看一下")], [turn()])) });
    await page.getByText("已撤回").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("停住后要撤回的").count(), 1);
    assert.equal((await sent("chat.withdraw")).length, 1);
  });

  await t.test("answered first somewhere else: the slower side says so, and what was chosen there", async t => {
    for (const where of ["agent", "today"]) {
      const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
      if (where === "today") await toToday(page);
      await page.evaluate("window.refuse = { code: 'VERSION_CONFLICT', message: 'decision request changed' }");
      await page.getByRole("button", { name: /页头右侧/ }).click();
      await page.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 3_000 });
      await push(page, "resource:decisions", read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyExpired: [],
        recentlyAnswered: [{ id: uuid(400), title: "搜索框放哪里", answer: "页面顶部", at: new Date().toISOString(), state: "answered", sessionId }] }));
      await page.getByText("已经定了：页面顶部").waitFor({ timeout: 3_000 });
      assert.equal(await page.getByText("已经定了").count(), 1);
    }
  });

  await t.test("today: the first reading of what waits failed: what was not read is said, not the service's words", async t => {
    const { page } = await open(t, dist, { chat: chatOf([], []), resources: { "resource:decisions": { data: null, readAt: null, freshness: "failed", error: { code: "INTERNAL", message: "Internal Server Error" } } } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    await page.getByText("没读到现在有没有等你的事").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("Internal Server Error").count(), 0);
  });

  await t.test("a service that does not say whether it can be released: the chat says to upgrade it, not to press something", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: { gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: null } } });
    const card = page.getByRole("region", { name: "这一轮停了" });
    await card.getByText("服务版本旧，这里没法让它接着做，请先升级服务。").waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await page.locator("body").innerText(), /要你点|放行|会话/);
  });

  await t.test("offline, nothing is said to be going on, and Enter says why nothing was sent", async t => {
    const running = chatOf([words("q", "看一下"), { ...step(1), state: "running", durationMs: null }], [turn({ state: "running", completedAt: null })], { session: "working" });
    const { page, sent } = await open(t, dist, { chat: running });
    await page.locator("main header").getByRole("button", { name: /正在运行/ }).waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: at(1) });
    await page.locator("main header").getByRole("button", { name: "离线" }).waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await page.getByRole("main").innerText(), /正在|运行中/);
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("接上再说");
    await box.press("Enter");
    await page.getByText("离线，这句还没发，留在框里。接上以后再按回车。").waitFor({ timeout: 3_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await box.inputValue(), "接上再说");
    await push(page, "link", { state: "online", chat: true });
    await page.getByText("离线，这句还没发").waitFor({ state: "detached", timeout: 3_000 });
  });

  await t.test("words just sent are not said to be queued, and stand above the steps of the Turn they begin", async t => {
    const messageId = uuid(71), going = { operationId: messageId, messageId, content: "看一下导出", createdAt: at(30), state: "waiting", error: null };
    const before = [words("q", "看一下"), step(1)];
    const { page } = await open(t, dist, { chat: chatOf(before, [turn()]) });
    await page.getByText("看一下", { exact: true }).waitFor();
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(before, [turn()], { outgoing: [going] })) });
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([...before, { ...step(2, "t2"), state: "running", durationMs: null }],
      [turn(), turn({ id: "t2", state: "running", startedAt: at(31), completedAt: null })], { outgoing: [going], session: "working" })) });
    // While the Turn runs nothing says whose it is; its origin is read with the record.
    await page.getByText("step 2").first().waitFor({ timeout: 3_000 });
    const top = async (text: string) => (await page.getByRole("main").getByText(text, { exact: true }).last().boundingBox())!.y;
    assert.ok(await top("看一下导出") < await top("step 2"), "above the Turn it began, where the record will have it");
    // The Turn is under way: nothing is said of these words any more, however long it takes.
    await page.waitForTimeout(2_500);
    assert.equal(await page.getByText("排队中").count(), 0);
    assert.equal(await page.getByRole("button", { name: "撤回" }).count(), 0);
    // The service says why it waits: now it is queued.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(before, [turn()], { outgoing: [{ ...going, queued: true, error: { code: "SESSION_BUSY", message: "x" } }] })) });
    await page.getByText("排队中：对方正忙").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 3_000 });
  });

  await t.test("a saved message is queued only when it is known to wait", async t => {
    const saved = { ...words("message:" + uuid(72), "等这一轮"), state: "pending", turnId: null, occurredAt: at(5) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下"), saved], [turn()]) });
    await page.getByText("正在发").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("排队中").count(), 0);
    await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([words("q", "看一下"), step(1), saved], [turn({ state: "running", completedAt: null })], { session: "working" })) });
    await page.getByText("排队中").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 3_000 });
  });

  await t.test("the team that could not be read is said as that, not in the service's words", async t => {
    const { page } = await open(t, dist, {});
    await push(page, "resource:team", { data: null, readAt: null, freshness: "failed", error: { code: "INTERNAL", message: "写操作请保留原操作 ID 并查询记录。" } });
    await page.getByRole("complementary", { name: "项目导航" }).getByText("团队没读到").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("操作 ID").count(), 0);
  });
});

test("the desktop pages: keys in the chat, what could not be read, and what stays on 今天", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("after a press on the chat, the keys that scroll do, and only typing goes to the box", async t => {
    const many = Array.from({ length: 40 }, (_, n) => words(`w${n}`, `第 ${n} 句`));
    const { page } = await open(t, dist, { chat: chatOf(many, [turn()]) });
    const list = page.getByRole("region", { name: "对话" }), box = page.getByRole("textbox", { name: "给开发甲发消息" });
    const top = () => list.evaluate((element: HTMLElement) => element.scrollTop);
    await page.getByText("第 39 句").waitFor();
    for (const key of ["PageUp", "ArrowUp", "Shift+Space"]) {
      const body = await list.boundingBox();
      await page.mouse.click(body!.x + 8, body!.y + body!.height / 2);
      // The scroll of the key before is over: a reading taken in the middle of it says nothing.
      await page.waitForTimeout(400);
      const before = await top();
      await page.keyboard.press(key);
      await page.waitForTimeout(150);
      assert.ok(await top() < before, `${key} scrolls up`);
    }
    const before = await top();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    assert.ok(await top() > before, "Space scrolls down");
    assert.equal(await box.inputValue(), "");
    await page.keyboard.type("ni hao");
    assert.equal(await box.inputValue(), "ni hao", "typing goes to the box, spaces and all");
    // And there the keys are the box's again.
    const held = await top();
    await page.keyboard.press("Space");
    assert.equal(await box.inputValue(), "ni hao ");
    assert.equal(await top(), held);
  });

  await t.test("what waits behind a stop nobody here can end asks for no button there is not", async t => {
    const saved = { ...words("message:" + uuid(76), "排着的话"), state: "pending", turnId: null, occurredAt: at(5), blockedCode: "SESSION_BLOCKED", blockedReason: "会话停住了，要放行。" };
    const going = { operationId: uuid(77), messageId: uuid(77), content: "又一句", createdAt: at(30), state: "waiting", error: { code: "SESSION_BLOCKED", message: "会话停住了，要放行。" }, queued: true };
    const chat = { ...failedChat(), outgoing: [going] };
    chat.segments[0]!.entries.push(saved);
    const { page } = await open(t, dist, { chat, recovery: { gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: null } } });
    await page.getByText("排队中：它停着").first().waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("排队中：它停着").count(), 2);
    assert.doesNotMatch(await page.getByRole("main").innerText(), /要你点/);
  });

  await t.test("the open project's row in the menu gives the number beside 今天, another project's the one counted for it", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const here = "a".repeat(32), there = "b".repeat(32), space = (id: string, projectTitle: string) => ({ id, origin: "http://127.0.0.1", projectId: uuid(1), projectTitle, actorId: "owner" });
    await push(page, "app", { spaces: [space(here, "示例项目"), space(there, "另一个项目")], currentId: here, waiting: { [here]: 9, [there]: 4 }, notice: null, storage: null });
    assert.match(await page.getByRole("navigation", { name: "入口" }).innerText(), /今天\s*1/);
    await page.getByRole("button", { name: "示例项目" }).click();
    await page.getByRole("menuitem", { name: /示例项目.*1 件等你/ }).waitFor({ timeout: 3_000 });
    await page.getByRole("menuitem", { name: /另一个项目.*4 件等你/ }).waitFor({ timeout: 3_000 });
  });

  await t.test("with what waits not read, the sidebar gives no number for it, and offline the chat says it cannot tell", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const entries = page.getByRole("navigation", { name: "入口" });
    assert.match(await entries.innerText(), /今天\s*1/);
    await push(page, "resource:decisions", { ...decided([]), freshness: "failed" });
    await page.getByText("没读到它有没有在问你").waitFor({ timeout: 3_000 });
    await push(page, "resource:decisions", { ...decided([request(["页面顶部", "页头右侧"])]), freshness: "failed" });
    assert.doesNotMatch(await entries.innerText(), /[0-9]/);
    await push(page, "link", { state: "offline", chat: false });
    await page.getByText("离线，看不到它有没有新的事要你定").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByText("没读到它有没有在问你").count(), 0);
  });

  await t.test("today: more than three answered today are folded, and do not push the work down", async t => {
    const said = Array.from({ length: 5 }, (_, n) => ({ id: uuid(600 + n), title: `定过的第 ${n + 1} 件`, answer: "要", at: new Date().toISOString(), state: "answered", sessionId }));
    const { page } = await open(t, dist, { chat: chatOf([], []), resources: { "resource:decisions": read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: said, recentlyExpired: [] }) } });
    await toToday(page);
    const block = page.getByRole("region", { name: "今天定过的" });
    await block.getByText("定过的第 3 件").waitFor({ timeout: 3_000 });
    assert.equal(await block.getByRole("listitem").count(), 3);
    assert.match(await block.getByRole("heading").innerText(), /5 件/);
    await block.getByRole("button", { name: "还有 2 件" }).click();
    assert.equal(await block.getByRole("listitem").count(), 5);
  });

  await t.test("a picture is called what its author wrote, never its file name", async t => {
    const picture = (name: string, n: number) => ({ mediaId: uuid(80 + n), kind: "image", state: "stored", name, width: 100, height: 200, byteSize: 10, reason: null });
    const said = { ...words("a", "各一张：\n\n![修改前](before.png) ![](shot-2.png)"), role: "assistant", author: { kind: "agent", id: "a", label: "开发甲" }, media: [picture("before.png", 1), picture("shot-2.png", 2)] };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "发图"), said], [turn()]) });
    const main = page.getByRole("main");
    await main.getByRole("figure").first().waitFor({ timeout: 3_000 });
    assert.deepEqual(await main.getByRole("figure").allInnerTexts().then(all => all.map(text => /修改前/.test(text))), [true, false]);
    assert.doesNotMatch(await main.innerHTML(), /\.png/);
  });

  await t.test("signing out says whom unsent words are to, and which project goes with it", async t => {
    const { page, sent } = await open(t, dist, {});
    await page.evaluate(`window.signOut = { signedOut: false, unsent: 1, unreadable: false, with: ["开发甲"], others: ["另一个项目"] }`);
    await page.getByRole("button", { name: /项目所有者|owner/ }).click();
    await page.getByRole("menuitem", { name: "退出登录" }).click();
    await page.getByText("跟开发甲说的话没发出去，或不知道发到没有，一共 1 段。退出后都会删掉。「另一个项目」用的是同一个登录，也会一起退出。").waitFor({ timeout: 3_000 });
    await page.getByRole("button", { name: "取消" }).click();
    assert.equal((await sent("account.logout")).length, 1);
  });

  await t.test("today: the rest of a long list opens where it is, and only what comes into view is read", async t => {
    const tasks = Array.from({ length: 300 }, (_, n) => ({ id: uuid(1000 + n), title: `事项 ${n + 1}`, state: "in_progress", owner: uuid(100), updatedAt: at(1), createdAt: at(1) }));
    const finished = Array.from({ length: 30 }, (_, n) => ({ ...tasks[n]!, id: uuid(2000 + n), title: `办完 ${n + 1}`, state: "done" }));
    const day = await (async () => { const { page } = await open(t, dist, {}); return page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())); })();
    const { page } = await open(t, dist, { resources: { "resource:openWork": read({ tasks, more: false }), "resource:closings": read({ day, tasks: finished, more: false }) } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    const doing = page.getByRole("region", { name: "正在做" }), done = page.getByRole("region", { name: "今天办完的" });
    await doing.getByRole("button", { name: "还有 292 件" }).click();
    await doing.getByText("事项 300", { exact: true }).waitFor({ timeout: 3_000 });
    const asked = () => page.evaluate(() => new Set((window as any).subscribed.filter((key: string) => key.startsWith("resource:task:"))).size);
    assert.ok(await asked() < 100, `read ${await asked()} of 330`);
    await doing.getByText("事项 300", { exact: true }).scrollIntoViewIfNeeded();
    await page.waitForFunction((key: string) => (window as any).subscribed.includes(key), `resource:task:${uuid(1299)}`, { timeout: 3_000 });
    await done.getByRole("button", { name: "还有 6 件" }).click();
    await done.getByText("办完 30", { exact: true }).waitFor({ timeout: 3_000 });
    await doing.getByRole("button", { name: "收起" }).click();
    assert.equal(await doing.getByRole("listitem").count(), 8);
  });

  await t.test("today: many Tasks answering one message after another, as after a restart, stay within React's limits", async t => {
    const task = (n: number, state: string) => ({ id: uuid(3000 + n), title: `重读 ${n + 1}`, state, owner: uuid(100), updatedAt: at(1), createdAt: at(1) });
    const doing = Array.from({ length: 8 }, (_, n) => task(n, "in_progress")), finished = Array.from({ length: 24 }, (_, n) => task(8 + n, "done"));
    const day = await (async () => { const { page } = await open(t, dist, {}); return page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date())); })();
    const { page } = await open(t, dist, { resources: { "resource:openWork": read({ tasks: doing, more: false }), "resource:closings": read({ day, tasks: finished, more: false }) } });
    await toToday(page);
    await page.waitForFunction(() => new Set((window as any).subscribed.filter((key: string) => key.startsWith("resource:task:"))).size === 32, undefined, { timeout: 3_000 });
    const messages = ["checking", "current"].flatMap(freshness => [...doing, ...finished].map(item => [`resource:task:${item.id}`,
      { data: { task: item, revision: { id: "r1" }, proposal: null, deliveries: [], observations: [], closures: [], personalHandoff: null }, readAt: at(1), freshness, error: null }]));
    // Each in its own turn of the page, with the drawing between them and nothing else: as messages queued from the main process are.
    await page.evaluate(async (queued: Array<[string, unknown]>) => {
      for (const [key, message] of queued) { (window as any).push(key, message); await new Promise<void>(resolve => queueMicrotask(resolve)); }
    }, messages);
    await page.getByRole("region", { name: "今天办完的" }).getByText("重读 9", { exact: true }).waitFor({ timeout: 3_000 });
  });

  await t.test("words just sent stay at the end when the new Turn is something else's, or began before them", async t => {
    const messageId = uuid(73), going = { operationId: messageId, messageId, content: "看一下导出", createdAt: at(30), state: "waiting", error: null };
    const before = [words("q", "看一下"), step(1)];
    for (const other of [{ startedAt: at(31), origin: { kind: "run", id: uuid(90), taskId: null, taskRevisionId: null, initiatingActorId: null } }, { startedAt: at(20), origin: null }]) {
      const { page } = await open(t, dist, { chat: chatOf(before, [turn()]) });
      await page.getByText("看一下", { exact: true }).waitFor();
      await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf(before, [turn()], { outgoing: [going] })) });
      await push(page, "chat", { kind: "snapshot", snapshot: read(chatOf([...before, { ...step(2, "t2"), state: "running", durationMs: null }],
        [turn(), turn({ id: "t2", state: "running", completedAt: null, ...other })], { outgoing: [going], session: "working" })) });
      const top = async (text: string) => (await page.getByRole("main").getByText(text, { exact: true }).last().boundingBox())!.y;
      await page.getByText("step 2").first().waitFor({ timeout: 3_000 });
      assert.ok(await top("看一下导出") > await top("step 2"), JSON.stringify(other));
    }
  });

  await t.test("words that wait with no reason said can be taken back after a moment", async t => {
    const messageId = uuid(74), going = { operationId: messageId, messageId, content: "等一下再看", createdAt: at(30), state: "waiting", error: null };
    const saved = { ...words("message:" + uuid(75), "记录里的那句"), state: "pending", turnId: null, occurredAt: at(5) };
    for (const chat of [chatOf([words("q", "看一下")], [turn()], { outgoing: [going] }), chatOf([words("q", "看一下"), saved], [turn()])]) {
      const { page } = await open(t, dist, { chat });
      await page.getByText("正在发").waitFor({ timeout: 3_000 });
      assert.equal(await page.getByRole("button", { name: "撤回" }).count(), 0);
      await page.getByRole("button", { name: "撤回" }).waitFor({ timeout: 4_000 });
      assert.equal(await page.getByText("正在发").count(), 0);
      await page.getByText("排队中").waitFor({ timeout: 1_000 });
    }
  });

  await t.test("today and the chat: a reading from before the stop does not say it is over", async t => {
    const old = { gate: gate("open"), hold: null };
    for (const freshness of ["checking", "failed", "saved"]) {
      const recovery = { data: old, readAt: at(1), freshness, error: null };
      const day = stoppedDay(null);
      const { page } = await open(t, dist, { ...day, resources: { ...day.resources, [`resource:recovery:${sessionId}`]: recovery } });
      // In its chat: it is stopped, and nothing is offered on an old reading.
      await page.getByText("开发甲停住了。现在发的话先排着。").waitFor({ timeout: 3_000 });
      assert.equal(await page.getByRole("button", { name: "让它接着做" }).count(), 0);
      await toToday(page);
      await page.getByText("1 个停住了").waitFor({ timeout: 3_000 });
      await page.getByText("没读到原因").waitFor({ timeout: 3_000 });
      assert.equal(await page.getByText("没有等你的事").count(), 0);
      assert.match(await page.getByRole("region", { name: "正在做" }).getByRole("button", { name: /把导出改对/ }).innerText(), /开发甲 · 停住了/);
      // Read now, and nothing holds it any more.
      await push(page, `resource:recovery:${sessionId}`, read(old));
      await page.getByText("1 个停住了").waitFor({ state: "detached", timeout: 3_000 });
    }
  });

  await t.test("offline, no state word says an agent is running", async t => {
    const member = { id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "working", sessionIds: [sessionId] };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:team": read({ members: [member] }),
      "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) } });
    const team = page.getByRole("navigation", { name: "团队" });
    await team.getByText("运行中").waitFor({ timeout: 3_000 });
    await push(page, "link", { state: "offline", since: at(1) });
    await team.getByText("离线").waitFor({ timeout: 3_000 });
    assert.equal(await team.getByText("运行中").count(), 0);
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click();
    await page.getByRole("region", { name: "正在做" }).waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await page.locator("#root").innerText(), /运行中/);
  });

  await t.test("an answer the system filled in is not told as somebody's choice", async t => {
    const question = { id: uuid(500), sessionId, version: 1, turnId: "t1", itemId: null, questions: [{ id: "where", header: "", question: "搜索框放哪里", isOther: false, options: [{ label: "页面顶部", description: "" }, { label: "页头右侧", description: "" }] }],
      isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn({ state: "running", completedAt: null })], { session: "working" }),
      resources: { "resource:decisions": read({ items: [], observedAt: at(59), sessionQuestions: [question], recentlyAnswered: [], recentlyExpired: [] }), [`resource:inputs:${sessionId}`]: read([question]) } });
    await page.evaluate("window.refuse = { code: 'VERSION_CONFLICT', message: 'changed' }");
    await page.getByRole("button", { name: /页头右侧/ }).click();
    await page.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 3_000 });
    await push(page, `resource:inputs:${sessionId}`, read([{ ...question, state: "answered", response: { operationId: uuid(501), actorId: "system", by: "answer_timeout", savedAt: new Date().toISOString(), answers: { where: ["页面顶部"] } } }]));
    await page.waitForTimeout(500);
    assert.equal(await page.getByText("已经定了").count(), 0);
  });

  await t.test("today: what could not be read is said, and no number is given for it", async t => {
    const failed = { data: null, readAt: null, freshness: "failed", error: { code: "FORBIDDEN", message: "不能读。" } };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]),
      resources: { "resource:openWork": failed, "resource:closings": failed, "resource:goals": failed } });
    await page.getByRole("button", { name: "今天" }).click();
    await page.getByText("没有等你的事").waitFor();
    for (const name of ["正在做", "今天办完的", "目标"]) await page.getByRole("region", { name }).getByText("没读到").waitFor({ timeout: 5_000 });
    const counted = await page.locator("dl").innerText();
    assert.equal(counted.includes("在做") || counted.includes("今天办完"), false, counted);
  });

  await t.test("today: an old copy is never taken for \"nothing waits\"", async t => {
    const none = { items: [], observedAt: at(59), sessionQuestions: [], recentlyExpired: [] };
    const failed = { data: none, readAt: at(1), freshness: "failed", error: { code: "INTERNAL", message: "读不到。" } };
    const task = { id: taskId, title: "导出对账单", state: "in_progress", owner: uuid(100), updatedAt: at(1), createdAt: at(1) };
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]),
      resources: { "resource:decisions": failed, "resource:openWork": { ...failed, data: { tasks: [], more: false } }, "resource:closings": { ...failed, data: { day: "2026-01-01", tasks: [task], more: false } } },
      clock: "2026-01-01T15:58:00Z" });
    await page.getByRole("status").filter({ hasText: "没读到它有没有在问你" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "今天" }).click();
    await page.getByText("没读到现在有没有等你的事").waitFor({ timeout: 5_000 });
    // Being tried again says nothing new.
    await push(page, "resource:decisions", { ...failed, freshness: "checking", error: null });
    await page.waitForTimeout(200);
    assert.equal(await page.getByText("没有等你的事", { exact: true }).count(), 0);
    for (const name of ["正在做", "今天办完的"]) await page.getByRole("region", { name }).getByText("没读到最新的").waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("还有更多").count(), 0);

    // Read at last, by a service that does not say what was answered: the check, and no number it does not have.
    await push(page, "resource:decisions", read(none));
    await page.getByText("没有等你的事", { exact: true }).waitFor({ timeout: 5_000 });
    assert.equal((await page.locator("dl").innerText()).includes("今天定过"), false);

    // The day turns without a connection: the block of what got done stays and says it was not read.
    await push(page, "link", { state: "offline" });
    await push(page, "resource:closings", { data: { day: "2026-01-01", tasks: [task], more: false }, readAt: at(1), freshness: "saved", error: null });
    await page.clock.fastForward("03:00");
    await page.getByRole("region", { name: "今天办完的" }).getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("what was answered on the Today page stays there for that day only", async t => {
    // A minute before midnight in the project's zone.
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])], clock: "2026-01-01T15:59:00Z" });
    await page.getByRole("button", { name: "今天" }).click();
    await stood(page);
    await page.getByRole("button", { name: /页面顶部/ }).click();
    await page.evaluate((snapshot: unknown) => (window as any).push("resource:decisions", snapshot), read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] }));
    await page.mouse.move(5, 5);
    const line = page.getByRole("region", { name: "今天定过的" }).getByRole("listitem").filter({ hasText: "搜索框放哪里" });
    await line.waitFor();
    await page.clock.fastForward("02:00");
    await line.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("a refused answer is said in Chinese and the number keys still choose", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.waitFor();
    await page.evaluate("window.refuse = { code: 'VERSION_CONFLICT', message: 'decision request changed' }");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    await card.getByText("情况刚变了，看一眼再试").waitFor({ timeout: 5_000 });
    await page.evaluate("window.refuse = { code: 'SOMETHING_NEW', message: 'nope' }");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await card.getByText("服务没有收").waitFor({ timeout: 5_000 });
    assert.equal((await sent("command.run")).length, 2);
  });

  await t.test("names rather than identity codes, a list that starts where it says, and a link that cannot open says so", async t => {
    const worker = "worker-00000000-0000-4000-8000-000000000999";
    const told = { ...words("w", "接着做"), author: { kind: "actor", id: worker, label: worker } };
    const answer = { id: "a", turnId: "t1", nativeItemId: "a", kind: "message", role: "assistant", phase: "final_answer", state: "completed", body: "3. 第三步\n4. 第四步\n\n[旧地址](http://example.com/x)", occurredAt: at(1), origin: null, clientId: null, author: { kind: "session", id: sessionId, label: "开发甲" }, freshness: "persisted", truncated: false };
    // Busy, so the choice between cutting in and waiting is offered.
    const chat = chatOf([told, answer], [turn()], { session: "working" });
    chat.segments[0] = { ...chat.segments[0]!, handover: { at: at(0), by: worker, reason: "换班" } as never };
    const { page } = await open(t, dist, { chat });
    await page.getByRole("region", { name: "一个智能体 发来" }).waitFor({ timeout: 5_000 });
    await page.getByRole("separator").getByText("一个智能体：换班").waitFor({ timeout: 5_000 });
    assert.equal((await page.locator("body").innerText()).includes("worker-"), false);
    assert.equal(await page.locator("ol").getAttribute("start"), "3");
    await page.getByRole("link", { name: "旧地址" }).click();
    await page.getByRole("alert").filter({ hasText: "打不开" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: /忙的时候/ }).click();
    assert.equal((await page.getByRole("menu").innerText()).replace(/\s+/g, " ").trim(), "马上告诉它 排在后面");
  });

  await t.test("a request without options is answered in words", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request([])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.getByRole("textbox").fill("先放顶部");
    await card.getByRole("button", { name: "回答" }).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"));
    assert.equal((await sent("command.run"))[0].command.answer, "先放顶部");
  });

  await t.test("reading further up goes on although the same card stays on top", async t => {
    const origin = { kind: "message", id: "m", taskId, taskRevisionId: "rev" }, steps = (from: number) => Array.from({ length: 40 }, (_, n) => step(from + n));
    const { page, sent } = await open(t, dist, { chat: chatOf(steps(200), [turn({ origin })], { older: "more" }) });
    const asked = (times: number) => page.waitForFunction((count: number) => (window as any).sent.filter(([name]: [string]) => name === "chat.older").length >= count, times, { timeout: 5_000 });
    await asked(1);
    for (const from of [160, 120]) {
      await page.evaluate((patch: unknown) => (window as any).push("chat", patch), { kind: "patches", patches: [{ op: "view", set: { older: "loading" } }] });
      await page.getByText("正在读更早的").waitFor();
      await page.evaluate((patch: unknown) => (window as any).push("chat", patch), { kind: "patches", patches: [{ op: "older", sessionKey, entries: steps(from) }, { op: "view", set: { older: "more" } }] });
      await asked(from === 160 ? 2 : 3);
    }
    // The next stretch comes without the page ever having been told it was being read.
    await page.evaluate((patch: unknown) => (window as any).push("chat", patch), { kind: "patches", patches: [{ op: "older", sessionKey, entries: steps(80) }] });
    await asked(4);
    assert.equal((await sent("chat.older")).length, 4, "once for each time there is more");
    // Up there, the main process is told to keep all of it; back at the end, that it may let go again.
  });

  await t.test("away from the end, the main process is told to keep all of the chat; back at it, not", async t => {
    const { page } = await open(t, dist, { chat: chatOf(Array.from({ length: 60 }, (_, n) => words(`w${n}`, `第 ${n} 句`)), [turn()]) });
    const told = (away: boolean) => page.waitForFunction((wanted: boolean) => (window as any).sent.filter(([name]: [string]) => name === "chat.away").at(-1)?.[1].away === wanted, away, { timeout: 5_000 });
    await told(false);
    await page.getByRole("region", { name: "对话" }).hover();
    await page.mouse.wheel(0, -2000);
    await told(true);
    await page.getByRole("button", { name: "回到最新" }).click();
    await told(false);
  });
});

test("a press on the desktop pages chooses only what was aimed at", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  // By where the pointer is, as a hand does it: a press by element would follow the element wherever it went.
  const spot = async (locator: any) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  const asks = (n: number) => ({ ...request(["要", "不要"]), id: uuid(400 + n), title: `第 ${n} 件要定的事`, detail: `第 ${n} 件要定的事` });

  await t.test("today: a second press meant for the card that was answered chooses nothing, and its line stays while the pointer is there", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3)] });
    await toToday(page);
    const first = page.getByRole("region", { name: "需要你选择" }).filter({ hasText: "第 1 件" });
    await first.waitFor();
    await stood(page);
    const [x, y] = await spot(first.getByRole("button", { name: "要" }).first());
    await page.mouse.click(x, y);
    await push(page, "resource:decisions", decided([asks(2), asks(3)]));
    await page.waitForTimeout(200);
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    assert.equal((await sent("command.run")).length, 1);
    const line = page.locator("[data-kept]").filter({ hasText: "第 1 件要定的事：要" });
    await page.waitForTimeout(2_300);
    assert.equal(await line.count(), 1, "the pointer is still on it");
    await page.mouse.move(5, 5);
    await line.waitFor({ state: "detached", timeout: 3_000 });
    await page.getByRole("region", { name: "今天定过的" }).getByText("第 1 件要定的事").waitFor({ timeout: 1_000 });
  });

  await t.test("today: a second press on 让它接着做 does not set another agent going", async t => {
    const other = uuid(201), member = (id: string, name: string, session: string, state: string) =>
      ({ id, name, roleId: uuid(100), chat: { sessionKey }, sessionId: session, state, sessionIds: [session] });
    const team = (first: string) => read({ members: [member("m1", "开发甲", sessionId, first), member("m2", "开发乙", other, "blocked")] });
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { "resource:team": team("blocked"),
      [`resource:recovery:${other}`]: read(stopped(true)), "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) } });
    await toToday(page);
    const card = page.getByRole("region", { name: "开发甲停住了" });
    await page.getByRole("region", { name: "开发乙停住了" }).waitFor();
    await card.getByRole("button", { name: "让它接着做" }).waitFor();
    await page.waitForTimeout(700);
    const [x, y] = await spot(card.getByRole("button", { name: "让它接着做" }));
    await page.mouse.click(x, y);
    await push(page, "resource:team", team("idle"));
    await page.waitForTimeout(200);
    await page.mouse.click(x, y);
    await page.waitForTimeout(400);
    assert.deepEqual((await sent("command.run")).map(item => item.command.sessionId), [sessionId]);
    const line = page.locator("[data-kept]").filter({ hasText: "开发甲接着做了" });
    await line.waitFor({ timeout: 1_000 });
    await page.mouse.move(5, 5);
    await line.waitFor({ state: "detached", timeout: 4_000 });
    await page.getByRole("region", { name: "今天定过的" }).getByRole("listitem").filter({ hasText: "开发甲" }).filter({ hasText: "接着做了" }).waitFor({ timeout: 1_000 });
  });

  await t.test("today: a card that was just moved down by another takes no press for a moment", async t => {
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), decisions: [asks(1)], resources: {
      "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) } });
    await toToday(page);
    const yes = page.getByRole("region", { name: "需要你选择" }).getByRole("button", { name: "要" }).first();
    await yes.waitFor();
    await page.waitForTimeout(700);
    const before = await spot(yes);
    await push(page, "resource:team", read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }));
    await page.getByRole("region", { name: "开发甲停住了" }).waitFor();
    const [x, y] = await spot(yes);
    assert.ok(y > before[1] + 40, "it was moved down");
    await page.mouse.click(x, y);
    await page.waitForTimeout(300);
    assert.equal((await sent("command.run")).length, 0);
    await stood(page);
    await page.mouse.click(...(await spot(yes)));
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 2_000 });
  });

  await t.test("a number in a card only marks a choice: Enter takes it, and more typing takes the number into the box", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" }), box = page.getByRole("textbox", { name: "给开发甲发消息" }), second = card.getByRole("button", { name: /页头右侧/ });
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.waitForTimeout(200);
    assert.equal(await second.getAttribute("aria-pressed"), "true");
    assert.equal((await sent("command.run")).length, 0, "not before Enter");
    // Latin keys, as they arrive with the focus on a card: no input method composes there.
    await page.keyboard.type("ge");
    assert.equal(await box.inputValue(), "2ge");
    assert.equal(await second.getAttribute("aria-pressed"), "false");
    await box.fill("");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("1");
    await page.keyboard.press("2");
    await page.keyboard.press("Space");
    assert.equal(await box.inputValue(), "12 ");
    await box.fill("");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("7");
    assert.equal(await box.inputValue(), "7", "no such choice: it is words");
    await box.fill("");
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("1");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    assert.equal((await sent("command.run")).length, 0, "taken back");
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 3_000 });
    assert.equal((await sent("command.run"))[0].command.answer, "页头右侧");
    assert.equal((await sent("chat.send")).length, 0);
  });

  // The card is pressed and no answer comes back; what it asked about then leaves the list.
  const pressedUnanswered = async (t: TestContext, mode: "lost" | "slow") => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    await toToday(page);
    await page.evaluate(`window.${mode} = true`);
    await page.getByRole("button", { name: /页面顶部/ }).click();
    return page;
  };
  const said = (answer: string) => ({ ...decided([]), data: { ...decided([]).data, recentlyAnswered: [{ id: uuid(400), title: "搜索框放哪里", answer, at: new Date().toISOString(), state: "answered", sessionId }] } });
  const text = (page: any) => page.locator("main").innerText();

  await t.test("today: an answer nobody confirmed is not said to be what was chosen", async t => {
    // Somebody else answered the other way first.
    const page = await pressedUnanswered(t, "lost");
    await push(page, "resource:decisions", said("页头右侧"));
    await page.locator("[data-kept]").filter({ hasText: "已经定了：页头右侧" }).waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await text(page), /定了：页面顶部|搜索框放哪里：页面顶部/);
    await page.mouse.move(5, 5);
    await page.locator("[data-kept]").waitFor({ state: "detached", timeout: 4_000 });
    const after = page.getByRole("region", { name: "今天定过的" });
    await after.getByText("页头右侧").waitFor({ timeout: 3_000 });
    assert.doesNotMatch(await text(page), /页面顶部/);
    // Withdrawn, or run out: nothing says what was chosen, so nothing is said to have been.
    const gone = await pressedUnanswered(t, "lost");
    await push(gone, "resource:decisions", decided([]));
    await gone.locator("[data-kept]").filter({ hasText: "已经不在了" }).waitFor({ timeout: 3_000 });
    await gone.mouse.move(5, 5);
    await gone.locator("[data-kept]").waitFor({ state: "detached", timeout: 4_000 });
    assert.doesNotMatch(await text(gone), /定了|页面顶部/);
  });

  await t.test("today: the list can hear of an answer before the press does, and the press still has its line", async t => {
    const page = await pressedUnanswered(t, "slow");
    await push(page, "resource:decisions", said("页面顶部"));
    await page.locator("[data-kept]").filter({ hasText: "已经定了：页面顶部" }).waitFor({ timeout: 3_000 });
    await page.evaluate(`window.answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() })`);
    await page.locator("[data-kept]").filter({ hasText: /^搜索框放哪里：页面顶部$/ }).waitFor({ timeout: 3_000 });
  });

  await t.test("today: a release nobody confirmed says went on only when it is read to be so", async t => {
    for (const [members, line] of [
      [[], "已经不在了"],
      [[{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "working", sessionIds: [sessionId] }], "开发甲接着做了"],
    ] as const) {
      const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }),
        "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "blocked", sessionIds: [sessionId] }] }) } });
      await toToday(page);
      const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "让它接着做" });
      await release.waitFor();
      await stood(page);
      await page.evaluate("window.lost = true");
      await release.click();
      await push(page, "resource:team", read({ members }));
      await page.locator("[data-kept]").filter({ hasText: line }).waitFor({ timeout: 3_000 });
      if (line === "已经不在了") assert.doesNotMatch(await text(page), /接着做了/);
    }
  });

  await t.test("a card that takes no press yet looks it", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    await push(page, "resource:decisions", decided([request(["页面顶部", "页头右侧"])]));
    const option = page.getByRole("button", { name: /页面顶部/ });
    await option.waitFor();
    const faded = () => option.evaluate((element: Element) => Number(getComputedStyle(element).opacity));
    assert.ok(await faded() < 0.8, "faded while it takes nothing");
    await stood(page);
    await page.waitForTimeout(250);
    assert.equal(await faded(), 1);
  });

  await t.test("a press on a button in the chat is not reading it: Enter still sends", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下"), step(1)], [turn()]) });
    const box = page.getByRole("textbox", { name: "给开发甲发消息" });
    await box.fill("打好的一句");
    await page.getByRole("button", { name: /跑了/ }).click();
    await page.waitForTimeout(100);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 2_000 });
    assert.equal((await sent("chat.send")).length, 1);
  });

  await t.test("after a number, a button reached by Tab still takes Space, and the number goes nowhere", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 2_000 });
    assert.equal((await sent("command.run"))[0].command.answer, "页面顶部");
    assert.equal(await page.getByRole("textbox", { name: "给开发甲发消息" }).inputValue(), "");
  });

  await t.test("offline, a number and Enter send nothing and show nothing as chosen", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [request(["页面顶部", "页头右侧"])] });
    const card = page.getByRole("region", { name: "需要你选择" });
    await push(page, "link", { state: "offline", chat: false });
    await card.getByText("离线，接上以后才能选").waitFor();
    await card.getByText("搜索框放哪里").click();
    await page.keyboard.press("2");
    await page.keyboard.press("Enter");
    await card.getByText("离线，还没送出").waitFor({ timeout: 2_000 });
    assert.equal(await card.locator('[aria-pressed="true"]').count(), 0);
    assert.equal((await sent("command.run")).length, 0);
    await push(page, "link", { state: "online", chat: true });
    await card.getByText("离线，还没送出").waitFor({ state: "detached", timeout: 2_000 });
    assert.equal(await card.locator('[aria-pressed="true"]').count(), 0);
  });

  // By real coordinates: what the hand aims at is what it gets, for as long as it stays among the cards.
  const quiet = { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) };
  const asked = (page: any, n: number) => page.getByRole("region", { name: "需要你选择" }).filter({ hasText: `第 ${n} 件` });
  const yesOf = (page: any, n: number) => asked(page, n).getByRole("button", { name: "要" }).first();
  const answeredIds = async (sent: (name: string) => Promise<any[]>) => (await sent("command.run")).map(item => item.command.requestId);
  const three = async (t: TestContext, width: number) => {
    const found = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3)], resources: quiet });
    await found.page.setViewportSize({ width, height: 800 });
    await toToday(found.page);
    await asked(found.page, 2).waitFor();
    await stood(found.page);
    return found;
  };

  for (const [name, width] of [["side by side", 1280], ["in one column", 900]] as const) {
    await t.test(`today, ${name}: the first answered, a wait, then over to the second: the second is what is answered`, async t => {
      const { page, sent } = await three(t, width);
      const second = await spot(yesOf(page, 2));
      await page.mouse.click(...await spot(yesOf(page, 1)));
      await push(page, "resource:decisions", decided([asks(2), asks(3)]));
      await page.waitForTimeout(3_000);
      await page.mouse.move(...second, { steps: 8 });
      await page.waitForTimeout(700);
      await page.mouse.click(...second);
      await page.waitForTimeout(300);
      assert.deepEqual(await answeredIds(sent), [uuid(401), uuid(402)]);
    });
  }

  await t.test("today: a stop that arrives while the person is among the cards comes last, and moves none of them", async t => {
    const member = (state: string) => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state, sessionIds: [sessionId] }] });
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), decisions: [asks(1), asks(2), asks(3)], resources: { ...quiet, "resource:team": member("idle") } });
    await toToday(page);
    await asked(page, 1).waitFor();
    await stood(page);
    const first = await spot(yesOf(page, 1));
    await page.mouse.move(...first);
    await push(page, "resource:team", member("blocked"));
    const release = page.getByRole("region", { name: "开发甲停住了" });
    await release.waitFor();
    await page.waitForTimeout(1_200);
    assert.ok((await release.boundingBox())!.y > (await asked(page, 2).boundingBox())!.y, "the new card is below what was there");
    await page.mouse.click(...first);
    await page.waitForTimeout(300);
    assert.deepEqual(await answeredIds(sent), [uuid(401)]);
  });

  await t.test("today: of three stopped agents, the one aimed at is the one set going", async t => {
    const ids = [sessionId, uuid(201), uuid(202)], names = ["开发甲", "开发乙", "开发丙"];
    const team = (idle: number) => read({ members: ids.map((id, index) => ({ id: `m${index}`, name: names[index], roleId: uuid(100), chat: { sessionKey }, sessionId: id, state: index < idle ? "idle" : "blocked", sessionIds: [id] })) });
    const { page, sent } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team(0),
      ...Object.fromEntries(ids.slice(1).map(id => [`resource:recovery:${id}`, read(stopped(true))])) } });
    await toToday(page);
    const release = (name: string) => page.getByRole("region", { name: `${name}停住了` }).getByRole("button", { name: "让它接着做" });
    await release("开发丙").waitFor();
    await page.waitForTimeout(700);
    const second = await spot(release("开发乙"));
    await page.mouse.click(...await spot(release("开发甲")));
    await push(page, "resource:team", team(1));
    await page.waitForTimeout(3_000);
    await page.mouse.move(...second, { steps: 8 });
    await page.waitForTimeout(700);
    await page.mouse.click(...second);
    await page.waitForTimeout(300);
    assert.deepEqual((await sent("command.run")).map(item => item.command.sessionId), ids.slice(0, 2));
  });

  await t.test("today: with the large places done, the rest come up on a press; after the person has left, the lines go to 今天定过的, once each", async t => {
    const { page, sent } = await three(t, 1280);
    const places = [await spot(yesOf(page, 1)), await spot(yesOf(page, 2))] as const;
    await page.mouse.click(...places[0]);
    await push(page, "resource:decisions", decided([asks(2), asks(3)]));
    await page.mouse.click(...places[1]);
    await push(page, "resource:decisions", decided([asks(3)]));
    const more = page.getByRole("button", { name: "看下面 1 件" });
    await more.waitFor({ timeout: 2_000 });
    const [x, y] = await spot(more);
    for (const place of places) assert.ok(Math.hypot(x - place[0], y - place[1]) > 40, "not where an option was");
    await page.waitForTimeout(2_500);
    assert.equal(await page.locator("[data-kept]").count(), 2, "nothing is taken away while the person is there");
    assert.equal(await asked(page, 3).count(), 0);
    await more.click();
    await asked(page, 3).waitFor({ timeout: 1_000 });
    await page.mouse.click(...await spot(yesOf(page, 3)));
    assert.equal((await sent("command.run")).length, 2, "a card just brought up takes no press");
    await stood(page);
    await page.mouse.click(...await spot(yesOf(page, 3)));
    await push(page, "resource:decisions", decided([]));
    await page.locator("[data-kept]").waitFor({ timeout: 1_000 });
    await page.mouse.move(5, 5);
    await page.waitForTimeout(1_000);
    assert.equal(await page.locator("[data-kept]").count(), 1, "gone for less than two seconds");
    await page.locator("[data-kept]").waitFor({ state: "detached", timeout: 3_000 });
    const said = page.getByRole("region", { name: "今天定过的" });
    await said.waitFor({ timeout: 1_000 });
    for (const n of [1, 2, 3]) assert.equal(await page.getByText(`第 ${n} 件要定的事`).count(), 1);
  });

  await t.test("today: a card held at its height still shows what is said in it, and moves no other", async t => {
    const { page } = await three(t, 900);
    await page.evaluate("window.refuse = { code: 'SOMETHING_NEW', message: 'nope' }");
    const below = (await asked(page, 2).boundingBox())!.y;
    await page.mouse.click(...await spot(yesOf(page, 1)));
    const said = asked(page, 1).getByRole("alert").filter({ hasText: "服务没有收" });
    await said.waitFor({ timeout: 3_000 });
    const [line, place] = [(await said.boundingBox())!, (await asked(page, 1).locator("..").boundingBox())!];
    assert.ok(line.y >= place.y && line.y + line.height <= place.y + place.height + 1, "in view, inside the room the card had");
    assert.ok(Math.abs((await asked(page, 2).boundingBox())!.y - below) < 1);
  });

  await t.test("who may not send to it gets no box, and is told whom to ask", async t => {
    const { page } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]) });
    await push(page, "resource:me", read({ mayRelease: false, mayMessage: false }));
    await page.getByText("你没有给它发话的权限。要发话，找项目管理员开。").waitFor({ timeout: 3_000 });
    assert.equal(await page.getByRole("textbox").count(), 0);
  });
});

test("what a press on the desktop pages leaves behind says which thing, and loses none", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  // By where the pointer is, as a hand does it: a press by element would follow the element wherever it went.
  const spot = async (locator: any) => { const box = await locator.boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  const asks = (n: number) => ({ ...request(["要", "不要"]), id: uuid(400 + n), title: `第 ${n} 件要定的事`, detail: `第 ${n} 件要定的事` });

  const quiet = { "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day: "2026-01-01", tasks: [], more: false }) };
  const asked = (page: any, n: number) => page.getByRole("region", { name: "需要你选择" }).filter({ hasText: `第 ${n} 件` });
  const yesOf = (page: any, n: number) => asked(page, n).getByRole("button", { name: "要" }).first();
  const answeredIds = async (sent: (name: string) => Promise<any[]>) => (await sent("command.run")).map(item => item.command.requestId);
  const three = async (t: TestContext, width: number) => {
    const found = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asks(1), asks(2), asks(3)], resources: quiet });
    await found.page.setViewportSize({ width, height: 800 });
    await toToday(found.page);
    await asked(found.page, 2).waitFor();
    await stood(found.page);
    return found;
  };

  const team = (state: string) => read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state, sessionIds: [sessionId] }] });
  const waitingOn = (page: any) => page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 2_000 });

  await t.test("today: two lines side by side each say which thing they were", async t => {
    const { page } = await three(t, 1280);
    const places = [await spot(yesOf(page, 1)), await spot(yesOf(page, 2))] as const;
    await page.mouse.click(...places[0]);
    await push(page, "resource:decisions", decided([asks(2), asks(3)]));
    await page.mouse.click(...places[1]);
    await push(page, "resource:decisions", decided([asks(3)]));
    for (const n of [1, 2]) await page.locator("[data-kept]").filter({ hasText: `第 ${n} 件要定的事：要` }).waitFor({ timeout: 1_000 });
  });

  await t.test("today: an agent not heard of for a moment, then stopped as before, keeps its card", async t => {
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team("blocked") } });
    await toToday(page);
    const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "让它接着做" });
    await release.waitFor();
    await stood(page);
    await page.evaluate("window.lost = true");
    await page.mouse.click(...await spot(release));
    await waitingOn(page);
    await push(page, "resource:team", team("unknown"));
    const line = page.locator("[data-kept]").filter({ hasText: "开发甲：已经不在了" });
    await line.waitFor({ timeout: 1_000 });
    assert.equal(await line.locator("svg.lucide-check").count(), 0, "nothing says it was done");
    await push(page, "resource:team", team("blocked"));
    await release.waitFor({ timeout: 1_000 });
    await page.mouse.move(5, 5);
    await page.waitForTimeout(4_500);
    assert.equal(await release.count(), 1);
    assert.equal(await page.locator("[data-kept]").count(), 0);
  });

  await t.test("today: options that move inside a card that does not take no press for a moment", async t => {
    const long = (n: number, lines: number) => ({ ...asks(n), detail: Array.from({ length: lines }, (_, at) => `第 ${at + 1} 行`).join("\n") });
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), decisions: [long(1, 1), long(2, 7)], resources: quiet });
    await toToday(page);
    await asked(page, 2).waitFor();
    await stood(page);
    const before = [await asked(page, 1).boundingBox(), await yesOf(page, 1).boundingBox()];
    await page.mouse.move(before[1]!.x + 5, before[1]!.y + 5);
    await push(page, "resource:decisions", decided([long(1, 3), long(2, 7)]));
    await asked(page, 1).getByText("第 3 行").waitFor({ timeout: 1_000 });
    const after = [await asked(page, 1).boundingBox(), await yesOf(page, 1).boundingBox()];
    assert.ok(Math.abs(after[0]!.height - before[0]!.height) < 1 && Math.abs(after[0]!.y - before[0]!.y) < 1, "the card stayed where it was");
    assert.ok(after[1]!.y - before[1]!.y > 30, "its options did not");
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await page.waitForTimeout(200);
    assert.equal((await sent("command.run")).length, 0);
    await stood(page);
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await waitingOn(page);
  });

  await t.test("today: a card nobody has confirmed, put into the row and brought back, is still being checked", async t => {
    const { page, sent } = await three(t, 1280);
    await push(page, "operations", [{ operationId: "lost-1", type: "decision.request.answer", state: "unconfirmed", createdAt: at(3), error: null }]);
    await page.evaluate("window.lost = true");
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await asked(page, 1).getByText("还没确认收到，正在核对。").waitFor({ timeout: 2_000 });
    const chip = (n: number) => page.getByRole("list", { name: "还在等的" }).getByRole("button", { name: new RegExp(`第 ${n} 件`) });
    await chip(3).click();
    await chip(1).waitFor({ timeout: 1_000 });
    await page.waitForTimeout(600);
    await chip(1).click();
    await asked(page, 1).getByText("还没确认收到，正在核对。").waitFor({ timeout: 1_000 });
    assert.equal(await yesOf(page, 1).isDisabled(), true);
    assert.equal((await sent("command.run")).length, 1);
  });

  await t.test("today: a stop still being read holds its place, and its button stays in view", async t => {
    const unread = { kind: "snapshot", snapshot: { data: null, readAt: null, freshness: "checking", error: null } };
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), decisions: [asks(1)], resources: { ...quiet, chat: unread, "resource:team": team("blocked") } });
    await toToday(page);
    const card = page.getByRole("region", { name: "开发甲停住了" }), release = card.getByRole("button", { name: "让它接着做" });
    await release.waitFor();
    await stood(page);
    await page.mouse.move(...await spot(yesOf(page, 1)));
    const below = (await asked(page, 1).boundingBox())!.y;
    const half = chatOf([words("q", "把导出跑过"), { ...step(1), state: "interrupted" }], [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });
    await push(page, "chat", { kind: "snapshot", snapshot: read(half) });
    await card.getByText("上一步可能已经做了一半。").waitFor({ timeout: 1_000 });
    await page.waitForTimeout(100);
    assert.ok(Math.abs((await asked(page, 1).boundingBox())!.y - below) < 1, "nothing under it moved");
    const [button, place] = [(await release.boundingBox())!, (await card.locator("..").boundingBox())!];
    assert.ok(button.y >= place.y && button.y + button.height <= place.y + place.height + 1, "the button is inside the room the card had");
  });

  const chips = (page: any) => page.getByRole("list", { name: "还在等的" }).getByRole("button");
  const focused = (page: any) => page.evaluate(() => { const at = document.activeElement!; return `${at.getAttribute("aria-label") ?? at.tagName} ${(at as HTMLElement).innerText ?? ""}`; });

  await t.test("today: the keyboard goes with the card it brought up", async t => {
    const { page } = await three(t, 1280);
    await chips(page).first().focus();
    await page.keyboard.press("Enter");
    await asked(page, 3).waitFor({ timeout: 1_000 });
    await page.waitForTimeout(100);
    assert.match(await focused(page), /^需要你选择 [^]*第 3 件/);
    // And by 看下面.
    for (const n of [3, 2]) { await asked(page, n).locator("button[aria-pressed]").first().focus(); await page.keyboard.press("Enter"); await push(page, "resource:decisions", decided(n === 3 ? [asks(1), asks(2)] : [asks(1)])); }
    const more = page.getByRole("button", { name: /看下面/ });
    await more.waitFor({ timeout: 2_000 });
    await more.focus();
    await page.keyboard.press("Enter");
    await asked(page, 1).waitFor({ timeout: 1_000 });
    await page.waitForTimeout(100);
    assert.match(await focused(page), /^需要你选择 [^]*第 1 件/);
  });

  await t.test("today: a second press on a small one does not put the first back", async t => {
    const { page } = await three(t, 1280);
    const [x, y] = await spot(chips(page).first());
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
    await page.mouse.click(x, y);
    await page.waitForTimeout(150);
    assert.equal(await asked(page, 3).count(), 1);
    await stood(page);
    await page.mouse.click(x, y);
    await asked(page, 3).waitFor({ state: "detached", timeout: 1_000 });
  });

  await t.test("today: released, then stopped again: one line for the first, the new card, and two done today", async t => {
    const again = { gate: { ...gate("blocked"), causeId: uuid(10), version: 5 }, hold: stopped(true).hold };
    const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team("blocked") } });
    await toToday(page);
    const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "让它接着做" });
    await release.waitFor();
    await stood(page);
    await page.mouse.click(...await spot(release));
    await page.locator("[data-kept]").filter({ hasText: "开发甲接着做了" }).waitFor({ timeout: 1_000 });
    await push(page, "resource:team", team("idle"));
    await page.waitForTimeout(300);
    // Stopped again: what was read of the first stop is still here until the new reason arrives.
    await push(page, "resource:team", team("blocked"));
    await page.waitForTimeout(300);
    await push(page, `resource:recovery:${sessionId}`, read(again));
    await release.waitFor({ timeout: 2_000 });
    await stood(page);
    assert.equal(await page.locator("[data-kept]").count(), 1);
    await page.mouse.click(...await spot(release));
    await push(page, "resource:team", team("idle"));
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-kept]").count(), 2);
    await page.mouse.move(5, 5);
    const said = page.getByRole("region", { name: "今天定过的" });
    await said.waitFor({ timeout: 5_000 });
    await page.locator("[data-kept]").first().waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await said.getByRole("listitem").count(), 2);
  });

  await t.test("today: stopped again with what was read of the stop before still here: one card, no line for what was never pressed", async t => {
    const again = { gate: { ...gate("blocked"), causeId: uuid(10), version: 5 }, hold: stopped(true).hold };
    for (const lost of [false, true]) {
      const { page } = await open(t, dist, { chat: failedChat(), recovery: stopped(true), resources: { ...quiet, "resource:team": team("blocked") } });
      await toToday(page);
      const release = page.getByRole("region", { name: "开发甲停住了" }).getByRole("button", { name: "让它接着做" });
      const kept = page.locator("[data-kept]");
      await release.waitFor();
      await stood(page);
      if (lost) await page.evaluate("window.lost = true");
      else {
        await page.mouse.click(...await spot(release));
        await kept.first().waitFor({ timeout: 1_000 });
        await push(page, "resource:team", team("idle"));
        await page.mouse.move(5, 5);
        await kept.first().waitFor({ state: "detached", timeout: 5_000 });
        await push(page, "resource:team", team("blocked"));
        // What shows is the stop before, from what was last read of it.
        const old = page.getByRole("region", { name: "开发甲停住了" });
        await old.waitFor({ timeout: 2_000 });
        await page.mouse.move(...await spot(old));
      }
      if (lost) { await page.mouse.click(...await spot(release)); await page.waitForTimeout(300); }
      await page.waitForTimeout(300);
      await push(page, `resource:recovery:${sessionId}`, read(again));
      await page.waitForTimeout(400);
      assert.equal(await kept.count(), 0);
      assert.equal(await release.count(), 1);
    }
  });

  await t.test("today: what cannot be chosen while it is checked looks it, and the card keeps its bottom", async t => {
    const { page } = await three(t, 1280);
    await push(page, "operations", [{ operationId: "lost-1", type: "decision.request.answer", state: "unconfirmed", createdAt: at(3), error: null }]);
    await page.evaluate("window.lost = true");
    const height = (await asked(page, 1).boundingBox())!.height;
    await page.mouse.click(...await spot(yesOf(page, 1)));
    await asked(page, 1).getByText("还没确认收到，正在核对。").waitFor({ timeout: 2_000 });
    await stood(page);
    const other = asked(page, 1).getByRole("button", { name: "不要" });
    assert.ok(await other.evaluate((element: Element) => Number(getComputedStyle(element).opacity)) < 0.8);
    // Nothing is added to its height, so nothing of it is cut off.
    assert.ok(Math.abs((await asked(page, 1).boundingBox())!.height - height) < 1);
    const [talk, place] = [(await asked(page, 1).getByRole("button", { name: "去聊天" }).boundingBox())!, (await asked(page, 1).locator("..").boundingBox())!];
    assert.ok(talk.y + talk.height <= place.y + place.height);
    // The service goes while it is being checked: two lines are said, in the same room.
    await push(page, "link", { state: "offline" });
    await asked(page, 1).getByText("离线，接上以后才能选").waitFor({ timeout: 2_000 });
    assert.ok(Math.abs((await asked(page, 1).boundingBox())!.height - height) < 1);
    await push(page, "link", { state: "online", chat: true });
    await asked(page, 2).getByRole("button", { name: "都不合适，跟它说一句" }).click();
    await asked(page, 2).getByRole("textbox").fill("先等等");
    const [whole, inside] = [(await asked(page, 2).boundingBox())!, (await asked(page, 2).locator("..").boundingBox())!];
    assert.ok(whole.y + whole.height <= inside.y + inside.height + 1, "the box it opens takes the room of the line it replaces");
  });

  await t.test("who may not send or release: no first word is asked for, and who can set it going is named", async t => {
    const none = read({ mayRelease: false, mayMessage: false });
    const { page } = await open(t, dist, { chat: chatOf([], []), recovery: { gate: gate("blocked"), hold: null }, resources: { ...quiet, "resource:team": team("blocked") } });
    await page.getByText("跟开发甲说第一句话").waitFor({ timeout: 2_000 });
    await push(page, "resource:me", none);
    await page.getByText("跟开发甲说第一句话").waitFor({ state: "detached", timeout: 2_000 });
    await toToday(page);
    await push(page, "resource:me", none);
    await page.getByRole("list", { name: "停住的" }).getByText("要统筹来点“让它接着做”。").waitFor({ timeout: 2_000 });
  });
});

test("the Task page: what is asked is answered there, and words half typed stay", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const map = waitingMap();
  const detail = (more: Record<string, unknown> = {}) => ({
    task: { id: taskId, title: "把导出改对", state: "todo", owner: uuid(100), content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 1 },
    revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(1), basisSetId: null }, basis: null,
    proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } }, ...more,
  });
  const scene = (task: unknown, more: Partial<Scene> = {}): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), ...more, resources: {
    "resource:goalMap": read(map), [`resource:task:${taskId}`]: read(task), [`resource:taskAssignment:${taskId}`]: read({ assignment: { state: "assigned", target: { kind: "owned", sessionId } } }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
      { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
  } });
  const toTask = async (page: any) => {
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
    await row.waitFor({ timeout: 5_000 });
    // A list that has just come up takes no press for a moment.
    await page.waitForTimeout(800);
    await row.click();
    await page.getByRole("region", { name: "说明和验收" }).or(page.getByRole("region", { name: "真用下来" })).first().waitFor({ timeout: 5_000 })
      ;
    await stood(page);
  };

  await t.test("work is not set going on a reading that is not the latest, nor with no connection", async t => {
    const { page } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await start.waitFor({ timeout: 5_000 });
    const none = { items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] };
    // Read again for a moment: nothing turns grey, and a press is held for what the reading says.
    await push(page, "resource:decisions", { ...read(none), freshness: "checking" });
    await stood(page);
    assert.equal(await start.isDisabled(), false);
    await start.click();
    await main.getByText("正在核对最新的").waitFor({ timeout: 5_000 });
    for (const freshness of ["failed", "saved"]) {
      await push(page, "resource:decisions", { ...read(none), freshness });
      await main.getByText("没读到最新的，先不能开工").waitFor({ timeout: 5_000 });
      assert.equal(await start.count(), 0);
    }
    await push(page, "resource:decisions", read(none));
    await start.waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "offline" });
    await main.getByText("现在离线，接上以后才能开工").waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 0);
  });

  await t.test("turned down after the page was left and come back to: the words are in the box again, and why", async t => {
    const used = detail({ deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: "owner", technicalEvidence: "跑过了" }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page } = await open(t, dist, scene(used));
    await toTask(page);
    const box = page.getByRole("textbox", { name: "用的时候看到了什么" });
    await box.fill("第三列还是英文");
    await page.evaluate("window.slow = true");
    await stood(page);
    await page.getByRole("button", { name: "不好用" }).click();
    await toToday(page);
    await toTask(page);
    await page.evaluate(() => (window as any).answerCommand({ status: "rejected", operationId: crypto.randomUUID(), error: { code: "VERSION_CONFLICT", message: "版本变了" }, currentVersion: null }));
    await page.locator("main form [role=alert]").waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "第三列还是英文");
  });

  await t.test("a question is not answered from a reading that could not be had again", async t => {
    const asked = { ...request(["按下单时间", "按退款时间"]), title: "时间按哪个算", detail: "时间按哪个算", taskId };
    const reading = { items: [asked], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] };
    const { page, sent } = await open(t, dist, scene(detail(), { decisions: [asked] }));
    await toTask(page);
    const card = page.locator("main").getByRole("region", { name: "需要你选择" }), option = card.getByRole("button", { name: /按下单时间/ });
    await option.waitFor({ timeout: 5_000 });
    await push(page, "resource:decisions", { ...read(reading), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await card.getByText("没读到最新的，先不能回答").waitFor({ timeout: 5_000 });
    assert.equal(await option.isDisabled(), true);
    await card.focus();
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    assert.equal((await sent("command.run")).length, 0);
    await push(page, "resource:decisions", read(reading));
    await stood(page);
    await option.click();
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "command.run").length === 1, undefined, { timeout: 5_000 });
  });

  await t.test("handed in and nothing to try, that side does not stand empty: what was written is there", async t => {
    const accepted = detail({ task: { ...detail().task, state: "done" },
      deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: "owner", technicalEvidence: "跑过了" }],
      observations: [{ id: uuid(600), deliveryId: uuid(302), observer: "owner", observerKind: "human", actorId: "owner", result: "used", reason: "三处都对得上", evidence: "逐处看的", createdAt: at(5) }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: "someone", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page } = await open(t, dist, scene(accepted));
    await toTask(page);
    const yours = page.locator("main").getByRole("region", { name: "说明和验收" }).getByRole("region", { name: "你交过的" });
    await yours.getByText("三处都对得上").waitFor({ timeout: 5_000 });
    await yours.getByText("通过", { exact: true }).waitFor({ timeout: 5_000 });
  });

  await t.test("a question about the Task stands on its page once, and work is not set going before it is answered", async t => {
    const asked = { ...request(["按下单时间", "按退款时间"]), title: "时间按哪个算", detail: "时间按哪个算", taskId };
    const { page, sent } = await open(t, dist, scene(detail(), { decisions: [asked] }));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await main.getByText("先答上面问你的，再开工").waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 0);
    await main.getByRole("tab", { name: "对话" }).click();
    await main.getByRole("textbox", { name: "给开发甲发消息" }).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("region", { name: "需要你选择" }).count(), 1, "not a second card in the chat");
    await main.getByRole("tab", { name: "开工前" }).click();
    await stood(page);
    await main.getByRole("button", { name: /按下单时间/ }).click();
    await start.waitFor({ timeout: 5_000 });
    await main.getByRole("status").filter({ hasText: "按下单时间" }).waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("command.run")).map(input => input.command.answer), ["按下单时间"]);
  });

  await t.test("what was seen, half typed, is there after leaving; what was typed of an earlier delivery is told", async t => {
    const used = detail({ deliveries: [{ id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: "owner", technicalEvidence: "跑过了" }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(used, { drafts: { [`words:${taskId}:${uuid(301)}:use`]: "上一版第三列不对" } }));
    await toTask(page);
    const told = page.getByRole("alert").filter({ hasText: "交付换过了" });
    await told.filter({ hasText: "上一版第三列不对" }).waitFor({ timeout: 5_000 });
    const box = page.getByRole("textbox", { name: "用的时候看到了什么" });
    assert.equal(await box.inputValue(), "");
    await box.fill("这一版第三列还是英");
    await toToday(page);
    await toTask(page);
    assert.equal(await box.inputValue(), "这一版第三列还是英");
    await told.getByRole("button", { name: "知道了" }).click();
    await told.waitFor({ state: "detached", timeout: 5_000 });
    assert.deepEqual((await sent("command.run")), [], "nothing is sent by typing or leaving");
  });
});

test("the Task page: what was handed in opens, the times are the ones that happened, and Esc goes back", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const map = waitingMap(), documentId = uuid(701), title = "把导出改对，" + "并且每一笔都要和银行到账对得上，".repeat(8) + "差一分钱也要说清";
  const detail = (more: Record<string, unknown> = {}, delivery: Record<string, unknown> = {}) => ({
    task: { id: taskId, title, state: "in_progress", owner: uuid(100), content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 3 },
    revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(9), basisSetId: null }, basis: null,
    proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [{ id: "d1", projectId: uuid(1), taskId, taskRevisionId: "rev", actorId: "owner", createdAt: at(6), technicalResult: "passed", technicalEvidence: "自己跑过一遍",
      artifactRef: `document:${documentId}@${uuid(702)}`, artifactRevision: uuid(702), ...delivery }],
    observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } }, ...more,
  });
  const wording = (id: string, state: string, minute: number) => ({ revision: { id, state, createdAt: at(minute), actorId: "owner", reason: "照着改" }, basis: null });
  const scene = (task: unknown): Scene => ({ clock: at(30), chat: chatOf([words("q", "看一下")], [turn()]), resources: {
    "resource:goalMap": read(map), [`resource:task:${taskId}`]: read(task), [`resource:taskAssignment:${taskId}`]: read({ assignment: null }),
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, identityKind: "human" }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
      { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
    [`resource:taskRevisions:${taskId}`]: read([wording("r0", "todo", 1), wording("r1", "in_progress", 2), wording("rev", "in_progress", 9)]),
    [`resource:document:${documentId}`]: read({ document: { id: documentId, title: "盘点说明" } }),
  } });
  const toTask = async (page: any) => {
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
    await row.waitFor({ timeout: 5_000 });
    // A list that has just come up takes no press for a moment.
    await page.waitForTimeout(800);
    await row.click();
    await page.locator("main header h1").waitFor({ timeout: 5_000 });
    await stood(page);
  };

  await t.test("a picture in the Document handed in is that revision's own attachment, and one it does not have is said to be missing", async t => {
    const two = [137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,1,8,2,0,0,0,123,64,232,221,0,0,0,11,73,68,65,84,120,156,99,104,0,3,0,10,135,3,1,196,198,31,102,0,0,0,0,73,69,78,68,174,66,96,130];
    const handed = { words: "看这张\n\n![改后](shot.png)\n\n![另一张](gone.png)", pictures: [{ path: "shot.png", bytes: two }] };
    const { page, sent } = await open(t, dist, { ...scene(detail()), handed });
    await toTask(page);
    const main = page.locator("main");
    await main.getByRole("tab", { name: "交来的" }).click();
    const article = main.getByRole("article", { name: "盘点说明" });
    await article.getByRole("img", { name: "改后" }).waitFor({ timeout: 5_000 });
    assert.equal(await article.getByRole("img", { name: "改后" }).evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth)), 2);
    await article.getByText("附件里没有这张图").waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("document.pictures")).map(input => [input.documentId, input.revisionId]), [[documentId, uuid(702)]]);
  });

  await t.test("a linked pull request that the delivery does not name is not shown as what was handed in", async t => {
    const linked = "https://code.example/a/b/pull/12", named = "https://code.example/a/b/pull/7";
    const pulls = { [`resource:taskPullRequests:${taskId}`]: read({ items: [{ number: 12, snapshot: { number: 12, url: linked } }] }) };
    for (const [delivery, handed] of [[{}, null], [{ artifactRef: named, artifactRevision: "a".repeat(40) }, named]] as const) {
      const scened = scene(detail({}, delivery));
      const { page } = await open(t, dist, { ...scened, resources: { ...scened.resources, ...pulls } });
      await toTask(page);
      const main = page.locator("main"), head = main.locator("header");
      await main.getByRole("tab", { name: "交来的" }).click();
      const theirs = main.getByRole("region", { name: "这件任务关联的 PR" });
      if (handed) {
        await main.getByRole("button", { name: "打开 PR 7", exact: true }).first().waitFor({ timeout: 5_000 });
        assert.equal(await theirs.count(), 0);
        assert.equal(await head.getByRole("button", { name: /打开 PR/ }).innerText(), "打开 PR 7");
      } else {
        await theirs.getByRole("button", { name: "打开 PR 12" }).waitFor({ timeout: 5_000 });
        assert.equal(await head.getByRole("button", { name: /打开 PR/ }).count(), 0);
        assert.equal(await main.getByRole("button", { name: /打开 PR/ }).count(), 1);
      }
    }
  });

  await t.test("the pull request opened is the one at the address the delivery wrote, not the same number here", async t => {
    const theirs = "https://code.example/c/d/pull/12", scened = scene(detail({}, { artifactRef: theirs, artifactRevision: "a".repeat(40) }));
    const { page, sent } = await open(t, dist, { ...scened, resources: { ...scened.resources,
      [`resource:taskPullRequests:${taskId}`]: read({ items: [{ number: 12, snapshot: { number: 12, url: "https://code.example/a/b/pull/12" } }] }) } });
    await toTask(page);
    await page.locator("main header").getByRole("button", { name: "打开 PR 12" }).click();
    assert.deepEqual((await sent("external.open")).map(input => input.url), [theirs]);
  });

  await t.test("the change records say they were not read only when the reading is over and brought nothing", async t => {
    // Until the wordings are read, the records tell the current one by its own author.
    const task = detail(), scened = scene({ ...task, revision: { ...task.revision, actorId: "owner", reason: "照着改" } });
    const history = `resource:taskRevisions:${taskId}`, unread = { data: null, readAt: null, error: null };
    const { page } = await open(t, dist, { ...scened, resources: { ...scened.resources, [history]: { ...unread, freshness: "checking" } } });
    await toTask(page);
    const main = page.locator("main"), said = main.getByText("改动记录还没读到");
    await main.getByRole("tab", { name: "记录" }).click();
    await main.getByRole("list", { name: "记录" }).waitFor({ timeout: 5_000 });
    assert.equal(await said.count(), 0);
    await push(page, history, { ...unread, freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await said.waitFor({ timeout: 5_000 });
    await push(page, history, read([]));
    await said.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("the Document handed in is read on the right; a long title unfolds; Esc goes to the box first, then back", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), head = main.locator("header h1 button");
    assert.equal(await head.getAttribute("aria-expanded"), "false");
    const low = (await head.boundingBox())!.height;
    await head.click();
    assert.ok((await head.boundingBox())!.height > low, "all of the title, on more than one line");
    assert.match(await main.getByRole("list", { name: "走到哪一步" }).innerText(), /写清[\s\S]*16:02/, "when work first got under way, not when it was last reworded");

    await main.getByRole("tab", { name: "交来的" }).click();
    await main.getByRole("article", { name: "盘点说明" }).getByText("这是交来的那一版。").waitFor({ timeout: 5_000 });
    assert.deepEqual((await sent("document.words")).map(input => [input.documentId, input.revisionId]), [[documentId, uuid(702)]]);
    await main.getByRole("tab", { name: "记录" }).click();
    assert.match(await main.getByRole("list", { name: "记录" }).innerText(), /开工[\s\S]*写下任务/);

    await stood(page);
    await main.getByRole("button", { name: "不对" }).click();
    await main.getByRole("textbox", { name: "第 1 处哪里不对" }).waitFor({ timeout: 5_000 });
    await page.keyboard.press("Escape");
    await main.getByRole("textbox", { name: "第 1 处哪里不对" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await main.locator("header h1").count(), 1, "the first Esc is the box's");
    await page.keyboard.press("Escape");
    await main.locator("li button").filter({ hasText: "把导出改对" }).first().waitFor({ timeout: 5_000 });
  });

  await t.test("a pull request opens outside by the address the hand-over wrote", async t => {
    const address = "https://example.com/acme/shop/pull/42";
    const { page, sent } = await open(t, dist, scene(detail({}, { artifactRef: address, artifactRevision: "0".repeat(40) })));
    await toTask(page);
    await page.locator("main").getByRole("tab", { name: "交来的" }).click();
    await page.locator("main [role=tabpanel]").getByRole("button", { name: "打开 PR 42" }).click();
    assert.deepEqual((await sent("external.open")).map(input => input.url), [address]);
  });

  await t.test("used with nothing written: the buttons take the press and show which box is wanted", async t => {
    const done = detail({ task: { id: taskId, title, state: "done", owner: uuid(100), content: "做好了", currentRevisionId: "rev", version: 4 },
      completion: { boundary: "used", met: false, handedOver: { deliveryId: "d1", handedOverAt: at(7) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(done));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "用的时候看到了什么" });
    await main.getByRole("button", { name: "好用", exact: true }).click();
    assert.equal(await box.evaluate((element: HTMLElement) => element === element.ownerDocument.activeElement), true);
    assert.equal(await box.getAttribute("aria-invalid"), "true");
    await box.fill("对得上");
    assert.equal(await box.getAttribute("aria-invalid"), "false");
    assert.equal((await sent("command.run")).length, 0);
  });

  await t.test("after the hand-in the page says which it was: sent back, or passed", async t => {
    for (const [press, said] of [["不对", "退回了，等返工"], ["看到了", "通过了"]] as const) {
      const { page, sent } = await open(t, dist, scene(detail()));
      await toTask(page);
      const main = page.locator("main");
      await main.getByRole("button", { name: press, exact: true }).click();
      if (press === "不对") {
        await main.getByRole("textbox", { name: "第 1 处哪里不对" }).fill("少了一笔");
        await main.getByRole("button", { name: "这处不对" }).click();
      }
      await stood(page);
      await main.getByRole("button", { name: press === "不对" ? "退回，让它改" : "看完了，没问题" }).click();
      await main.getByRole("status").filter({ hasText: said }).first().waitFor({ timeout: 5_000 });
      assert.equal((await sent("command.run")).length, 1);
      assert.equal(await main.getByText("好了", { exact: true }).count(), 0);
    }
  });

  await t.test("started somewhere else while the page is held: no button to start it stays", async t => {
    const waiting = { task: { id: taskId, title, state: "todo", owner: uuid(100), content: "做什么", currentRevisionId: "rev", version: 1 }, deliveries: [] };
    const { page } = await open(t, dist, scene(detail(waiting)));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await start.waitFor({ timeout: 5_000 });
    await start.hover();
    await push(page, `resource:task:${taskId}`, read(detail({ ...waiting, task: { ...waiting.task, state: "in_progress", version: 2 } })));
    await main.getByRole("status").filter({ hasText: "已经开工了" }).waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 0);
  });
});

test("words sent from a question card are said once, and what is said of them is true after leaving and after a restart", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const asked = request(["页面顶部", "页头右侧"]), operationId = uuid(801), text = "放到侧栏里";
  const scene = (more: Partial<Scene> = {}): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), decisions: [asked], ...more });
  const left = (mark: "going" | "handed", standing: Record<string, unknown>): Scene => scene({ drafts: { [`ask-say:${asked.id}`]: JSON.stringify({ operationId, said: [text, mark] }) }, standings: { [operationId]: standing } });

  await t.test("left while it is on the way: the box is empty, there is nothing to press again, on 今天 too", async t => {
    const { page, sent } = await open(t, dist, scene());
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.waitFor();
    await stood(page);
    await card.getByRole("button", { name: "都不合适，跟它说一句" }).click();
    await card.getByRole("textbox").fill(text);
    await page.evaluate("window.hold = true");
    await card.getByRole("button", { name: "发给它" }).click();
    await card.getByText("正在发：").waitFor();
    await toToday(page);
    await card.getByText("正在发：").waitFor();
    assert.equal(await card.getByRole("button", { name: "发给它" }).count(), 0);
    assert.equal(await card.getByRole("textbox").count(), 0);
    assert.equal((await sent("chat.send")).length, 1);
  });

  await t.test("opened again after a restart: still on the way, got there, turned down, or not known", async t => {
    for (const [mark, standing, then] of [
      ["handed", { state: "pending" }, async (page: any) => { await page.getByText("正在发：").waitFor({ timeout: 5_000 }); }],
      ["handed", { state: "applied" }, async (page: any) => { await page.getByText("说给它了").waitFor({ timeout: 5_000 }); }],
      ["handed", { state: "refused", error: { code: "SESSION_CLOSED", message: "closed" } }, async (page: any) => {
        await page.getByText("没发出去：它的对话已经关闭，不能再收消息。").waitFor({ timeout: 5_000 });
        assert.equal(await page.getByRole("region", { name: "需要你选择" }).getByRole("textbox").inputValue(), text);
      }],
      ["going", { state: "applied" }, async (page: any) => { await page.getByRole("alert").filter({ hasText: "不知道发出去没有" }).filter({ hasText: text }).waitFor({ timeout: 5_000 }); }],
    ] as const) {
      const { page, sent } = await open(t, dist, left(mark, standing));
      await then(page);
      assert.deepEqual(await sent("chat.send"), [], "nothing is said a second time");
    }
  });

  await t.test("half typed to a question nothing asks any more: told with the words, and not left to be counted as unsent", async t => {
    const gone = `ask:${uuid(802)}:p1`;
    const { page, sent } = await open(t, dist, scene({ drafts: { [gone]: "用第二种" } }));
    await page.getByRole("alert").filter({ hasText: "现在不问了" }).filter({ hasText: "用第二种" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), gone, { timeout: 5_000 });
    assert.deepEqual((await sent("draft.write")).filter(written => written.key === `ask:${asked.id}:p1`), []);
  });

  await t.test("sent and not confirmed is not said to be still being sent", async t => {
    for (const [standing, line] of [[{ state: "pending" }, "正在发："], [{ state: "pending", unconfirmed: true }, "还没确认它收到："]] as const) {
      const { page } = await open(t, dist, left("handed", standing));
      await page.getByRole("region", { name: "需要你选择" }).getByText(line).waitFor({ timeout: 5_000 });
    }
  });

  await t.test("taken back from the chat: the card lets it go, and never says it got there", async t => {
    const going = { operationId, messageId: uuid(803), content: `关于“搜索框放哪里”：${text}`, createdAt: at(30), state: "unconfirmed", error: { code: "DELIVERY_UNCONFIRMED", message: "这句登记了，没确认它收到。" } };
    const { page, sent } = await open(t, dist, { ...left("handed", undefined as never), standings: {}, chat: chatOf([words("q", "看一下")], [turn()], { outgoing: [going] }) });
    const card = page.getByRole("region", { name: "需要你选择" });
    await card.getByText("正在发：").waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: "改一改" }).click();
    await card.getByRole("button", { name: "都不合适，跟它说一句" }).waitFor({ timeout: 5_000 });
    // Nothing of it is left here, which the client answers as got there: nobody asks any more.
    await page.evaluate("window.standing = { state: 'applied' }");
    await page.waitForTimeout(3500);
    assert.equal(await page.getByText("说给它了").count(), 0);
    assert.ok((await sent("draft.write")).some(written => written.key === `ask-say:${asked.id}` && written.text === ""));
  });

  const turnQuestion = { id: uuid(820), sessionId, version: 1, turnId: "t1", itemId: null, questions: [{ id: "where", header: "", question: "导出放在哪", isOther: true, options: null }],
    isBlocking: true, state: "pending", source: null, canReply: true, reason: null, response: null, createdAt: at(1), updatedAt: at(1) };
  const turnKey = `ask:${turnQuestion.id}:where`;

  await t.test("an answer in one's own words is written down with its operation, and let go once it is taken", async t => {
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn({ state: "running", completedAt: null })], { session: "working" }),
      resources: { "resource:decisions": read({ items: [], observedAt: at(59), sessionQuestions: [turnQuestion], recentlyAnswered: [], recentlyExpired: [] }), [`resource:inputs:${sessionId}`]: read([turnQuestion]) } });
    const box = page.getByRole("textbox", { name: "导出放在哪：自己写回答" });
    await box.fill("放在右上角");
    await page.evaluate("window.slow = true");
    await box.press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "command.run"), undefined, { timeout: 5_000 });
    const record = () => sent("draft.write").then(written => written.filter(item => item.key.startsWith(`ask-sent:${turnQuestion.id}:`)).map(item => item.text));
    const [kept] = await record(), [{ command }] = await sent("command.run");
    assert.deepEqual(JSON.parse(kept!), { operationId: command.operationId, said: [turnKey, "放在右上角"] });
    await page.evaluate(() => (window as any).answerCommand({ status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() }));
    await page.waitForTimeout(300);
    assert.equal((await record()).at(-1), "");
  });

  await t.test("a question of a Turn that is gone: what got there is not told as words that never left", async t => {
    const drafts = { [turnKey]: "放在右上角", [`ask-sent:${turnQuestion.id}`]: JSON.stringify({ operationId, said: [turnKey, "放在右上角"] }) };
    for (const [standing, told, cleared] of [["applied", false, true], ["pending", false, false], ["unknown", true, true]] as const) {
      const { page, sent } = await open(t, dist, { chat: chatOf([], []), drafts, standings: { [operationId]: { state: standing } } });
      await page.waitForTimeout(1200);
      assert.equal(await page.getByRole("alert").filter({ hasText: "现在不问了" }).count(), told ? 1 : 0, standing);
      assert.equal((await sent("draft.write")).some(written => written.key === turnKey && written.text === ""), cleared, standing);
    }
  });

  await t.test("answered again before the first was confirmed: both are kept, and whichever got there is not told as never sent", async t => {
    const second = uuid(804), record = (id: string, words: string) => [`ask-sent:${turnQuestion.id}:${id}`, JSON.stringify({ operationId: id, said: [turnKey, words] })];
    const drafts = Object.fromEntries([[turnKey, "放在左下角"], record(operationId, "放在右上角"), record(second, "放在左下角")]);
    const { page, sent } = await open(t, dist, { chat: chatOf([], []), drafts, standings: { [operationId]: { state: "applied" }, [second]: { state: "unknown" } } });
    // The words in the box are the second ones, which the service never heard of: they are told, as they are.
    await page.getByRole("alert").filter({ hasText: "现在不问了" }).filter({ hasText: "放在左下角" }).waitFor({ timeout: 5_000 });
    const got = await open(t, dist, { chat: chatOf([], []), drafts: { ...drafts, [turnKey]: "放在右上角" }, standings: { [operationId]: { state: "applied" }, [second]: { state: "unknown" } } });
    await got.page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key === key && input.text === ""), turnKey, { timeout: 5_000 });
    assert.equal(await got.page.getByRole("alert").filter({ hasText: "现在不问了" }).count(), 0);
  });
});

/** A project of `count` Tasks for 目标与任务: six goals with five stages each, every place in the shares of a project a few weeks old. */
function projectOf(count: number) {
  const now = Date.parse(at(0)), shares: Array<[string, number]> = [["used", 38], ["handed_over", 24], ["waiting_you", 6], ["waiting_other", 9], ["rework", 4], ["doing", 7], ["not_started", 8], ["cancelled", 4]];
  const places = shares.flatMap(([place, share]) => Array.from({ length: share }, () => place));
  const goals = Array.from({ length: 6 }, (_, n) => ({ id: uuid(6000 + n), outcome: `第 ${n + 1} 个目标：来的人自己就能办完`, measure: null }));
  const stages = Array.from({ length: 30 }, (_, n) => ({ id: uuid(7000 + n), goalId: goals[n % 6]!.id, name: `第 ${n + 1} 个阶段`, dueOn: new Date(now + (n - 9) * 86_400_000).toISOString().slice(0, 10),
    // The first stage of every goal is past its day, and this person looks back on it.
    ...n < 6 ? { status: "overdue_awaiting_review", statusLabel: "到期待回看" } : { status: "in_progress", statusLabel: "进行中" }, current: n < 6, reviewForYou: n < 6 }));
  const tasks = Array.from({ length: count }, (_, n) => {
    // 37 and 100 have no common divisor: every hundred Tasks hold each place exactly as often as its share says.
    const place = places[n * 37 % 100]!, stage = n % 23 === 7 ? null : stages[n * 7 % 30]!;
    return { id: uuid(100_000 + n), title: `第 ${n + 1} 件要办的事`, goalId: stage?.goalId ?? null, stageId: stage?.id ?? null, place, since: new Date(now - (n * 53 % 300 + 1) * 3_600_000).toISOString(),
      waitingOn: place === "waiting_other" ? "开发甲" : null, waitingTaskId: null, owner: null, forYou: place === "waiting_you", closed: place === "used", useDueAt: null, sessionId: null, pullRequest: null };
  });
  return { asOf: at(0), today: at(0).slice(0, 10), timeZone: "UTC", goals, stages, tasks, truncated: false };
}

/** 目标与任务 with a project of real size, in a window of this size. */
async function onGoals(t: TestContext, dist: string, width: number, height: number) {
  const opening = await open(t, dist, { chat: chatOf([], []), resources: { "resource:goalMap": read(projectOf(600)) } }), { page } = opening;
  await page.setViewportSize({ width, height });
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  await page.getByText("停在哪", { exact: true }).waitFor({ timeout: 5_000 });
  return opening;
}
const zoomOf = async (page: any) => Number(/(\d+)%/.exec(await page.getByRole("toolbar", { name: "缩放" }).innerText())![1]);
const focused = (page: any): Promise<{ tag: string; words: string; task: boolean; canvas: boolean }> => page.evaluate(() => {
  const on = document.activeElement as HTMLElement;
  return { tag: on.tagName, words: on.innerText ?? "", task: !!on.dataset.task, canvas: !!on.closest(".goal-canvas") };
});
/** The zoom comes to stand: it gets there with a short way. */
const zoomed = async (page: any, fits: (percent: number) => boolean, what: string) => {
  let percent = 0;
  for (const until = Date.now() + 3_000; Date.now() < until; await page.waitForTimeout(50)) if (fits(percent = await zoomOf(page))) return percent;
  assert.fail(`${what}: ${percent}%`);
};

test("the goals page: what there is more of, and a narrow window", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("还有 N 件 lists the whole place, as many as the card said, and the keyboard goes along", async t => {
    const { page } = await onGoals(t, dist, 1440, 900);
    const card = page.locator("section", { has: page.getByRole("button", { name: "在列表里看全部等别人" }) }).last();
    const count = Number(/(\d+) 件$/.exec((await card.getAttribute("aria-label"))!)![1]);
    const listed = await card.getByRole("button").count() - 1, more = Number(/(\d+)/.exec(await page.getByRole("button", { name: "在列表里看全部等别人" }).innerText())![1]);
    assert.equal(listed + more, count);
    await page.getByRole("button", { name: "在列表里看全部等别人" }).press("Enter");
    const list = page.getByRole("region", { name: "等别人" });
    await list.waitFor({ timeout: 3_000 });
    assert.equal(await list.getByRole("listitem").count(), count);
    assert.equal(await page.getByRole("main").getByRole("heading", { level: 2 }).count(), 1);
    assert.equal((await focused(page)).words, "看全部任务");

    // The search box keeps the keyboard when what is found runs out and comes back.
    await page.getByRole("button", { name: /搜索|查找|找任务/ }).first().click();
    await page.keyboard.type("没有这种事");
    await page.getByText("没有这样的任务").waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).tag, "INPUT");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "看全部任务" }).press("Enter");
    await page.getByRole("region", { name: "在做" }).waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).task, true);
  });

  await t.test("at the narrowest window nothing in the head lies over the way to the list", async t => {
    const { page } = await onGoals(t, dist, 760, 600);
    const boxes = async () => Promise.all([page.getByRole("group", { name: "看法" }), page.getByRole("button", { name: /^卡住的/ }), page.getByRole("button", { name: /^只看没落地的/ })].map(async item => (await item.boundingBox())!));
    const [views, ...others] = await boxes();
    for (const box of others) assert.ok(box.x >= views.x + views.width || box.y >= views.y + views.height || box.x + box.width <= views.x || box.y + box.height <= views.y, JSON.stringify({ views, box }));
    for (const box of [views, ...others]) assert.ok(box.x >= 0 && box.x + box.width <= 760, JSON.stringify(box));
    await page.getByRole("button", { name: "列表", exact: true }).click({ timeout: 2_000 });
  });

  await t.test("a goal's squares are one stop for Tab, and the keyboard comes back from a goal and from a Task", async t => {
    const { page } = await onGoals(t, dist, 1440, 900);
    await stood(page);
    const goal = page.locator("section", { has: page.getByRole("button", { name: /^看这个目标：/ }) }).first(), squares = goal.locator(".goal-square");
    const count = await squares.count();
    assert.ok(count > 2, `${count}`);
    assert.equal(await goal.locator('.goal-square[tabindex="0"]').count(), 1);
    const at = () => squares.evaluateAll((list: Element[]) => list.indexOf(document.activeElement!));
    await goal.getByRole("button", { name: /^看这个目标：/ }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await at(), 0);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    assert.equal(await at(), 2);
    await page.keyboard.press("End");
    assert.equal(await at(), count - 1);
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    // Out of this goal in one press, and back onto the one last on.
    await page.keyboard.press("Tab");
    assert.equal(await at(), -1);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await at(), 1);

    // Into the goal and out again: on the goal.
    const name = goal.getByRole("button", { name: /^看这个目标：/ }), label = await name.getAttribute("aria-label");
    await name.press("Enter");
    await page.getByText("停在哪", { exact: true }).waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    await page.getByText("停在哪", { exact: true }).waitFor({ timeout: 3_000 });
    await page.waitForFunction((words: string) => document.activeElement?.getAttribute("aria-label") === words, label, { timeout: 3_000 });

    // To a Task's page and back: on the button that opened it; from the list, on its row.
    await squares.first().press("Enter");
    const open = page.getByRole("button", { name: "打开任务" });
    await open.press("Enter");
    await open.waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.hasAttribute("data-open"), undefined, { timeout: 3_000 });
    await page.getByRole("button", { name: "列表", exact: true }).press("Enter");
    const row = page.getByRole("main").locator("button[data-task]").nth(2), id = await row.getAttribute("data-task");
    await row.press("Enter");
    await row.waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction((task: string) => document.activeElement?.getAttribute("data-task") === task, id, { timeout: 3_000 });

    // Gone by the time of coming back: nothing is waited for, and it does not take the keyboard when it is listed again.
    const all = projectOf(600);
    await row.press("Enter");
    await row.waitFor({ state: "detached", timeout: 3_000 });
    await push(page, "resource:goalMap", read({ ...all, tasks: all.tasks.filter(task => task.id !== id) }));
    await page.keyboard.press("Escape");
    await page.getByRole("region", { name: "在做" }).waitFor({ timeout: 3_000 });
    const back = page.locator(`main button[data-task="${id}"]`);
    assert.equal(await back.count(), 0);
    await push(page, "resource:goalMap", read(all));
    await back.waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).tag, "BODY");
  });

  await t.test("in a narrow window the whole stays readable, 卡住的 opens from the head, and 看全图 follows the window", async t => {
    for (const width of [1024, 1108, 1248, 1280, 1440]) {
      const { page } = await onGoals(t, dist, width, 700);
      await zoomed(page, percent => percent >= 80, `the whole at ${width}`);
      // Where the Tasks stand is all there, not behind the list or past the edge.
      const beside = page.getByRole("complementary", { name: "卡住的" }), edge = await beside.count() ? (await beside.boundingBox())!.x : width;
      const place = (await page.getByRole("region", { name: /^等别人 / }).boundingBox())!;
      assert.ok(place.x + place.width <= edge, `at ${width}: ${JSON.stringify({ place, edge })}`);
    }
    const { page } = await onGoals(t, dist, 1024, 700);
    const stuck = page.getByRole("button", { name: /^卡住的/ }), list = page.getByRole("complementary", { name: "卡住的" });
    assert.equal(await list.count(), 0);
    await stuck.click();
    await list.waitFor({ timeout: 3_000 });
    await stood(page);

    // What is lit is in the window, beside the list.
    await list.getByRole("button", { name: /件等你(?!去)/ }).click();
    await zoomed(page, percent => percent < 80, "all of it, for what is lit");
    await page.waitForTimeout(400);
    const edge = (await list.boundingBox())!.x, lit = await page.locator(".goal-square[data-on]").all();
    assert.ok(lit.length > 0);
    for (const item of lit) { const box = (await item.boundingBox())!; assert.ok(box.x + box.width <= edge && box.y + box.height <= 700, JSON.stringify(box)); }

    // By keyboard to the goal a review is of: the keyboard is on the drawing it leads to.
    await list.getByRole("button", { name: /回看/ }).first().press("Enter");
    await page.getByText("等你回看").first().waitFor({ timeout: 3_000 });
    assert.equal((await focused(page)).canvas, true);
    await page.keyboard.press("Escape");

    await stuck.click();
    await list.waitFor({ state: "detached", timeout: 3_000 });
    const toWhole = page.getByRole("toolbar", { name: "缩放" }).getByRole("button", { name: /看全图/ });
    await toWhole.click();
    const small = await zoomed(page, percent => percent < 80, "看全图 is all of it");

    // Into one goal and back: the whole is as at first again, not still all of it.
    await page.getByRole("button", { name: /^看这个目标：/ }).first().press("Enter");
    await page.getByText("停在哪", { exact: true }).waitFor({ state: "detached", timeout: 3_000 });
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await zoomed(page, percent => percent >= 80, "back from a goal");
    await toWhole.click();
    await zoomed(page, percent => percent < 80, "asked for again");

    // Moved by hand since it was asked for: that place is the one to come back to.
    await page.getByRole("toolbar", { name: "缩放" }).getByRole("button", { name: "放大" }).click();
    await page.waitForTimeout(600);
    const mine = await zoomOf(page);
    assert.ok(mine < 80, `${mine}`);
    await page.getByRole("button", { name: /^看这个目标：/ }).first().press("Enter");
    await page.getByText("停在哪", { exact: true }).waitFor({ state: "detached", timeout: 3_000 });
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await zoomed(page, percent => percent === mine, "back where the reader had put it");
    await toWhole.click();
    await zoomed(page, percent => percent < mine, "asked for once more");
    await page.setViewportSize({ width: 1600, height: 900 });
    await zoomed(page, percent => percent > small, "a wider window shows all of it larger");
  });

  await t.test("scrolled down and then made wider, the goals' names are not cut off at the left", async t => {
    const { page } = await onGoals(t, dist, 1200, 700);
    await stood(page);
    const canvas = page.getByRole("application"), goal = page.getByRole("button", { name: /^看这个目标：/ }).first();
    await canvas.hover({ position: { x: 300, y: 300 } });
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(400);
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.getByRole("complementary", { name: "卡住的" }).waitFor({ timeout: 3_000 });
    await page.waitForTimeout(400);
    assert.ok((await goal.boundingBox())!.x >= (await canvas.boundingBox())!.x, JSON.stringify([await goal.boundingBox(), await canvas.boundingBox()]));
  });

  await t.test("in the narrowest window the head keeps everything apart with the search box open", async t => {
    const { page } = await onGoals(t, dist, 1024, 700);
    await page.getByRole("button", { name: "搜索任务" }).click();
    await page.getByRole("textbox", { name: "搜索任务" }).waitFor({ timeout: 3_000 });
    const boxes = await page.locator("header button, header input").evaluateAll((list: Element[]) => list.map(item => ({ name: item.getAttribute("aria-label") ?? (item as HTMLElement).innerText, left: item.getBoundingClientRect().left, right: item.getBoundingClientRect().right })));
    boxes.sort((a: any, b: any) => a.left - b.left);
    for (const [n, box] of boxes.entries()) assert.ok(box.right <= 1024 && (!n || box.left >= boxes[n - 1].right - 1), JSON.stringify(boxes));
    await page.getByRole("button", { name: "列表", exact: true }).click({ timeout: 2_000 });
    await page.getByRole("region", { name: "在做" }).waitFor({ timeout: 3_000 });
  });
});

/** A Task to walk on its page, and what is read for it. */
function taskKit() {
  const detail = (more: Record<string, unknown> = {}) => ({
    task: { id: taskId, title: "把导出改对", state: "todo", owner: uuid(100), content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 4 },
    revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(1), basisSetId: null }, basis: null,
    proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } }, ...more,
  });
  const delivery = { id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: uuid(100) };
  const resource = `resource:task:${taskId}`, assignment = `resource:taskAssignment:${taskId}`;
  const scene = (task: unknown, more: Partial<Scene> = {}): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), ...more, resources: {
    "resource:goalMap": read(waitingMap()), [resource]: read(task), [assignment]: read({ assignment: null }),
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
      { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
  } });
  const toTask = async (page: any) => {
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
    await row.waitFor({ timeout: 5_000 });
    // A list that has just come up takes no press for a moment.
    await page.waitForTimeout(800);
    await row.click();
    await page.getByRole("region", { name: "说明和验收" }).or(page.getByRole("region", { name: "请你看" })).or(page.getByRole("region", { name: "真用下来" })).first().waitFor({ timeout: 5_000 });
    await stood(page);
  };
  const commands = async (sent: (name: string) => Promise<any[]>) => (await sent("command.run")).map(input => input.command);
  const kept = async (sent: (name: string) => Promise<any[]>) => {
    const drafts: Record<string, string> = {};
    for (const written of await sent("draft.write")) if (written.text) drafts[written.key] = written.text; else delete drafts[written.key];
    return drafts;
  };
  return { detail, delivery, resource, assignment, scene, toTask, commands, kept };
}

test("the Task page: a press held over a reading is done only if nothing it goes by has changed, as it was at the press", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { detail, delivery, resource, scene, toTask, commands } = taskKit();
  const under = (more: Record<string, unknown> = {}) => detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery], ...more });
  const saw = (id: number, observer: string, result: string, more: Record<string, unknown> = {}) => ({ id: uuid(id), deliveryId: delivery.id, observer, result, reason: "看过了", createdAt: at(id - 496), actorId: observer, observerKind: "human", ...more });
  // Accepted and handed over: how it serves is asked of the person.
  const accepted = under({ observations: [saw(501, "owner", "used")], completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
  const handoff = { projectId: uuid(1), taskId, taskRevisionId: "rev", version: 3, teamVersion: 1, recipientActorId: "owner", assignedBy: uuid(101), actorId: "owner", at: at(3), note: "接手了", state: "accepted" };
  const record = { id: uuid(700), deliveryId: delivery.id, actorId: uuid(101), result: "bad", seen: "第三列还是英文", where: "对账", usedAt: at(6), createdAt: at(6), revision: { actorId: uuid(101) } };

  /** Pressed while the Task is read again. */
  const overAReading = async (page: any, before: unknown, press: () => Promise<void>) => {
    await push(page, resource, { ...read(before), freshness: "checking" });
    await stood(page);
    await press();
    await page.locator("main").getByText(/正在核对/).waitFor({ timeout: 5_000 });
  };
  /** Nothing went, whatever is said of it: looked at first, so that a press that went anyway is what fails. */
  const notSent = async (page: any, sent: (name: string) => Promise<any[]>) => {
    await page.waitForTimeout(500);
    assert.deepEqual((await commands(sent)).map((command: any) => command.type), []);
  };
  const use = async () => {
    const opened = await open(t, dist, scene(accepted));
    await toTask(opened.page);
    const main = opened.page.locator("main"), box = main.getByRole("textbox", { name: "用的时候看到了什么" }), good = main.getByRole("button", { name: "好用", exact: true });
    await box.fill("对得上");
    await stood(opened.page);
    return { ...opened, main, box, good };
  };

  const was = accepted as { task: Record<string, unknown>; completion: { liveUse: Record<string, unknown> } };
  for (const [name, meanwhile, said] of [
    ["somebody recorded how it served", { completion: { ...was.completion, liveUse: { ...was.completion.liveUse, records: [record] } } }, "刚有人记了用得怎样"],
    ["another verdict of the person's own was recorded elsewhere", { observations: [saw(501, "owner", "used"), saw(502, "owner", "used")] }, "这份交付刚有人交过验收或意见"],
    ["the hand-off moved on", { personalHandoff: { ...handoff, recipientActorId: uuid(100), state: "released", version: 4 } }, "交接变了"],
    ["the Task was closed", { task: { ...was.task, state: "done" } }, "任务的状态变了"],
    ["the Task moved on a version", { task: { ...was.task, version: 9 } }, "任务刚有改动"],
  ] as const) await t.test(`not sent: ${name}`, async () => {
    const { page, sent, main, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    await push(page, resource, read({ ...(accepted as object), ...meanwhile }));
    await notSent(page, sent);
    await main.getByText(`${said}，没有发。看一眼再点。`).waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "对得上");
  });

  await t.test("not sent: another delivery came while a result was about to be handed in", async () => {
    const mine = detail({ personalHandoff: handoff });
    const { page, sent } = await open(t, dist, scene(mine));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "结果" });
    await box.fill("打过了，说好周三");
    await stood(page);
    await overAReading(page, mine, () => main.getByRole("button", { name: "交结果" }).click());
    await push(page, resource, read(detail({ personalHandoff: handoff, deliveries: [delivery] })));
    await notSent(page, sent);
    await main.getByText("换了新的交付，没有发。看一眼再点。").waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "打过了，说好周三");
  });

  for (const [name, result] of [["accepted it", "used"], ["sent it back", "failed"]] as const) await t.test(`not sent: somebody else ${name} while the person's check was about to go`, async () => {
    const review = under();
    const { page, sent } = await open(t, dist, scene(review));
    await toTask(page);
    const main = page.locator("main");
    await main.getByRole("button", { name: "看到了" }).click();
    await stood(page);
    await overAReading(page, review, () => main.getByRole("button", { name: "看完了，没问题" }).click());
    await push(page, resource, read(under({ observations: [saw(503, uuid(101), result)] })));
    await notSent(page, sent);
    await main.getByText("这份交付刚有人交过验收或意见，没有发。看一眼再点。").waitFor({ timeout: 5_000 });
  });

  await t.test("what goes is what was there at the press: the box is locked meanwhile", async () => {
    const { page, sent, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    assert.equal(await box.isEditable(), false);
    assert.equal(await good.isDisabled(), true);
    await push(page, resource, read(accepted));
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "command.run"), undefined, { timeout: 5_000 });
    assert.deepEqual((await commands(sent)).map((command: any) => command.seen), ["对得上"]);
  });

  await t.test("nothing read back in five seconds: not sent, and said", async () => {
    const { page, sent, main, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    await main.getByText("等了 5 秒还没读到最新的，没有发。可以再点一次。").waitFor({ timeout: 8_000 });
    assert.equal(await box.isEditable(), true);
    await push(page, resource, read(accepted));
    await stood(page);
    assert.equal((await commands(sent)).length, 0);
    assert.equal(await box.inputValue(), "对得上");
  });

  await t.test("left before it was read back: not sent, and the words are kept", async () => {
    const { page, sent, box, good } = await use();
    await overAReading(page, accepted, () => good.click());
    await toToday(page);
    await push(page, resource, read(accepted));
    await toTask(page);
    assert.equal(await box.inputValue(), "对得上");
    assert.equal((await commands(sent)).length, 0);
  });

  await t.test("an answer that does not send it back is not written as failed", async () => {
    const { page } = await open(t, dist, scene(under({ observations: [saw(504, "owner", "notUsed", { reviewVerdict: "owner", reason: "这一条要使用者定" })],
      proposal: { consumer: uuid(101), acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] } })));
    await toTask(page);
    const main = page.locator("main");
    await main.getByText("交给使用者定").waitFor({ timeout: 5_000 });
    assert.equal(await main.getByText("没通过").count(), 0);
  });

  await t.test("taken records are read a few Tasks at a time, the rest in turn", async () => {
    const drafts = Object.fromEntries(Array.from({ length: 7 }, (_, n) => [`task-done:${uuid(360 + n)}:${delivery.id}:use`, JSON.stringify({ operationId: uuid(800 + n), said: ["对得上"] })]));
    const { page } = await open(t, dist, scene(detail(), { drafts }));
    const asked = (): Promise<string[]> => page.evaluate(() => [...new Set((window as any).subscribed.filter((key: string) => /^resource:task:.*0036\d$/.test(key)))]);
    await page.waitForFunction(() => (window as any).subscribed.some((key: string) => /^resource:task:.*0036\d$/.test(key)), undefined, { timeout: 5_000 });
    await page.waitForTimeout(500);
    const first = await asked();
    assert.equal(first.length, 4);
    await push(page, first[0]!, { data: null, readAt: null, freshness: "failed", error: { code: "NOT_FOUND", message: "Task was not found" } });
    await page.waitForFunction(() => new Set((window as any).subscribed.filter((key: string) => /^resource:task:.*0036\d$/.test(key))).size === 5, undefined, { timeout: 5_000 });
  });
});

test("the Task page: what only the person can do is said there, only on what is latest, and is not done twice", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { detail, delivery, resource, assignment, scene, toTask, commands, kept } = taskKit();

  // As the service answers: every step of a hand-off writes its own words over the note, and only the history keeps what was handed over.
  const handoff = { projectId: uuid(1), taskId, taskRevisionId: "rev", version: 2, teamVersion: 1, recipientActorId: "owner", assignedBy: uuid(101), actorId: uuid(101), at: at(2), note: "给老客打电话，记下怎么说的", state: "assigned" };
  const step = (state: string, version: number, note: string) => ({ ...handoff, state, version, note, actorId: "owner", at: at(version) });
  const history = `resource:taskHandoffs:${taskId}`;

  await t.test("a Task handed to me says what to take over before and after it is taken; work is not set going meanwhile", async t => {
    const { page, sent } = await open(t, dist, scene(detail({ personalHandoff: handoff })));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("region", { name: "等你接手" });
    await box.getByRole("heading", { name: "统筹交给你接手" }).waitFor({ timeout: 5_000 });
    await box.getByText("给老客打电话，记下怎么说的").waitFor();
    assert.equal(await main.getByRole("button", { name: "让统筹开工" }).count(), 0);
    await main.getByText("等你接手，见上面").waitFor();
    // A reason typed and then thought better of is not the result.
    await stood(page);
    await box.getByRole("button", { name: "接不了" }).click();
    await box.getByRole("textbox", { name: "为什么接不了" }).fill("这两天不在");
    await stood(page);
    await box.getByRole("button", { name: "不退了" }).click();
    await stood(page);
    await box.getByRole("button", { name: "接过来" }).click();
    await main.getByText("已经记下，还在读回").waitFor({ timeout: 5_000 });
    const [first, ...others] = await commands(sent);
    assert.deepEqual([first.type, first.action, first.expectedVersion, others.length], ["task.handoff.respond", "accept", 2, 0]);
    await toToday(page);
    await toTask(page);
    await main.getByText("已经记下，还在读回").waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("button", { name: "接过来" }).isDisabled(), true);
    const accepted = step("accepted", 3, "接手了");
    await push(page, history, read({ items: [accepted, handoff], nextCursor: null }));
    await push(page, resource, read(detail({ personalHandoff: accepted })));
    const taken = main.getByRole("region", { name: "你接手的" });
    await taken.getByRole("heading", { name: "你接手了，做完在这里交结果" }).waitFor({ timeout: 5_000 });
    await taken.getByText("给老客打电话，记下怎么说的").waitFor({ timeout: 5_000 });
    assert.equal(await main.getByText("已经记下，还在读回").count(), 0);
    assert.equal(await taken.getByRole("textbox", { name: "结果" }).inputValue(), "");
    assert.deepEqual(Object.keys(await kept(sent)).filter(key => key.startsWith("words:")), [], "nothing is left to be told as unsent");
    await main.getByText("你接手了，做完在上面交结果").waitFor();
    // Where the step that handed it over cannot be had, the Task's own words stand there.
    await push(page, history, { data: null, readAt: null, freshness: "failed", error: { code: "HTTP_404", message: "没有" } });
    await taken.getByText("导出对不上").waitFor({ timeout: 5_000 });
  });

  await t.test("a result that did not get through goes back into its box; handed in, the page says whose turn it is", async t => {
    const accepted = step("accepted", 3, "接手了");
    const given = scene(detail({ personalHandoff: accepted }));
    given.resources![history] = read({ items: [accepted, handoff], nextCursor: null });
    const { page } = await open(t, dist, given);
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "结果" });
    await box.fill("打过了，三位都记下了");
    await page.evaluate(() => { (window as any).refuse = { code: "VERSION_CONFLICT", message: "版本变了" }; });
    await stood(page);
    await main.getByRole("button", { name: "交结果" }).click();
    await main.getByRole("region", { name: "你接手的" }).getByRole("alert").waitFor({ timeout: 5_000 });
    assert.equal(await box.inputValue(), "打过了，三位都记下了");
    const submitted = step("submitted", 4, "打过了，三位都记下了");
    await push(page, history, read({ items: [submitted, accepted, handoff], nextCursor: null }));
    await push(page, resource, read(detail({ personalHandoff: submitted })));
    await main.getByText("给老客打电话，记下怎么说的").waitFor({ timeout: 5_000 });
    await main.getByRole("region", { name: "交接" }).getByRole("status").filter({ hasText: "结果交上去了" }).waitFor({ timeout: 5_000 });
    await main.locator("[role=status]").filter({ hasText: /^结果交上去了，等.+核对$/ }).nth(1).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByText("等你接手，见上面").count(), 0);
  });

  await t.test("what was taken of a Task nobody opens again is let go when that delivery is gone, the Task closed or not there", async t => {
    const other = uuid(350), key = (task: string, of: string, what: string) => `task-done:${task}:${of}:${what}`;
    const record = JSON.stringify({ operationId: uuid(501), said: ["说过的话", "[]", "[]"] });
    const delivery = { id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), taskId };
    const current = key(taskId, uuid(302), "opinion"), older = key(taskId, uuid(301), "opinion"), started = key(taskId, "rev", "say:start"), served = key(taskId, uuid(302), "use"), lost = key(other, uuid(303), "opinion");
    const { page } = await open(t, dist, { ...scene(detail({ deliveries: [delivery] })), drafts: { [current]: record, [older]: record, [started]: record, [served]: record, [lost]: record } });
    const left = () => page.evaluate(async () => (await (window as any).evoloop.request("draft.under", { prefix: "task-done:" })).value.drafts.map((item: any) => item.key).sort());
    const until = async (expected: string[]) => {
      await page.waitForFunction(async count => (await (window as any).evoloop.request("draft.under", { prefix: "task-done:" })).value.drafts.length === count, expected.length, { timeout: 5_000 });
      assert.deepEqual(await left(), [...expected].sort());
    };
    // Of an earlier delivery: gone. The rest still wait to be read back.
    await until([current, started, served, lost]);
    await push(page, `resource:task:${other}`, { data: null, readAt: null, freshness: "failed", error: { code: "NOT_FOUND", message: "Task was not found" } });
    await until([current, started, served]);
    // Closed: nothing will offer these again, but for saying how it served.
    await push(page, resource, read(detail({ deliveries: [delivery], task: { ...detail().task, state: "done" } })));
    await until([served]);
  });

  await t.test("turned back to whoever gave it, a Task is not set going; let go, it can be again", async t => {
    const returned = step("returned", 3, "这两天不在");
    const { page } = await open(t, dist, scene(detail({ personalHandoff: returned })));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" });
    await main.getByText("已经退回给统筹，等统筹处理").waitFor({ timeout: 5_000 });
    assert.equal(await start.count(), 0);
    assert.equal(await main.getByText("可以开工了").count(), 0);
    await push(page, resource, read(detail({ personalHandoff: step("released", 4, "先放着") })));
    await start.waitFor({ timeout: 5_000 });
  });

  await t.test("a history read before this hand-off does not give what an earlier one asked for", async t => {
    const earlier = [step("accepted", 3, "接手了"), handoff], now = step("accepted", 6, "接手了");
    const given = scene(detail({ personalHandoff: now }));
    given.resources![history] = { ...read({ items: earlier, nextCursor: null }), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } };
    const { page } = await open(t, dist, given);
    await toTask(page);
    const box = page.locator("main").getByRole("region", { name: "你接手的" });
    await box.getByText("导出对不上").waitFor({ timeout: 5_000 });
    assert.equal(await box.getByText("给老客打电话，记下怎么说的").count(), 0);
    await push(page, history, read({ items: [now, step("assigned", 5, "原判据 1：甲\n退回原因：少两位"), ...earlier], nextCursor: null }));
    await box.getByText("退回原因：少两位").waitFor({ timeout: 5_000 });
  });

  await t.test("nothing is set going or handed in on a Task that could not be read again", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main"), start = main.getByRole("button", { name: "让统筹开工" }), held = main.getByText("正在核对最新的");
    await start.waitFor({ timeout: 5_000 });
    for (const key of [resource, assignment]) {
      const before = key === resource ? detail() : { assignment: null };
      // Read again for a moment: nothing turns grey, and a press is held.
      await push(page, key, { ...read(before), freshness: "checking" });
      await stood(page);
      assert.equal(await start.isDisabled(), false);
      await start.click();
      await held.waitFor({ timeout: 5_000 });
      await push(page, key, { ...read(before), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
      await main.getByText("没读到最新的任务，先不能开工").waitFor({ timeout: 5_000 });
      assert.equal(await start.count(), 0);
      await push(page, key, read(before));
      await start.waitFor({ timeout: 5_000 });
    }
    // Held, and read back changed: what was pressed on is not what is there now.
    await push(page, resource, { ...read(detail()), freshness: "checking" });
    await stood(page);
    await start.click();
    await push(page, resource, read(detail({ task: { ...(detail() as any).task, version: 9 } })));
    await main.getByText("任务刚有改动，没有发。看一眼再点。").waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    // Held, and read back as it was: sent, once.
    await push(page, resource, read(detail()));
    await push(page, resource, { ...read(detail()), freshness: "checking" });
    await stood(page);
    await start.click();
    await held.waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    await push(page, resource, read(detail()));
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "chat.send").length === 1, undefined, { timeout: 5_000 });
    const review = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery] });
    await push(page, resource, read(review));
    await main.getByRole("button", { name: "看现在的" }).or(main.getByRole("button", { name: "看到了" })).first().waitFor({ timeout: 5_000 });
    if (await main.getByRole("button", { name: "看现在的" }).count()) await main.getByRole("button", { name: "看现在的" }).click();
    await stood(page);
    await main.getByRole("button", { name: "看到了" }).click();
    const hand = main.getByRole("button", { name: "看完了，没问题" });
    await hand.waitFor({ timeout: 5_000 });
    await push(page, resource, { ...read(review), freshness: "failed", error: { code: "CLIENT_ERROR", message: "读不到" } });
    await main.getByText("没读到最新的任务，先不能交").waitFor({ timeout: 5_000 });
    assert.equal(await hand.isDisabled(), true);
  });

  await t.test("a verdict the service took and the Task does not show yet stays taken, after leaving and after opening again", async t => {
    const review = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery] });
    const { page, sent } = await open(t, dist, scene(review));
    await toTask(page);
    const main = page.locator("main"), taken = main.getByText("已经记下，还在读回");
    await main.getByRole("button", { name: "看到了" }).click();
    await stood(page);
    await main.getByRole("button", { name: "看完了，没问题" }).click();
    await taken.waitFor({ timeout: 5_000 });
    await toToday(page);
    await toTask(page);
    await taken.waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("button", { name: "看完了，没问题" }).count(), 0);
    assert.equal(await main.getByRole("button", { name: /重看/ }).count(), 0);
    assert.equal((await commands(sent)).length, 1);
    // Opened again, with what this computer had written down.
    const again = await open(t, dist, scene(review, { drafts: await kept(sent) }));
    await toTask(again.page);
    await again.page.locator("main").getByText("已经记下，还在读回").waitFor({ timeout: 5_000 });
    assert.equal(await again.page.locator("main").getByRole("button", { name: "看到了" }).count(), 0);
    await push(again.page, resource, read({ ...review, observations: [{ id: uuid(500), deliveryId: delivery.id, observer: "owner", result: "used", reason: "1 处都看到了", evidence: "在客户端任务页逐处看的", createdAt: at(8), actorId: "owner", observerKind: "human",
      conditionReview: { results: [{ number: 1, result: "passed" }] } }] }));
    await again.page.locator("main").getByText("已经记下，还在读回").waitFor({ state: "detached", timeout: 5_000 });
    // Read back: the record of it goes.
    await again.page.waitForFunction(() => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key.startsWith("task-done:") && input.text === ""), undefined, { timeout: 5_000 });
  });

  await t.test("what was accepted says it is to be closed: closed here with the right to, else said where", async t => {
    const accepted = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery],
      observations: [{ id: uuid(502), deliveryId: delivery.id, observer: "owner", result: "used", reason: "1 处都看到了", createdAt: at(4), actorId: "owner", observerKind: "human" }],
      proposal: { consumer: "owner", acceptanceMode: "human_required", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] }, completion: undefined });
    const { page, sent } = await open(t, dist, scene(accepted));
    await toTask(page);
    const box = page.locator("main").getByRole("region", { name: "等你收尾" });
    await box.getByRole("button", { name: "关掉这件任务" }).click();
    await box.getByText("已经记下，还在读回").waitFor({ timeout: 5_000 });
    const [close, ...others] = await commands(sent);
    assert.deepEqual([close.type, close.deliveryId, close.expectedVersion, close.acceptanceResult, close.acceptanceEvidence, others.length], ["task.close", delivery.id, 4, "met", "1 处都看到了", 0]);
    const without = scene(accepted);
    without.resources!["resource:me"] = read({ mayRelease: false, mayMessage: true, mayAccept: true, mayClose: false, identityKind: "human" });
    const other = await open(t, dist, without);
    await toTask(other.page);
    await other.page.locator("main").getByText("这个身份关不了").waitFor({ timeout: 5_000 });
    assert.equal(await other.page.locator("main").getByRole("button", { name: "关掉这件任务" }).count(), 0);
  });

  await t.test("setting work going that was not confirmed can be sent again as the same operation, and stays said after opening again", async t => {
    const { page, sent } = await open(t, dist, scene(detail()));
    await toTask(page);
    const main = page.locator("main");
    await page.evaluate(() => { (window as any).standing = { state: "pending", unconfirmed: true, again: true }; });
    await main.getByRole("button", { name: "让统筹开工" }).click();
    const again = main.getByRole("button", { name: "再发一次" });
    await again.waitFor({ timeout: 8_000 });
    await stood(page);
    await again.click();
    const [first] = await sent("chat.send"), [retried] = await sent("chat.retry");
    assert.equal(retried.operationId, first.operationId);
    assert.equal((await sent("chat.send")).length, 1);
    await page.evaluate(() => { (window as any).standing = { state: "applied" }; });
    await main.getByText("已跟统筹说").waitFor({ timeout: 8_000 });
    // Nobody may have acted on it: said once more, as a new operation.
    await stood(page);
    await main.getByRole("button", { name: "再说一次" }).click();
    await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "chat.send").length === 2, undefined, { timeout: 5_000 });
    const [before, after] = await sent("chat.send");
    assert.notEqual(after.operationId, before.operationId);
    await main.getByText("已跟统筹说").waitFor({ timeout: 8_000 });
    const reopened = await open(t, dist, scene(detail(), { drafts: await kept(sent) }));
    await toTask(reopened.page);
    await reopened.page.locator("main").getByText("已跟统筹说").waitFor({ timeout: 5_000 });
    assert.equal(await reopened.page.locator("main").getByRole("button", { name: "让统筹开工" }).count(), 0);
  });

  await t.test("how it went in use, taken and not read back, is not asked for again", async t => {
    const used = detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: uuid(100), content: "导出对不上", currentRevisionId: "rev", version: 4 }, deliveries: [delivery],
      observations: [{ id: uuid(501), deliveryId: delivery.id, observer: "owner", result: "used", reason: "看到了", createdAt: at(4), actorId: "owner", observerKind: "human" }],
      completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } } });
    const { page, sent } = await open(t, dist, scene(used));
    await toTask(page);
    const main = page.locator("main"), box = main.getByRole("textbox", { name: "用的时候看到了什么" });
    await box.fill("对得上");
    await stood(page);
    await main.getByRole("button", { name: "好用", exact: true }).click();
    await main.getByText("已经记下，还在读回").waitFor({ timeout: 5_000 });
    await toToday(page);
    await toTask(page);
    await main.getByText("已经记下，还在读回").waitFor({ timeout: 5_000 });
    assert.equal(await box.count(), 0);
    assert.equal((await commands(sent)).length, 1);
  });
});
