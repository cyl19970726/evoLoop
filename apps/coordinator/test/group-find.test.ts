// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// 按词找: the words themselves with a stand-in for the store, then the whole way over the built server's route and a real database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import pg from "pg";
import type { WorkflowService } from "@evoloop/core";
import { migrate } from "@evoloop/adapter-postgres";
import { findPlace, PgGroupFind, type GroupFindAsked, type GroupFindTold, type GroupWords } from "@evoloop/adapter-postgres/group-find";
import { COVER } from "@evoloop/trace-files/mask";
import { findWords, MAY_BE_COVERED, NOT_ALL_READ, notHere, type FindStore } from "../src/group-harness/find.ts";
import { harnessWiring } from "../src/group-harness/wiring.ts";
import { ConfigurationRefused } from "../src/configuration-sections.ts";
import { buildServer } from "../src/server.js";

const said = (n: number, text: string, more: Partial<GroupWords> = {}): GroupWords => ({ from: "assistant", id: `out-${n}`, groupId: "g-1", groupLabel: "群一", sessionId: "s-1", turnId: null, at: `t-${n}`, atIs: "written",
  verified: null, kind: "message", verdict: "pass", sendState: "sent", sender: null, text, place: String(n), ...more });
const wrote = (n: number, text: string, more: Partial<GroupWords> = {}) => said(n, text, { from: "group", id: `cursor-${n}`, kind: null, verdict: null, sendState: null, sender: "wx-1", verified: true, ...more });
interface Asked { sessionIds: readonly string[]; place?: string | undefined }
/** Holds these, newest first, and gives them out page by page as the database does; `told` is what stands around each. */
type GroupFindLine = GroupFindAsked | GroupFindTold;
const holds = (all: GroupWords[], more: { asked?: Asked[]; orders?: string[]; told?: Record<string, { before?: string[]; after?: string[] }>; elsewhere?: string[]; empty?: string[]; pieces?: string[]; records?: GroupFindLine[] } = {}): FindStore => ({
  sessions: async () => [...(more.empty ?? []).map(groupId => ({ groupId, sessionId: "s-1" })), ...new Map(all.map(one => [`${one.groupId}|${one.sessionId}`, { groupId: one.groupId, sessionId: one.sessionId }])).values()],
  holding: async filter => { more.asked?.push(filter);
    const open = all.filter(one => filter.sessionIds.includes(one.sessionId) && one.text.toLowerCase().includes(filter.word.toLowerCase()));
    return open.slice(filter.place ? open.findIndex(one => one.place === filter.place) + 1 : 0).slice(0, filter.limit); },
  around: async words => words.map(one => ({ before: [], after: [], ...more.told?.[one.id] })),
  saying: async (asked, telling) => { more.pieces?.push(...asked.map(one => one.piece)); return [...all, ...(more.elsewhere ?? []).map(text => ({ groupId: "g-1", text }))].filter(({ groupId, text }) => new RegExp(telling, "i").test(text) && asked.some(one => one.groupId === groupId && text.includes(one.piece))).map(({ groupId, text }) => ({ groupId, text })); },
  orderRefs: async () => more.orders ?? [], asked: async line => { more.records?.push(line); return "line"; }, told: async line => { more.records?.push(line); },
});
const everybody = async (ids: string[]) => new Set(ids);
const range = { actorId: "review", now: () => "now", since: "a", until: "b", limit: 50 }, settings = { days: 14, groups: [{ groupId: "g-1", owners: [{ senderId: "wx-9", label: "群主" }] }] };
const look = (store: FindStore, word: string, more: { mayRead?: typeof everybody; limit?: number } = {}) => findWords(store, more.mayRead ?? everybody, settings, { ...range, word, limit: more.limit ?? 50 });
const ALL = notHere(14, 0);

test("the words come covered, cut around the word after covering", async () => {
  const found = await look(holds([said(1, `${"前".repeat(400)}卡头换了，密码 Abc12345! ${"后".repeat(400)}`)]), "卡头"), [one] = found.items;
  assert.ok(one!.text.startsWith("…前") && one!.text.endsWith("后…") && one!.text.includes(`卡头换了，密码 ${COVER}`), one!.text);
  assert.ok(one!.text.length < 320 && !one!.text.includes("Abc12345"));
  assert.deepEqual(Object.keys(one!).sort(), ["at", "atIs", "by", "from", "groupId", "groupLabel", "id", "kind", "sendState", "sessionId", "text", "turnId", "verdict", "verified"]);
  assert.deepEqual(found.notes, [MAY_BE_COVERED, ALL], "something shown is covered");
  // Never through the middle of a face, on either side, wherever the cut falls.
  for (const [ahead, behind] of [["", ""], ["a", ""], ["", "a"]] as const) { const faces = (await look(holds([said(1, `${"😀".repeat(200)}${ahead}卡头${behind}${"😀".repeat(200)}`)]), "卡头")).items[0]!.text; assert.equal(faces.isWellFormed(), true, faces); }
});

