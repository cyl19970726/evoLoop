// The page of a Task that has been left alone (放着没动, canvas board 124), in a real browser: whom it waits for, how long, and what comes next.
// See desktop-pages-harness.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, sessionId, sessionKey, taskId, at, read, inHand, open, pages, push } from "./desktop-pages-harness";
import { taskKit } from "./desktop-task-kit";

const dev = uuid(100), tester = uuid(102);
const ago = (days: number) => new Date(Date.parse(at(0)) - days * 86_400_000).toISOString();
const map = (since: string, more: Record<string, unknown> = {}) => read({ asOf: at(59), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
  tasks: [{ id: taskId, title: "把导出改对", goalId: null, stageId: null, place: "waiting_other", since, working: false, waitingOn: "独立体验", waitingTaskId: null, owner: dev, forYou: false, closed: false, useDueAt: null, sessionId: null,
    pullRequest: 12, ...more }] });
const listed = (since: string, more: Record<string, unknown> = {}) => read({ more: false, tasks: [{ id: taskId, title: "把导出改对", owner: dev, state: "in_progress",
  at: inHand(dev, { since, working: false, waitingOn: "独立体验", step: "试", waits: "try", ...more }) }] });

test("the desktop pages: the page of a Task left alone says whom it waits for, how long, and what comes next", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages(), kit = taskKit();
  const task = kit.detail({ task: { id: taskId, title: "把导出改对", state: "in_progress", owner: dev, content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 4 },
    revision: { id: "rev", actorId: "owner", reason: "写下任务", content: "## 出了什么事\n导出对不上", acceptance: "1. 选好日期就下载\n2. 表格里有单价\n3. 十秒下完", createdAt: at(1), basisSetId: null },
    proposal: { consumer: tester, acceptanceMode: "independent", completionBoundary: "used",
      acceptanceItems: [{ how: "选好日期", expect: "就下载" }, { how: "打开表格", expect: "有单价" }, { how: "导一千条", expect: "十秒下完" }] },
    deliveries: [{ ...kit.delivery, createdAt: at(3) }], completion: { boundary: "used", met: false, handedOver: null, pullRequest: 12, liveUse: { plan: null, records: [] } } });
  const member = (id: string, name: string, roleId: string, key: string, session: string) => ({ id, name, roleId, chat: { sessionKey: key }, sessionId: session, state: "idle", sessionIds: [session] });
  const scene = kit.scene(task, { clock: at(20) });
  const { page } = await open(t, dist, { ...scene, resources: { ...scene.resources, "resource:goalMap": map(ago(13)), "resource:openWork": listed(ago(13)),
    [`resource:taskAssignment:${taskId}`]: read({ assignment: { state: "assigned", target: { kind: "owned", sessionId } } }),
    "resource:teamDay": read({ day: "2026-01-01", zone: "Asia/Shanghai", turns: [], said: [], owners: {}, after: { task: null, message: null }, whole: true }),
    [`resource:taskFollowUp:${taskId}`]: read({ followUp: null }),
    "resource:team": read({ members: [member("m1", "开发甲", dev, sessionKey, sessionId), member("m2", "独立体验", tester, "owned:try", uuid(202))] }) } });
  await kit.toTask(page);

  const alone = page.getByRole("group", { name: "放着没动" }), steps = page.getByRole("list", { name: "走到哪一步" });
  const tab = (name: RegExp) => page.getByRole("region", { name: "说明和验收" }).getByRole("tab", { name });
  const says = async () => (await alone.innerText()).replace(/\s+/g, " ").trim();
  await alone.waitFor({ timeout: 5_000 });
  assert.equal(await says(), "等独立体验试，13 天了 下一步：独立体验照下面 3 条试一遍，都过了就上线");
  // Said once: the step it is at says neither whom nor how long again.
  assert.doesNotMatch(await steps.innerText(), /独立体验|13 天/);
  // "下面 3 条" is what is shown under it, until the person turns elsewhere.
  assert.equal(await tab(/验收/).getAttribute("aria-selected"), "true");
  await tab(/说明/).click();
  assert.equal(await tab(/说明/).getAttribute("aria-selected"), "true");

  // Sent back: made again.
  await push(page, "resource:goalMap", map(ago(5), { place: "rework", waitingOn: "开发甲" }));
  await push(page, "resource:openWork", listed(ago(5), { step: "做", waits: "again", back: true, waitingOn: "开发甲" }));
  await page.waitForFunction(() => document.querySelector('[aria-label="放着没动"]')?.textContent?.includes("开发甲重做"), undefined, { timeout: 5_000 });
  assert.equal(await says(), "等开发甲重做，5 天了 下一步：开发甲重做");
  // The one named is who makes it: the talk with them is turned to, and the box is ready to be typed in.
  await page.getByRole("tab", { name: "记录" }).click();
  await alone.getByRole("button", { name: "开发甲" }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "给开发甲发消息", undefined, { timeout: 5_000 });

  // Not three days yet: nothing of it, and the step says whom it waits for again.
  await push(page, "resource:goalMap", map(ago(1)));
  await push(page, "resource:openWork", listed(ago(1)));
  await alone.waitFor({ state: "detached", timeout: 5_000 });
  await page.waitForFunction(() => document.querySelector('[aria-label="走到哪一步"]')?.textContent?.includes("独立体验"), undefined, { timeout: 5_000 });

  // The name in it is the way to them.
  await push(page, "resource:goalMap", map(ago(13)));
  await push(page, "resource:openWork", listed(ago(13)));
  await alone.getByRole("button", { name: "独立体验" }).click();
  await page.getByRole("textbox", { name: "给独立体验发消息" }).waitFor({ timeout: 5_000 });

  // With no link what was read stands: the wait does not grow by this computer's clock.
  await kit.toTask(page);
  await alone.waitFor({ timeout: 5_000 });
  await push(page, "link", { state: "offline", chat: false });
  await page.clock.fastForward(72 * 3_600_000);
  await page.waitForTimeout(200);
  assert.equal(await says(), "等独立体验试，13 天了 下一步：独立体验照下面 3 条试一遍，都过了就上线");

  // Linked for three more days with nothing read again, the wait has grown; when the link goes it stays as it then was.
  await push(page, "link", { state: "online", chat: false });
  await page.clock.fastForward(72 * 3_600_000);
  // The record of the day is read again when the day turns; without it the page does not say that nobody is at anything.
  const day = await page.evaluate(() => new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }));
  await push(page, "resource:teamDay", read({ day, zone: "Asia/Shanghai", turns: [], said: [], owners: {}, after: { task: null, message: null }, whole: true }));
  await page.waitForTimeout(200);
  const grown = await says();
  assert.doesNotMatch(grown, /13 天/);
  const heard = await page.evaluate(() => new Date().toISOString());
  await push(page, "link", { state: "offline", since: heard, heardAt: heard, error: { code: "UNREACHABLE", message: "连不上服务。" } });
  await page.clock.fastForward(72 * 3_600_000);
  await page.waitForTimeout(200);
  assert.equal(await says(), grown);
});
