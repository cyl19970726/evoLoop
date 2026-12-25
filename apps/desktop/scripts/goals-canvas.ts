/**
 * Runs the built client against the stand-in service with 300 Tasks and does with the canvas of 目标与任务 what a person does: moves it, makes it larger, goes into a goal
 * and a Task and back, while new data comes in; and says how many frames came late.
 *   npm run build --workspace @evoloop/desktop && node --import tsx apps/desktop/scripts/goals-canvas.ts <directory for the pictures> [width height]
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { goalMap } from "../test/fixture/goal-map";
import { fakeService } from "../test/fixture/service";
import { placesInOrder } from "../src/shared/goal-map";
import { Page, wait } from "./page";

const out = resolve(process.argv[2] ?? "look-canvas"), [width, height] = [Number(process.argv[3] ?? 1440), Number(process.argv[4] ?? 900)]; mkdirSync(out, { recursive: true });
const data = mkdtempSync(join(tmpdir(), "evoloop-canvas-")), service = await fakeService();
service.goalMap = goalMap(300, Date.now());
const taskOf = (id: string) => service.goalMap!.tasks.find(task => task.id === id);
service.routes = (method, path) => {
  const task = method === "GET" ? taskOf(/^\/tasks\/([^/]+)$/.exec(path)?.[1] ?? "") : undefined;
  return task ? { status: 200, body: { task: { id: task.id, title: task.title, owner: task.owner ?? "", state: "in_progress", version: 1 }, deliveries: [], observations: [], closures: [] } } : null;
};
let page: Page;
const open = async () => { page = await Page.open(data); await page.inMain(`electron.BrowserWindow.getAllWindows()[0].setSize(${width}, ${height})`); };
const mouse = (type: string, x: number, y: number, more: object = {}) => page.call("Input.dispatchMouseEvent", { type, x, y, ...more });
const layer = `document.querySelector(".goal-canvas > :last-child")`, view = () => page.read<string>(`${layer}.style.transform`);
const at = (selector: string) => page.read<{ x: number; y: number }>(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
const click = async (selector: string) => { const { x, y } = await at(selector); await mouse("mouseMoved", x, y); for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, x, y, { button: "left", clickCount: 1 }); };
/** Frames while something is done, and the long ones. */
const frames = async (what: string, doing: () => Promise<unknown>) => {
  await page.read(`(() => { window.times = []; const mine = window.on = {}; let last; const next = at => { if (window.on !== mine) return; window.times.push(at - last); last = at; requestAnimationFrame(next); }; requestAnimationFrame(at => { last = at; requestAnimationFrame(next); }); })()`);
  await doing(); const times = await page.read<number[]>("window.on = null, window.times");
  console.log(`${what}: ${times.length} frames, ${times.filter(ms => ms > 20).length} over 20 ms, the longest ${Math.max(...times).toFixed(1)} ms`);
};
const check = (what: string, good: boolean, more = "") => { console.log(`${good ? "ok  " : "BAD "} ${what}${more && ` (${more})`}`); if (!good) process.exitCode = 1; };
try {
  await open();
  await page!.until("登录 evoLoop");
  await page!.type("input:not([type=password])", service.origin); await page!.type("input[type=password]", "fixture-owner-token"); await page!.press("登录");
  await page!.until("群助手"); await page!.press("目标与任务"); await page!.until("停在哪"); await wait(700);
  check("every Task is a square, once", await page!.read<number>(`document.querySelectorAll(".goal-square").length`) === 300);
  const home = await view(), canvas = await page!.read<{ x: number; y: number; w: number; h: number }>(`(b => ({ x: b.x, y: b.y, w: b.width, h: b.height }))(document.querySelector(".goal-canvas").getBoundingClientRect())`);

  // Dragged from a goal's card: it moves, and the goal is not opened.
  const from = await at("[aria-label^='看这个目标']");
  for (const n of [1, 2, 3]) await frames(`drag ${n}`, async () => {
    await mouse("mouseMoved", from.x, from.y); await mouse("mousePressed", from.x, from.y, { button: "left", buttons: 1, clickCount: 1 });
    for (let n = 1; n <= 120; n += 1) { await mouse("mouseMoved", from.x + 200 * Math.sin(n / 19), from.y + 120 * Math.sin(n / 13), { button: "left", buttons: 1 }); await wait(6); }
    await mouse("mouseReleased", from.x + 200 * Math.sin(120 / 19), from.y + 120 * Math.sin(120 / 13), { button: "left", clickCount: 1 });
  });
  check("a drag moves it and presses nothing", await view() !== home && await page!.read<boolean>(`document.querySelectorAll(".goal-square").length === 300`));
  await page!.picture(join(out, "2-拖开以后.png"));
  await frames("two fingers", async () => { for (let n = 0; n < 90; n += 1) { await mouse("mouseWheel", canvas.x + 400, canvas.y + 300, { deltaX: 6 * Math.cos(n / 9), deltaY: 9 * Math.sin(n / 9) }); await wait(6); } });
  await page!.press("看全图"); await wait(400);
  check("看全图 is as at the start", await view() === home, `${home} / ${await view()}`);

  await page!.picture(join(out, "1-全图.png"));

  // A pinch keeps what is under the fingers there.
  const point = await at(".goal-square"), under = () => page!.read<string | null>(`document.elementFromPoint(${point.x}, ${point.y}).getAttribute("data-task")`), was = await under();
  await frames("pinch", async () => { for (let n = 0; n < 8; n += 1) { await mouse("mouseWheel", point.x, point.y, { deltaX: 0, deltaY: -7, modifiers: 2 }); await wait(12); } });
  check("the same square is under the fingers after a pinch", was !== null && await under() === was, await view());
  await page!.read(`document.querySelector(".goal-canvas button").focus()`); await page!.call("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }); await wait(500);
  check("what the keyboard goes to is brought into sight", await page!.read<boolean>(`(b => b.left >= ${canvas.x} && b.top >= ${canvas.y} && b.right <= ${canvas.x + canvas.w} && b.bottom <= ${canvas.y + canvas.h})(document.activeElement.getBoundingClientRect())`), await page!.read<string>("document.activeElement.getAttribute('aria-label')"));
  await page!.press("看全图"); await wait(600);
  for (let n = 0; n < 32; n += 1) { await mouse("mouseWheel", point.x, point.y, { deltaX: 0, deltaY: -12, modifiers: 2 }); await wait(12); }
  check("made larger still, it becomes the goal", await page!.read<number>(`document.querySelectorAll(".goal-card").length`) > 10);
  await wait(300); await page!.picture(join(out, "3-放大一个目标.png"));
  await page!.call("Input.dispatchKeyEvent", { type: "keyDown", key: "0", code: "Digit0" }); await wait(500);
  check("0 shows the whole again", await view() === home, await view());

  await wait(300); await click("[aria-label^='看这个目标']"); await wait(700);
  const id = await page!.read<string>(`[...document.querySelectorAll(".goal-card")].find(card => { const b = card.getBoundingClientRect(); return /等你(?!去)/.test(card.innerText) && b.top > 60 && b.bottom < innerHeight - 80 && b.right < innerWidth; }).dataset.task`), title = taskOf(id)!.title;
  await click(`[data-task="${id}"]`); await page!.until("打开任务"); await wait(700);
  await page!.picture(join(out, "4-点开一件.png"));
  await mouse("mouseWheel", canvas.x + 300, canvas.y + 300, { deltaX: 0, deltaY: 40 }); await wait(500);
  let stood = await view();
  await page!.press("打开任务"); await page!.until(title); await wait(200);
  check("on the page of the Task", await page!.read<boolean>(`document.querySelector("main header").innerText.includes("任务") && !document.querySelector(".goal-canvas")`));
  await page!.press("回到目标与任务"); await page!.until("打开任务"); await wait(700);
  check("back from it: the same place and size, the same Task open", await view() === stood && await page!.read<boolean>(`document.querySelector("[data-task='${id}']").getAttribute("aria-pressed") === "true"`), `${stood} / ${await view()}`);

  // Less of it is drawn, and all again: the chosen Task keeps its place on the screen. So it does when it was dealt with on its page and stands elsewhere on the canvas.
  const corner = () => page!.read<string>(`(b => Math.round(b.left) + "," + Math.round(b.top))(document.querySelector("[data-task='${id}']").getBoundingClientRect())`), stands = await corner();
  await page!.press("只看没落地的"); await wait(700); const less = await corner(); await page!.press("全部"); await wait(700);
  check("showing less of it, and all again: the chosen Task stays", less === stands && await corner() === stands, `${stands} / ${less} / ${await corner()}`);
  await wait(600); await page!.press("打开任务"); await page!.until(title);
  service.goalMap = { ...service.goalMap!, tasks: service.goalMap!.tasks.map(task => task.id === id ? { ...task, place: "used" as const, since: new Date().toISOString() } : task) };
  service.emit({ kind: "object.changed", objectType: "task", objectId: id, revision: null, sessionId: null, seatId: null }); await wait(900);
  await page!.press("回到目标与任务"); await page!.until("打开任务"); await wait(700);
  check("dealt with on its page, and back: it stands where it stood", await corner() === stands && await page!.read<boolean>(`document.querySelector("[data-task='${id}']").innerText.includes("真用过")`), `${stands} / ${await corner()}`);
  stood = await view();

  // New data while the pointer rests on a card: nothing moves; it comes in when the hand is off.
  const spot = await at(`[data-task="${id}"]`); await mouse("mouseMoved", spot.x, spot.y);
  const place = () => page!.read<string>(`JSON.stringify(document.querySelector("[data-task='${id}']").getBoundingClientRect())`), before = await place();
  const usedBefore = await page!.read<number>(`[...document.querySelectorAll(".goal-card")].filter(card => card.innerText.includes("真用过")).length`);
  let tasks = service.goalMap!.tasks.map((task, n) => n % 5 || task.id === id ? task : { ...task, place: "used" as const });
  service.goalMap = { ...service.goalMap!, tasks }; service.emit({ kind: "object.changed", objectType: "task", objectId: id, revision: null, sessionId: null, seatId: null });
  await wait(1200); check("new data: the card under the pointer stays", await place() === before);
  await mouse("mouseMoved", canvas.x + 10, 5); await wait(2600);
  check("with the hand off the new data is there, and the view did not move", await view() === stood && await place() === before && await page!.read<boolean>(`[...document.querySelectorAll(".goal-card")].filter(card => card.innerText.includes("真用过")).length > ${usedBefore}`), `${stood} / ${await view()}`);

  // Moved, and at once to the goal beside it: how this one stood is not kept as how that one does.
  await page!.press("关闭"); await page!.read(`document.querySelector("[aria-label^='目标：']").click()`); await wait(500);
  await mouse("mouseWheel", canvas.x + 300, canvas.y + 300, { deltaX: 60, deltaY: 90 }); await page!.read(`document.querySelector("[aria-label^='看这个目标']").click()`); await wait(700);
  const beside = await view(); await page!.press("列表"); await wait(400); await page!.press("画布"); await wait(600);
  check("moved and at once to another goal: that one stands as it was opened", await view() === beside, `${beside} / ${await view()}`);

  // A card at the edge pressed twice: the second press does not leave it half way in. Then a lower window: it stays in it.
  await page!.press("看全图"); await wait(900); await click("[aria-label^='看这个目标']"); await wait(900);
  const edge = await page!.read<string>(`[...document.querySelectorAll(".goal-card")].map(card => ({ card, b: card.getBoundingClientRect() })).filter(({ b }) => b.left < innerWidth - 40 && b.right > innerWidth && b.top > 90 && b.bottom < innerHeight - 260).at(-1).card.dataset.task`);
  const { x: ex, y: ey } = await page!.read<{ x: number; y: number }>(`(b => ({ x: b.left + 20, y: b.top + 30 }))(document.querySelector("[data-task='${edge}']").getBoundingClientRect())`);
  await mouse("mouseMoved", ex, ey); for (const clickCount of [1, 2]) { for (const type of ["mousePressed", "mouseReleased"]) await mouse(type, ex, ey, { button: "left", clickCount }); await wait(60); }
  await wait(900); const rect = () => page!.read<{ l: number; t: number; r: number; b: number }>(`(b => ({ l: b.left, t: b.top, r: b.right, b: b.bottom }))(document.querySelector("[data-task='${edge}']").getBoundingClientRect())`), beside2 = await page!.read<number>(`document.querySelector("[data-pop]").getBoundingClientRect().left`);
  const twice = await rect(); check("a card at the edge pressed twice is all in the window, beside its card", twice.r <= beside2 + 1, JSON.stringify([twice, beside2]));
  await mouse("mouseWheel", canvas.x + 300, canvas.y + 300, { deltaX: 0, deltaY: twice.b - (canvas.y + canvas.h - 90) }); await wait(500);
  await page!.inMain(`electron.BrowserWindow.getAllWindows()[0].setSize(${width}, ${height - 250})`); await wait(700); const low = await rect(), high = await page!.read<number>("innerHeight");
  check("a lower window: the chosen Task is still in it", low.t >= canvas.y && low.b <= high - 60, JSON.stringify([low, high]));
  await page!.inMain(`electron.BrowserWindow.getAllWindows()[0].setSize(${width}, ${height})`); await wait(600);

  // The pointer stays on a card: new data is told of, and comes in after ten seconds.
  const card = await rect(); await mouse("mouseMoved", (card.l + card.r) / 2, (card.t + card.b) / 2); const rested = Date.now(), title2 = "刚改的名字";
  service.goalMap = { ...service.goalMap!, tasks: service.goalMap!.tasks.map(task => task.id === edge ? { ...task, title: title2 } : task) };
  service.emit({ kind: "object.changed", objectType: "task", objectId: edge, revision: null, sessionId: null, seatId: null });
  const named = () => page!.read<boolean>(`document.querySelector("[data-task='${edge}']").innerText.includes("${title2}")`);
  await wait(3500); check("new data waits under the pointer, and the head says how old this is", !await named() && await page!.read<boolean>(`document.querySelector("header, main").innerText.includes("内容截至")`));
  await page!.picture(join(out, "13-新数据在等.png"));
  while (!await named() && Date.now() - rested < 14_000) await wait(50); const took = Date.now() - rested; await wait(200);
  check("after ten seconds it is there, and nothing is said any more", took > 9_000 && took < 12_500 && !await page!.read<boolean>(`document.body.innerText.includes("内容截至")`), `${took} ms`);

  await page!.press("列表"); await page!.until("真用过"); await wait(200);
  const counts = await page!.read<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll("[data-count]")].map(item => [item.dataset.count, item.innerText]))`);
  check("the list counts what the service gave", placesInOrder.every(at => counts[at] === `${tasks.filter(task => task.place === at).length} 件`), JSON.stringify(counts));
  await page!.picture(join(out, "5-列表.png"));
  await page!.read(`document.querySelector(".goal-in.overflow-y-auto").scrollTop = 2400`); await wait(400);
  await page!.press("画布"); await wait(500); await page!.press("列表"); await wait(300);
  check("the list is where it was", await page!.read<number>(`document.querySelector(".goal-in.overflow-y-auto").scrollTop`) === 2400);
  await page!.press("画布"); await wait(400); await page!.press("看全图"); await wait(600);
  await page!.read(`[...document.querySelectorAll("aside[aria-label=卡住的] button")][0].click()`); await wait(400);
  await page!.picture(join(out, "6-点亮等你.png"));
  const drawn = await page!.read<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll(".goal-canvas section[aria-label$=' 件']")].map(item => item.getAttribute("aria-label").split(" ")))`);
  check("the canvas counts the same as the list", Object.values(drawn).join() === placesInOrder.filter(at => at !== "cancelled").map(at => counts[at]!.split(" ")[0]).join(), JSON.stringify(drawn));
  await page!.read(`[...document.querySelectorAll("aside[aria-label=卡住的] button")][0].click()`);
  await page!.press("只看没落地的"); await wait(600); await page!.picture(join(out, "7-只看没落地的.png")); await page!.press("全部"); await wait(400);

  // By the keyboard alone: a goal, a Task, and back out of both.
  const key = async (name: string, code = 0, text?: string) => { await page!.call("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...text ? { text } : {} }); await page!.call("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code }); await wait(450); };
  await page!.read(`document.querySelector("[aria-label^='看这个目标']").focus()`); await key("Tab", 9); await key("Enter", 13, "\r");
  check("a square opens its Task with the keyboard", await page!.read<boolean>(`document.body.innerText.includes("打开任务")`));
  const task = await page!.read<string | null>(`document.activeElement.closest("[data-pop]") && document.querySelector(".goal-card[aria-pressed=true]").dataset.task`);
  await key("Escape", 27); check("the keyboard goes into its card, and back to where it was opened", !!task && await page!.read<boolean>(`document.activeElement.dataset.task === "${task}"`), String(task));
  const first = await page!.read<boolean>(`!document.body.innerText.includes("打开任务") && !!document.querySelector(".goal-card")`); await key("Escape", 27);
  check("Escape closes the Task, then the goal", first && await page!.read<boolean>(`!!document.querySelector(".goal-square")`));
  await page!.press("搜索任务"); await wait(200); await page!.type("input[aria-label=搜索任务]", "权限说明页，去掉"); await wait(300);
  await page!.picture(join(out, "9-搜索.png")); await key("Enter", 13, "\r"); await wait(500);
  check("what is found opens on the canvas", await page!.read<boolean>(`document.querySelector("section[aria-label^='任务：权限说明页，去掉']") !== null`));
  await page!.press("搜索任务"); await wait(200); await page!.type("input[aria-label=搜索任务]", "权限说明页"); await wait(500);
  const faint = await page!.read<{ found: string[]; others: string[] }>(`(cards => ({ found: [...new Set(cards.filter(card => card.innerText.includes("权限说明页")).map(card => getComputedStyle(card).opacity))], others: [...new Set(cards.filter(card => !card.innerText.includes("权限说明页")).map(card => getComputedStyle(card).opacity))] }))([...document.querySelectorAll(".goal-card")])`);
  check("in a goal, the cards that are not looked for step back", faint.found.join() === "1" && faint.others.join() === "0.3", JSON.stringify(faint)); await page!.picture(join(out, "12-目标里搜索.png")); await key("Escape", 27); await wait(300);
  await page!.inMain("electron.BrowserWindow.getAllWindows()[0].setSize(800, 600)"); await wait(600); await page!.picture(join(out, "10-窄窗口一个目标.png"));
  await key("0"); await wait(300); await page!.picture(join(out, "11-窄窗口全图.png"));
  await page!.inMain(`electron.BrowserWindow.getAllWindows()[0].setSize(${width}, ${height})`); await wait(600);
  await page!.call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const steady = await view(); await page!.press("放大"); const jumped = await view(); await wait(300);
  check("with less motion asked for it goes there at once", jumped !== steady && await view() === jumped); await page!.press("看全图"); await wait(400);
  await page!.call("Emulation.setEmulatedMedia", { features: [] });

  // Loaded again, the window closed and opened, the application quit and opened.
  const again = async (what: string, doing: () => Promise<unknown>) => {
    await mouse("mouseWheel", canvas.x + 300, canvas.y + 300, { deltaX: 7, deltaY: 12 }); await wait(500);
    const last = await view(); await doing(); await page!.until("群助手"); const began = Date.now(); await page!.press("目标与任务"); await page!.until("停在哪", 10);
    console.log(`${what}: the drawing after ${Date.now() - began} ms`); await wait(500);
    check(`after ${what} it stands where it stood`, await view() === last, `${last} / ${await view()}`);
  };
  await again("loading the page again", async () => { await page!.call("Page.reload"); await wait(1500); });
  await again("quitting", async () => { const ended = new Promise(done => page.process.once("exit", done)); void page!.inMain("electron.app.quit()").catch(() => undefined); await ended; await open(); });
  await wait(300); await service.close(); await page!.until("内容截至"); await page!.picture(join(out, "8-离线.png"));
  check("no errors on the page", !page!.problems.length, page!.problems.join("\n"));
} finally {
  await page!?.close(); await service.close().catch(() => undefined);
  rmSync(data, { recursive: true, force: true });
}
