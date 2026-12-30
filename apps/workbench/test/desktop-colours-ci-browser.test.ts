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
