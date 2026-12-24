/**
 * Runs the built client against the stand-in service and goes through 目标与任务: into it, into a Task and back, offline, without permission, and
 * with a service from before the map of goals.
 *   npm run build --workspace @evoloop/desktop && node --import tsx apps/desktop/scripts/goals.ts <directory for the pictures>
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { goalMap } from "../test/fixture/goal-map";
import { fakeService, uuid } from "../test/fixture/service";
import { Page, wait } from "./page";

const out = resolve(process.argv[2] ?? "look-goals"); mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "evoloop-goals-")), service = await fakeService();
const map = service.goalMap = goalMap(300, Date.now());
const taskOf = (id: string) => map.tasks.find(task => task.id === id);
service.routes = (method, path) => {
  const task = method === "GET" ? taskOf(/^\/tasks\/([^/]+)$/.exec(path)?.[1] ?? "") : undefined;
  return task ? { status: 200, body: { task: { id: task.id, title: task.title, owner: task.owner ?? "", state: task.place === "not_started" ? "todo" : task.place === "used" ? "done" : "in_progress", version: 1 }, deliveries: [], observations: [], closures: [] } } : null;
};
let page: Page | undefined;
const side = () => page!.read<string>(`[...document.querySelectorAll("nav[aria-label=入口] button")].map(item => item.innerText.replace(/\\n/g, " ") + (item.getAttribute("aria-current") ? "*" : "")).join(" | ")`);
try {
  page = await Page.open(data);
  await page.until("登录 evoLoop");
  await page.type("input:not([type=password])", service.origin); await page.type("input[type=password]", "fixture-owner-token"); await page.press("登录");
  await page.until("群助手"); await page.press("目标与任务"); await page.until("等你验收");
  console.log(`sidebar: ${await side()}`);
  await page.picture(join(out, "1-目标与任务.png"));
  const first = map.tasks.find(task => task.place === "waiting_you")!;
  await page.press("列表"); await wait(600);
  await page.press(first.title); await page.until("在做");
  console.log(`on a Task: ${await side()}; the head says ${JSON.stringify(await page.read("document.querySelector('main header').innerText"))}`);
  await page.picture(join(out, "2-任务.png"));
  await page.press("回到目标与任务"); await page.until("等你验收");
  console.log(`back: ${await side()}`);

  service.broken.set("/goal-map", { status: 403, code: "FORBIDDEN" });
  service.emit({ kind: "object.changed", objectType: "goal", objectId: uuid(1), revision: 1, sessionId: null, seatId: null } as never);
  await page.until("没有权限看任务"); console.log(`without permission: ${await side()}`);
  await page.picture(join(out, "3-没有权限.png"));
  service.broken.clear(); service.goalMap = null; service.drop();
  await page.until("服务版本旧"); console.log(`old service: ${await side()}`);
  await page.picture(join(out, "4-服务版本旧.png"));
  service.goalMap = map; service.drop();
  await page.until("等你验收"); console.log(`the service is newer: ${await side()}`);

  await wait(300); await service.close(); await page.until("内容截至");
  await page.picture(join(out, "5-离线.png"));
  console.log(page.problems.length ? `problems on the page:\n${page.problems.join("\n")}` : "no errors on the page");
} finally {
  await page?.close(); await service.close().catch(() => undefined);
  rmSync(data, { recursive: true, force: true });
}
