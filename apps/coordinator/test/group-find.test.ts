// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// 按词找群助手发的话: the words themselves with a stand-in for the store, then the whole way over the built server's route and a real database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { WorkflowService } from "@evoloop/core";
import { migrate } from "@evoloop/adapter-postgres";
import { PgGroupOutbound, type OutboundHolding } from "@evoloop/adapter-postgres/group-harness";
import { COVER } from "@evoloop/trace-files/mask";
import { findOutbound, MAY_BE_COVERED, NOT_ALL_READ, NOT_HERE, type FindStore } from "../src/group-harness/find.ts";
import { buildServer } from "../src/server.js";

const said = (n: number, text: string, more: Partial<OutboundHolding> = {}): OutboundHolding => ({ outboundId: `out-${n}`, groupId: "g-1", groupLabel: "群一", sessionId: "s-1", turnId: null, createdAt: `t-${n}`,
  kind: "message", verdict: "pass", sendState: "sent", text, place: String(n), ...more });
/** Holds these, newest first, and gives them out page by page as the database does. */
const holds = (all: OutboundHolding[], asked: Array<{ sessionIds: readonly string[]; place?: string | undefined }> = [], orders: string[] = []): FindStore => ({
  senders: async () => [...new Map(all.map(one => [`${one.groupId}|${one.sessionId}`, { groupId: one.groupId, sessionId: one.sessionId }])).values()],
  holding: async filter => { asked.push(filter);
    const open = all.filter(one => filter.sessionIds.includes(one.sessionId) && one.text.toLowerCase().includes(filter.word.toLowerCase()));
    return open.slice(filter.place ? open.findIndex(one => one.place === filter.place) + 1 : 0).slice(0, filter.limit); },
  orderRefs: async () => orders,
});
const everybody = async (ids: string[]) => new Set(ids);
const range = { since: "a", until: "b", limit: 50 };

test("the words come covered, cut around the word after covering", async () => {
  const found = await findOutbound(holds([said(1, `${"前".repeat(400)}卡头换了，密码 Abc12345! ${"后".repeat(400)}`)]), everybody, { word: "卡头", ...range });
  const [one] = found.items;
  assert.ok(one!.text.startsWith("…前") && one!.text.endsWith("后…") && one!.text.includes(`卡头换了，密码 ${COVER}`), one!.text);
  assert.ok(one!.text.length < 320 && !one!.text.includes("Abc12345"));
  assert.deepEqual(Object.keys(one!).sort(), ["createdAt", "groupId", "groupLabel", "kind", "outboundId", "sendState", "sessionId", "text", "turnId", "verdict"]);
  assert.deepEqual(found.notes, [MAY_BE_COVERED, NOT_HERE], "something shown is covered");
  const faces = (await findOutbound(holds([said(1, `${"😀".repeat(200)}卡头${"😀".repeat(200)}`)]), everybody, { word: "卡头", ...range })).items[0]!.text;
  assert.equal(faces.isWellFormed(), true, faces);
});

test("a password that is there is answered like one that is not", async () => {
  const store = holds([said(1, "账号 someone@example.com 密码 Abc12345!"), said(2, "someone@example.com 单号 7730021 退了")]);
  const none = { groups: 1, items: [], more: false, notes: [MAY_BE_COVERED, NOT_HERE] };
  for (const word of ["Abc12345!", "abc1", "Zzz98765!", "7730021", "7730099"]) assert.deepEqual(await findOutbound(store, everybody, { word, ...range }), none, word);
  assert.deepEqual((await findOutbound(store, everybody, { word: "没这个词", ...range })).notes, [NOT_HERE]);
});

test("an order on record is found and shown beside an address, one that is not is said to be possibly covered", async () => {
  const store = holds([said(1, "someone@example.com 单号 7730021 退了"), said(2, "7730021 已出")], [], ["7730021"]);
  const found = await findOutbound(store, everybody, { word: "7730021", ...range });
  assert.deepEqual(found.items.map(one => one.text), ["someone@example.com 单号 7730021 退了", "7730021 已出"]);
  assert.deepEqual(found.notes, [MAY_BE_COVERED, NOT_HERE]);
});

