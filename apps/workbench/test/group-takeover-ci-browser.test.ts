// Built-app regression for taking a group over (CI: build the workbench, then set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE). The roster says who holds
// a group; the assistant stops only once it has been told. So the page says what became of that message and offers to send it again, a roster that
// could not be read is not a project without groups, and the count of what waits on the reader leads to the group it counted. Every group, message and
// reply here is invented: the screenshot fixture (scripts/frontend/fixture/) answers the reads, and this file answers the writes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.env.EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE;
const executablePath = process.env.EVOLOOP_BROWSER_TEST_EXECUTABLE_PATH || process.env.EVOLOOP_BROWSER_TEST_CHROMIUM_EXECUTABLE || undefined;
const skip = !modulePath && "Set EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE after building the workbench";
const dist = resolve(import.meta.dirname, "../dist");
const fixtureDir = resolve(import.meta.dirname, "../../../scripts/frontend/fixture");
// Playwright is not a dependency (it is loaded from the module path above), so its pages and routes go untyped here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Browserless = any;

process.env.FIXTURE_GROUPS = "1";

async function start(t: { after: (fn: () => unknown) => void }) {
  const { chromium } = (await import(pathToFileURL(modulePath!).href)).default;
  const { startFixtureServer } = await import(pathToFileURL(`${fixtureDir}/server.mjs`).href);
  const common = await import(pathToFileURL(`${fixtureDir}/common.mjs`).href);
  const { groups } = await import(pathToFileURL(`${fixtureDir}/groups.mjs`).href);
  const fixture = await startFixtureServer(dist); t.after(() => fixture.close());
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) }); t.after(() => browser.close());

  async function open(path: string, width: number, height: number, before?: (page: Browserless) => Promise<unknown>) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce" });
    await context.clock.setFixedTime(common.NOW);
    const page = await context.newPage();
    const errors: string[] = []; page.on("pageerror", (error: Error) => errors.push(error.message));
    if (before) await before(page);
    await page.goto(`${fixture.base}/p/${common.projectId}/${path}`);
    await login(page);
    return { page, errors };
  }
  async function login(page: Browserless) {
    await page.getByLabel("访问令牌").fill(common.token);
    await page.getByRole("button", { name: "进入", exact: true }).click();
  }
  return { common, groups, open, login };
}

/** The writes of one page, answered here: the roster changes as told, a message is kept or refused, and each kept one can be read back. */
function service(common: Browserless, groups: () => Browserless[]) {
  const roster = groups();
  const messages = new Map<string, Browserless>();
  const posts: Browserless[] = [];
  const state = { refuse: true };
  const updates: Array<{ groupId: string; state: string }> = [];
  async function serve(page: Browserless) {
    await page.route("**/api/projects/*/message-groups", (route: Browserless) => route.fulfill({ json: { items: roster, observedAt: common.NOW } }));
    await page.route("**/api/projects/*/session-messages/*", (route: Browserless) => {
      const message = messages.get(new URL(route.request().url()).pathname.split("/").at(-1)!);
      return message ? route.fulfill({ json: { message, processing: null, metadata: { generatedAt: common.NOW, sourceObservedAt: null, partial: false, limitations: [] } } })
        : route.fulfill({ status: 404, json: { code: "NOT_FOUND", message: "Session message was not found" } });
    });
    await page.route("**/api/commands", (route: Browserless) => {
      const body = route.request().postDataJSON();
      const applied = (entityId: string, version: number) => route.fulfill({ json: { status: "applied", projectId: body.projectId, operationId: body.operationId, entityId, version } });
      if (body.type === "message.group.update") {
        updates.push(body);
        const group = roster.find(item => item.id === body.groupId)!;
        // As the service records it: where a held group was taken from, until it is handed back.
        const held = (state: string) => state === "human" || state === "paused";
        Object.assign(group, { heldFrom: held(body.state) ? held(group.state) ? group.heldFrom : group.state : null, state: body.state, version: group.version + 1, stateNote: body.note, changedBy: common.actorId, updatedAt: common.NOW });
        return applied(group.id, group.version);
      }
      assert.equal(body.type, "session.message.post");
      posts.push(body);
      if (state.refuse) return route.fulfill({ json: { status: "rejected", projectId: body.projectId, operationId: body.operationId, code: "FORBIDDEN", message: "no grant to send" } });
      messages.set(body.messageId, { projectId: body.projectId, id: body.messageId, operationId: body.operationId, target: body.target, senderActorId: common.actorId, content: body.content,
        context: null, replyToMessageId: null, state: "queued", version: 1, blockedReason: null, readReceipt: null, createdAt: common.NOW, updatedAt: common.NOW });
      return applied(body.messageId, 1);
    });
  }
  return { roster, messages, posts, state, updates, serve };
}

