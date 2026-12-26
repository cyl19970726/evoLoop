/** Days and clock times go by the zone written for the project. This computer stands somewhere else in every case here, so that whatever is by its clock shows. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { modulePath, skip, uuid, read, words, turn, chatOf, stood, open, pages, push, toToday } from "./desktop-pages-harness";

const here = "America/Los_Angeles", zone = "Asia/Shanghai", done = uuid(601);
const written = (timeZone: string | null) => read({ timeZone });
/** One Task that went live at `since`, and the map and the day's closings as they are read for `day` in `by`. */
const scene = (day: string, since: string, by = zone) => ({
  "resource:goalMap": read({ asOf: since, today: day, timeZone: by, goals: [], stages: [], truncated: false, tasks: [{ id: done, title: "登录页移动端修复", goalId: null, stageId: null, place: "used", since,
    waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null }] }),
  "resource:openWork": read({ tasks: [], more: false }), "resource:closings": read({ day, zone: by, tasks: [], more: false }),
});
const chat = () => chatOf([words("q", "看一下")], [turn()]);

test("today goes by the project's midnight, not this computer's, and over the new year", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  // 23:59 on the 25th there; one went live a minute before.
  const { page, sent } = await open(t, dist, { timezoneId: here, clock: "2026-12-25T15:59:00Z", chat: chat(), resources: { "resource:zone": written(zone), ...scene("2026-12-25", "2026-12-25T15:58:00Z") } });
  await toToday(page);
  const main = page.getByRole("main"), shipped = page.getByRole("region", { name: "今天上线的" });
  await shipped.getByText("登录页移动端修复").waitFor({ timeout: 5_000 });
  assert.match(await main.innerText(), /12月25日/);
  assert.match(await shipped.innerText(), /23:58/);
  // A press that was turned down is told of with the project's time too.
  await push(page, "operations", [{ operationId: "x", type: "session.message.cancel", createdAt: "2026-12-25T15:50:00Z", state: "refused", error: { code: "VERSION_CONFLICT", message: "changed" } }]);
  await page.getByRole("alert").filter({ hasText: "23:50 的撤回消息没有成功" }).waitFor({ timeout: 5_000 });
  const asked = (await sent("resource.refresh")).length;
  await page.clock.fastForward("02:00");
  // 00:01 on the 26th: the head turns, what went live yesterday leaves, and the day's closings are asked again.
  await main.getByText(/12月26日/).waitFor({ timeout: 5_000 });
  await shipped.getByText("登录页移动端修复").waitFor({ state: "detached", timeout: 5_000 });
  assert.ok((await sent("resource.refresh")).slice(asked).some(item => item.ref.name === "closings"));

  // 15:59 to 16:01 there is midnight here: nothing changes.
  const later = await open(t, dist, { timezoneId: here, clock: "2026-12-26T07:59:00Z", chat: chat(), resources: { "resource:zone": written(zone), ...scene("2026-12-26", "2026-12-26T07:00:00Z") } });
  await toToday(later.page);
  const stays = later.page.getByRole("region", { name: "今天上线的" });
  await stays.getByText("15:00").waitFor({ timeout: 5_000 });
  const before = [await later.page.getByRole("main").innerText(), (await later.sent("resource.refresh")).length];
  await later.page.clock.fastForward("02:00");
  await stood(later.page);
  assert.deepEqual([await later.page.getByRole("main").innerText(), (await later.sent("resource.refresh")).length], before);
  assert.match(String(before[0]), /12月26日/);

  const year = await open(t, dist, { timezoneId: here, clock: "2026-12-31T15:59:00Z", chat: chat(), resources: { "resource:zone": written(zone), ...scene("2026-12-31", "2026-12-31T15:00:00Z") } });
  await toToday(year.page);
  await year.page.getByRole("main").getByText(/12月31日/).waitFor({ timeout: 5_000 });
  await year.page.clock.fastForward("02:00");
  await year.page.getByRole("main").getByText(/1月1日/).waitFor({ timeout: 5_000 });
});

