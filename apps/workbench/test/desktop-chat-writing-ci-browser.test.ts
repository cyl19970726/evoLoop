import assert from "node:assert/strict";
import { test } from "node:test";
import { at, chatOf, gate, modulePath, open, pages, push, read, sessionId, sessionKey, skip, turn, words } from "./desktop-pages-harness";

const answer = (body: string, state = "running") => ({ ...words("a", body), role: "assistant", state, freshness: "live",
  author: { kind: "session", id: "s", label: "开发甲" } });
const chat = (body: string, state = "running", itemState = "running") => chatOf([words("q", "看一下"), answer(body, itemState)],
  [turn({ state, completedAt: state === "running" ? null : at(2) })], { session: state === "running" ? "working" : state === "interrupted" ? "blocked" : "idle" });
const snapshot = (chat: unknown) => ({ kind: "snapshot", snapshot: read(chat) });
const writing = (page: any) => page.getByRole("img", { name: "正在写", exact: true });
const recovery = { gate: gate("blocked"), hold: null, onWords: true };

test("a partial answer stays readable after stopping or losing the connection", { skip, timeout: 45_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const body = "我会先读 README，再核对启动说明。";
  const { page, sent } = await open(t, dist, { chat: chat(body) });
  const reply = page.locator("article").filter({ hasText: body });
  await writing(page).waitFor({ timeout: 5_000 });
  assert.equal(await reply.getAttribute("aria-busy"), "true");
  await push(page, "link", { state: "offline", since: at(1), heardAt: at(1) });
  await writing(page).waitFor({ state: "detached", timeout: 5_000 });
  await push(page, "link", { state: "online", chat: true });
  await push(page, "chat", snapshot(chat(body)));
  await writing(page).waitFor({ timeout: 5_000 });

  await page.getByRole("button", { name: "停下", exact: true }).last().click();
  await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "turn.stop"), undefined, { timeout: 5_000 });
  assert.equal((await sent("turn.stop")).length, 1);
  const stopped = chat(body, "interrupted");
  await push(page, `resource:recovery:${sessionId}`, read(recovery));
  // The app sends how the Session stands along with the Turn; the card of a stop is not shown while it is still taken to be at work.
  await push(page, "chat", { kind: "patches", patches: [{ op: "view", set: { session: "blocked" } }, { op: "turn", sessionKey, turn: turn({ state: "interrupted" }) }] });
  await page.getByRole("heading", { name: "你让它停下了", exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await reply.locator("[data-words]").textContent(), body);
  assert.equal(await reply.getAttribute("aria-busy"), "false");
  assert.equal(await writing(page).count(), 0);

  // Start with the same retained item and the recorded end in a fresh renderer.
  await page.close();
  const reopened = await open(t, dist, { chat: stopped, recovery });
  await reopened.page.getByRole("heading", { name: "你让它停下了", exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await writing(reopened.page).count(), 0);
  assert.equal(await reopened.page.locator("article [data-words]").textContent(), body);
});

test("only a streamed link's unfinished destination is hidden", { skip, timeout: 45_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const code = "[代码](https://example.test/partial";
  const previous = `[完整链接](https://example.test)\n\n\`${code}\`\n\n\`\`\`text\n${code}\n\`\`\`\n\n`;
  const label = "查看 PR #1380", url = "https://github.com/evoloop/evoloop/pull/1380";
  const partial = `${previous}先看 [${label}](${url.slice(0, -2)}`;
  const { page } = await open(t, dist, { chat: chat(partial) });
  const reply = page.locator("article [data-words]"), tail = reply.locator("p").last();
  await writing(page).waitFor({ timeout: 5_000 });
  assert.equal(await tail.textContent(), `先看 ${label}`);
  assert.equal(await tail.getByRole("link").count(), 0);
  assert.deepEqual(await reply.locator("code").allTextContents(), [code, code]);
  assert.equal(await reply.getByRole("link", { name: "完整链接" }).getAttribute("href"), "https://example.test");

  const suffix = `${url.slice(-2)})，再核对。`, final = partial + suffix;
  await push(page, "chat", { kind: "patches", patches: [{ op: "text", sessionKey, entryId: "a", text: suffix }] });
  const link = tail.getByRole("link", { name: label });
  await link.waitFor({ timeout: 5_000 });
  assert.equal(await link.getAttribute("href"), url);
  assert.equal(await tail.textContent(), `先看 ${label}，再核对。`);
  await push(page, "chat", snapshot(chat(final, "completed", "completed")));
  await writing(page).waitFor({ state: "detached", timeout: 5_000 });
  assert.equal(await link.getAttribute("href"), url);
  assert.equal(await tail.textContent(), `先看 ${label}，再核对。`);
  assert.deepEqual(await reply.locator("code").allTextContents(), [code, code]);

  await push(page, "chat", snapshot(chat(`\`${code}\``)));
  await writing(page).waitFor({ timeout: 5_000 });
  assert.deepEqual(await reply.locator("code").allTextContents(), [code]);
  await push(page, "chat", snapshot(chat(`\`\`\`text\n${code}`)));
  await reply.locator("pre code").waitFor({ timeout: 5_000 });
  assert.deepEqual(await reply.locator("code").allTextContents(), [code]);

  await push(page, "chat", snapshot(chat(partial, "completed", "completed")));
  await writing(page).waitFor({ state: "detached", timeout: 5_000 });
  assert.equal(await tail.textContent(), `先看 [${label}](${url.slice(0, -2)}`);
});
