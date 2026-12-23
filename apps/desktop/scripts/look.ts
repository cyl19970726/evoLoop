/**
 * Runs the built client against the stand-in service and takes pictures: sign-in, a refused token, the shell, offline, opened again.
 * Also closes the window and opens it again, and ends the page's process, and says how long the content took to be back.
 *   npm run build --workspace @evoloop/desktop && npm run look --workspace @evoloop/desktop -- <directory for the pictures>
 * Its own data directory and a pretend keychain: nothing of an installed client is touched. The window is shown for a few seconds.
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { answer, fakeService, minute, step, turn, uuid } from "../test/fixture/service";
import { app, electron, Page, wait } from "./page";

const out = resolve(process.argv[2] ?? "look"); mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "evoloop-look-"));
const service = await fakeService();
const sessionKey = `owned:${uuid(200)}`;
service.chats.set(sessionKey, { pending: [], turns: Array.from({ length: 60 }, (_, n) => turn(`t${n}`, "completed", minute(n))),
  native: Array.from({ length: 600 }, (_, n) => n % 3 ? step(`i${n}`, `t${Math.floor(n / 10)}`, { preview: `npm test 第 ${n} 步` }) : answer(`i${n}`, `t${Math.floor(n / 10)}`, `第 ${n} 段。${"把这一段写长一点，好占几行。".repeat(n % 17)}`)) });
const problems: string[] = [];
let page: Page | undefined;
try {
  page = await Page.open(data);
  await page.until("登录 evoLoop");
  await page.type("input:not([type=password])", service.origin);
  await page.type("input[type=password]", "wrong-token");
  await page.press("登录");
  await page.until("令牌不对");
  await page.picture(join(out, "1-令牌不对.png"));
  await page.type("input[type=password]", "fixture-owner-token");
  await page.press("登录");
  await page.until("群助手");
  await page.picture(join(out, "2-侧栏.png"));
  await page.press("示例项目");
  await page.until("连接另一个服务");
  await page.picture(join(out, "3-切换项目.png"));
  await page.read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await wait(200);
  await page.press("统筹");
  await page.until("第 597 段");
  await page.picture(join(out, "4-智能体.png"));
  const list = `document.querySelector("[aria-label=对话]")`, first = `[...${list}.querySelectorAll("[data-row]")].find(row => row.getBoundingClientRect().bottom > ${list}.getBoundingClientRect().top)`;
  // Up to the first word there is. What is under the eye may not move when older rows come in above it.
  await page.read(`(async () => { const list = ${list}; window.jumps = []; for (let still = 0, before = 0; still < 40;) { list.scrollTop -= 300; const row = ${first}, at = row.getBoundingClientRect().top;
    await new Promise(done => requestAnimationFrame(() => setTimeout(done, 15))); if (row.isConnected) { const moved = row.getBoundingClientRect().top - at; if (Math.abs(moved) > 1) window.jumps.push(moved); }
    still = list.scrollTop < 2 && before < 2 ? still + 1 : 0; before = list.scrollTop; } })()`);
  await page.until("第 0 段");
  console.log(`scrolled up to the first row; rows drawn: ${await page.read(`${list}.querySelectorAll("[data-row]").length`)}; moved under the eye: ${JSON.stringify(await page.read("window.jumps"))}`);
  await page.press("回到最新"); await page.until("第 597 段");
  service.direct = { mode: "start", expectedTurnId: null };
  await page.type("textarea", "这一句是从客户端发的"); await page.press("发送");
  await page.until("这一句是从客户端发的");
  const running = answer("grow", "turn-new", "", { state: "running" }), frame = { at: "", sessionId: uuid(200), sessionKey: sessionKey as `owned:${string}`, seatId: null };
  service.send({ kind: "chat.item", ...frame, turnId: "turn-new", entry: running as never });
  for (let n = 0; n < 60; n += 1) { service.send({ kind: "chat.delta", ...frame, turnId: "turn-new", entryId: running.id, channel: "text", offset: n * 10, text: "字正在一个个长出来，" }); await wait(10); }
  await wait(100);
  console.log(`text grew; distance from the end: ${await page.read(`${list}.scrollHeight - ${list}.clientHeight - ${list}.scrollTop`)}`);
  await page.picture(join(out, "4b-发话和回答.png"));
  service.doubt = true;
  await page.type("textarea", "先停一下"); await page.press("发送"); await page.until("再说一遍");
  await page.picture(join(out, "4c-没确认收到.png"));
  console.log(`the Dock says ${await page.inMain("electron.app.getBadgeCount()")}`);

  await page.closeWindow();
  await wait(500);
  const hidden = await page.read<string>("document.visibilityState");
  await page.read(`window.shownAt = null, document.addEventListener("visibilitychange", () => { if (!document.hidden) requestAnimationFrame(() => { window.shownAt = 1; }); })`);
  const second = spawn(electron, [app, `--user-data-dir=${data}`, "--use-mock-keychain"], { stdio: "ignore" });
  await new Promise(done => second.once("exit", done));
  for (let tries = 0; !await page.read("window.shownAt") && tries < 100; tries += 1) await wait(50);
  console.log(`closed: the page is ${hidden}; opened again: ${await page.read("document.visibilityState")}, still at ${JSON.stringify(await page.read<string>("document.querySelector('main').innerText.split('\\n')[0]"))}`);
  problems.push(...page.problems);
  console.log("what the page can reach:", await page.read(`(async () => JSON.stringify({ bridge: Object.keys(window.evoloop), require: typeof require, process: typeof process, fetch: await fetch(${JSON.stringify(`${service.origin}/api/session`)}).then(() => "allowed", () => "refused") }))()`));

  const { process: client, port, main } = page;
  await page.read("window.fromBefore = true");
  const lost = Date.now();
  void page.call("Page.crash").catch(() => undefined);
  for (;;) {
    // The old page still answers for a moment, and a page being replaced may not answer at all.
    page = await Page.attach(client, port, main);
    const fresh = await Promise.race([page.read<boolean>(`!window.fromBefore && document.body.innerText.includes("群助手")`).catch(() => false), wait(200).then(() => false)]);
    if (fresh) break;
    if (Date.now() - lost > 15_000) throw new Error("no new page after the old one's process ended");
    await wait(20);
  }
  console.log(`the page's process ended: a new page had the content after ${Date.now() - lost} ms`);

  // The answer to an operation was lost, and it turns out that the service had said no.
  // Chromium sends a request again by itself when a connection it had used before breaks: every answer is lost until the client gives up.
  let losing = true;
  const lose = () => { service.loseAnswer = losing; if (losing) setImmediate(lose); }; lose();
  await page.read(`new Promise(done => window.evoloop.subscribe({ kind: "app" }, view => done(view.currentId))).then(spaceId =>
    window.evoloop.request("command.run", { spaceId, command: { type: "session.message.cancel", messageId: ${JSON.stringify(uuid(7))}, expectedVersion: 1, reason: "不用了" } }))`);
  losing = false;
  service.settle({ status: "rejected", code: "MESSAGE_ALREADY_READ", message: "它已经读过了。" });
  await page.until("它已经读过了");
  await page.picture(join(out, "4e-操作没有成功.png"));
  await page.press("知道了"); await wait(200);
  console.log(`refused operation, after "知道了": ${await page.read(`document.body.innerText.includes("它已经读过了") ? "still there" : "gone"`)}`);

  // Quit as the menu does it, at once after the last letter.
  await page.press("统筹"); await page.until("第 597 段");
  await page.type("textarea", "写到最后一个字");
  const quit = new Promise(done => client.once("exit", done));
  void page.inMain("electron.app.quit()").catch(() => undefined);
  await quit; problems.push(...page.problems);
  page = await Page.open(data);
  await page.until("群助手"); await page.press("统筹"); await page.until("第 597 段"); await wait(200);
  console.log(`quit right after typing; the draft is now ${JSON.stringify(await page.read(`document.querySelector("textarea").value`))}`);
  await page.close();

  // The copy cannot be opened: the client works from memory and says why, wherever the person is.
  const kept = join(data, "evoloop", "spaces"), copies = readdirSync(kept).map(name => join(kept, name));
  for (const copy of copies) chmodSync(copy, 0o000);
  page = await Page.open(data);
  await page.until("文件没有动"); await page.until("群助手");
  await page.picture(join(out, "4d-本机打不开.png"));
  problems.push(...page.problems);
  await page.close();
  for (const copy of copies) chmodSync(copy, 0o600);

  await service.close();
  page = await Page.open(data);
  await page.until("群助手"); await page.until("正在重新连接"); await page.until("离线，内容截至");
  await page.picture(join(out, "5-断网打开.png"));
  problems.push(...page.problems);
} finally {
  await page?.close(); await service.close().catch(() => undefined);
  rmSync(data, { recursive: true, force: true });
}
console.log(problems.length ? `problems on the page:\n${problems.join("\n")}` : "no errors on the page");
