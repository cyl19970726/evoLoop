/**
 * Leaves the packaged client alone with its window closed, as a person does, and comes back to it. On a stand that was just made:
 *   EVOLOOP_DESKTOP_APP="apps/desktop/release/measure/evoLoop Desktop.app" node --import tsx apps/desktop/scripts/hour.ts <directory of the stand> [minutes, 60] [plain|unthrottled|nudged]
 * `unthrottled` and `nudged` are two ways to keep the page from being moved out of memory, put on from outside to compare them. Several at the same time
 * need an application of their own each, with its own identifier: `open` finds a running one by that.
 * Every two minutes some agent answers something. Back is by `open`, which reaches the application as a click on its Dock icon does. The memory of
 * the computer is written down with it: a client that is slow after an hour was most likely moved out to disk meanwhile.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Page, wait } from "./page";
import { agents as names, login, switchTo, warm } from "./measured";

const stand = resolve(process.argv[2]!), minutes = Number(process.argv[3] ?? 60), way = process.argv[4] ?? "plain", read = <T,>(name: string): T => JSON.parse(readFileSync(join(stand, name), "utf8")) as T;
const { origin } = read<{ origin: string }>("stand.json"), token = read<Array<{ token: string }>>("tokens.json")[0]!.token, agents = read<Array<{ sessionId: string; projectId: string }>>("agents.json");
const application = resolve(process.env.EVOLOOP_DESKTOP_APP!), data = mkdtempSync(join(tmpdir(), "evoloop-look-"));
const run = (program: string, ...args: string[]) => execFileSync(program, args, { encoding: "utf8" });

const megabytes = (text: string) => { const [, amount, unit] = /([\d.]+)([BKMG])/.exec(text)!; return Number(amount) * { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 }[unit as "B"]!; };
/** Per process of the client: what it holds, how much of that is compressed or on disk, what is in memory now, CPU seconds so far. */
function processes(root: number): string[] {
  const all = run("/bin/ps", "-axo", "pid=,ppid=,rss=,time=,args=").split("\n").map(line => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/.exec(line)).filter(item => item !== null);
  return all.filter(([, pid, parent]) => Number(pid) === root || Number(parent) === root).map(([, pid, , rss, time, args]) => {
    const [, mem, cmprs] = run("/usr/bin/top", "-l", "1", "-pid", pid!, "-stats", "pid,mem,cmprs").trim().split("\n").at(-1)!.trim().split(/\s+/);
    const kind = Number(pid) === root ? "主进程" : /--type=renderer/.test(args!) ? "页面进程" : /--type=gpu/.test(args!) ? "画面进程" : /network/.test(args!) ? "网络进程" : "其他";
    return `${kind} ${Math.round(megabytes(mem!))} MB，其中压缩或换出 ${Math.round(megabytes(cmprs!))}，在内存里 ${Math.round(Number(rss) / 1024)}，CPU 共 ${time}`;
  });
}
function computer(): { text: string; out: number; packed: number } {
  const stat = run("/usr/bin/vm_stat"), size = Number(/page size of (\d+)/.exec(stat)![1]), pages = (name: string) => Math.round(Number(new RegExp(`${name}:\\s+(\\d+)`).exec(stat)![1]) * size / 1048576);
  const level = { 1: "正常", 2: "偏紧", 4: "很紧" }[run("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level").trim()] ?? "不明", swap = /used = ([\d.]+M)/.exec(run("/usr/sbin/sysctl", "-n", "vm.swapusage"))![1];
  return { text: `内存压力${level}，空闲 ${pages("Pages free")} MB，压缩区占 ${pages("Pages occupied by compressor")} MB，交换文件用了 ${swap}`, out: pages("Swapouts"), packed: pages("Compressions") };
}

