/**
 * How fast the client is, on a stand that was just made, with the packaged application:
 *   node apps/desktop/scripts/package.mjs --measure
 *   EVOLOOP_DESKTOP_APP="apps/desktop/release/measure/evoLoop Desktop.app" node --import tsx apps/desktop/scripts/measure.ts <directory of the stand>
 * macOS does not draw a window that others cover; this one asks to be drawn all the same, so the computer can be used meanwhile. About five minutes. All times are in ms, as "median, worst (how often)".
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Page, wait } from "./page";
import { agents as names, login, switchTo, warm } from "./measured";

const stand = resolve(process.argv[2]!), read = <T,>(name: string): T => JSON.parse(readFileSync(join(stand, name), "utf8")) as T;
const { origin } = read<{ origin: string }>("stand.json"), [owner] = read<Array<{ token: string }>>("tokens.json");
const data = mkdtempSync(join(tmpdir(), "evoloop-look-"));
const say = (what: string, values: number[]) => { const sorted = [...values].sort((a, b) => a - b); console.log(`${what}：${Math.round(sorted[Math.floor(sorted.length / 2)]!)}，最差 ${Math.round(sorted.at(-1)!)}（${sorted.length} 次）`); };

const open = () => Page.open(data, ["--disable-backgrounding-occluded-windows"]);
let page = await open();
try {
  await login(page, origin, owner!.token);
  // Never opened on this computer: the service has to answer first.
  const agents = await names(page), first: number[] = [];
  for (const name of agents) first.push((await switchTo(page, name)).ms);
  say("第一次打开一个智能体，要等服务", first);
  const again: number[] = [];
  for (let round = 0; round < 2; round += 1) for (const name of agents) { again.push((await switchTo(page, name)).ms); await wait(100); }
  say("来回切，60 秒以内", again);
  const gone: number[] = [];
  for (let round = 0; round < 2; round += 1) { await page.press("今天"); await wait(65_000); for (const name of agents) { gone.push((await switchTo(page, name)).ms); await wait(100); } }
  say("60 秒以后再切，从本机文件读", gone);

  const today: number[] = [], whole = `[...document.querySelectorAll("section[aria-label=正在做] [role=img]")].filter(item => item.getAttribute("aria-label").startsWith("走到")).length`;
  for (let round = 0; round < 20; round += 1) { await switchTo(page, agents[round % agents.length]!); await wait(300); today.push(await toToday()); await wait(300); }
  say("从智能体切到今天页，每行的进度都画出来", today);
  console.log(`今天页上写着：${await page.read(`document.querySelector("section[aria-label=正在做] h2").innerText.replace(/\\s+/g, " ")`)}，画了 ${await page.read(whole)} 行，整页 ${await page.read(`document.querySelectorAll("main *").length`)} 个元素`);

  for (const [name, what] of [["统筹", "两万条的那段"], ["开发甲", "一轮 400 步的那段"]] as const) {
    await switchTo(page, name); await wait(500);
    for (const [way, distance] of [["往上翻，边翻边取旧的", 40_000], ["往下回", -40_000], ["再往上，都在内存里", 38_000]] as const) {
      const { frames, blank, rows } = await scroll(page, distance, 8000);
      const late = frames.filter(ms => ms > 25).length;
      console.log(`${what}，${way}：${frames.length} 帧，掉了 ${late} 帧，最长一帧 ${Math.round(Math.max(...frames))}，有空白的 ${blank} 帧；到此读进 ${Math.round(rows / 1000)} 千像素高`);
    }
  }
  await page.close();

  const opened: number[] = [];
  for (let count = 0; count < 20; count += 1) {
    const from = performance.now();
    page = await open(); await page.until("第 1 个要你定的事", 5);
    opened.push(performance.now() - from);
    await wait(1500); await page.close(); await wait(500);
  }
  console.log(`用了很久以后关掉，马上再开：${Math.round(opened[0]!)}`);
  say("点开应用到看见上次的内容", opened);
  page = await Page.open(data); await warm(page);
} finally { await page.close(); rmSync(data, { recursive: true, force: true }); }

/** From the click on 今天 to the frame in which what is being done stands there, each with how far it is. */
function toToday(): Promise<number> {
  return page.read(`new Promise(done => {
    const from = performance.now(); [...document.querySelectorAll("nav[aria-label=入口] button")][0].click();
    const look = () => { const rows = [...document.querySelectorAll("section[aria-label=正在做] [role=img]")];
      if (rows.length && rows.every(item => item.getAttribute("aria-label").startsWith("走到"))) requestAnimationFrame(() => done(performance.now() - from)); else requestAnimationFrame(look); };
    requestAnimationFrame(look);
  })`);
}

/** Scrolls as fast as a hard flick, `speed` pixels a second, and looks at every frame: how long it took, and whether rows covered the whole screen. */
async function scroll(from: Page, distance: number, speed: number): Promise<{ frames: number[]; blank: number; rows: number }> {
  await from.read(`(() => {
    const list = document.querySelector("[aria-label=对话]"), seen = window.seen = { frames: [], blank: 0, on: true }; let last = performance.now();
    const look = now => {
      if (!seen.on) return;
      seen.frames.push(now - last); last = now;
      const box = list.getBoundingClientRect(), rows = list.querySelectorAll("[data-row]"), top = rows[0]?.getBoundingClientRect().top, bottom = rows[rows.length - 1]?.getBoundingClientRect().bottom;
      if (top === undefined || top > box.top + 60 && list.scrollTop > 60 || bottom < box.bottom - 60 && list.scrollTop + list.clientHeight < list.scrollHeight - 60) seen.blank += 1;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(now => { last = now; requestAnimationFrame(look); });
  })()`);
  await from.call("Input.synthesizeScrollGesture", { x: 800, y: 400, yDistance: distance, speed, preventFling: true, gestureSourceType: "mouse" });
  return from.read(`(() => { window.seen.on = false; return { frames: window.seen.frames, blank: window.seen.blank, rows: document.querySelector("[aria-label=对话]").scrollHeight }; })()`);
}