test("who said it is named as the configuration names them, never by what the group calls them", async () => {
  const found = await look(holds([said(1, "卡头"), wrote(2, "卡头", { sender: "wx-9" }), wrote(3, "卡头", { sender: "wx-1" }), wrote(4, "卡头", { sender: null }), wrote(5, "卡头", { sender: "wx-9", groupId: "g-2" })]), "卡头");
  assert.deepEqual(found.items.map(one => one.by), ["群助手", "群主", "群里的人", "群里的人", "群里的人"]);
  assert.ok(!JSON.stringify(found).includes("wx-"));
  assert.deepEqual([found.groups, found.notes], [2, [notHere(14, 1)]], "one of them has nobody written down, so what is said there is not kept");
  assert.deepEqual((await look(holds([said(1, "没说到")], { empty: ["g-7", "g-8"] }), "卡头")).notes, [MAY_BE_COVERED, notHere(14, 2)], "also of groups in which nothing was said");
});

test("a password that is there is answered like one that is not", async () => {
  const store = holds([said(1, "账号 someone@example.com 密码 Abc12345!"), said(2, "someone@example.com 单号 7730021 退"), wrote(3, "Xyz98765!"), wrote(4, "登不上 Abc12345! 啊")],
    { told: { "cursor-3": { before: ["账号密码发一下", "好"] } } });
  const none = { groups: 1, items: [], more: false, next: null, notes: [MAY_BE_COVERED, ALL] };
  for (const word of ["Abc12345!", "abc1", "Xyz98765!", "xyz9", "Zzz98765!", "7730021", "7730099", "没这个词", "了", "遮"]) assert.deepEqual(await look(store, word), none, word);
  // Not either by there being too much of it to read.
  const flood = Array.from({ length: 2001 }, (_, i) => said(i + 1, "密码：Mnp60335!"));
  for (const word of ["Mnp60335!", "Mnp", "Mnq"]) assert.deepEqual(await look(holds(flood), word), none, word);
});

test("what stands alone is covered by what was said around it, and by where it was called a password", async () => {
  const shown = async (text: string, told: { before?: string[]; after?: string[] } = {}, others: GroupWords[] = []) => (await look(holds([wrote(1, text), ...others], { told: { "cursor-1": told } }), "卡头")).items[0]!.text;
  assert.equal(await shown("卡头\nhjk70526"), "卡头\nhjk70526", "nothing tells that it is one");
  assert.equal(await shown("卡头\nAbc12345!"), `卡头\n${COVER}`, "looks like one by itself");
  assert.equal(await shown("卡头\nhjk70526", { before: ["密码发我", "someone@example.com"] }), `卡头\n${COVER}`);
  assert.equal(await shown("卡头\nhjk70526", { before: ["someone@example.com", "收到"] }), `卡头\n${COVER}`, "alone, a little after an address");
  assert.equal(await shown("卡头 A-7730021 到了吗", { before: ["someone@example.com 退了"] }), "卡头 A-7730021 到了吗", "in a sentence after an address it is likelier something else");
  assert.equal(await shown("卡头 A-7730021 到了吗", { before: ["密码改好了"] }), `卡头 ${COVER} 到了吗`);
  assert.equal(await shown("卡头\nhjk70526", { after: ["上面是密码"] }), `卡头\n${COVER}`);
  assert.equal(await shown("卡头\nhjk70526", {}, [said(2, "卡头的密码：hjk70526")]), `卡头\n${COVER}`, "called one elsewhere");
  const elsewhere = async (orders: string[]) => (await look(holds([wrote(1, "卡头 (hjk70526) 登不上")], { elsewhere: ["密码：hjk70526"], orders }), "卡头")).items.map(one => one.text);
  assert.deepEqual([await elsewhere([]), await elsewhere(["hjk70526"])], [[`卡头 (${COVER}) 登不上`], ["卡头 (hjk70526) 登不上"]], "also out of the time that was asked for; not an order on record");
});

test("that something shown is covered is said also where the cut goes through the sign for it", async () => {
  for (let far = 140; far < 160; far++) assert.deepEqual((await look(holds([said(1, `卡头${"字".repeat(far)}密码：Abc12345!`)]), "卡头")).notes, [MAY_BE_COVERED, ALL], String(far));
  assert.deepEqual((await look(holds([said(1, "卡头到了")]), "卡头")).notes, [ALL]);
});

