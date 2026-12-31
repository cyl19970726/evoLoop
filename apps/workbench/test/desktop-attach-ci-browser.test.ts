// Pictures and files on the desktop client's box, in a real browser: pasted, dropped or chosen, gone up, sent with the words, and what cannot go.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, at, read, words, turn, chatOf, open, pages, push, pass, now, toToday, type Scene } from "./desktop-pages-harness";
import { session } from "./desktop-session-fixtures";

const seatId = uuid(500), box = `chat:seat:${seatId}`;
/** A one-pixel picture: enough of a header to be known for one. */
const png = [...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")];
const file = (name: string, mimeType: string, bytes: number[] | string) => ({ name, mimeType, buffer: Buffer.from(bytes as never) });
const team = read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { seatId }, sessionId, state: "idle", sessionIds: [sessionId] }] });
const chat = (more: Record<string, unknown> = {}) => chatOf([words("q", "看一下")], [turn()], { uploadsTo: { sessionId, takesImages: true }, ...more });
const scene = (more: Partial<Scene> & { view?: Record<string, unknown> } = {}): Scene => ({ chat: chat(more.view), resources: { "resource:team": team }, ...more });
const hanging = (number: number, name: string, more: object = {}) =>
  ({ mediaId: uuid(700 + number), sessionId, kind: name.endsWith(".png") ? "image" : "file", name, byteSize: 4, width: 1, height: 1, ...more });

const composer = (page: any) => page.getByRole("textbox", { name: "给开发甲发消息" });
const tray = (page: any) => page.getByRole("list", { name: "带着的图和文件" });
const send = (page: any) => page.getByRole("button", { name: "发送", exact: true });
const choose = (page: any, ...files: unknown[]) => page.getByLabel("选图或文件").setInputFiles(files);
const removers = (page: any): Promise<string[]> => tray(page).getByRole("button", { name: /^移除 / }).evaluateAll((all: Element[]) => all.map(item => item.getAttribute("aria-label")!.slice(3)));
const paste = (page: any, text: string, name = "image.png") => page.evaluate(([bytes, text, name]: [number[], string, string]) => {
  const data = new DataTransfer();
  data.items.add(new File([new Uint8Array(bytes)], name, { type: "image/png" }));
  if (text) data.setData("text/plain", text);
  const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
  document.querySelector("textarea")!.dispatchEvent(event);
  return event.defaultPrevented;
}, [png, text, name]);
/** A drag of one file over, or let go on, the first element the selector finds. Says whether the page took it. */
const drag = (page: any, type: "dragover" | "drop" | "dragleave", selector: string, name = "记录.log") => page.evaluate(([type, selector, name]: string[]) => {
  const data = new DataTransfer();
  data.items.add(new File(["一行记录"], name!, { type: "text/plain" }));
  const event = new DragEvent(type!, { dataTransfer: data, bubbles: true, cancelable: true });
  document.querySelector(selector!)!.dispatchEvent(event);
  return event.defaultPrevented;
}, [type, selector, name]);
const chatRegion = '[role=region][aria-label="对话"]';

