/**
 * What the client costs while its window is closed: at rest, while the open chat keeps growing, and with something on the page that moves for ever.
 *   EVOLOOP_DESKTOP_APP="apps/desktop/release/measure/evoLoop Desktop.app" node --import tsx apps/desktop/scripts/away.ts <directory of the stand> [seconds per reading, 30]
 * Each with the page left awake, as the client does it, and throttled, as Electron does it by itself. CPU of all its processes together.
 */
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { login, switchTo, warm } from "./measured";
import { Page, wait } from "./page";

const stand = resolve(process.argv[2]!), rest = Number(process.argv[3] ?? 30) * 1000, read = <T,>(name: string): T => JSON.parse(readFileSync(join(stand, name), "utf8")) as T;
const { origin } = read<{ origin: string }>("stand.json"), token = read<Array<{ token: string }>>("tokens.json")[0]!.token, { sessionId, projectId } = read<Array<{ sessionId: string; projectId: string }>>("agents.json")[0]!;
const data = mkdtempSync(join(tmpdir(), "evoloop-look-")), page = await Page.open(data, ["--disable-backgrounding-occluded-windows"]);
const used = () => page.inMain<number>("electron.app.getAppMetrics().reduce((sum, item) => sum + item.cpu.cumulativeCPUUsage, 0)");
const say = () => fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
  body: JSON.stringify({ type: "session.message.post", projectId, operationId: randomUUID(), messageId: randomUUID(), target: { kind: "owned", sessionId }, content: "说一遍" }) });
async function rate(talking: boolean): Promise<number> {
  const before = await used(), from = performance.now();
  while (performance.now() - from < rest) { if (talking) await say(); await wait(Math.min(3000, rest)); }
  return Math.round((await used() - before) * 1000 / ((performance.now() - from) / 60_000));
}
try {
  await login(page, origin, token); await warm(page); await switchTo(page, "统筹");
  await page.closeWindow(); await wait(10_000);
  for (let round = 0; round < 3; round += 1) for (const throttled of round % 2 ? [true, false] : [false, true]) {
    await page.inMain(`electron.BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(${throttled})`); await wait(3000);
    const still = await rate(false), talking = await rate(true); await wait(8000);
    await page.read(`document.body.insertAdjacentHTML("beforeend", '<i id="turning" class="animate-spin" style="position:fixed;right:9px;bottom:9px;width:14px;height:14px;background:#888"></i>'), 0`);
    const moving = await rate(false);
    const running = await page.read(`getComputedStyle(document.getElementById("turning")).animationName + " " + getComputedStyle(document.getElementById("turning")).animationPlayState`);
    await page.read(`document.getElementById("turning").remove(), 0`);
    console.log(`${throttled ? "节流" : "不节流"}，关着窗：闲着每分钟 ${still} ms；打开的那段一直在长 ${talking} ms；页面上有个一直转的 ${moving} ms（${running}）`);
  }
} finally { await page.close(); rmSync(data, { recursive: true, force: true }); }
