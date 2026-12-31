// The desktop client's colours and states (canvas board 133), where no page's own test looks: a page that could not be read offers to read
// it again, and one that is not to be had offers nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, open, pages } from "./desktop-pages-harness";
import { chat } from "./desktop-session-fixtures";

test("the desktop pages: a page that could not be read is read again from where it says so", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const docs = async (code: string) => {
    const { page, sent } = await open(t, dist, { chat: chat(), resources: { "resource:docShelf": { data: null, readAt: null, freshness: "failed", error: { code, message: "读不到。" } } } });
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: "文档" }).click();
    return { page, sent, again: page.getByRole("main").getByRole("button", { name: "重试" }) };
  };
  const failed = await docs("INTERNAL");
  await failed.page.getByRole("main").getByText("没读到", { exact: true }).waitFor({ timeout: 5_000 });
  await failed.again.click();
  assert.deepEqual((await failed.sent("resource.refresh")).at(-1)?.ref, { name: "docShelf" });
  // Asking again helps with nothing here.
  const barred = await docs("FORBIDDEN");
  await barred.page.getByRole("main").getByText("没有权限看文档").waitFor({ timeout: 5_000 });
  assert.equal(await barred.again.count(), 0);
});

test("the desktop pages: light, dark or as the computer is, chosen in the sidebar at once and without losing what is being written", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const { page, sent } = await open(t, await pages(), { chat: chat() });
  await page.emulateMedia({ colorScheme: "light" });
  const box = page.getByRole("textbox", { name: "给开发甲发消息" });
  await box.fill("写到一半的话");
  const worn = () => page.evaluate(() => [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor]);
  const dark = ["dark", "rgb(17, 18, 20)"], light = ["light", "rgb(255, 255, 255)"];
  // Nothing chosen is dark, whatever the computer is.
  assert.deepEqual(await worn(), dark);
  const choose = async (name: string) => {
    await page.getByRole("button", { name: "owner" }).click();
    await page.getByRole("menuitemradio", { name }).click();
  };
  await choose("浅色");
  assert.deepEqual(await worn(), light);
  assert.deepEqual((await sent("look.set")).at(-1), { look: "light" });
  assert.equal(await box.inputValue(), "写到一半的话");
  await choose("跟着电脑");
  assert.deepEqual(await worn(), light);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await choose("深色");
  await page.emulateMedia({ colorScheme: "light" });
  assert.deepEqual(await worn(), dark);
  await page.getByRole("button", { name: "owner" }).click();
  assert.equal(await page.getByRole("menuitemradio", { name: "深色" }).getAttribute("aria-checked"), "true");
});