test("of a message that was cut when it was kept, the last run of signs is not shown: it may be half a key", async () => {
  const words = `${"字".repeat(990)}尾巴 hello12`, end = async (one: GroupWords) => { const { items } = await look(holds([one]), "尾巴"); return [items[0]!.text.slice(-8), (await look(holds([one]), "hello")).items.length]; };
  assert.equal(Array.from(words).length, 1000);
  assert.deepEqual([await end(wrote(1, words)), await end(said(1, words)), await end(wrote(1, words.slice(1)))], [["字字字字尾巴 …", 0], [" hello12", 1], [" hello12", 1]], "only what the observer cut");
});

test("an order on record is found and shown beside an address, one that is not is said to be possibly covered", async () => {
  const store = holds([said(1, "someone@example.com 单号 7730021 退了"), wrote(2, "7730021"), said(3, "7730021 已出")], { orders: ["7730021"], told: { "cursor-2": { before: ["someone@example.com"] } } });
  const found = await look(store, "7730021");
  assert.deepEqual(found.items.map(one => one.text), ["someone@example.com 单号 7730021 退了", "7730021", "7730021 已出"]);
  assert.deepEqual(found.notes, [MAY_BE_COVERED, ALL]);
  for (const [refs, text] of [[["#5550001"], "someone@example.com 单号 #5550001"], [["5550001"], "someone@example.com 单号 #5550001"], [["7730021", "5550001"], "someone@example.com 单号 7730021,5550001"], [["7730021", "A-7730021"], "someone@example.com 单号 7730021/A-7730021"]] as const)
    assert.deepEqual((await look(holds([said(1, text)], { orders: [...refs] }), "单号")).items.map(one => one.text), [text]);
  assert.deepEqual((await look(holds([said(1, "someone@example.com 单号 7730021,5550001")], { orders: ["7730021"] }), "单号")).items.map(one => one.text), [`someone@example.com 单号 ${COVER}`], "one of the two is on nobody's record");
});

test("the numbers of orders are those of the groups the reader may read, whichever of them was asked for", async () => {
  const groups: string[][] = [], store = { ...holds([said(1, "卡头"), said(2, "卡头", { groupId: "g-2", sessionId: "s-2" }), said(3, "卡头", { groupId: "g-3", sessionId: "s-3" })]), orderRefs: async (ids: readonly string[]) => { groups.push([...ids]); return []; } };
  const found = await findWords(store, async ids => new Set(ids.filter(id => id !== "s-3")), settings, { ...range, word: "卡头", groupId: "g-1" });
  assert.deepEqual([groups, found.groups, found.items.map(one => one.groupId)], [[["g-1", "g-2"]], 1, ["g-1"]]);
});

test("only the Sessions the reader may read are asked for; of the others nothing is told, not even how many", async () => {
  const asked: Asked[] = [], records: GroupFindLine[] = [], all = [said(1, "卡头 一"), said(2, "卡头 二", { groupId: "g-2", sessionId: "s-2" })];
  const found = await look(holds(all, { asked, records }), "卡头", { mayRead: async ids => new Set(ids.filter(id => id === "s-1")) });
  assert.deepEqual([found.groups, found.items.map(one => one.sessionId), asked.map(one => one.sessionIds)], [1, ["s-1"], [["s-1"]]]);
  asked.length = 0;
  assert.deepEqual(await look(holds(all, { asked, records }), "卡头", { mayRead: async () => new Set<string>() }), { groups: 0, items: [], more: false, next: null, notes: [MAY_BE_COVERED, ALL] });
  assert.deepEqual(asked, [], "nothing is read for who may read none");
  assert.deepEqual(records.map(one => "searched" in one ? one.searched : one.found), [["g-1"], [{ groupId: "g-1", items: 1 }], [], []]);
});

test("there is more only when there is, over pages too, and it ends where it is too much", async () => {
  const many = (n: number, text = "卡头") => Array.from({ length: n }, (_, i) => said(i + 1, text));
  assert.deepEqual([(await look(holds(many(5)), "卡头", { limit: 5 })).more, (await look(holds(many(6)), "卡头", { limit: 5 })).more, (await look(holds(many(6)), "卡头", { limit: 5 })).items.length], [false, true, 5]);
  assert.deepEqual([(await look(holds(many(101)), "卡头", { limit: 100 })).more, (await look(holds(many(200)), "卡头", { limit: 200 })).more], [true, false]);
  // Where to go on, and there to the end: each once.
  const seen: string[] = []; let after: string | null = null, rounds = 0;
  do { const page: Awaited<ReturnType<typeof look>> = await findWords(holds(many(7)), everybody, settings, { ...range, word: "卡头", limit: 3, ...after === null ? {} : { after } }); seen.push(...page.items.map(one => one.id)); after = page.next; rounds++; } while (after !== null);
  assert.deepEqual([seen, rounds], [many(7).map(one => one.id), 3]);
  // The word is in all of them, and covered in all but the last: the pages are read on.
  const asked: Asked[] = [], found = await look(holds([...many(450, "密码：Abc12345!"), said(451, "型号 abc1 到货")], { asked }), "abc1");
  assert.deepEqual([found.items.map(one => one.id), found.more, asked.map(one => one.place)], [["out-451"], false, [undefined, "200"]]);
  const flood = await look(holds([said(0, "型号 abc1 到货"), ...many(2001, "密码：Abc12345!")]), "abc1");
  assert.deepEqual([flood.items.length, flood.more, flood.next, flood.notes], [1, true, null, [NOT_ALL_READ, MAY_BE_COVERED, ALL]]);
});