test("a group is said to be quiet only once its assistant got the notice, and the notice can be sent again", { skip }, async t => {
  const { common, groups, open, login } = await start(t);
  const fake = service(common, groups);
  const waiting = fake.roster[1];
  const { page, errors } = await open(`sessions?session=${encodeURIComponent(`owned:${waiting.sessionId}`)}`, 1440, 900, fake.serve);
  const banner = page.locator("[data-group-session]");
  const notice = (status: string) => banner.locator(`[data-group-notice="${status}"]`);
  const again = banner.getByRole("button", { name: "再送一次", exact: true });
  const claimsQuiet = /交还之前(群助手|它)不在群里发消息/;

  await banner.getByRole("button", { name: "我来回：接管这个群", exact: true }).click();
  // The roster has the group as taken over and the message was refused: nothing says the assistant is quiet.
  await notice("none").getByText("查不到通知记录，拿不准它知不知道，它可能仍在群里发消息。").waitFor({ timeout: 30000 });
  assert.equal(fake.posts.length, 1);
  assert.doesNotMatch(await banner.innerText(), claimsQuiet);

  fake.state.refuse = false;
  await again.click();
  await notice("waiting").getByText("通知在排队，群助手还没收到；收到以前它仍可能在群里发消息。").waitFor({ timeout: 30000 });
  assert.equal(fake.posts.length, 2);
  assert.equal(await again.count(), 0, "a notice still in line is not sent twice");
  assert.doesNotMatch(await banner.innerText(), claimsQuiet);

  // It failed: said as such, and sending again is a new message, not the failed one.
  const first = fake.posts[1].messageId;
  fake.messages.get(first)!.state = "failed";
  await notice("lost").getByText("通知没送到群助手，它可能仍在群里发消息。").waitFor({ timeout: 30000 });
  await again.click();
  await notice("waiting").waitFor({ timeout: 30000 });
  assert.equal(fake.posts.length, 3);
  assert.notEqual(fake.posts[2].messageId, first);
  assert.equal(fake.posts[2].content, fake.posts[0].content, "the same words are sent again");

  fake.messages.get(fake.posts[2].messageId)!.state = "processing";
  await notice("delivered").getByText("通知已送到群助手：叫它交还之前不在群里发消息。").waitFor({ timeout: 30000 });
  // What the page says comes from the service, not from this visit: after a reload it says the same.
  await page.reload(); await login(page);
  await notice("delivered").waitFor({ timeout: 30000 });

  // Handing it back has a message of its own: refused, the page says the assistant may still be keeping quiet.
  fake.state.refuse = true;
  await banner.getByRole("button", { name: "交还给群助手", exact: true }).click();
  await notice("none").getByText("查不到交还的通知记录，它可能还不回群里。").waitFor({ timeout: 30000 });
  // It was on duty when it was taken over, and the roster says so.
  assert.equal(fake.updates.at(-1)!.state, "active");
  assert.equal(fake.posts.length, 4);
  fake.state.refuse = false;
  await again.click();
  await notice("waiting").getByText("交还的通知在排队，群助手还没收到；收到以前它可能还不回群里。").waitFor({ timeout: 30000 });
  fake.messages.get(fake.posts[4].messageId)!.state = "replied";
  await banner.locator("[data-group-notice]").waitFor({ state: "detached", timeout: 30000 });
  assert.deepEqual(errors, []);
});

test("a roster that was not read is said to be unread, not to be empty", { skip }, async t => {
  const { groups, open } = await start(t);
  const sessionId = groups()[1].sessionId;
  let asked = 0;
  const unread = (page: Browserless) => page.route("**/api/projects/*/message-groups", (route: Browserless) => { asked += 1; return route.fulfill({ status: 500, json: { message: "roster store failed" } }); });

  const team = await open("team", 1440, 900, unread);
  await team.page.locator("[data-team-groups-unread]").getByText("群名册没读到").waitFor({ timeout: 60000 });
  assert.ok(asked > 0);
  assert.match(await team.page.locator('[data-team-tile="出了状况"]').innerText(), /群名册没读到/);
  assert.doesNotMatch(await team.page.locator("#team-flagged-block").innerText(), /没有出状况的。/);
  const sentence = await team.page.locator("[data-team-sentence]").innerText();
  assert.match(sentence, /群名册没读到/);
  assert.doesNotMatch(sentence, /没有事等你定/);

  const agent = await open(`sessions?session=${encodeURIComponent(`owned:${sessionId}`)}`, 1440, 900, unread);
  await agent.page.locator("[data-group-unread]").getByText("群名册没读到").waitFor({ timeout: 60000 });
  assert.deepEqual([...team.errors, ...agent.errors], []);
});

test("the count of what waits on the reader leads to the group it counted", { skip }, async t => {
  const { open } = await start(t);
  // Low enough that the four tiles alone fill it: the group is out of sight until the count is followed.
  const { page, errors } = await open("team", 390, 500);
  const group = page.locator('[data-team-group-flag="you"]');
  const inView = () => group.evaluate((element: { getBoundingClientRect(): { top: number; bottom: number } }) => {
    const box = element.getBoundingClientRect(); return box.top >= 0 && box.top < 500;
  });
  await group.waitFor({ timeout: 60000 });
  // Every read has come in, so nothing above the group moves it any more.
  await page.waitForLoadState("networkidle");
  assert.equal(await inView(), false, "the group is below the fold before the tile is followed");
  await page.locator('[data-team-tile="团队的事等你"]').click();
  await page.waitForURL(/#team-flagged$/, { timeout: 30000 });
  await page.waitForFunction(() => { const top = document.querySelector('[data-team-group-flag="you"]')!.getBoundingClientRect().top; return top >= 0 && top < window.innerHeight; }, undefined, { timeout: 30000 });
  assert.match(new URL(page.url()).pathname, /\/team$/, "the reader stays on the page that shows the group");
  assert.deepEqual(errors, []);
});

test("a group with no record of where it was taken from is handed back on trial", { skip }, async t => {
  const { common, groups, open } = await start(t);
  const fake = service(common, groups);
  const held = fake.roster[2]!;
  const { page, errors } = await open(`sessions?session=${encodeURIComponent(`owned:${held.sessionId}`)}`, 1440, 900, fake.serve);
  await page.locator("[data-group-session]").getByRole("button", { name: "交还给群助手", exact: true }).click();
  // The held group already showed a "none" notice before the click, and none shows after it: this assistant was never told to keep quiet.
  // The box that holds the button goes only once the change is applied and the roster read again.
  await page.locator("[data-group-held]").waitFor({ state: "detached", timeout: 30000 });
  assert.equal(fake.updates.length, 1);
  assert.equal(fake.updates[0]!.state, "trial");
  assert.deepEqual(errors, []);
});