const page = await Page.open(data, ["--disable-backgrounding-occluded-windows"]), root = page.process.pid!, median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
/** Closes the window, lets `away` pass, comes back. `all`: from `open` to the frame in which rows are on the screen; `drawn`: the part after the page knew it can be seen. */
async function leaveAndReturn(away: () => Promise<unknown>): Promise<{ all: number; drawn: number }> {
  const contents = "electron.BrowserWindow.getAllWindows()[0].webContents", drawn = `const look = () => { if (document.querySelector("[aria-label=对话] [data-row]")) requestAnimationFrame(() => done([known, Date.now()])); else requestAnimationFrame(look); }; requestAnimationFrame(look);`;
  if (way !== "unthrottled") await page.read(`window.back = new Promise(done => { const seen = () => {
    if (document.visibilityState !== "visible") return;
    document.removeEventListener("visibilitychange", seen); const known = Date.now(); ${drawn}
  }; document.addEventListener("visibilitychange", seen); }), 0`);
  // An unthrottled page is never told that its window was closed: the main process sees it come back.
  else await page.inMain(`(globalThis.back = new Promise(done => electron.BrowserWindow.getAllWindows()[0].once("show", () => ${contents}.executeJavaScript(${JSON.stringify(`new Promise(done => { const known = Date.now(); ${drawn} })`)}).then(done))), 0)`);
  await page.closeWindow(); await wait(300);
  if (way !== "unthrottled" && !await page.read("document.hidden")) throw new Error("the page does not know that its window is closed");
  await away();
  const from = Date.now();
  run("/usr/bin/open", application);
  const [known, shown] = await (way === "unthrottled" ? page.inMain<[number, number]>("globalThis.back") : page.read<[number, number]>("window.back"));
  return { all: shown - from, drawn: shown - known };
}
const talk = (n: number) => { const { sessionId, projectId } = agents[n % 15]!; return fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  body: JSON.stringify({ type: "session.message.post", projectId, operationId: randomUUID(), messageId: randomUUID(), target: { kind: "owned", sessionId }, content: "说一遍" }) }); };
const switches = async () => { const all: number[] = []; for (const name of await names(page)) { all.push((await switchTo(page, name)).ms); await wait(100); } return all; };
const tell = (what: string) => { console.log(`${what}\n  电脑：${computer().text}`); for (const line of processes(root)) console.log(`  ${line}`); };

try {
  await login(page, origin, token); await warm(page); await switchTo(page, "统筹");
  const contents = "electron.BrowserWindow.getAllWindows()[0].webContents";
  if (way === "unthrottled") await page.inMain(`${contents}.setBackgroundThrottling(false)`);
  if (way === "nudged") await page.inMain(`void setInterval(() => { ${contents}.executeJavaScript("document.body.style.paddingBottom = document.body.style.paddingBottom ? '' : '0.01px'; document.querySelector('[aria-label=对话]')?.scrollHeight"); }, 20000)`);
  const soon = []; for (let n = 0; n < 5; n += 1) soon.push(await leaveAndReturn(() => wait(5000)));
  console.log(`关窗 5 秒就回来，5 次：从点图标到有内容，中位 ${median(soon.map(item => item.all))}，最差 ${Math.max(...soon.map(item => item.all))} ms；其中页面自己用了 ${median(soon.map(item => item.drawn))}，最差 ${Math.max(...soon.map(item => item.drawn))} ms`);
  tell(`放之前 ${new Date().toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}`);
  const before = computer(); let tightest = 0;
  const { all, drawn } = await leaveAndReturn(async () => {
    for (let minute = 0; minute < minutes; minute += 1) {
      if (minute % 2 === 0) await talk(minute / 2);
      await wait(60_000);
      tightest = Math.max(tightest, Number(run("/usr/sbin/sysctl", "-n", "kern.memorystatus_vm_pressure_level")));
    }
    const after = computer();
    tell(`放了 ${minutes} 分钟，还没回来 ${new Date().toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" })}`);
    console.log(`  这段时间整台电脑换出 ${after.out - before.out} MB，压缩 ${after.packed - before.packed} MB；压力最高到 ${tightest}（1 正常，2 偏紧，4 很紧）`);
  });
  const first = await switches();
  console.log(`放了 ${minutes} 分钟回来：从点图标到有内容 ${all} ms，其中页面自己用了 ${drawn} ms\n回来以后头一遍切智能体：第一个 ${Math.round(first[0]!)} ms，中位 ${Math.round(median([...first]))}，最差 ${Math.round(Math.max(...first))}（${first.length} 个）`);
  tell("回来以后");
} finally { await page.close(); rmSync(data, { recursive: true, force: true }); }