test("what one group calls a password is none in another", async () => {
  const { items } = await look(holds([said(1, "卡头 hjk70526"), said(2, "卡头 hjk70526", { groupId: "g-2" })], { elsewhere: ["密码：hjk70526"] }), "卡头");
  assert.deepEqual(items.map(one => [one.groupId, one.text]), [["g-1", `卡头 ${COVER}`], ["g-2", "卡头 hjk70526"]]);
});

test("a word is asked after once, and what is told of it holds for all pages", async () => {
  const pieces: string[] = [], found = await look(holds(Array.from({ length: 130 }, (_, i) => said(i + 1, `卡头 hjk70526 abc-${1000 + i % 60}`)), { pieces, elsewhere: ["密码是：hjk70526"] }), "卡头", { limit: 200 });
  assert.deepEqual([found.items.length, found.items.every(one => one.text.startsWith(`卡头 ${COVER} abc-`))], [130, true]);
  assert.deepEqual([pieces.length, new Set(pieces).size], [61, 61]);
});

test("the service answers others while much is covered", async () => {
  let turns = 0, going = true; const count = () => { turns++; if (going) setImmediate(count); }; setImmediate(count);
  await look(holds(Array.from({ length: 200 }, (_, i) => said(i + 1, "卡头"))), "卡头", { limit: 500 }); going = false;
  assert.ok(turns >= 3, String(turns));
});

test("nothing is given out that could not be written down, and what is written down holds no word of what was found", async () => {
  const records: GroupFindLine[] = [], store = holds([said(1, "卡头 一"), wrote(2, "卡头 二")], { records });
  // Without the first line nothing is looked for; without the second nothing is given out.
  const looked: string[] = [], refused = async () => { throw new Error("no room"); };
  await assert.rejects(look({ ...store, asked: refused, holding: async () => { looked.push("holding"); return []; }, saying: async () => { looked.push("saying"); return []; } }, "卡头"), /no room/); assert.deepEqual(looked, []);
  await assert.rejects(look({ ...store, told: refused }, "卡头"), /no room/); records.length = 0;
  await look(store, "卡头"); await look(store, "Lqs73025!");
  assert.deepEqual(records, [{ actorId: "review", at: "now", word: "卡头", since: "a", until: "b", searched: ["g-1"] }, { actorId: "review", at: "now", asked: "line", found: [{ groupId: "g-1", items: 2 }], more: false },
    { actorId: "review", at: "now", word: COVER, since: "a", until: "b", searched: ["g-1"] }, { actorId: "review", at: "now", asked: "line", found: [], more: false }]);
});

