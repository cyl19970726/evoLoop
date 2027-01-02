// What the desktop client's browser tests share. The pages reach the main process only through `window.evoloop`, so a stand-in for it is all they
// need: what they ask is written down, and what they see is made up here. The tests live with the workbench's because that is where CI's browser
// job looks, split so that no one file comes near the runner's limit for a file; CI's groups get as even a share of them as they can. They need
// EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE; EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH picks a browser.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

export const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;

const required = process.env.EVOLOOP_BROWSER_TEST_REQUIRED === "1";

const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;

export const skip = !modulePath && !required && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE";

const repo = resolve(import.meta.dirname, "../../..");

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const sessionId = uuid(200), sessionKey = `owned:${sessionId}`, taskId = uuid(300);

export const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 8, minute)).toISOString();

export const read = (data: unknown) => ({ data, readAt: at(59), freshness: "current", error: null });
/** A row of the open work as the main process has it: being made, by whom. */
export const inHand = (by: string | null, more: object = {}) => ({ step: "做", waits: "work", since: at(2), by, from: null, back: false, ...more });
/** The open work as the main process gives it: every row says where it stands. One given without is being made by its role. */
export const openWork = (tasks: ReadonlyArray<{ owner?: string | null; at?: object }>, more = false) => read({ tasks: tasks.map(task => ({ at: inHand(task.owner ?? null), ...task })), more });

export const step = (n: number, turnId = "t1") => ({ id: `s${n}`, turnId, nativeItemId: `n${n}`, kind: "tool", name: "Command", summary: "Command", preview: `step ${n}`, state: "completed", exitCode: 0, durationMs: 1000, occurredAt: at(1), origin: null });

export const words = (id: string, body: string, turnId = "t1") => ({ id, turnId, nativeItemId: id, kind: "message", role: "input", phase: "unknown", state: "completed", body, occurredAt: at(0), origin: null, clientId: null, author: { kind: "actor", id: "owner", label: "owner" }, freshness: "persisted", truncated: false });

export const turn = (more: Record<string, unknown> = {}) => ({ id: "t1", state: "completed", failure: null, startedAt: at(0), completedAt: at(2), origin: null, ...more });

export const chatOf = (entries: unknown[], turns: unknown[], more: Record<string, unknown> = {}) =>
  ({ title: "开发甲", segments: [{ sessionKey, handover: null, entries, turns }], older: "end", outgoing: [], session: "idle", ...more });

export interface Scene { /** With the bars that scroll drawn, as a browser is told not to when nobody looks at it. */ bars?: boolean; chat: unknown; decisions?: unknown[]; recovery?: unknown; resources?: Record<string, unknown>; /** The page's clock starts here. */ clock?: string;
  /** Where this computer is; the runner's own place when not said. */ timezoneId?: string;
  /** What is written down on this machine when the pages come up, and what the service says became of an operation. */ drafts?: Record<string, string>; standings?: Record<string, unknown>;
  /** The Document handed in: its words, and the pictures attached to that revision. `html`: it is of web format, or these of them are. */ handed?: { words: string; pictures: Array<{ path: string; bytes: number[] }>; html?: boolean | string[] };
  /** What the Task was registered with as how it looks now and should; answered a moment after it is asked, as reading files is. */
  taskPictures?: Array<{ path: string; bytes: number[] }>;
  /** How the review of a session's changes stands. */ reviews?: unknown;
  /** What a session's scene reads, by the reading's name (shared/scene.ts). */ sceneReads?: Record<string, unknown>;
  /** The bytes of the chat's pictures, by mediaId; a picture not named here comes back empty. */ media?: Record<string, number[]>;
  /** What this machine keeps of where pages stood, by the page's name (place.read). */ places?: Record<string, string>;
  /** What the main process already has available for offline search. */ searchCache?: unknown }