test("only the Sessions the reader may read are asked for; of the others nothing is told, not even how many", async () => {
  const asked: Array<{ sessionIds: readonly string[] }> = [], all = [said(1, "卡头 一"), said(2, "卡头 二", { groupId: "g-2", sessionId: "s-2" })];
  const found = await findOutbound(holds(all, asked), async ids => new Set(ids.filter(id => id === "s-1")), { word: "卡头", ...range });
  assert.deepEqual([found.groups, found.items.map(one => one.sessionId), asked.map(one => one.sessionIds)], [1, ["s-1"], [["s-1"]]]);
  asked.length = 0;
  assert.deepEqual(await findOutbound(holds(all, asked), async () => new Set<string>(), { word: "卡头", ...range }), { groups: 0, items: [], more: false, notes: [NOT_HERE] });
  assert.deepEqual(asked, [], "nothing is read for who may read none");
});

test("there is more only when there is, over pages too, and it ends where it is too much", async () => {
  const many = (n: number, text = "卡头") => Array.from({ length: n }, (_, i) => said(i + 1, text)), find = (all: OutboundHolding[], limit: number, asked: Array<{ sessionIds: readonly string[]; place?: string | undefined }> = []) =>
    findOutbound(holds(all, asked), everybody, { word: "卡头", ...range, limit });
  assert.deepEqual([(await find(many(5), 5)).more, (await find(many(6), 5)).more, (await find(many(6), 5)).items.length], [false, true, 5]);
  // The word is in all of them, and covered in all but the last: the pages are read on.
  const covered = Array.from({ length: 450 }, (_, i) => said(i + 1, "密码：Abc12345!")), asked: Array<{ sessionIds: readonly string[]; place?: string | undefined }> = [];
  const found = await findOutbound(holds([...covered, said(451, "型号 abc1 到货")], asked), everybody, { word: "abc1", ...range });
  assert.deepEqual([found.items.map(one => one.outboundId), found.more, asked.map(one => one.place)], [["out-451"], false, [undefined, "200"]]);
  const flood = await findOutbound(holds(Array.from({ length: 2001 }, (_, i) => said(i + 1, "密码：Abc12345!"))), everybody, { word: "abc1", ...range });
  assert.deepEqual([flood.items, flood.more, flood.notes], [[], true, [NOT_ALL_READ, MAY_BE_COVERED, NOT_HERE]]);
});

// ---- the whole way ----

const url = process.env.TEST_DATABASE_URL;
if (!url || !/^\/evoloop(?:_[a-z0-9]+)*_test$/i.test(new URL(url).pathname)) throw new Error("dedicated evoloop_*_test database required");
// A database of its own: these files run beside others, and only one at a time may migrate in the same one.
const database = `evoloop_find_${randomUUID().replaceAll("-", "").slice(0, 12)}_test`, ownUrl = Object.assign(new URL(url), { pathname: `/${database}` }).href, pool = new pg.Pool({ connectionString: ownUrl });
const admin = async (sql: string) => { const c = new pg.Client({ connectionString: url }); await c.connect(); try { await c.query(sql); } finally { await c.end(); } };
const p = randomUUID(), elsewhere = randomUUID(), now = Date.now(), ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const [s1, s2, s3, own] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const, [g1, g2, g3, gOwn] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
const token = (name: string) => name.repeat(40).slice(0, 40);
let app: Awaited<ReturnType<typeof buildServer>>;