test("nobody may look but whom the enabled entry names; a file that cannot be read names nobody", async () => {
  const entry = { projectId: "p-1", enabled: true, findReaderActorIds: ["review"], incomingRetentionDays: 20, groups: [] };
  const find = (loaded: () => unknown, project = "p-1") => harnessWiring(async () => loaded() as never).find(project);
  assert.deepEqual(await find(() => ({ groupHarness: [entry] })), { readers: ["review"], days: 20, groups: [] });
  assert.deepEqual([await find(() => ({ groupHarness: [{ ...entry, enabled: false }] })), await find(() => ({ groupHarness: [entry] }), "p-2"), await find(() => ({ groupHarnessError: "wrong" })), await find(() => { throw new ConfigurationRefused(); })], [null, null, null, null]);
  await assert.rejects(find(() => { throw new TypeError("a fault of the program"); }), TypeError);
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
let app: Awaited<ReturnType<typeof buildServer>>, writable = true;

before(async () => {
  await admin(`CREATE DATABASE ${database}`);
  await migrate(ownUrl);
  const c = await pool.connect();
  const put = (table: string, row: Record<string, unknown>) => c.query(`INSERT INTO ${table}(${Object.keys(row).join(",")}) VALUES(${Object.keys(row).map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
  const send = (group: string, session: string, minutes: number, text: string, more: Record<string, unknown> = {}, project = p) => put("group_outbound", { project_id: project, outbound_id: randomUUID(), group_id: group, session_id: session, text,
    text_hash: "a".repeat(64), kind: "message", verdict: "pass", is_question: false, with_result: false, actor_id: "agent", created_at: ago(minutes), send_state: "sent", sent_at: ago(minutes), version: 1, ...more });
  let cursor = 9000;
  const come = (group: string, minutes: number, text: string, more: Record<string, unknown> = {}, project = p) => put("group_incoming_message", { project_id: project, group_id: group, cursor: String(cursor++), sender: "wx-1", text, seen_at: ago(minutes - 1), sent_at: ago(minutes), verified: true, ...more });
  const turn = (session: string, group: string, id: string, from: number, to: number) => put("group_turn_observation", { project_id: p, session_id: session, turn_id: id, group_id: group, message_id: randomUUID(), turn_started_at: ago(from), turn_settled_at: ago(to), read_state: "read", item_count: 1,
    platform_results: 0, platform_rejections: 0, observed_at: ago(to) });
  try {
    await c.query("BEGIN"); await c.query("SET LOCAL session_replication_role = replica"); // The rows alone: what they hang on is another test's.
    await put("project", { project_id: p, title: "编的", created_at: ago(9999) });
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
    for (const minutes of [49, 48, 47]) await come(g2, minutes, "好的");
    await send(gOwn, own, 12, "A-7730021 自己开的会话里说的");
    await send(g1, s1, 60 * 24 * 8, "八天前说过 A-7730021");
    await send(g3, s3, 5, "A-7730021 别的项目", {}, elsewhere);
    await come(g1, 11, "a-7730021 到了吗", { sender: "wx-boss" }); await come(g1, 13, "A-7730021 催一下", { sent_at: null, seen_at: ago(9) });
    await come(gOwn, 14, "A-7730021 自己开的群里问的"); await come(g3, 14, "A-7730021 别的项目里问的", {}, elsewhere);
    await come(g1, 60 * 24 * 8, "八天前问过 A-7730021");
    // One says it and the password comes alone, the one after the other; days later it is said again in passing.
    await come(g2, 100, "账号 other@example.com，密码下一条发"); await come(g2, 99, "Qwe59124!"); await come(g2, 98, "收到没"); await come(g2, 60, "Abc12345! 登不上");
    // Read only days after it was said, and answered by an assistant's message of which nobody knows whether it got out.
    await come(g2, 60 * 24 * 5 + 1, "账号密码发一下", { seen_at: ago(60 * 24) }); await come(g2, 60 * 24 * 5, "hjk70526 这个", { seen_at: ago(60 * 24) });
    await send(g2, s2, 60 * 24 * 9 + 1, "密码下一条发", { send_state: "pending", sent_at: null }); await come(g2, 60 * 24 * 9, "kbz48213 那个");
    // Five in one moment.
    for (let n = 0; n < 5; n++) await come(g2, 200, `同时到的第 ${n} 条`, { seen_at: ago(150) });
    await send(g2, s2, 200, "同时到的，助手也说了一条");
    await put("group_order", { project_id: p, group_id: g1, order_ref: "7730021", session_id: s1, step_since: ago(60), last_progress_at: ago(60), state: "open", created_at: ago(60), updated_at: ago(60), version: 1 });
    await turn(s1, g1, "turn-a", 11, 9); await turn(s2, g2, "turn-b", 16, 14); await turn(own, g1, "turn-own", 11, 9.5); await turn(s2, g1, "turn-c", 11, 10);
    await c.query("COMMIT");
  } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  const who = (actorId: string, more: Record<string, unknown> = {}) => ({ token: token(actorId), actorId, projectIds: [p], permissions: ["task", "session"], ...more });
  app = await buildServer({ service: new Proxy({}, { get: () => async () => null }) as unknown as WorkflowService, ready: async () => true, groupHarnessPool: pool, canWrite: () => writable,
    groupHarnessFind: { groupsServedBy: async (projectId: string, actorId: string) => projectId !== p || actorId === "shared" ? 2 : actorId === "onlyone" ? 1 : 0,
      settings: async (projectId: string) => projectId === p ? { readers: ["review", "seesown", "onlyone", "nosession", "stranger", "shared"], days: 14, groups: [{ groupId: g1, owners: [{ senderId: "wx-boss", label: "群主" }] }] } : null },
    credentials: [who("review"), who("seesown"), who("leader", { permissions: ["task", "session", "document", "management"], decisions: true }), who("onlyone", { sessionIds: [s1] }), who("nosession", { permissions: ["task"] }), who("stranger", { projectIds: [elsewhere] }), who("shared")],
    ownSessions: { hidden: async (_project: string, ids: string[], actorId: string) => actorId === "seesown" ? [] : ids.filter(id => id === own) } } as never);
  // The same name as an account of the Hub.
  app.addHook("onRequest", async request => { if (request.headers["x-hub"] && request.principal) request.principal = { ...request.principal, origin: "hub" }; });
});
after(async () => {
  await app?.close(); await pool.end();
  await admin(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
});
interface Answer { has: string; since: string; until: string; groups: number; more: boolean; next: string | null; notes: string[]; items: Array<{ from: string; by: string; id: string; groupLabel: string; groupId: string; sessionId: string; text: string; turnId: string | null; at: string; atIs: string; verdict: string | null; sendState: string | null }> }
const ask = (actorId: string, payload: unknown, path = "find") => app.inject({ method: "POST", url: `/api/projects/${p}/group-harness/${path}`, headers: { authorization: `Bearer ${token(actorId)}`, "content-type": "application/json" }, payload: typeof payload === "string" ? payload : JSON.stringify(payload) });
const find = async (actorId: string, query: Record<string, unknown>) => { const { statusCode, body } = await ask(actorId, query); return { statusCode, body, said: JSON.parse(body) as Answer }; };
const texts = async (actorId: string, query: Record<string, unknown>) => (await find(actorId, query)).said.items.map(one => one.text);
const notes = [MAY_BE_COVERED, notHere(14, 1)];

test("one word over every group the reader may read, from both sides, newest first, with the Turn it was said or read in", async () => {
  const { said } = await find("review", { has: "a-7730021" });
  assert.deepEqual(said.items.map(one => [one.by, one.groupLabel, one.text, one.turnId, one.atIs]), [["群里的人", "群甲", "A-7730021 催一下", "turn-a", "read"], ["群助手", "群甲", "A-7730021 已出卡", "turn-a", "written"],
    ["群主", "群甲", "a-7730021 到了吗", "turn-c", "written"], ["群助手", "群乙", "群乙也在说 A-7730021", "turn-b", "written"]]);
  assert.deepEqual(said.items.map(one => one.sessionId), [s1, s1, s2, s2], "where the Turn that read it was");
  assert.deepEqual([said.has, said.groups, said.more, said.next, said.notes], ["a-7730021", 2, false, null, notes]);
  assert.equal(Date.parse(said.until) - Date.parse(said.since), 7 * 86_400_000);
  assert.deepEqual(await texts("review", { has: "A-7730021", groupId: g2 }), ["群乙也在说 A-7730021"]);
  assert.deepEqual(await texts("review", { has: "A-7730021", since: ago(60 * 24 * 9), until: ago(60) }), ["八天前说过 A-7730021", "八天前问过 A-7730021"].toReversed());
  // From the first moment, up to the last and not in it, on both sides.
  assert.deepEqual([await texts("review", { has: "A-7730021", since: ago(10), until: ago(9.5) }), await texts("review", { has: "A-7730021", since: ago(10.5), until: ago(10) })], [["A-7730021 已出卡"], []]);
  assert.deepEqual([await texts("review", { has: "A-7730021", since: ago(11), until: ago(10.5) }), await texts("review", { has: "A-7730021", since: ago(12), until: ago(11) })], [["a-7730021 到了吗"], []]);
});

test("page by page each comes once, those of one moment too", async () => {
  const seen: string[] = []; let after: string | null = null; const window = { since: ago(300), until: ago(0) };
  do { const { said }: { said: Answer } = await find("review", { has: "同时到的", limit: 2, ...window, ...after === null ? {} : { after } }); assert.equal(said.more, said.next !== null); seen.push(...said.items.map(one => one.text)); after = said.next; } while (after !== null);
  assert.deepEqual([seen.length, [...seen].sort()], [6, [...[0, 1, 2, 3, 4].map(n => `同时到的第 ${n} 条`), "同时到的，助手也说了一条"].sort()]);
  for (const place of ["", "[]", "x", JSON.stringify(["now", "group", g1, "1"]), JSON.stringify(["2026-12-01 10:00:00+00", "group", g1, "1", "2"]), JSON.stringify(["2026-12-01 10:00:00+00", "nobody", g1, "1"]), ...["0000-01-01 10:00:00+00", "2026-99-99 10:00:00+00", "2026-02-30 10:00:00+00", "2026-12-01 25:00:00+00", "2026-12-01 10:00:00+99"].map(at => JSON.stringify([at, "group", g1, "1"]))]) assert.equal(findPlace(place), false, place);
  for (const at of ["2026-12-01 10:00:00+00", "2026-12-01 10:00:00.123456+08", "2024-02-29 23:59:59-03:30"]) assert.equal(findPlace(JSON.stringify([at, "group", g1, "1"])), true, at);
  assert.equal((await find("review", { has: "a", after: "[]" })).statusCode, 400);
});

test("a Session outside the reader's is not read, not listed and not counted, nor is one somebody opened for themself", async () => {
  const only = await find("onlyone", { has: "A-7730021" }), strip = (body: string) => body.replace(/"(since|until)":"[^"]+"/g, "");
  assert.deepEqual([only.said.groups, only.said.items.map(one => [one.sessionId, one.turnId])], [1, [[s1, "turn-a"], [s1, "turn-a"], [s1, null]]], "the Turn of a Session outside is not told either");
  assert.ok(!only.body.includes(s2) && !only.body.includes(g2) && !only.body.includes("群乙"));
  assert.equal(strip((await find("onlyone", { has: "A-7730021", groupId: g2 })).body), strip((await find("onlyone", { has: "A-7730021", groupId: randomUUID() })).body), "a group outside is answered as one that is not there");
  const all = await find("review", { has: "A-7730021" });
  assert.ok(!all.body.includes(own) && !all.body.includes("turn-own") && !all.body.includes(elsewhere) && !all.body.includes("别的项目"));
  assert.equal((await find("seesown", { has: "A-7730021" })).said.items.length, 6);
});

test("to everybody who is not named, or may not open a Session, nothing is at this address", async () => {
  const post = async (who: string, project: string, path: string, payload: string, type: string | null) => { const { statusCode, body, headers } = await app.inject({ method: "POST", url: `/api/projects/${project}/group-harness/${path}`, payload: Buffer.from(payload),
    headers: { authorization: `Bearer ${token(who === "fromhub" ? "review" : who)}`, ...type === null ? {} : { "content-type": type }, ...who === "fromhub" ? { "x-hub": "1" } : {} } }); return [statusCode, { ...headers, date: "", "content-length": "" }, body.replace(`/${path}`, "").replace(/"requestId":"[^"]+"/, "")]; };
  const json = "application/json", asked = JSON.stringify({ has: "A-7730021" });
  for (const who of ["leader", "nosession", "stranger", "shared", "fromhub"]) for (const [project, payload, type, status] of [[p, asked, json, 404], [p, "{}", json, 404], [p, "", json, 400], [p, "", null, 404], [p, "{ not json", json, 400], [p, asked, null, 404], [p, asked, "application/json; charset=utf-8", 404],
    ...["application/xml", "application/x-www-form-urlencoded", "application/octet-stream", "text/plain", "multipart/form-data; boundary=x"].map(type => [p, "<a/>", type, 404] as const), ...["a", ";", "application/json x", "application/json, text/plain"].map(type => [p, asked, type, 503] as const),
    [p, JSON.stringify({ has: "a".repeat(2_000_000) }), json, 413], ["not-a-project", "{}", json, 404]] as const) {
    const got = await post(who, project, "find", payload, type), there = await post(who, project, "nothing", payload, type); assert.deepEqual(got, there, `${who} ${type} ${payload.slice(0, 20)}`); assert.equal(got[0], status, `${who} ${type} ${payload.slice(0, 20)}`);
  }
  assert.equal((await app.inject({ method: "POST", url: `/api/projects/${p}/group-harness/find`, headers: { authorization: `Bearer ${token("review")}`, "content-type": "application/xml" }, payload: "<a/>" })).statusCode, 400, "who may look is told that the question is none");
  assert.equal((await app.inject({ url: `/api/projects/${p}/group-harness/find?has=a`, headers: { authorization: `Bearer ${token("review")}` } })).statusCode, 404, "it is not read, it is asked");
});

test("passwords are covered and cannot be asked after; an order on record is shown, and one that is not is said to be possibly covered", async () => {
  assert.deepEqual(await texts("review", { has: "@example.com" }), ["someone@example.com 单号 7730021 退了", `someone@example.com 单号 ${COVER} 退了`, `账号 someone@example.com 密码 ${COVER}`, "账号 other@example.com，密码下一条发"]);
  const strip = ({ body }: { body: string }, word: string) => body.replace(word, "").replace(/"(since|until)":"[^"]+"/g, "");
  const absent = strip(await find("review", { has: "Zzz98765!" }), "Zzz98765!");
  for (const word of ["Abc12345!", "Qwe59124!", "Qwe5"]) assert.equal(strip(await find("review", { has: word }), word), absent, word);
  // Whatever time is asked for: where it is called a password, or what it came after, is looked up all the same.
  const one = { since: ago(61), until: ago(59) }, other = { since: ago(99.5), until: ago(98.5) };
  assert.deepEqual([await texts("review", { has: "Abc12345!", ...one }), await texts("review", { has: "登不上", ...one }), await texts("review", { has: "Qwe59124!", ...other })], [[], [`${COVER} 登不上`], []]);
  // Read days later, it is still covered by what was said right before it; so it is after what may or may not have got out.
  const late = { since: ago(60 * 24 * 10), until: ago(60 * 24 * 4) };
  assert.deepEqual([await texts("review", { has: "这个", ...late }), await texts("review", { has: "那个", ...late }), await texts("review", { has: "hjk7", ...late })], [[`${COVER} 这个`], [`${COVER} 那个`], []]);
  const covered = (await find("review", { has: "7730099" })).said;
  assert.deepEqual([covered.items, covered.notes], [[], notes]);
});

test("the word is looked for as it is written, whatever signs are in it", async () => {
  const odd = `折扣 50% 的 a_b 'c' "d" \\e`;
  for (const word of ["50%", "a_b", "'c'", `"d"`, "\\e", "% 的 a_", "%", "_"]) assert.deepEqual(await texts("review", { has: word }), [odd], word);
  for (const word of ["' OR '1'='1", "$1", "50%元", "a%b", "'; DROP TABLE group_outbound; --"]) assert.deepEqual(await texts("review", { has: word }), [], word);
  // Already by the database, before anything is looked at a second time.
  for (const word of ["%", "_"]) assert.deepEqual((await new PgGroupFind(pool, p).holding({ word, sessionIds: [s1, s2], since: ago(60 * 24 * 7), until: ago(0), limit: 9 })).map(one => one.text), [odd], word);
  assert.deepEqual((await find("review", { has: "50%" })).said.items.map(one => [one.verdict, one.sendState]), [["blocked", null]]);
});

test("what stands around a message: three before and two after, of both sides, by their place where the moment is the same; what was not sent was not said", async () => {
  const store = new PgGroupFind(pool, p), window = { sessionIds: [s1, s2], since: ago(300), until: ago(0), limit: 9 }, around = async (word: string) => (await store.around(await store.holding({ word, ...window }))).at(0);
  assert.deepEqual(await around("收到没"), { before: ["同时到的第 4 条", "账号 other@example.com，密码下一条发", "Qwe59124!"], after: ["Abc12345! 登不上", "账号 someone@example.com 密码 Abc12345!"] });
  assert.deepEqual((await around("第 2 条"))!.after, ["同时到的，助手也说了一条", "同时到的第 3 条"]);
  assert.deepEqual((await around("7730099"))!.before, ["折扣 50 元，axb"]);
});

test("each time is written down: who, when, for what, where and how much; not a word of what was found", async () => {
  const lines = async () => (await pool.query("SELECT * FROM operation_journal WHERE command_type LIKE 'group.find%' ORDER BY created_at, command_type")).rows, had = (await lines()).length;
  const { body } = await find("review", { has: "已出卡", since: ago(60), until: ago(0) }); await ask("leader", { has: "已出卡" }); await find("review", { has: "" });
  const written = (await lines()).slice(had), [asked, told] = written;
  assert.deepEqual(written.map(row => [row.command_type, row.actor_id, row.project_id, row.result.operationId === row.operation_id]), [["group.find", "review", p, true], ["group.find.told", "review", p, true]], "not of who may not, nor of a question it refused");
  assert.deepEqual({ ...asked.result, searched: asked.result.searched.toSorted() }, { status: "applied", operationId: asked.operation_id, word: "已出卡", since: ago(60), until: ago(0), searched: [g1, g2].toSorted() });
  assert.deepEqual(told.result, { status: "applied", operationId: told.operation_id, asked: asked.operation_id, found: [{ groupId: g1, items: 1 }], more: false });
  assert.ok(!body.includes(asked.operation_id) && !body.includes(told.operation_id), "the number of a line is told to nobody");
  await assert.rejects(pool.query("UPDATE operation_journal SET actor_id='somebody' WHERE operation_id=$1", [asked.operation_id]));
  writable = false;
  try { assert.equal((await ask("review", { has: "已出卡" })).statusCode, 503, "a service that may not write does not answer"); } finally { writable = true; }
});

test("a question it cannot answer is refused, not guessed", async () => {
  for (const query of [{}, { has: " " }, { has: "x".repeat(101) }, { has: "a\u0000b" }, { has: "a", limit: 51 }, { has: "a", since: "昨天" }, { has: "a", group: g1 }]) assert.equal((await find("review", query)).statusCode, 400, JSON.stringify(query));
  for (const query of [{ has: "a", since: ago(60 * 24 * 31) }, { has: "a", since: ago(1), until: ago(2) }]) assert.match((await find("review", query)).body, /INVALID_INPUT.*一次最多找 30 天/);
  assert.equal((await find("review", { has: "a", since: ago(60 * 24 * 30), until: ago(0) })).statusCode, 200);
});