/** The stand-in for `window.evoloop`, as the text of a function: what the test runner adds to compiled functions does not exist in the page. */
const bridge = `function (given) {
  const listeners = new Map(), sent = [];
  const keyOf = topic => topic.kind === "resource" ? "resource:" + topic.ref.name + (topic.ref.id ? ":" + topic.ref.id : "") : topic.kind;
  const goneUp = (input, sessionId) => {
    const number = window.uploads = (window.uploads || 0) + 1;
    const made = { mediaId: "00000000-0000-4000-8000-" + String(700 + number).padStart(12, "0"), sessionId, kind: input.bytes[0] === 137 ? "image" : "file",
      name: input.name, byteSize: input.bytes.length, width: 1, height: 1 };
    return window.holdUploads ? new Promise(done => { (window.uploading ||= []).push(() => done(made)); }) : made;
  };
  const drafts = new Map(Object.entries(given.drafts || {}));
  const search = given.searchCache || { recent: [], tasks: [], documents: [] };
  // One answer for each request of the bridge's contract (shared/bridge.ts) that the pages send. A name that is not here fails the test by name.
  const nothingBack = () => null;
  const answers = {
    "draft.read": input => ({ text: drafts.get(input.key) || "" }),
    "draft.under": input => ({ drafts: [...drafts].filter(([key]) => key.startsWith(input.prefix)).map(([key, text]) => ({ key, text })) }),
    "draft.write": input => { if (input.text) drafts.set(input.key, input.text); else drafts.delete(input.key); return null; },
    "operation.look": input => (given.standings || {})[input.operationId] || window.standing || { state: "pending" },
    "operation.dismiss": nothingBack,
    "task.pictures": () => {
      const pictures = (given.taskPictures || []).map(item => ({ path: item.path, side: "current", evidence: true, mediaType: "image/png", bytes: new Uint8Array(item.bytes), problem: null }));
      const answer = { pictures, unread: false, unlisted: false, problem: null };
      return pictures.length ? new Promise(done => setTimeout(() => done(answer), 400)) : answer;
    },
    "skill.words": input => ({ words: "# " + input.name + "\\n\\n先查有没有同一单，再登记。" }),
    "document.words": input => { const web = given.handed && given.handed.html; return { words: (given.handed && given.handed.words) || "这是交来的那一版。", html: Array.isArray(web) ? web.includes(input.documentId) : !!web, whole: true }; },
    "document.pictures": () => ({ pictures: ((given.handed && given.handed.pictures) || []).map(item => ({ path: item.path, mediaType: "image/png", bytes: new Uint8Array(item.bytes), problem: null, evidence: false, side: null })), unread: false, unlisted: false, problem: null }),
    "own.review": () => given.reviews || { review: null, before: null, reviewers: [], blocked: null },
    "own.askReview": () => given.reviews, "own.skipReview": () => given.reviews, "own.stopReview": () => given.reviews,
    "place.read": input => ({ text: (given.places || {})[input.page] || null }),
    "place.write": nothingBack,
    "search.cached": () => search,
    "search.visit": ({ target }) => { search.recent = [target, ...search.recent.filter(row => row.kind !== target.kind || row.id !== target.id)].slice(0, 5); return null; },
    "search.titles": ({ query }) => window.searchAnswer ? new Promise(done => window.searchAnswer(query, done)) : { matches: [], counts: { task: 0, document: 0 } },
    "search.restore": nothingBack,
    "look.set": nothingBack,
    // What these come back with is what a test puts in their place.
    "own.create": nothingBack,
    "own.branches": () => [],
    "own.retry": nothingBack,
    "own.resume": nothingBack,
    "own.find": nothingBack,
    "own.stopHelpers": nothingBack,
    "own.ending": nothingBack,
    "own.end": nothingBack,
    "own.model": nothingBack,
    "account.dismissNotice": nothingBack,
    "storage.acknowledge": nothingBack,
    "space.select": nothingBack,
    "link.retry": nothingBack,
    "network.back": nothingBack,
    "resource.refresh": nothingBack,
    "chat.older": nothingBack,
    // A test may put what the service found to stop in its place, or a refusal.
    "turn.stop": () => window.stopped || { turnId: "t1" },
    "chat.away": nothingBack,
    "chat.withdraw": nothingBack,
    "chat.retry": nothingBack,
    // Words put back into a box: a test says which, and what they carried. As the main process does, their drafts are written before it answers.
    "chat.edit": () => {
      const back = window.back;
      if (!back) return { text: "" };
      drafts.set("chat:seat:" + back.seatId, back.text);
      const hung = back.attachments.map(item => Object.assign({ uploadedAt: new Date().toISOString() }, item));
      // back.overwritten: an upload that finished just then wrote its own note of the box over this one.
      if (!back.overwritten) drafts.set("media:chat:seat:" + back.seatId, JSON.stringify(hung));
      return { text: back.text, attachments: hung };
    },
    // Numbered as they go up. Held until the test lets the next one through, where it says so.
    "chat.attach": input => goneUp(input, window.seatNow || "00000000-0000-4000-8000-000000000200"),
    // For the first words of a new session, which are in no Session yet.
    "own.attach": input => goneUp(input, ""),
    // The seat's main Session as the service has it this moment: a test that changes it says which.
    "chat.uploadsTo": () => ({ sessionId: window.seatNow || "00000000-0000-4000-8000-000000000200" }),
    "chat.send": () => {
      const ids = { operationId: crypto.randomUUID(), messageId: crypto.randomUUID() };
      // Held until the test says how the service answered.
      return window.hold ? new Promise(done => { window.answer = more => done(Object.assign(ids, more)); }) : ids;
    },
    "external.open": () => null,
    "preview.show": nothingBack,
    "preview.hide": nothingBack,
    "preview.go": nothingBack,
    // Every port answers with a page but those a test says do not.
    "preview.probe": input => window.holdProbes ? new Promise(done => { (window.probing ||= []).push(done); }) : !(window.notPages || []).some(no => no === input.port || no === "" + input.port + input.path),
    "preview.back": nothingBack,
    "preview.reload": nothingBack,
    "preview.live": nothingBack,
    "preview.still": nothingBack,
    "preview.at": nothingBack,
    "webdoc.show": nothingBack,
    "webdoc.hide": nothingBack,
    "webdoc.retry": nothingBack,
    "webdoc.still": nothingBack,
    // A session's scene: what a test gives in \`given.sceneReads\` by the reading's name, or name and span, else a working directory with nothing in it.
    "scene.read": input => (given.sceneReads || {})[input.read.name + ":" + input.read.range] || (given.sceneReads || {})[input.read.name] || ({
      changes: { range: input.read.range, base: "main", branch: null, files: [], truncated: false, asOf: "2026-01-01T00:00:00Z", tree: null, unavailable: null, undo: { available: false, reason: "" } },
      tree: { items: [], truncated: false },
      file: { kind: "text", path: input.read.path, byteSize: 0, text: "", truncated: false },
      processes: { commands: [], services: [], check: null, unavailable: null, asOf: "2026-01-01T00:00:00Z" },
    })[input.read.name],
    // As the service does: what is read after an undo offers to take it back, and after that the undo again.
    "scene.undo": () => { const was = (given.sceneReads || {}).changes; if (was) { given.before = was; given.sceneReads.changes = { ...was, tree: "after", undo: { available: false, reason: "这一轮已经撤销了。", restore: { undoId: "u1", at: "2026-01-01T00:00:00Z", files: 1 } } }; } return { undoId: "u1", undone: [], kept: [], tree: "after" }; },
    "scene.restore": () => { if (given.before) given.sceneReads.changes = given.before; return { restored: [], tree: "before" }; },
    "own.pullRequest": () => null,
    "own.checks": () => null,
    "own.checkLog": () => ({ lines: [], cut: false }),
    "account.logout": () => window.signOut,
    "chat.media": input => ({ bytes: new Uint8Array((given.media || {})[input.mediaId] || []), mediaType: "image/png" }),
    "picture.copy": nothingBack,
    "picture.save": input => ({ id: "00000000-0000-4000-8000-000000000999", name: input.name }),
    "picture.reveal": nothingBack,
    "command.run": () => window.slow ? new Promise(done => { window.answerCommand = done; }) : window.refuse ? { status: "rejected", operationId: crypto.randomUUID(), error: window.refuse, currentVersion: null } : window.lost ? { status: "unconfirmed", operationId: "lost-1" } : { status: "applied", operationId: crypto.randomUUID(), entityId: crypto.randomUUID() },
  };
  window.sent = sent;
  // What a test reads of a session's scene, to change it while the page is open.
  window.sceneReads = (given.sceneReads ||= {});
  window.push = (key, message) => { for (const listener of listeners.get(key) || []) listener(message); };
  window.evoloop = {
    onSearch: open => { window.menuSearch = open; return () => { delete window.menuSearch; }; },
    request: async (name, input) => {
      sent.push([name, input]);
      if (name === "external.open" && !input.url.startsWith("https:")) return { ok: false, error: { code: "INVALID_REQUEST", message: "没有这个请求。" } };
      if (!Object.hasOwn(answers, name)) {
        const why = "假桥没有登记这个请求：" + name;
        setTimeout(() => { throw new Error(why); });
        return { ok: false, error: { code: "INVALID_REQUEST", message: why } };
      }
      // A test says which requests are refused just now, and with what.
      if (window.fails && window.fails[name]) return { ok: false, error: window.fails[name] };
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
export const stood = (page: any) => page.waitForFunction(() => !document.querySelector("[data-settling]"), undefined, { timeout: 3_000 });

const opened = new WeakMap<TestContext, { closing: Array<() => unknown>; problems: string[] }>();

/**
 * What a test has opened, and what went wrong on its pages. Everything is closed before anything is asserted, in one hook: a hook that throws
 * stops the ones after it, and a browser left open keeps the process alive until the whole run is cut off.
 */
export function held(t: TestContext) {
  const known = opened.get(t);
  if (known) return known;
  const mine = { closing: [] as Array<() => unknown>, problems: [] as string[] };
  opened.set(t, mine);
  t.after(async () => {
    await Promise.allSettled(mine.closing.map(async close => close()));
    assert.deepEqual(mine.problems, [], "the page reported errors");
  });
  return mine;
}

const browsing = new Map<boolean, Promise<any>>();
after(async () => { for (const one of browsing.values()) await (await one).close(); });
/** One browser for a file's tests; every opening has a context of its own, so nothing is carried from one to the next. */
function browser(bars: boolean): Promise<any> {
  const started = browsing.get(bars) ?? (async () => {
    const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
    return chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}), ...bars ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {} });
  })();
  browsing.set(bars, started);
  return started;
}

/** The built pages in a browser, signed in to one project with one agent, on that agent's page. */
export async function open(t: TestContext, dist: string, scene: Scene) {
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
  const context = await (await browser(scene.bars ?? false)).newContext({ viewport: { width: 1280, height: 800 }, ...scene.timezoneId ? { timezoneId: scene.timezoneId } : {} }); closing.push(() => context.close());
  const page = await context.newPage();
  page.on("pageerror", (error: Error) => problems.push(error.message));
  const spaceId = "a".repeat(32);
  const topics: Record<string, unknown> = {
    app: { spaces: [{ id: spaceId, origin: "http://127.0.0.1", projectId: uuid(1), projectTitle: "示例项目", actorId: "owner" }], currentId: spaceId, waiting: {}, notice: null, storage: null },
    link: { state: "online", chat: true },
    operations: [],
    scene: { what: [] },
    // A web-format Document's view, not read yet (shared/webdoc.ts).
    webdoc: { state: "loading", message: null, offline: false, missing: [] },
    chat: { kind: "snapshot", snapshot: read(scene.chat) },
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] }] }),
    "resource:decisions": read({ items: scene.decisions ?? [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] }),
    "resource:me": read({ mayRelease: true, mayMessage: true }),
    // Read where the pages count what waits. Today lists the Tasks that wait from here too, and gives no number before it is read.
    "resource:goalMap": read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], tasks: [], truncated: false }),
    "resource:zone": read({ timeZone: "Asia/Shanghai" }),
    [`resource:recovery:${sessionId}`]: read(scene.recovery ?? { gate: null, hold: null }),
    [`resource:inputs:${sessionId}`]: read([]),
    // In no Session's queue.
    [`resource:taskLine:${taskId}`]: read({ entry: null }),
    ...scene.resources,
  };
  const nothing = { data: null, readAt: null, freshness: "checking", error: null };
  if (scene.clock) await page.clock.install({ time: new Date(scene.clock) });
  await page.addInitScript(`(${bridge})(${JSON.stringify({ topics, nothing, drafts: scene.drafts, standings: scene.standings, handed: scene.handed, sceneReads: scene.sceneReads, reviews: scene.reviews, taskPictures: scene.taskPictures, media: scene.media, places: scene.places, searchCache: scene.searchCache })})`);
  await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
  await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
  await page.getByRole("textbox", { name: "给开发甲发消息" }).waitFor();
  await stood(page);
  const sent = (name: string): Promise<any[]> => page.evaluate((wanted: string) => (window as any).sent.filter((item: any) => item[0] === wanted).map((item: any) => item[1]), name);
  return { page, sent };
}

let building: Promise<string> | null = null;

// A build that failed is told by the tests that asked for it. Thrown again here it would skip the `after` hooks that
// follow, a file's own browser would stay open, and the run would never end.
after(async () => { await building?.then(dist => rm(dist, { recursive: true, force: true }), () => {}); });

/** The pages, built once for every group of a file. */
export function pages(): Promise<string> {
  return building ??= (async () => {
    const dist = await mkdtemp(join(tmpdir(), "evoloop-desktop-pages-"));
    const { build } = await import("vite");
    await build({ configFile: join(repo, "apps/desktop/vite.config.mjs"), logLevel: "error", build: { outDir: dist, emptyOutDir: true } });
    return dist;
  })();
}

export const gate = (phase: string) => ({ phase, causeId: uuid(9), causeState: "failed", version: 3, resumeMessageId: null, failureCategory: "connection_lost" });

export const stopped = (canRelease: boolean) => ({ gate: gate("blocked"), hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了。", canRelease } });

export const failedChat = () => chatOf([words("q", "把导出跑过"), step(1)], [turn({ state: "failed", failure: { category: "connection_lost", summary: "lost", message: "stream disconnected" } })], { session: "blocked" });

/** For a scene whose page keeps a clock that `pass` can move on: it starts now and runs on by itself. */
export const now = () => new Date().toISOString();
/**
 * The page's clock is taken this far, its timers running on the way, instead of the test sleeping through them; then one turn of the page, for
 * what they set off to be drawn. The page was opened with a clock.
 */
export const pass = async (page: any, ms: number | string) => {
  await page.clock.runFor(ms);
  await page.evaluate(() => new Promise(done => { const channel = new MessageChannel(); channel.port1.onmessage = done; channel.port2.postMessage(null); }));
};
export const push = (page: any, key: string, message: unknown) => page.evaluate(([k, m]: [string, unknown]) => (window as any).push(k, m), [key, message]);

export const decided = (items: unknown[]) => read({ items, observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [] });

export const request = (options: string[]) => ({ kind: "decision_request", id: uuid(400), title: "搜索框放哪里", detail: "搜索框放哪里", proposedBy: "开发甲", at: at(3), taskId: null, options, version: 1, sessionId });

export const toToday = async (page: any) => { await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /今天/ }).click(); await stood(page); };
