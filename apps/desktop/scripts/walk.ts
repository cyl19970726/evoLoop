/**
 * Walks the built client against a real service made by scripts/stand/stand.ts, as a person would, and prints what came out. Wants a stand that was just made.
 *   npm run build --workspace @evoloop/desktop
 *   node --import tsx apps/desktop/scripts/walk.ts <directory of the stand> <directory for the pictures>
 * Its own data directory and a pretend keychain. It stops and starts the stand's service on the way.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Page, wait } from "./page";

const [stand, out] = [resolve(process.argv[2]!), resolve(process.argv[3]!)]; mkdirSync(out, { recursive: true });
const read = <T,>(name: string): T => JSON.parse(readFileSync(join(stand, name), "utf8")) as T;
const { origin } = read<{ origin: string }>("stand.json"), [owner] = read<Array<{ token: string }>>("tokens.json");
const service = (action: "stop" | "start") => execFileSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("stand/stand.ts", import.meta.url)), action, stand], { stdio: "inherit" });
const data = mkdtempSync(join(tmpdir(), "evoloop-look-")), problems: string[] = [], say = (text: string) => console.log(text);
const chat = `document.querySelector("[aria-label=对话]")`, clock = () => performance.now();
const visible = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;
const login = async (page: Page, token: string) => { await page.type("input:not([type=password])", origin); await page.type("input[type=password]", token); await page.press("登录"); };
const send = async (page: Page, text: string) => { await page.type("textarea", text); await page.press("发送"); };
/** From starting the program to the text being on the page. */
const opened = async (text: string): Promise<[Page, number]> => { const from = clock(), page = await Page.open(data); await page.until(text, 10); return [page, Math.round(clock() - from)]; };