test("the desktop pages: pictures and files go with words to a seat", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  await t.test("a file copied as a file hangs on the box and its name is not pasted; words that came with a picture are pasted", async t => {
    const { page } = await open(t, dist, scene());
    // Left to the box: nothing hangs, and the words go in as any paste.
    assert.equal(await paste(page, "从表里复制的字"), false);
    assert.equal(await tray(page).count(), 0);
    assert.equal(await paste(page, "登录页.png", "登录页.png"), true);
    await tray(page).getByRole("img", { name: "登录页.png" }).waitFor({ timeout: 5_000 });
    assert.equal(await composer(page).inputValue(), "");
  });

  await t.test("chosen and pasted, they hang on the box, and the words name them in that order", async t => {
    const { page, sent } = await open(t, dist, scene());
    await choose(page, file("订单.csv", "text/csv", "a,b\n"), file("登录.png", "image/png", png));
    await tray(page).getByRole("img", { name: "登录.png" }).waitFor({ timeout: 5_000 });
    // The whole of it, small: a slice from the middle does not say which picture it is.
    assert.equal(await tray(page).getByRole("img", { name: "登录.png" }).evaluate((element: Element) => getComputedStyle(element).objectFit), "contain");
    // Words came with the picture: they are what was meant.
    await paste(page, "从表里复制的字");
    await paste(page, "");
    await tray(page).getByRole("img", { name: /^截图 \d\d-\d\d\.png$/ }).waitFor({ timeout: 5_000 });
    const names = await removers(page);
    assert.equal(names.length, 3);
    assert.deepEqual(names.slice(0, 2), ["订单.csv", "登录.png"]);
    // Pictures with no words cannot be sent, and the box asks for them.
    assert.equal(await composer(page).getAttribute("placeholder"), "说一句要它做什么");
    assert.equal(await send(page).isDisabled(), true);
    await composer(page).fill("三个对着看");
    await composer(page).press("Enter");
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    const [said] = await sent("chat.send");
    assert.deepEqual(said.attachments.map((item: any) => item.name), names);
    assert.deepEqual(Object.keys(said.attachments[0]).sort(), ["byteSize", "height", "kind", "mediaId", "name", "sessionId", "width"]);
    await tray(page).waitFor({ state: "detached", timeout: 5_000 });
    const kept = (await sent("draft.write")).filter((item: any) => item.key === `media:${box}`);
    assert.equal(kept.at(-1).text, "", "nothing hangs on the box any more");
  });

  await t.test("pressed while something goes up, send waits for it, and pressed again it is taken back", async t => {
    const { page, sent } = await open(t, dist, scene());
    await page.evaluate(() => { (window as any).holdUploads = true; });
    await choose(page, file("甲.png", "image/png", png), file("乙.png", "image/png", png));
    await composer(page).fill("两张对着看");
    await send(page).click();
    const waiting = page.getByRole("button", { name: "传完就发" });
    await waiting.click();
    await send(page).click();
    await waiting.waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    // One at a time: the second is asked for when the first has its answer.
    assert.equal(await page.evaluate(() => (window as any).uploads), 1);
    await page.evaluate(() => (window as any).uploading.shift()());
    await page.waitForFunction(() => (window as any).uploads === 2, undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    await page.evaluate(() => (window as any).uploading.shift()());
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual((await sent("chat.send")).map((item: any) => [item.content, item.attachments.map((one: any) => one.name)]), [["两张对着看", ["甲.png", "乙.png"]]]);
    await page.waitForFunction(() => document.querySelector("textarea")!.value === "", undefined, { timeout: 5_000 });
  });

  await t.test("what cannot go on says why in a few words, stays while pointed at, then leaves, and holds nothing up", async t => {
    const { page } = await open(t, dist, scene({ clock: now(), view: { uploadsTo: { sessionId, takesImages: false } } }));
    await composer(page).fill("照这份表核一遍");
    await choose(page, file("空.txt", "text/plain", []), file("图.png", "image/png", png), file("订单.csv", "text/csv", "a,b\n"));
    await tray(page).getByRole("status").filter({ hasText: "空的" }).waitFor({ timeout: 5_000 });
    await tray(page).getByRole("status").filter({ hasText: "它看不了图" }).waitFor({ timeout: 5_000 });
    // Which picture it is can still be seen under the cross; a file that did not go on says its name when pointed at.
    await tray(page).getByRole("img", { name: "图.png" }).waitFor({ timeout: 5_000 });
    assert.equal(await tray(page).locator("li", { hasText: "空的" }).getAttribute("title"), "空.txt");
    // Two at once: each cross says which file it is, without pointing at it.
    await tray(page).getByRole("status").filter({ hasText: "空.txt" }).filter({ hasText: "空的" }).waitFor({ timeout: 5_000 });
    await tray(page).getByRole("status").filter({ hasText: "图.png" }).filter({ hasText: "它看不了图" }).waitFor({ timeout: 5_000 });
    assert.equal(await send(page).isDisabled(), false);
    await tray(page).getByRole("status").filter({ hasText: "空的" }).hover();
    await pass(page, 5_500);
    assert.deepEqual(await removers(page), ["空.txt", "订单.csv"]);
    await composer(page).hover();
    await pass(page, 5_500);
    assert.deepEqual(await removers(page), ["订单.csv"]);
  });

  await t.test("words turned back come back with what they carried, the bad one marked, and are not sent while it hangs there", async t => {
    const { page, sent } = await open(t, dist, scene());
    const carried = [hanging(1, "甲.png"), hanging(2, "乙.png")];
    await page.evaluate(([seatId, carried]: [string, unknown]) => { (window as any).back = { seatId, text: "带着图的话", attachments: carried }; }, [seatId, carried]);
    const message = { operationId: uuid(801), messageId: uuid(802), content: "带着图的话", state: "refused", error: { code: "MEDIA_NOT_STORED", message: "附件「乙.png」不在了" }, createdAt: at(3), attachments: carried };
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat({ outgoing: [message] })) });
    await tray(page).getByRole("status").filter({ hasText: "图没了，重贴" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.edit")).length, 1);
    assert.equal(await composer(page).inputValue(), "带着图的话");
    // What the service said of it: read with the button, and shown where the keyboard stands on it.
    const off = tray(page).getByRole("button", { name: "移除 乙.png" });
    assert.equal(await off.getAttribute("aria-description"), "附件「乙.png」不在了");
    await off.focus();
    await page.getByRole("tooltip").filter({ hasText: "附件「乙.png」不在了" }).waitFor({ timeout: 5_000 });
    assert.equal(await send(page).isDisabled(), true);
    await composer(page).press("Enter");
    await tray(page).getByRole("button", { name: "移除 乙.png" }).click();
    assert.equal(await send(page).isDisabled(), false);
    assert.equal((await sent("chat.send")).length, 0);
  });

  const turnedBackWith = async (page: any, error: { code: string; message: string }, back: Record<string, unknown> = {}) => {
    const carried = [hanging(1, "甲.png")];
    await page.evaluate((given: unknown) => { (window as any).back = given; }, { seatId, text: "带着图的话", attachments: carried, ...back });
    const message = { operationId: uuid(811), messageId: uuid(812), content: "带着图的话", state: "refused", error, createdAt: at(3), attachments: carried };
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat({ outgoing: [message] })) });
  };

  // After a restart the bytes are the service's: where they cannot be had, an empty square would say nothing of what hangs there.
  await t.test("a picture that cannot be drawn says its file name, on the square and under the pointer", async t => {
    const kept = JSON.stringify([hanging(1, "发票.png"), hanging(2, "对账单截图.png")].map(item => ({ ...item, uploadedAt: new Date().toISOString() })));
    const { page } = await open(t, dist, scene({ drafts: { [`media:${box}`]: kept }, media: { [uuid(701)]: png } }));
    await tray(page).getByRole("img", { name: "发票.png" }).waitFor({ timeout: 5_000 });
    const nameless = tray(page).locator("li").nth(1);
    await nameless.getByText("对账单截图.png").waitFor({ timeout: 5_000 });
    assert.equal(await nameless.getAttribute("title"), "对账单截图.png");
    assert.equal(await tray(page).locator("li").nth(0).getByText("发票.png").count(), 0, "one that is drawn needs no name on it");
    // As it is offline: the bytes are asked for again and not given.
    await page.evaluate("window.fails = { 'chat.media': { code: 'OFFLINE', message: '现在连不上服务。' } }");
    await toToday(page);
    await page.getByRole("navigation", { name: "团队" }).getByRole("button", { name: /开发甲/ }).click();
    await tray(page).locator("li").nth(0).getByText("发票.png").waitFor({ timeout: 5_000 });
  });

  await t.test("a service from before pictures: the paperclip goes, and is back once the connection has been away", async t => {
    const { page } = await open(t, dist, scene());
    await turnedBackWith(page, { code: "INVALID_INPUT", message: "请求里带了这个接口不认识的内容。" });
    await tray(page).getByRole("status").filter({ hasText: "这个服务收不了图" }).waitFor({ timeout: 5_000 });
    const clip = page.getByRole("button", { name: "带图或文件" });
    assert.equal(await clip.count(), 0);
    await push(page, "link", { state: "offline" });
    await push(page, "link", { state: "online", chat: true });
    await clip.waitFor({ timeout: 5_000 });
    // Whoever answers now may take it: it is no longer crossed for that, and the words can be sent.
    await tray(page).getByRole("status").filter({ hasText: "这个服务收不了图" }).waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await send(page).isDisabled(), false);
  });

  await t.test("what was turned back hangs on the box even when another upload wrote over the note of it", async t => {
    const { page } = await open(t, dist, scene());
    await turnedBackWith(page, { code: "MEDIA_NOT_STORED", message: "这句话带的图或文件已经不在了，没有送出。" }, { overwritten: true });
    await tray(page).getByRole("button", { name: "移除 甲.png" }).waitFor({ timeout: 5_000 });
    // And it is written down again, for the next start.
    await page.waitForFunction(() => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key.startsWith("media:") && input.text.includes("甲.png")), undefined, { timeout: 5_000 });
  });

  await t.test("one that cannot be read after send was pressed: the words are not sent without it", async t => {
    const { page, sent } = await open(t, dist, scene());
    await page.evaluate(() => {
      (window as any).holdUploads = true;
      const whole = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function (this: File) {
        return this.name === "坏.csv" ? new Promise<ArrayBuffer>((_, refuse) => { (window as any).failRead = () => refuse(new Error("gone")); }) : whole.call(this);
      };
    });
    await choose(page, file("甲.png", "image/png", png), file("坏.csv", "text/csv", "a,b\n"));
    await composer(page).fill("两个对着看");
    await send(page).click();
    await page.getByRole("button", { name: "传完就发" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => !!(window as any).uploading?.length && !!(window as any).failRead, undefined, { timeout: 5_000 });
    await page.evaluate(() => (window as any).uploading.shift()());
    await page.evaluate(() => (window as any).failRead());
    await tray(page).getByRole("status").filter({ hasText: "读不出来" }).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await page.getByRole("button", { name: "传完就发" }).count(), 0);
    assert.equal(await composer(page).inputValue(), "两个对着看");
  });

  /** A place pointed at is above the box; send is pressed while a picture goes up; the person looks elsewhere and comes back. */
  const waitingWithAPlace = async (t: any) => {
    const pointed = { kind: "file", label: "登录页.tsx，第 3 行", where: ["src/登录页.tsx:3"], quote: "const a = 1" };
    const opened = await open(t, dist, scene({ places: { agent: JSON.stringify({ open: false, wide: false, tab: null, pointed }) } })), { page } = opened;
    const chip = page.getByRole("group", { name: "带着选中的一处" });
    await chip.waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).holdUploads = true; });
    await choose(page, file("甲.png", "image/png", png));
    await composer(page).fill("看这一处");
    await send(page).click();
    await page.getByRole("button", { name: "传完就发" }).waitFor({ timeout: 5_000 });
    await toToday(page);
    await page.getByRole("button", { name: /^开发甲/ }).first().click();
    await chip.waitFor({ timeout: 5_000 });
    const release = async (): Promise<string> => {
      await page.evaluate(() => (window as any).uploading.shift()());
      await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
      return (await opened.sent("chat.send"))[0].content;
    };
    return { chip, release };
  };

  await t.test("the place taken off while send waits for an upload does not go with the words", async t => {
    const { chip, release } = await waitingWithAPlace(t);
    await chip.getByRole("button", { name: "移除" }).click();
    assert.equal(await release(), "看这一处");
  });

  await t.test("the place left on goes with them, and leaves the box the person is looking at", async t => {
    const { chip, release } = await waitingWithAPlace(t);
    assert.match(await release(), /登录页\.tsx/);
    await chip.waitFor({ state: "detached", timeout: 5_000 });
  });

  await t.test("after a restart what hangs is there; after the seat changed its main Session, without its bytes it has to be pasted again", async t => {
    const kept = JSON.stringify([{ ...hanging(1, "甲.png", { sessionId: uuid(199) }), uploadedAt: new Date().toISOString() }]);
    const { page, sent } = await open(t, dist, scene({ drafts: { [`media:${box}`]: kept, [box]: "再看一眼" } }));
    await tray(page).getByRole("button", { name: "移除 甲.png" }).waitFor({ timeout: 5_000 });
    // Read from the Session it went up to.
    await page.waitForFunction((key: string) => (window as any).sent.some(([name, input]: [string, any]) => name === "chat.media" && input.sessionKey === key), `owned:${uuid(199)}`, { timeout: 5_000 });
    await send(page).click();
    await tray(page).getByRole("status").filter({ hasText: "图没了，重贴" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await composer(page).inputValue(), "再看一眼");
  });

  await t.test("held over the chat the box lights up, let go they hang there; elsewhere nothing happens and nothing is opened", async t => {
    const { page } = await open(t, dist, scene());
    assert.equal(await drag(page, "dragover", chatRegion), true);
    await page.getByText("松手就带上").waitFor({ timeout: 5_000 });
    await drag(page, "drop", chatRegion);
    await page.getByText("松手就带上").waitFor({ state: "detached", timeout: 5_000 });
    await tray(page).getByRole("button", { name: "移除 记录.log" }).waitFor({ timeout: 5_000 });
    // Outside the chat the page only keeps the file from being opened in its place.
    assert.equal(await drag(page, "drop", "nav", "别处.log"), true);
    await page.waitForTimeout(200);
    assert.deepEqual(await removers(page), ["记录.log"]);
    assert.equal(await page.getByText("松手就带上").count(), 0);
  });

  await t.test("words waiting in line have their pictures under them, and at the narrowest the box keeps send in sight", async t => {
    const message = { operationId: uuid(801), messageId: uuid(802), content: "两张对着看", state: "waiting", queued: true, error: { code: "RECOVERY_BLOCKED", message: "会话停住了" }, createdAt: at(3),
      attachments: [hanging(1, "甲.png"), hanging(2, "乙.png")] };
    const { page } = await open(t, dist, scene({ view: { outgoing: [message] }, drafts: { [`media:${box}`]: JSON.stringify([1, 2, 3, 4].map(n => ({ ...hanging(n, `很长很长的文件名字第${n}份.csv`), uploadedAt: new Date().toISOString() }))) } }));
    await page.waitForFunction(() => (window as any).sent.filter(([name]: [string]) => name === "chat.media").length >= 2, undefined, { timeout: 5_000 });
    // The narrowest the column gets beside the side bar.
    await page.setViewportSize({ width: 568, height: 700 });
    for (const control of [send(page), page.getByRole("button", { name: "带图或文件" }), composer(page)]) {
      const at = await control.boundingBox();
      assert.ok(at && at.x >= 0 && at.x + at.width <= 568 && at.y + at.height <= 700, JSON.stringify(at));
    }
  });

  // Words turned back hang their pictures on the box again beside those already there: together more than one message takes.
  await t.test("more than one message takes: nothing is sent, and the line goes once enough are taken off", async t => {
    const nine = JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => ({ ...hanging(n, `第${n}份.csv`), uploadedAt: new Date().toISOString() })));
    const { page, sent } = await open(t, dist, scene({ drafts: { [`media:${box}`]: nine, [box]: "九份一起看" } }));
    await tray(page).getByRole("button", { name: "移除 第9份.csv" }).waitFor({ timeout: 5_000 });
    const line = page.getByRole("alert").filter({ hasText: "一次最多 8 个，拿掉几个" });
    await send(page).click();
    await line.waitFor({ timeout: 5_000 });
    await composer(page).press("Enter");
    assert.equal((await sent("chat.send")).length, 0);
    await tray(page).getByRole("button", { name: "移除 第9份.csv" }).click();
    await line.waitFor({ state: "detached", timeout: 5_000 });
    await send(page).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send"))[0].attachments.length, 8);
  });

  /** Lets the upload numbered `number` through, once it has been asked for. */
  const through = async (page: any, number: number) => {
    await page.waitForFunction((n: number) => (window as any).uploads === n && (window as any).uploading?.length === 1, number, { timeout: 5_000 });
    await page.evaluate(() => (window as any).uploading.shift()());
  };
  /** Send is pressed while pictures go up, and the seat takes another main Session before the first of them is up. */
  const movedWhileWaiting = async (t: any, more: Partial<Scene> = {}, names = ["甲.png", "乙.png"]) => {
    const opened = await open(t, dist, scene(more)), { page } = opened;
    await page.evaluate(() => { (window as any).holdUploads = true; });
    await choose(page, ...names.map(name => file(name, "image/png", png)));
    await composer(page).fill("对着看");
    await send(page).click();
    await page.getByRole("button", { name: "传完就发" }).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).uploading?.length === 1, undefined, { timeout: 5_000 });
    await page.evaluate((next: string) => { (window as any).seatNow = next; }, uuid(201));
    return opened;
  };
  const words_ = (said: any[]) => said.map(item => item.attachments.map((one: any) => [one.name, one.sessionId]));

  await t.test("the seat changed while send waited: what is in the old Session goes up again, and the words go once", async t => {
    const { page, sent } = await movedWhileWaiting(t);
    await through(page, 1);
    await through(page, 2);
    await page.waitForFunction(() => (window as any).uploads === 3, undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await page.getByRole("button", { name: "传完就发" }).count(), 1, "still waiting, and can still be taken back");
    await through(page, 3);
    await through(page, 4);
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.deepEqual(words_(await sent("chat.send")), [[["甲.png", uuid(201)], ["乙.png", uuid(201)]]]);
  });

  await t.test("pressed again while they go up again, the words are not sent; pressed once more, they go once", async t => {
    const { page, sent } = await movedWhileWaiting(t);
    await through(page, 1);
    await through(page, 2);
    await page.waitForFunction(() => (window as any).uploads === 3, undefined, { timeout: 5_000 });
    await page.getByRole("button", { name: "传完就发" }).click();
    await through(page, 3);
    await through(page, 4);
    await page.waitForTimeout(300);
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await composer(page).inputValue(), "对着看");
    // The chat has caught up by now.
    await push(page, "chat", { kind: "snapshot", snapshot: read(chat({ uploadsTo: { sessionId: uuid(201), takesImages: true } })) });
    await send(page).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    assert.deepEqual(words_(await sent("chat.send")), [[["甲.png", uuid(201)], ["乙.png", uuid(201)]]]);
  });

  await t.test("the seat changed while send waited and one that is elsewhere has no bytes here: it is marked, and nothing is sent", async t => {
    const kept = JSON.stringify([{ ...hanging(9, "旧图.png"), uploadedAt: new Date().toISOString() }]);
    const { page, sent } = await movedWhileWaiting(t, { drafts: { [`media:${box}`]: kept } }, ["新图.png"]);
    await through(page, 1);
    await tray(page).getByRole("status").filter({ hasText: "图没了，重贴" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await page.getByRole("button", { name: "传完就发" }).count(), 0);
    assert.equal(await composer(page).inputValue(), "对着看");
  });

  /** Send is pressed while one picture is on its way up, and it is held until the test lets it through. */
  const waitingForOne = async (t: any) => {
    const opened = await open(t, dist, scene()), { page } = opened;
    await page.evaluate(() => { (window as any).holdUploads = true; });
    await choose(page, file("新图.png", "image/png", png));
    await composer(page).fill("对着看");
    await send(page).click();
    await page.getByRole("button", { name: "传完就发" }).waitFor({ timeout: 5_000 });
    return opened;
  };

  await t.test("one is turned back while send waits: nothing goes until it is taken off, and then it goes once", async t => {
    const { page, sent } = await waitingForOne(t);
    await turnedBackWith(page, { code: "MEDIA_NOT_STORED", message: "附件「甲.png」不在了" });
    await tray(page).getByRole("status").filter({ hasText: "图没了，重贴" }).waitFor({ timeout: 5_000 });
    await through(page, 1);
    await send(page).waitFor({ timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await send(page).isDisabled(), true);
    assert.equal(await composer(page).inputValue(), "带着图的话");
    assert.deepEqual(await removers(page), ["甲.png", "新图.png"]);
    await tray(page).getByRole("button", { name: "移除 甲.png" }).click();
    await send(page).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.deepEqual((await sent("chat.send")).map((said: any) => said.attachments.map((one: any) => one.name)), [["新图.png"]]);
  });

  await t.test("words that waited for an upload, turned back for want of a connection: said until there is one", async t => {
    const { page, sent } = await waitingForOne(t);
    await push(page, "link", { state: "connecting" });
    await page.evaluate(() => { (window as any).fails = { "chat.uploadsTo": { code: "OFFLINE", message: "现在连不上服务，没有发送，草稿还在。" } }; });
    await through(page, 1);
    const said = page.getByText("现在连不上服务，没有发送，草稿还在。");
    await said.waitFor({ timeout: 5_000 });
    await push(page, "link", { state: "online", chat: true });
    await said.waitFor({ state: "detached", timeout: 3_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await composer(page).inputValue(), "对着看");
  });

  await t.test("where the words would go cannot be read: nothing is sent, that is said, and pressed again they go", async t => {
    const { page, sent } = await waitingForOne(t);
    await page.evaluate(() => { (window as any).fails = { "chat.uploadsTo": { code: "OFFLINE", message: "现在连不上服务，没有发送，草稿还在。" } }; });
    await through(page, 1);
    await page.getByRole("alert").filter({ hasText: "现在连不上服务，没有发送，草稿还在。" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 0);
    assert.equal(await page.getByRole("button", { name: "传完就发" }).count(), 0);
    assert.equal(await composer(page).inputValue(), "对着看");
    await page.evaluate(() => { (window as any).fails = undefined; });
    await send(page).click();
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.send"), undefined, { timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.equal((await sent("chat.send")).length, 1);
  });

  // ---- The first words of a new session --------------------------------------------------------------------------------------------------------
  const offers = (takesImages: boolean) => read({ allowed: true, reason: null, repositories: [], terminal: false, takesAttachments: true,
    models: [{ model: "m", name: "示例模型", runtime: "claude", default: true, takesImages }, { model: "n", name: "看得了图的", runtime: "codex", default: false, takesImages: true }] });
  const starts = (takesImages = true): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:ownOptions": offers(takesImages), "resource:ownSessions": read([]) },
    media: { [uuid(701)]: png } });
  const first = (page: any) => page.getByRole("textbox", { name: "第一句话" });
  /** The service's side of making it: the words are held, with what went up. `window.later` lets the answer wait for the test. */
  const making = async (page: any) => {
    await page.getByRole("button", { name: /^新会话/ }).click();
    await page.evaluate((made: unknown) => {
      const bridge = (window as any).evoloop, request = bridge.request, up: any[] = [];
      bridge.request = async (name: string, input: any) => {
        const reply = await request(name, input);
        if (name === "own.attach" && reply.ok) up.push(reply.value);
        if (name !== "own.create" || !reply || !reply.ok) return reply;
        const create = input.create, attachments = up.filter(item => create.attachmentIds?.includes(item.mediaId))
          .map(({ mediaId, kind, name, width, height, byteSize }) => ({ mediaId, kind, name, width, height, byteSize, state: "stored", reason: null, sessionId: null }));
        if ((window as any).later) await new Promise<void>(done => { (window as any).answer = done; });
        return { ok: true, value: { ...made as object, id: create.id, firstMessage: { messageId: create.messageId, text: create.text, version: 1, ...attachments.length ? { attachments } : {} } } };
      };
    }, session(8, "对着看登录页", { state: "preparing" }));
  };
  const made = (page: any) => page.getByRole("heading", { name: "对着看登录页" }).waitFor({ timeout: 5_000 });
  const stop = (page: any) => page.getByRole("button", { name: "停下" });
  const later = (page: any) => page.getByRole("textbox", { name: "给它发消息" });
  const withPicture = async (page: any) => {
    await making(page);
    await choose(page, file("登录.png", "image/png", png), file("订单.csv", "text/csv", "a,b\n"));
    await tray(page).getByRole("img", { name: "登录.png" }).waitFor({ timeout: 5_000 });
    await first(page).fill("两个对着看");
    await first(page).press("Enter");
    await made(page);
  };

  await t.test("a new session's first sentence takes pictures and files: they go up as chosen and are named when it is made", async t => {
    const { page, sent } = await open(t, dist, starts());
    await withPicture(page);
    const [{ create }] = await sent("own.create"), up = await sent("own.attach");
    assert.deepEqual(up.map((item: any) => item.name), ["登录.png", "订单.csv"]);
    assert.deepEqual(create.attachmentIds, [uuid(701), uuid(702)]);
    // Shown as said, the picture read from where it waits.
    await page.getByRole("img", { name: "图片" }).waitFor({ timeout: 5_000 });
    await page.getByText("订单.csv").waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.media"))[0].sessionKey, "first-words");
  });

  await t.test("停下 while it is being made takes the words and what went with them back into the box, ahead of what was typed", async t => {
    const { page, sent } = await open(t, dist, starts());
    await withPicture(page);
    await later(page).fill("后来打的");
    await stop(page).click();
    await page.waitForFunction(() => (document.querySelector("textarea") as HTMLTextAreaElement).value === "两个对着看\n后来打的", undefined, { timeout: 5_000 });
    const [taken] = await sent("chat.withdraw"), [{ create }] = await sent("own.create");
    assert.deepEqual([taken.seatId, taken.messageId], [uuid(708), create.messageId]);
    assert.deepEqual(await removers(page), ["登录.png", "订单.csv"]);
    await tray(page).getByRole("img", { name: "登录.png" }).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByText("两个对着看", { exact: true }).count(), 0, "they are in the box, and in the conversation no more");
    assert.equal(await stop(page).count(), 0);
    assert.equal(await page.getByRole("status").filter({ hasText: "正在准备" }).count() > 0, true);
  });

  await t.test("not taken back: that is said, the words stay and 停下 stays", async t => {
    const { page } = await open(t, dist, starts());
    await withPicture(page);
    await page.evaluate(() => { (window as any).fails = { "chat.withdraw": { code: "UNREACHABLE", message: "连不上服务。" } }; });
    await stop(page).click();
    await page.getByRole("alert").filter({ hasText: "没撤回来" }).waitFor({ timeout: 5_000 });
    assert.equal(await later(page).inputValue(), "");
    await page.getByText("两个对着看", { exact: true }).waitFor({ timeout: 5_000 });
    // Under the words while it is made ready, as they stand once it is taken up.
    const said = (await page.getByText("两个对着看", { exact: true }).boundingBox())!, carried = (await page.getByText("订单.csv").boundingBox())!;
    assert.ok(carried.y >= said.y + said.height, `the file begins at ${carried.y}, the words end at ${said.y + said.height}`);
    assert.equal(await stop(page).isEnabled(), true);
  });

  await t.test("delivered just as it was pressed: the usual stop, and the words are not put back", async t => {
    const { page, sent } = await open(t, dist, starts());
    await withPicture(page);
    await page.evaluate(() => {
      (window as any).fails = { "chat.withdraw": { code: "SEAT_MESSAGE_NOT_HELD", message: "这句话已经送进会话。" } };
      const bridge = (window as any).evoloop, request = bridge.request;
      // The stop waits for the Turn the words begin: held here until the test says it is there.
      bridge.request = async (name: string, input: unknown) => {
        if (name === "turn.stop") await new Promise<void>(done => { (window as any).stood = done; });
        return request(name, input);
      };
    });
    await stop(page).click();
    await page.getByRole("status").filter({ hasText: "正在停" }).waitFor({ timeout: 5_000 });
    await page.evaluate(() => (window as any).stood());
    // Its ending is kept as the person's own.
    await page.waitForFunction(() => (window as any).sent.some(([name, input]: [string, any]) => name === "draft.write" && input.key.startsWith("stopped:") && input.text === "t1"), undefined, { timeout: 5_000 });
    assert.equal((await sent("turn.stop")).length, 1);
    assert.equal(await later(page).inputValue(), "");
  });

  await t.test("left before the answer, the press still takes them back", async t => {
    const { page, sent } = await open(t, dist, starts());
    await making(page);
    await page.evaluate(() => { (window as any).later = true; });
    await first(page).fill("先别发");
    await first(page).press("Enter");
    await stop(page).click();
    await toToday(page);
    await page.evaluate(() => (window as any).answer());
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.withdraw"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.withdraw")).length, 1);
  });

  await t.test("no answer to the making, and the page left: the press is honoured when the session turns up", async t => {
    const { page, sent } = await open(t, dist, starts());
    await making(page);
    await page.evaluate(() => {
      const bridge = (window as any).evoloop, request = bridge.request;
      bridge.request = async (name: string, input: unknown) => {
        if (name === "own.create") await new Promise<void>(done => { (window as any).answer = done; });
        return request(name, input);
      };
      (window as any).fails = { "own.create": { code: "UNREACHABLE", message: "连不上服务。" } };
    });
    await first(page).fill("先别发");
    await first(page).press("Enter");
    await stop(page).click();
    await toToday(page);
    await page.evaluate(() => (window as any).answer());
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "resource.refresh"), undefined, { timeout: 5_000 });
    await page.waitForTimeout(300);
    assert.equal((await sent("chat.withdraw")).length, 0);
    const { create } = (await sent("own.create"))[0];
    await push(page, "resource:ownSessions", read([session(8, "对着看登录页", { id: create.id, state: "preparing", firstMessage: { messageId: create.messageId, text: create.text, version: 1 } })]));
    await page.waitForFunction(() => (window as any).sent.some(([name]: [string]) => name === "chat.withdraw"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.withdraw"))[0].messageId, create.messageId);
  });

  await t.test("send pressed while a file was going up, and the page left: nothing is sent by itself", async t => {
    const { page, sent } = await open(t, dist, starts());
    await making(page);
    await page.evaluate(() => { (window as any).holdUploads = true; });
    await choose(page, file("订单.csv", "text/csv", "a,b\n"));
    await tray(page).getByText("订单.csv").waitFor({ timeout: 5_000 });
    await first(page).fill("对一下");
    await first(page).press("Enter");
    await page.getByRole("button", { name: "传完就发" }).waitFor({ timeout: 5_000 });
    await toToday(page);
    await page.evaluate(() => (window as any).uploading.shift()());
    await page.waitForTimeout(300);
    assert.equal((await sent("own.create")).length, 0);
    await page.getByRole("button", { name: /^新会话/ }).click();
    await send(page).waitFor({ timeout: 5_000 });
    assert.equal(await first(page).inputValue(), "对一下");
  });

  await t.test("停下 stands from the moment they are sent: pressed before the answer, they are taken back once it is there", async t => {
    const { page, sent } = await open(t, dist, starts());
    await making(page);
    await page.evaluate(() => { (window as any).later = true; });
    await first(page).fill("先别发");
    await first(page).press("Enter");
    await stop(page).click();
    await page.getByRole("status").filter({ hasText: "正在撤回" }).waitFor({ timeout: 5_000 });
    assert.equal((await sent("chat.withdraw")).length, 0);
    await page.evaluate(() => (window as any).answer());
    await page.waitForFunction(() => (document.querySelector("textarea[data-composer]") as HTMLTextAreaElement | null)?.value === "先别发", undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.withdraw")).length, 1);
  });

  await t.test("a picture for a model that looks at none stands crossed and holds the words; with another model it goes", async t => {
    const { page, sent } = await open(t, dist, starts(false));
    await making(page);
    await first(page).fill("看这张");
    await paste(page, "");
    await tray(page).getByRole("status").filter({ hasText: "它看不了图" }).waitFor({ timeout: 5_000 });
    // What was turned away as it was pasted leaves by itself; chosen under a model that takes it, it stays.
    await page.getByRole("button", { name: /^模型：/ }).click();
    await page.getByRole("menuitem", { name: "看得了图的" }).click();
    await choose(page, file("登录.png", "image/png", png));
    await tray(page).getByRole("img", { name: "登录.png" }).waitFor({ timeout: 5_000 });
    await page.getByRole("button", { name: /^模型：/ }).click();
    await page.getByRole("menuitem", { name: "示例模型" }).click();
    await tray(page).getByRole("status").filter({ hasText: "它看不了图" }).filter({ hasText: "登录.png" }).waitFor({ timeout: 5_000 });
    assert.equal(await send(page).isDisabled(), true);
    await first(page).press("Enter");
    assert.equal((await sent("own.create")).length, 0);
  });

  await t.test("not made for what it carried: the words and the files stay, with what is wrong on them", async t => {
    const { page, sent } = await open(t, dist, starts());
    await making(page);
    await choose(page, file("订单.csv", "text/csv", "a,b\n"));
    await tray(page).getByText("订单.csv").waitFor({ timeout: 5_000 });
    await page.evaluate(() => { (window as any).fails = { "own.create": { code: "NOT_FOUND", message: "有一张图或一个文件已经不在了。重新加一次再发。" } }; });
    await first(page).fill("对一下");
    await first(page).press("Enter");
    await tray(page).getByRole("status").filter({ hasText: "图没了，重贴" }).waitFor({ timeout: 5_000 });
    assert.equal(await first(page).inputValue(), "对一下");
    assert.equal(await send(page).isDisabled(), true);
    assert.equal((await sent("own.create")).length, 1);
  });

  await t.test("a service that knows nothing of it takes no picture with a first sentence, and says so", async t => {
    const options = read({ allowed: true, reason: null, repositories: [], models: [], terminal: false });
    const { page, sent } = await open(t, dist, { chat: chatOf([words("q", "看一下")], [turn()]), resources: { "resource:ownOptions": options, "resource:ownSessions": read([]) } });
    await page.getByRole("button", { name: /^新会话/ }).click();
    const first = page.getByRole("textbox", { name: "第一句话" });
    await first.fill("先记一句");
    await paste(page, "");
    await tray(page).getByRole("status").filter({ hasText: "第一句带不了图" }).waitFor({ timeout: 5_000 });
    assert.equal(await first.inputValue(), "先记一句");
    assert.equal((await sent("chat.attach")).length, 0);
    assert.equal(await page.getByRole("button", { name: "带图或文件" }).count(), 0);
  });
});
