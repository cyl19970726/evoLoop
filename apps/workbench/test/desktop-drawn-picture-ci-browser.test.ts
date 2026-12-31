// A picture the agent had drawn, on the desktop client in a real browser: there when it came off, and never said to be there when it did not. See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { modulePath, skip, uuid, at, read, words, turn, chatOf, open, pages, push } from "./desktop-pages-harness";

/** A picture a browser can draw: a low sun over water. */
function sunset(width: number, height: number): number[] {
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sky = y < height * 0.62, sun = sky && Math.hypot(x - width / 2, y - height * 0.56) < height * 0.16, depth = y / height;
    const color = sun ? [255, 214, 120] : sky ? [70 + 170 * depth, 60 + 90 * depth, 120 - 20 * depth] : [30 + 60 * (1 - depth), 44 + 50 * (1 - depth), 88];
    rows.set(color.map(Math.round), y * (1 + width * 3) + 1 + x * 3);
  }
  const part = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = 2;
  return [...Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), part("IHDR", head), part("IDAT", deflateSync(rows)), part("IEND", Buffer.alloc(0))])];
}

const drawing = (id: string, state: string, more: Record<string, unknown> = {}, turnId = "t1") => ({ id, turnId, nativeItemId: id, nativeKind: "imageGeneration", kind: "notice", label: "Image generation", body: "", state,
  occurredAt: at(1), observedAt: at(1), freshness: "live", truncated: false, origin: null, author: { kind: "native", id: null, label: "Agent" }, ...more });
const answer = (id: string, body: string, turnId = "t1") => ({ ...words(id, body, turnId), role: "assistant", occurredAt: at(2), author: { kind: "session", id: "s", label: "开发甲" } });
const media = [{ mediaId: uuid(81), kind: "image", state: "stored", name: "drawn.png", width: 640, height: 400, byteSize: 2048, reason: null }];

test("the desktop pages: a picture the agent drew, and one that did not come off", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), shots = process.env.EVOLOOP_DRAWN_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  const talkOf = (page: any) => page.getByRole("region", { name: "对话" });
  const asked = words("q", "画一张海上日落，当封面");
  const busy = (...entries: unknown[]) => chatOf([asked, ...entries], [turn({ state: "running", completedAt: null })], { session: "working" });
  const says = (chat: unknown) => ({ kind: "snapshot", snapshot: read(chat) });

  await t.test("being drawn, then there: the line says it and the picture opens", async t => {
    const { page } = await open(t, dist, { chat: busy(drawing("i", "running")), media: { [uuid(81)]: sunset(640, 400) } });
    const talk = talkOf(page);
    await talk.getByText("正在画图", { exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await talk.getByText(/画了一张图/).count(), 0, "not before it is drawn");
    await push(page, "chat", says(chatOf([asked, drawing("i", "completed", { media }), answer("a", "画好了，要不要再暖一点？")], [turn()], { session: "idle" })));
    await talk.getByText("画了一张图", { exact: true }).waitFor({ timeout: 3_000 });
    const picture = talk.getByRole("button", { name: "放大图片" });
    await picture.locator("img").waitFor({ timeout: 3_000 });
    await page.waitForFunction(() => [...document.querySelectorAll("img")].some(image => image.naturalWidth === 640), undefined, { timeout: 3_000 });
    if (shots) await page.screenshot({ path: `${shots}/drawn.png` });
    await picture.click();
    await page.getByRole("dialog").waitFor({ timeout: 3_000 });
  });

  await t.test("not drawn: it says so and why, with a cross, and no picture is spoken of", async t => {
    const until = new Date(Date.UTC(2026, 0, 1, 12, 30)).toISOString();
    const { page } = await open(t, dist, { chat: chatOf([
      asked, drawing("limit", "failed", { drawFailure: { reason: "usage_limit", resetsAt: until } }), answer("a", "图没画出来，先用上次那张顶着。"),
      words("q2", "再试一次", "t2"), drawing("silent", "failed", { drawFailure: { reason: "unreported", resetsAt: null } }, "t2"), answer("a2", "还是没成。", "t2"),
      words("q3", "再试", "t3"), drawing("left", "running", {}, "t3"),
    ], [turn(), turn({ id: "t2" }), turn({ id: "t3", state: "interrupted" })], { session: "idle" }) });
    const talk = talkOf(page), line = (text: string | RegExp) => talk.locator("p", { hasText: text });
    await line(/^没画成：画图的额度用完了，.*\d\d:\d\d 恢复$/).waitFor({ timeout: 3_000 });
    await line(/^没画成：画图的服务没说原因$/).waitFor({ timeout: 3_000 });
    await line(/^没画成：还没画完，这一轮就停了$/).waitFor({ timeout: 3_000 });
    assert.equal(await line(/^没画成/).locator("svg.text-destructive").count(), 3);
    // Where the Turn stopped is said on the strip on the box.
    await page.getByRole("list", { name: "做到哪了" }).getByText("停在画图，没画完", { exact: true }).waitFor({ timeout: 3_000 });
    assert.equal(await talk.getByText(/画了一张图|正在画图/).count(), 0);
    if (shots) await page.screenshot({ path: `${shots}/not-drawn.png` });
  });
});
