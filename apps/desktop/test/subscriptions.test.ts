/** What the team runs on: the four plans, as the client reads them of the service and as 团队 says them. No event says that they changed. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { SubscriptionsToday, SubscriptionToday } from "@evoloop/contracts/subscriptions";
import { apartRows, countedToday, fromWords, planRows, standIn, tokenWords } from "../src/shared/subscriptions";
import { projectId } from "./fixture/service";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const zone = "Asia/Shanghai", now = Date.parse("2026-01-02T14:30:00+08:00"), at = (clock: string, day = 2) => new Date(`2026-01-0${day}T${clock}:00+08:00`).toISOString();
const wan = 10_000, used = (total: number) => ({ inputTokens: total - Math.floor(total / 10), outputTokens: Math.floor(total / 10) });
const people = [["dev", "开发", "s1", "s2"], ["dev2", "开发 2", "s3"], ["look", "独立体验", "s4"]].map(([id, name, ...sessionIds]) => ({ id: id!, name: name!, sessionIds }));
const by = (sessionId: string, total: number) => ({ sessionId, roleId: "role", ...used(total) });
const plan = (id: string, name: string, total: number, more: Partial<SubscriptionToday> = {}): SubscriptionToday => ({ id, name, ...used(total), answers: total ? 3 : 0, state: total ? "in_use" : "quiet", spentSince: null, instead: null, resumesAt: null, lastAnswerAt: null, sessions: [], rest: null, ...more });
const four = (...changed: SubscriptionToday[]) => ([["codex", "ChatGPT"], ["claude", "Claude"], ["kimi", "Kimi"], ["deepseek", "DeepSeek"]] as const).map(([id, name]) => changed.find(one => one.id === id) ?? plan(id, name, 0));
const today = (providers: SubscriptionToday[], more: Partial<SubscriptionsToday> = {}): SubscriptionsToday => ({ book: "read", day: "2026-01-02", timeZone: zone, from: null, skipped: 0, providers, answeredBy: [], apart: null, ...more });
const rows = (...changed: SubscriptionToday[]) => planRows(today(four(...changed)), people, zone, now);
const says = (one: SubscriptionToday) => { const { look, words, hover } = rows(one).find(row => row.key === one.id)!; return [look, words, hover]; };

test("four lines in the order of the service; the longest bar is the one used the most, and each of the others is as long as its part of that", () => {
  const all = rows(plan("codex", "ChatGPT", 640 * wan), plan("claude", "Claude", 320 * wan), plan("kimi", "Kimi", 0, { state: "spent" }));
  assert.deepEqual(all.map(row => [row.name, row.amount, row.parts.reduce((sum, part) => sum + part.share, 0)]), [["ChatGPT", "640 万 Token", 1], ["Claude", "320 万 Token", .5], ["Kimi", null, 0], ["DeepSeek", null, 0]]);
});

test("the two who used it the most by name, each with a piece of the bar; the Sessions of one are one; the rest is one piece", () => {
  const row = rows(plan("codex", "ChatGPT", 100 * wan, { sessions: [by("s3", 30 * wan), by("s1", 20 * wan), by("s2", 20 * wan), by("s4", 10 * wan), by("gone", 5 * wan)], rest: used(15 * wan) }))[0]!;
  assert.deepEqual(row.most, ["开发", "开发 2"]);
  assert.deepEqual(row.parts, [{ member: "dev", share: .4 }, { member: "dev2", share: .3 }, { member: null, share: .3 }]);
  assert.equal(row.elsewhere, "别处用掉的 15 万");
});

test("nobody of the team used it: no name is said; what was used elsewhere is said only where the service says it", () => {
  const seen = (more: Partial<SubscriptionToday>) => { const { most, parts, elsewhere } = rows(plan("kimi", "Kimi", 50 * wan, more))[2]!; return [most, parts, elsewhere]; };
  assert.deepEqual(seen({ sessions: [by("gone", 50 * wan)] }), [[], [{ member: null, share: 1 }], null]);
  assert.deepEqual(seen({ rest: used(50 * wan) }), [[], [{ member: null, share: 1 }], "别处用掉的 50 万"]);
  assert.deepEqual(seen({ sessions: [by("s4", 50 * wan)], rest: used(0) }), [["独立体验"], [{ member: "look", share: 1 }], null]);
});

test("how each of them stands: what is said, in which colour, and what is said on pointing at it", () => {
  const instead = (since: string | null, overADay = false) => ({ by: "kimi", since, overADay });
  assert.deepEqual(says(plan("claude", "Claude", wan)), ["good", "在用", null]);
  assert.deepEqual(says(plan("claude", "Claude", wan, { state: "spent", spentSince: at("11:00") })), ["wrong", "没额度了", null]);
  assert.deepEqual(says(plan("claude", "Claude", wan, { state: "spent", resumesAt: at("18:00") })), ["wrong", "没额度，18:00 恢复", null]);
  assert.deepEqual(says(plan("claude", "Claude", wan, { state: "spent", instead: instead(at("09:00")) })), ["wrong", "没额度，Kimi 在替它答", "从 09:00 起"]);
  assert.deepEqual(says(plan("claude", "Claude", wan, { state: "spent", instead: instead(at("09:00")), resumesAt: at("18:00") })), ["wrong", "没额度，Kimi 在替它答", "从 09:00 起，18:00 恢复"]);
  assert.deepEqual(says(plan("claude", "Claude", wan, { state: "others_answer", instead: instead(at("09:00")) })), ["going", "Kimi 在替它答", "从 09:00 起"]);
  assert.deepEqual(says(plan("claude", "Claude", 0, { state: "others_answer", instead: instead(null, true) })), ["going", "Kimi 在替它答", "一天以上"]);
  assert.deepEqual(says(plan("claude", "Claude", 0, { state: "others_answer", instead: instead(null) })), ["going", "Kimi 在替它答", null]);
  assert.deepEqual(says(plan("claude", "Claude", 0, { state: "no_answer" })), ["wrong", "没答成", null]);
  assert.deepEqual(says(plan("claude", "Claude", 0)), ["none", "今天没用过", null]);
  assert.equal(says(plan("claude", "Claude", wan, { state: "of a later service" as never }))[1], "");
});

test("another day is said with the time, and a time to come that is past by now is not said", () => {
  const spent = (resumesAt: string) => says(plan("claude", "Claude", wan, { state: "spent", resumesAt }))[1];
  assert.deepEqual([spent(at("02:00", 3)), spent(at("09:00", 6)), spent(at("14:00"))], ["没额度，明天 02:00 恢复", "没额度，1月6日 09:00 恢复", "没额度了"]);
  assert.equal(says(plan("claude", "Claude", 0, { state: "others_answer", instead: { by: "kimi", since: at("22:00", 1), overADay: false } }))[2], "从昨天 22:00 起");
});

test("so many tokens in words: no more digits than say something, and never ten thousand times ten thousand", () => {
  assert.deepEqual([820, 9_999, 32_000, 32_400, 99_960, 6_400_000, 6_404_999, 99_994_999, 99_995_000, 130_000_000, 200_000_000, 1_250_000_000].map(tokenWords), ["820", "9999", "3.2 万", "3.2 万", "10 万", "640 万", "640 万", "9999 万", "1 亿", "1.3 亿", "2 亿", "12.5 亿"]);
});

test("what is counted by the day of the service stands by itself, from its midnight in the clock of the project", () => {
  const apart = (timeZone: string, day: string, when = now) => apartRows(today(four(), { apart: { day, timeZone, providers: [{ id: "claude", name: "Claude", ...used(80 * wan) }] } }), zone, when);
  assert.deepEqual(apart("UTC", "2026-01-02"), [{ key: "claude", name: "Claude（自己登录的）", amount: "80 万 Token", since: "从 08:00 算起" }]);
  assert.equal(apart("America/Los_Angeles", "2026-01-01")[0]!.since, "从昨天 16:00 算起");
  assert.equal(apart("Pacific/Kiritimati", "2026-01-02")[0]!.since, "从昨天 18:00 算起", "fourteen hours ahead");
  assert.deepEqual(apartRows(today(four()), zone, now), []);
});

test("a project without a zone is counted by the day of UTC: that is still today, and it says from when", () => {
  const utc = (day: string, more: Partial<SubscriptionsToday> = {}) => today(four(), { day, timeZone: "UTC", ...more }), morning = Date.parse(at("07:00"));
  assert.deepEqual([countedToday(today(four()), now), fromWords(today(four()), zone, now)], [true, "今天"]);
  assert.deepEqual([countedToday(utc("2026-01-02"), now), fromWords(utc("2026-01-02"), zone, now)], [true, "08:00 起"]);
  assert.deepEqual([countedToday(utc("2026-01-01"), morning), fromWords(utc("2026-01-01"), zone, morning)], [true, "昨天 08:00 起"], "before eight in the morning it is still the day before there");
  assert.deepEqual([countedToday(utc("2026-01-01"), now), countedToday(today(four(), { day: "2026-01-01" }), now)], [false, false]);
  assert.deepEqual([fromWords(today(four(), { from: at("09:00") }), zone, now), fromWords(utc("2026-01-02", { from: at("09:30") }), zone, now)], ["09:00 起", "09:30 起"], "the book begins only there");
});

test("who is answered by another one than asked, and only while that is known", () => {
  const read = today(four(), { answeredBy: [["s1", "claude", "kimi"], ["s2", "claude", "claude"], ["s3", null, "kimi"], ["s4", "claude", "glm"]].map(([sessionId, wanted, by]) => ({ sessionId: sessionId!, wanted: wanted!, by: by!, model: "m", at: at("14:00") })) });
  assert.deepEqual(["s1", "s2", "s3", "s4", "s5", null].map(session => standIn(read, session, now)), ["Kimi", null, null, "glm", null, null]);
  assert.equal(standIn(read, "s1", now + 24 * 3_600_000), null, "an answer of yesterday says nothing about who answers now");
  assert.deepEqual([standIn(null, "s1", now), standIn({ ...read, book: "unreadable" }, "s1", now)], [null, null]);
});

const ref = { name: "subscriptions" } as const, path = "/subscriptions/today";
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs: 3_600_000, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
const total = (item: { data?: SubscriptionsToday | null }) => item.data?.providers[0]?.answers;

test("the one asked for answers again, later than this Session was answered last: it is written as before", () => {
  const read = (state: SubscriptionToday["state"], lastAnswerAt: string | null) => today(four(plan("claude", "Claude", wan, { state, lastAnswerAt })), { answeredBy: [{ sessionId: "s1", wanted: "claude", by: "kimi", model: "m", at: at("14:00") }] });
  assert.equal(standIn(read("in_use", at("14:10")), "s1", now), null);
  assert.equal(standIn(read("in_use", at("13:50")), "s1", now), "Kimi", "several at once are answered by both in turn: this one was answered by the other one since");
  assert.equal(standIn(read("in_use", null), "s1", now), "Kimi", "when it answered itself is not known");
  // It has no quota: others go on being answered in its place, however long ago this one was.
  assert.equal(standIn(read("spent", at("14:10")), "s1", now), "Kimi");
  assert.equal(standIn(read("others_answer", at("14:10")), "s1", now), "Kimi");
});

test("read each time the page is opened when the window is seen again, and when the connection is back", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let answers = 3;
  from.routes = (method, asked) => method === "GET" && asked === path ? { status: 200, body: today(four(plan("codex", "ChatGPT", wan, { answers }))) } : null;
  const spaceId = await signedIn(app, from), first = see<SubscriptionsToday>(app, spaceId, ref);
  await first.until(item => total(item) === 3 && item.freshness === "current"); first.leave(); answers = 4;
  const second = see<SubscriptionsToday>(app, spaceId, ref); await second.until(item => total(item) === 4 && item.freshness === "current");
  answers = 5; app.setVisible(false); app.setVisible(true); await second.until(item => total(item) === 5 && item.freshness === "current");
  answers = 6; from.drop(); await second.until(item => total(item) === 6 && item.freshness === "current");
});

test("the project's zone turns out to be another: what is counted by its day is read again, with nobody asking for it", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let written: string | null = null;
  from.routes = (method, asked) => method !== "GET" ? null : asked === path ? { status: 200, body: today(four(), { timeZone: written ?? "UTC" }) } : asked === "" ? { status: 200, body: { id: projectId, title: from.title, createdAt: "2026-01-01T00:00:00Z", timeZone: written } } : null;
  const spaceId = await signedIn(app, from), read = see<SubscriptionsToday>(app, spaceId, ref), other = see<{ timeZone: string | null }>(app, spaceId, { name: "zone" });
  await read.until(item => item.data?.timeZone === "UTC" && item.freshness === "current"); await other.until(item => item.data?.timeZone === null && item.freshness === "current");
  written = zone; app.opened(spaceId)!.engine.refresh({ name: "zone" });
  await other.until(item => item.data?.timeZone === zone); await read.until(item => item.data?.timeZone === zone && item.freshness === "current");
});

test("a service without it, and one that says less than is agreed, are as if nobody had written down where the book is", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient), spaceId = await signedIn(app, from), read = see<SubscriptionsToday>(app, spaceId, ref);
  assert.equal((await read.until(item => item.freshness === "current" && !!item.data)).data!.book, "none");
  const whole = today(four(), { apart: { day: "2026-01-02", timeZone: "UTC", providers: [] } }) as any;
  const without = (key: string) => { const { [key]: _, ...rest } = whole; return rest; }, lacks = (key: string) => ({ ...whole, providers: whole.providers.map(({ [key]: _, ...rest }: any) => rest) });
  let body: unknown = whole; from.routes = (method, asked) => method === "GET" && asked === path ? { status: 200, body } : null;
  const again = async (next: unknown) => { body = next; const before = from.requests.filter(one => one.endsWith(path)).length; app.setVisible(false); app.setVisible(true); return (await read.until(item => from.requests.filter(one => one.endsWith(path)).length > before && item.freshness === "current")).data!.book; };
  assert.equal(await again(whole), "read");
  for (const key of ["day", "timeZone", "from", "providers", "answeredBy", "apart"]) { assert.equal(await again(without(key)), "none", key); assert.equal(await again(whole), "read"); }
  for (const key of ["id", "name", "inputTokens", "outputTokens", "state", "instead", "resumesAt", "lastAnswerAt", "sessions", "rest"]) { assert.equal(await again(lacks(key)), "none", key); assert.equal(await again(whole), "read"); }
  assert.equal(await again({ book: "unreadable", day: "2026-01-02", timeZone: zone, from: null, skipped: 0, providers: [], answeredBy: [], apart: null }), "unreadable");
});

test("not answered is not the same as none: the last that was read stands, and nothing was read before the first", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let reply: { status: number; body: unknown } = { status: 503, body: { code: "UNAVAILABLE", message: "not now" } };
  from.routes = (method, asked) => method === "GET" && asked === path ? reply : null;
  const read = see<SubscriptionsToday>(app, await signedIn(app, from), ref); assert.equal((await read.until(item => item.freshness === "failed")).data, null);
  const good = { status: 200, body: today(four()) }, bad = reply; reply = good; await read.until(item => item.freshness === "current" && item.data?.book === "read");
  reply = bad; app.setVisible(false); app.setVisible(true); assert.equal((await read.until(item => item.freshness === "failed")).data!.book, "read");
});