before(async () => {
  await admin(`CREATE DATABASE ${database}`);
  await migrate(ownUrl);
  const c = await pool.connect();
  const put = (table: string, row: Record<string, unknown>) => c.query(`INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.keys(row).map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
  const send = (group: string, session: string, minutes: number, text: string, more: Record<string, unknown> = {}, project = p) => put("group_outbound", { project_id: project, outbound_id: randomUUID(), group_id: group, session_id: session, text,
    text_hash: "a".repeat(64), kind: "message", verdict: "pass", is_question: false, with_result: false, actor_id: "agent", created_at: ago(minutes), send_state: "sent", sent_at: ago(minutes), version: 1, ...more });
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); // The rows alone: what they hang on is another test's.
    for (const [group, session, label] of [[g1, s1, "群甲"], [g2, s2, "群乙"], [gOwn, own, "自己开的"]] as const)
      await put("message_group", { project_id: p, group_id: group, provider: "wechat", connection_id: "wx", conversation_id: `${label}@example`, label, conversation_kind: "group", audience: "agency", owner_actor_id: "owner", session_id: session,
        wake: "doorbell", reply_limit_minutes: 10, state: "active", changed_by: "owner", version: 1, created_at: ago(9999), updated_at: ago(9999), registered_by: "owner" });
    await send(g1, s1, 10, "A-7730021 已出卡");
    await send(g1, s1, 20, "someone@example.com 单号 7730021 退了");
    await send(g1, s1, 30, "someone@example.com 单号 7730099 退了");
    await send(g1, s1, 40, "折扣 50% 的 a_b 'c' \"d\" \\e", { verdict: "blocked", rules: ["hollow"], send_state: null, sent_at: null });
    await send(g1, s1, 45, "折扣 50 元，axb");
    await send(g2, s2, 15, "群乙也在说 A-7730021");
    await send(g2, s2, 50, "账号 someone@example.com 密码 Abc12345!");
    await send(gOwn, own, 12, "A-7730021 自己开的会话里说的");
    await send(g1, s1, 60 * 24 * 8, "八天前说过 A-7730021");
    await send(g3, s3, 5, "A-7730021 别的项目", {}, elsewhere);
    await put("group_order", { project_id: p, group_id: g1, order_ref: "7730021", session_id: s1, step_since: ago(60), last_progress_at: ago(60), state: "open", created_at: ago(60), updated_at: ago(60), version: 1 });
    await put("group_turn_observation", { project_id: p, session_id: s1, turn_id: "turn-a", group_id: g1, message_id: randomUUID(), turn_started_at: ago(11), turn_settled_at: ago(9), read_state: "read", item_count: 1,
      platform_results: 0, platform_rejections: 0, observed_at: ago(9) });
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  const who = (actorId: string, more: Record<string, unknown> = {}) => ({ token: token(actorId), actorId, projectIds: [p], permissions: ["task", "session"], ...more });
  app = await buildServer({ service: new Proxy({}, { get: () => async () => null }) as unknown as WorkflowService, ready: async () => true, groupHarnessPool: pool,
    credentials: [who("review"), who("owner"), who("onlyone", { sessionIds: [s1] }), who("nosession", { permissions: ["task"] }), who("stranger", { projectIds: [elsewhere] })],
    ownSessions: { hidden: async (_project: string, ids: string[], actorId: string) => actorId === "owner" ? [] : ids.filter(id => id === own) } } as never);
});
after(async () => {
  await app?.close(); await pool.end();
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
});
const find = async (actorId: string, query: Record<string, string>) => {
  const { statusCode, body } = await app.inject({ url: `/api/projects/${p}/group-harness/find?${new URLSearchParams(query)}`, headers: { authorization: `Bearer ${token(actorId)}` } });
  return { statusCode, body, said: JSON.parse(body) as { has: string; since: string; until: string; groups: number; more: boolean; notes: string[]; items: Array<{ groupLabel: string; sessionId: string; text: string; turnId: string | null; verdict: string; sendState: string | null }> } };
};
const texts = async (actorId: string, query: Record<string, string>) => (await find(actorId, query)).said.items.map(one => one.text);

test("one word over every group the reader may read, newest first, with the Turn it was said in", async () => {
  const { said } = await find("review", { has: "a-7730021" });
  assert.deepEqual(said.items.map(one => [one.groupLabel, one.text, one.turnId]), [["群甲", "A-7730021 已出卡", "turn-a"], ["群乙", "群乙也在说 A-7730021", null]]);
  assert.deepEqual([said.has, said.groups, said.more, said.notes], ["a-7730021", 2, false, [MAY_BE_COVERED, NOT_HERE]]);
  assert.equal(Date.parse(said.until) - Date.parse(said.since), 7 * 86_400_000);
  assert.deepEqual(await texts("review", { has: "A-7730021", groupId: g2 }), ["群乙也在说 A-7730021"]);
  assert.deepEqual(await texts("review", { has: "A-7730021", since: ago(60 * 24 * 9), until: ago(60) }), ["八天前说过 A-7730021"]);
  assert.deepEqual([(await find("review", { has: "7730021", limit: "1" })).said.items.length, (await find("review", { has: "7730021", limit: "1" })).said.more], [1, true]);
});

test("a Session outside the reader's is not read, not listed and not counted, nor is one somebody opened for themself", async () => {
  const only = await find("onlyone", { has: "A-7730021" });
  assert.deepEqual([only.said.groups, only.said.items.map(one => one.sessionId)], [1, [s1]]);
  assert.ok(!only.body.includes(s2) && !only.body.includes(g2) && !only.body.includes("群乙"));
  const strip = (body: string) => body.replace(/"(since|until)":"[^"]+"/g, "");
  assert.equal(strip((await find("onlyone", { has: "A-7730021", groupId: g2 })).body), strip((await find("onlyone", { has: "A-7730021", groupId: randomUUID() })).body), "a group outside is answered as one that is not there");
  assert.ok(!(await find("review", { has: "A-7730021" })).body.includes(own));
  assert.equal((await find("owner", { has: "A-7730021" })).said.items.length, 3);
  assert.deepEqual([(await find("nosession", { has: "A-7730021" })).statusCode, (await find("stranger", { has: "A-7730021" })).statusCode], [403, 403]);
});

test("passwords are covered and cannot be asked after; an order on record is shown, and one that is not is said to be possibly covered", async () => {
  assert.deepEqual(await texts("review", { has: "someone@example.com" }), ["someone@example.com 单号 7730021 退了", `someone@example.com 单号 ${COVER} 退了`, `账号 someone@example.com 密码 ${COVER}`]);
  const strip = ({ body }: { body: string }, word: string) => body.replace(word, "").replace(/"(since|until)":"[^"]+"/g, "");
  assert.equal(strip(await find("review", { has: "Abc12345!" }), "Abc12345!"), strip(await find("review", { has: "Zzz98765!" }), "Zzz98765!"));
  const covered = (await find("review", { has: "7730099" })).said;
  assert.deepEqual([covered.items, covered.notes], [[], [MAY_BE_COVERED, NOT_HERE]]);
});

test("the word is looked for as it is written, whatever signs are in it", async () => {
  const odd = `折扣 50% 的 a_b 'c' "d" \\e`;
  for (const word of ["50%", "a_b", "'c'", `"d"`, "\\e", "% 的 a_"]) assert.deepEqual(await texts("review", { has: word }), [odd], word);
  for (const word of ["%", "_"]) assert.deepEqual(await texts("review", { has: word }), [odd], word);
  for (const word of ["' OR '1'='1", "$1", "50%元", "a%b", "'; DROP TABLE group_outbound; --"]) assert.deepEqual(await texts("review", { has: word }), [], word);
  // Already by the database, before anything is looked at a second time.
  for (const word of ["%", "_"]) assert.deepEqual((await new PgGroupOutbound(pool, p).holding({ word, sessionIds: [s1, s2], since: ago(60 * 24 * 7), until: ago(0), limit: 9 })).map(one => one.text), [odd], word);
  assert.deepEqual((await find("review", { has: "50%" })).said.items.map(one => [one.verdict, one.sendState]), [["blocked", null]]);
});

test("a question it cannot answer is refused, not guessed", async () => {
  for (const query of [{}, { has: " " }, { has: "x".repeat(101) }, { has: "a\u0000b" }, { has: "a", limit: "51" }, { has: "a", since: "昨天" }, { has: "a", group: g1 }] as Array<Record<string, string>>)
    assert.equal((await find("review", query)).statusCode, 400, JSON.stringify(query));
  for (const query of [{ has: "a", since: ago(60 * 24 * 31) }, { has: "a", since: ago(1), until: ago(2) }] as Array<Record<string, string>>)
    assert.match((await find("review", query)).body, /INVALID_INPUT.*一次最多找 30 天/);
  assert.equal((await find("review", { has: "a", since: ago(60 * 24 * 30), until: ago(0) })).statusCode, 200);
});