test("with none written the times are this computer's; written and read again, days and times change over; unread, the last one stands", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  // 09:00 on the 25th here, 01:00 on the 26th in the project's.
  const { page, sent } = await open(t, dist, { timezoneId: here, clock: "2026-12-25T17:00:00Z", chat: chat(), resources: { "resource:zone": written(null), ...scene("2026-12-25", "2026-12-25T16:30:00Z", here) } });
  await toToday(page);
  const main = page.getByRole("main"), shipped = page.getByRole("region", { name: "今天上线的" });
  await shipped.getByText("08:30").waitFor({ timeout: 5_000 });
  assert.match(await main.innerText(), /12月25日/);
  // Said above the account: whose clock the times are by (画板 95). Offline only that is said.
  const told = page.getByRole("status").filter({ hasText: "项目没定时区" });
  await told.getByText("项目没定时区，按这台电脑的：北美太平洋标准时间", { exact: true }).waitFor({ timeout: 5_000 });
  assert.equal(await told.getByRole("button").count(), 0);
  await push(page, "link", { state: "offline", since: "2026-12-25T16:59:00Z", heardAt: "2026-12-25T16:59:00Z", error: { code: "UNREACHABLE", message: "连不上服务。" } });
  await page.getByRole("status").filter({ hasText: "离线" }).waitFor({ timeout: 5_000 });
  assert.equal(await told.count(), 0);
  await push(page, "link", { state: "online", chat: true });
  await told.waitFor({ timeout: 5_000 });
  // Being asked again, as it is every few minutes, takes nothing back: the line does not come and go.
  await push(page, "resource:zone", { data: { timeZone: null }, readAt: "2026-12-25T16:00:00Z", freshness: "checking", error: null });
  await stood(page);
  assert.equal(await told.count(), 1);
  // The copy kept from before is not the service saying so now.
  await push(page, "resource:zone", { data: { timeZone: null }, readAt: "2026-12-25T16:00:00Z", freshness: "saved", error: null });
  await told.waitFor({ state: "detached", timeout: 5_000 });
  await push(page, "resource:zone", written(null));
  await told.waitFor({ timeout: 5_000 });
  await push(page, "resource:zone", written(zone));
  await told.waitFor({ state: "detached", timeout: 5_000 });
  // What had been read was counted by another zone: it is asked again.
  await main.getByText(/12月26日/).waitFor({ timeout: 5_000 });
  await page.waitForFunction(() => (window as any).sent.filter((item: any) => item[0] === "resource.refresh" && item[1].ref.name === "goalMap").length > 0, undefined, { timeout: 5_000 });
  assert.ok((await sent("resource.refresh")).some(item => item.ref.name === "closings"));
  for (const [topic, value] of Object.entries(scene("2026-12-26", "2026-12-25T16:30:00Z"))) await push(page, topic, value);
  await shipped.getByText("00:30").waitFor({ timeout: 5_000 });
  // Not read just now: the one kept stands, and nothing is by this computer's clock.
  await push(page, "resource:zone", { data: { timeZone: zone }, readAt: "2026-12-25T16:00:00Z", freshness: "saved", error: null });
  await stood(page);
  assert.match(await main.innerText(), /12月26日/);
  assert.equal(await shipped.getByText("00:30").count(), 1);
});

test("never read, no day and no time is written by this computer's clock", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { page } = await open(t, dist, { timezoneId: here, clock: "2026-12-25T17:00:00Z", chat: chat(), resources: { "resource:zone": { data: null, readAt: null, freshness: "checking", error: null }, ...scene("2026-12-25", "2026-12-25T16:30:00Z") } });
  await toToday(page);
  await stood(page);
  const written = await page.getByRole("main").innerText();
  assert.doesNotMatch(written, /月\d+日|\d\d:\d\d/);
  assert.equal(await page.getByRole("region", { name: "今天上线的" }).count(), 0);
});