let page = await Page.open(data);
/** These words stand in the conversation, the last thing after them is an answer, and the head of the page does not say that the agent is doing something. */
const done = async (said: string) => {
  for (let tries = 0; !await page.read(`(rows => rows.at(-1).startsWith("收到。") && rows.includes(${JSON.stringify(said)}))([...${chat}.querySelectorAll("[data-row]")].map(row => row.innerText.trim())) && document.querySelector("main").innerText.split("\\n").slice(0, 3).join().includes("正在") === false`); tries += 1) {
    if (tries > 600) throw new Error("it never finished"); await wait(50);
  }
};
try {
  await page.until("登录 evoLoop");
  await login(page, "not-the-token-not-the-token-not-the-token");
  await page.until("令牌不对");
  await page.picture(join(out, "1-令牌不对.png"));
  say(`换错令牌：页面说“令牌不对”，${existsSync(join(data, "evoloop")) ? "磁盘上留了东西" : "磁盘上什么都没留"}`);
  await login(page, owner!.token);
  await page.until("客服");
  say(`登录：侧栏有 ${await page.read(`document.querySelectorAll("nav[aria-label=团队] button").length`)} 个智能体，Dock 上是 ${await page.inMain("electron.app.getBadgeCount()")}`);
  await page.press("示例项目"); await page.until("连接另一个服务"); await wait(300);
  await page.picture(join(out, "2-两个项目.png"));
  await page.read(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`); await wait(200);

  await page.press("统筹"); await page.until("第 19999 段");
  await page.picture(join(out, "3-两万条的聊天.png"));
  // The last answer of this one has 16,000 characters; the list gives the first 4096 bytes, the row that is drawn reads the rest.
  await page.press("开发甲"); await page.until("第 7999 段");
  const [spaceId, sessionKey] = await page.read<[string, string]>(`(async () => { const app = await new Promise(done => { window.evoloop.subscribe({ kind: "app" }, done); }); return [app.currentId, ${JSON.stringify(`owned:${read<Array<{ sessionId: string }>>("agents.json")[1]!.sessionId}`)}]; })()`);
  const whole = (item: number, what: string) => page.read(`window.evoloop.request("chat.entry", ${JSON.stringify({ spaceId, sessionKey, turnId: "made-19", nativeItemId: `item-${item}` })}).then(reply => reply.ok ? ${what} : JSON.stringify(reply.error))`);
  const shown = () => page.read<number>(`[...${chat}.querySelectorAll("[data-row]")].at(-1).innerText.length`), from = clock();
  for (; await shown() < 15_990 && clock() - from < 5000;) await wait(20);
  say(`长正文：${Math.round(clock() - from)} ms 后屏上是 ${await shown()} 字；一步的完整输出：${JSON.stringify(await whole(7998, "reply.value.detail.output.slice(0, 12)"))}`);
  await page.press("开发乙"); await page.until("第 379 段");
  await send(page, "先慢慢说一遍");
  await page.until("先慢慢说一遍"); await page.until("--part 3", 30);
  await send(page, "这句是插进去的");
  await page.until("这句是插进去的");
  await page.picture(join(out, "4-插话.png"));
  await page.until("收到。", 30);
  await done("这句是插进去的");
  const lines = await page.read<string[]>(`[...${chat}.querySelectorAll("[data-row]")].slice(-20).map(row => row.innerText.trim().slice(0, 24))`);
  say(`发话和插话：答完了。最后几行：${JSON.stringify(lines)}`);
  await page.type("textarea", "写了一半，没发"); await wait(600);
  problems.push(...page.problems); await page.close();

  let took: number;
  [page, took] = await opened("第 1 个要你定的事");
  say(`退出再开：没有要登录；${took} ms 后看到上次的内容（从启动程序算起）`);
  await page.press("开发乙"); await page.until("收到。");
  say(`没发的字还在：${JSON.stringify(await page.read(`document.querySelector("textarea").value`))}`);

  // The coordinator goes away for a minute while the client is open, and says something new after it is back.
  service("stop");
  // Nothing is written until the break is ten seconds old.
  await wait(11_000); await page.until("离线", 50, "aside [role=status]");
  say(`服务停了：侧栏说 ${JSON.stringify(await page.read(`document.querySelector("aside [role=status]").innerText.split("\\n")[0]`))}，聊天还在，发送按钮${await page.read(`[...document.querySelectorAll("button")].find(item => item.getAttribute("aria-label") === "发送").disabled`) ? "按不了" : "还能按"}`);
  await page.picture(join(out, "5-服务停了.png"));
  await wait(49_000);
  service("start");
  const back = clock();
  for (; await page.read(`!!document.querySelector("aside [role=status]")`);) await wait(20);
  say(`停了一分钟再起：${Math.round(clock() - back)} ms 后接上，没有报错`);
  await send(page, "重启以后说的"); await page.until("重启以后说的");
  await done("重启以后说的");
  say(`重启以后发话：${JSON.stringify(await page.read(`[...${chat}.querySelectorAll("[data-row]")].slice(-5).map(row => row.innerText.trim().slice(0, 24))`))}`);
  // Places in a conversation given out before the restart mean nothing to the new process.
  await page.press("统筹"); await page.until("第 19999 段");
  await page.read(`(async () => { const list = ${chat}; for (let n = 0; n < 400 && !list.innerText.includes("第 19402 段"); n += 1) { list.scrollTop -= 1200; await new Promise(done => setTimeout(done, 25)); } })()`);
  say(`重启以后往上翻：${await page.read(`${chat}.innerText.includes("第 19402 段")`) ? "翻过了 600 条" : "没翻上去"}`);
  problems.push(...page.problems); await page.close();

  service("stop");
  [page, took] = await opened("第 1 个要你定的事");
  await page.press("统筹"); await page.until("第 19999 段"); await page.until("离线", 50, "aside [role=status]");
  say(`断网打开：${took} ms 后看到上次的内容，${JSON.stringify(await page.read(`document.querySelector("aside [role=status]").innerText.split("\\n")[0]`))}`);
  await page.picture(join(out, "6-断网打开.png"));
  service("start");
  await page.read("1"); for (; await page.read(`!!document.querySelector("aside [role=status]")`);) await wait(20);

  await page.press("统筹"); await page.type("textarea", "还没说的一句"); await wait(600);
  await page.press("项目所有者"); await page.until("退出登录"); await wait(200); await page.press("退出登录");
  await page.until("退出登录？"); await wait(200); await page.picture(join(out, "7-退出前问一次.png"));
  await page.press("退出并删掉");
  await page.until("登录 evoLoop");
  say(`退出登录：先问了一次没发的话；这个身份的两个项目都退了，磁盘上还有 ${readdirSync(join(data, "evoloop"), { recursive: true }).filter(name => /sqlite|keys\//.test(String(name))).length} 份数据和令牌`);
  problems.push(...page.problems);
} catch (error) { await page.picture(join(out, "x-停在这里.png")).catch(() => undefined); throw error; }
finally { await page.close(); rmSync(data, { recursive: true, force: true }); }
say(problems.length ? `页面上的错误：\n${problems.join("\n")}` : "页面上没有报错");
