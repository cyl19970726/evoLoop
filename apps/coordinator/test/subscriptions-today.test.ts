// How much of each subscription was used today, from the book of the gateway (docs/architecture/subscriptions-today.md): made-up books, a made-up clock, made-up Sessions.
import assert from "node:assert/strict";
import { truncateSync } from "node:fs";
import { appendFile, mkdtemp, mkdir, rename, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { SubscriptionsToday, SubscriptionToday } from "@evoloop/contracts/subscriptions";
import type { WorkflowService } from "@evoloop/core";
import { authConfigSchema } from "../src/auth.js";
import { buildServer } from "../src/server.js";
import { answerOf, GatewayBook, type Answer } from "../src/subscriptions/book.js";
import { besideConfiguration, seesRest, Subscriptions, type SubscriptionsDeps } from "../src/subscriptions/service.js";
import { dayFinder, sameDay, subscriptionsToday, type OwnUse, type QuotaPause, type Read } from "../src/subscriptions/today.js";

const project = "11111111-1111-4111-8111-111111111111", zone = "Asia/Shanghai";
/** An instant written as a Beijing wall clock. */
const at = (text: string) => Date.parse(`${text}+08:00`);
const utc = (text: string) => new Date(at(text)).toISOString();
const noon = at("2026-12-27T12:00:00");
const PRIVATE = { client_ip: "10.9.8.7", providerAccount: "somebody@example.test", providerKeyId: "key-no-one-may-see", host: "secret.example.test" };
const SPENT: Record<string, string> = { codex: "usage_limit_reached", "kimi-code-cn": "exceeded_current_quota_error", deepseek: "insufficient_balance_error" };

interface Said { by?: string; req?: string; thread?: string | null; tokens?: [number, number, number, number?]; ms?: number; status?: number; err?: string; model?: string }
const line = (when: string, { by = "codex", req = `${by}/some-model`, thread = "thread-a", tokens = [10, 5, 100], ms = 0, status = 200, err, model = "some-model" }: Said = {}) => JSON.stringify({ t: `${when}+08:00`, agent: "codex", provider: by, ...PRIVATE, model, req, ...(status === 200 ? { served: model } : {}),
  in: tokens[0], out: tokens[1], cache_read: tokens[2], cache_write: tokens[3] ?? 0, ms, status, ...(thread === null ? {} : { session: thread, native_session: thread }), ...(err ? { err: "words of the provider, with a request id", err_type: err } : {}) });
const spent = (when: string, by: string, more: Said = {}) => line(when, { by, status: 429, tokens: [0, 0, 0], err: SPENT[by]!, ...more });
const answers = (...lines: string[]) => lines.map(text => answerOf(text) ?? assert.fail(text));

const use = (more: Partial<OwnUse> = {}): OwnUse => ({ sessionId: "session-c", roleId: "role-c", thread: "direct", engine: "claude", inputTokens: 1000, outputTokens: 10, hidden: false, ...more });
const today = (lines: string[], more: Partial<Omit<Read, "book">> & { from?: number } = {}): SubscriptionsToday => subscriptionsToday({ now: noon, timeZone: zone, pauses: [], own: { timeZone: zone, used: [] }, withRest: true,
  sessions: new Map([["thread-a", { sessionId: "session-a", roleId: "role-a", hidden: false }], ["thread-b", { sessionId: "session-b", roleId: "role-b", hidden: false }]]), ...more, book: { answers: answers(...lines), from: more.from ?? null, skipped: 0 } });
const of = (read: SubscriptionsToday, id: string): SubscriptionToday => read.providers.find(one => one.id === id) ?? assert.fail(`${id} is not there`);
const state = (read: SubscriptionsToday, id: string) => { const { state, spentSince, instead, resumesAt } = of(read, id); return [state, spentSince, instead, resumesAt]; };
const by = (id: string, since: string | null, overADay = false) => ({ by: id, since, overADay });

test("of a line only what is counted is read; what came out of the cache counts too; a line that makes no sense is none", () => {
  const [one] = answers(line("2026-12-27T10:00:00", { by: "kimi-code-cn", req: "codex/gpt-9", tokens: [10, 5, 100, 1000], ms: 60_000, model: "k9" }));
  assert.deepEqual(one, { end: at("2026-12-27T10:01:00"), by: "kimi", wanted: "codex", thread: "thread-a", model: "k9", inputTokens: 1110, outputTokens: 5, outcome: "answered" });
  for (const wrong of ["", "{", "[]", "null", "7", "{}", line("2026-12-27T10:00:00").replace('+08:00"', '"'), line("2026-12-27T10:00:00", { by: "" }), line("2026-12-27T10:00:00").replace('"status":200', '"status":"200"')]) assert.equal(answerOf(wrong), null, wrong);
  const outcomes = ([[200], [499], [429, "rate_limit_error"], [429], [429, "usage_limit_reached"], [429, "exceeded_current_quota_error"], [402, "insufficient_balance_error"], [502]] as [number, string?][]).map(([status, err]) => answers(line("2026-12-27T10:00:00", { status, ...(err ? { err } : {}) }))[0]!.outcome);
  assert.deepEqual(outcomes, ["answered", "canceled", "failed", "failed", "spent", "spent", "spent", "failed"]);
  const broken = JSON.parse(line("2026-12-27T10:00:00")) as object, outcome = (more: object) => answerOf(JSON.stringify({ ...broken, ...more }))?.outcome;
  assert.deepEqual([outcome({}), outcome({ err: "broke off" }), outcome({ err_type: "invalid_request" }), outcome({ err_type: "usage_limit_reached" })], ["answered", "failed", "failed", "spent"], "a 200 that broke off");
  assert.equal(answers(line("2026-12-27T10:00:00", { model: "/home/somebody/models/one.gguf" }))[0]!.model, "one.gguf");
  assert.deepEqual(["gpt-9", "codex/gpt-9", "claude-9", "k9", "elsewhere/x", "something"].map(req => answers(line("2026-12-27T10:00:00", { req }))[0]!.wanted), ["codex", "codex", "claude", "kimi", "elsewhere", null]);
  assert.deepEqual(answers(line("2026-12-27T10:00:00", { tokens: [-5, 1.5, 7] })).map(({ inputTokens, outputTokens }) => [inputTokens, outputTokens]), [[7, 0]]);
});

test("a day is that of the project, and an answer belongs to the day it ended on", () => {
  const read = today([line("2026-12-26T23:50:00"), line("2026-12-26T23:59:00", { ms: 120_000, tokens: [1, 1, 0] }), line("2026-12-27T00:30:00", { tokens: [2, 2, 0] })]);
  assert.deepEqual([read.day, read.timeZone, of(read, "codex").inputTokens, of(read, "codex").outputTokens, of(read, "codex").answers], ["2026-12-27", zone, 3, 3, 2]);
  assert.equal(of(today([line("2026-12-27T00:30:00"), line("2026-12-27T09:00:00", { tokens: [4, 0, 0] })], { timeZone: "UTC", own: { timeZone: "UTC", used: [] } }), "codex").inputTokens, 4);
});

test("each Session of this project has its own line; what none of them used is counted together and never guessed to be somebody's", () => {
  const read = today([line("2026-12-27T09:00:00"), line("2026-12-27T09:01:00", { by: "kimi-code-cn", req: "codex/gpt-9" }), line("2026-12-27T09:02:00", { thread: "thread-b", tokens: [500, 0, 0] }), line("2026-12-27T09:03:00", { thread: "nobody-knows", tokens: [7, 7, 0] }), line("2026-12-27T09:04:00", { thread: null, tokens: [1, 1, 0] })]);
  assert.deepEqual(of(read, "codex").sessions, [{ sessionId: "session-b", roleId: "role-b", inputTokens: 500, outputTokens: 0 }, { sessionId: "session-a", roleId: "role-a", inputTokens: 110, outputTokens: 5 }]);
  assert.deepEqual([of(read, "codex").rest, of(read, "codex").inputTokens, of(read, "codex").outputTokens], [{ inputTokens: 8, outputTokens: 8 }, 618, 13]);
  assert.deepEqual(of(read, "kimi").sessions.map(one => one.sessionId), ["session-a"]);
  const hidden = today([line("2026-12-27T09:00:00")], { sessions: new Map([["thread-a", { sessionId: "session-a", roleId: "role-a", hidden: true }]]) });
  assert.deepEqual([of(hidden, "codex").sessions, of(hidden, "codex").rest, hidden.answeredBy], [[], { inputTokens: 110, outputTokens: 5 }, []]);
});

test("the four are always there in the same order; another one only when it was used, by the name the gateway has for it", () => {
  assert.deepEqual(today([]).providers.map(({ id, name, state }) => [id, name, state]), [["codex", "ChatGPT", "quiet"], ["claude", "Claude", "quiet"], ["kimi", "Kimi", "quiet"], ["deepseek", "DeepSeek", "quiet"]]);
  assert.deepEqual(today([line("2026-12-27T09:00:00", { by: "elsewhere" }), line("2026-12-26T14:00:00", { by: "yesterday", thread: "nobody-knows" })]).providers.map(one => one.id), ["codex", "claude", "kimi", "deepseek", "elsewhere"]);
  for (const named of [{ req: "codex/gpt-9", thread: "nobody-knows" }, { thread: "thread-b" }]) assert.deepEqual(today([line("2026-12-26T14:00:00", { by: "yesterday", ...named })]).providers.map(one => one.id).slice(4), ["yesterday"], "it is named somewhere");
});

test("spent: it said so and has not answered since; who answers instead is another matter; when it is back only where the provider said when", () => {
  const refused = [line("2026-12-27T08:00:00"), spent("2026-12-27T09:00:00", "codex"), line("2026-12-27T09:00:30", { by: "kimi-code-cn", req: "codex/gpt-9" }), spent("2026-12-27T10:00:00", "codex")];
  const pause = (more: Partial<QuotaPause> = {}): QuotaPause => ({ engine: "codex", openedAt: at("2026-12-27T10:01:00"), resetAt: at("2026-12-27T15:00:00"), thread: "thread-a", ...more }), kimiSince = by("kimi", utc("2026-12-27T09:00:30"));
  assert.deepEqual(state(today(refused), "codex"), ["spent", utc("2026-12-27T09:00:00"), kimiSince, null]);
  assert.deepEqual(state(today(refused.slice(0, 2)), "codex"), ["spent", utc("2026-12-27T09:00:00"), null, null]);
  assert.deepEqual(state(today(refused.slice(1)), "codex"), ["spent", null, by("kimi", null, true), null], "it may have been so for longer than the book is read");
  assert.deepEqual(state(today(refused, { pauses: [pause()] }), "codex"), ["spent", utc("2026-12-27T09:00:00"), kimiSince, utc("2026-12-27T15:00:00")]);
  assert.equal(of(today(refused, { pauses: [pause({ resetAt: at("2026-12-27T11:00:00") })] }), "codex").resumesAt, null, "gone by already");
  assert.equal(of(today([...refused, line("2026-12-27T10:01:00", { by: "kimi-code-cn", thread: "thread-b" })], { pauses: [pause({ thread: "thread-b" })] }), "codex").resumesAt, null, "a Session of the gateway that Codex did not refuse");
  assert.deepEqual(state(today([...refused, line("2026-12-27T11:00:00")], { pauses: [pause()] }), "codex"), ["in_use", null, null, null]);
  // The engine is Codex, and the one that refused is Kimi.
  const kimi = today([line("2026-12-27T08:00:00", { by: "kimi-code-cn" }), spent("2026-12-27T10:00:00", "kimi-code-cn")], { pauses: [pause()] });
  assert.deepEqual([state(kimi, "kimi"), state(kimi, "codex")], [["spent", utc("2026-12-27T10:00:00"), null, utc("2026-12-27T15:00:00")], ["quiet", null, null, null]]);
  // Not through the gateway at all.
  assert.deepEqual(state(today([], { pauses: [pause({ engine: "claude", thread: "direct" })] }), "claude"), ["spent", utc("2026-12-27T10:01:00"), null, utc("2026-12-27T15:00:00")]);
  assert.equal(of(today([], { pauses: [pause({ engine: "claude", thread: null })] }), "claude").state, "quiet", "it is not known who was refused");
  // A pause can last longer than the book is remembered: then nothing says any more who refused, and it is not put on whoever the engine is named after.
  const old = [pause({ openedAt: at("2026-12-26T10:00:00"), resetAt: null })];
  assert.deepEqual([state(today([], { pauses: old }), "codex")[0], state(today([line("2026-12-27T11:00:00", { thread: "thread-b" })], { from: at("2026-12-27T11:00:00"), pauses: [pause()] }), "codex")[0]], ["quiet", "in_use"]);
  assert.equal(of(today([line("2026-12-27T11:00:00", { by: "deepseek" })], { from: at("2026-12-27T10:30:00"), pauses: [pause({ thread: "thread-b" })] }), "codex").state, "quiet", "the book begins later than that");
});

test("asked for, handed to another one, and refused there: neither answers, and it is not said that nobody asked", () => {
  const read = today([spent("2026-12-27T09:00:00", "kimi-code-cn", { req: "codex/gpt-9" }), spent("2026-12-27T10:00:00", "kimi-code-cn", { req: "codex/gpt-9" })]);
  assert.deepEqual([state(read, "codex")[0], state(read, "kimi")[0], state(read, "deepseek")[0]], ["no_answer", "spent", "quiet"]);
});

test("for twelve hours another one answers whoever asks for it: it is not in use, and not called spent either", () => {
  const hours = Array.from({ length: 12 }, (_, hour) => line(`2026-12-27T${String(hour).padStart(2, "0")}:30:00`, { by: hour < 9 ? "kimi-code-cn" : "deepseek", req: "codex/gpt-9" })), own = line("2026-12-26T23:00:00");
  assert.deepEqual(state(today(hours), "codex"), ["others_answer", null, by("deepseek", null, true), null], "over a day, and no hour that is not known");
  assert.deepEqual([state(today([own, ...hours]), "codex"), of(today([own, ...hours]), "codex").lastAnswerAt], [["others_answer", null, by("deepseek", utc("2026-12-27T00:30:00")), null], utc("2026-12-26T23:00:00")]);
  assert.deepEqual(state(today(hours, { from: at("2026-12-26T20:00:00") }), "codex"), ["others_answer", null, by("deepseek", null), null], "the book is no day old");
  // Past the gateway it did answer today: it is not known when, but it is less than a day ago.
  assert.deepEqual(state(today(hours, { own: { timeZone: zone, used: [use({ engine: "codex" })] } }), "codex"), ["others_answer", null, by("deepseek", null), null]);
  assert.deepEqual([state(today(hours), "kimi")[0], state(today(hours), "deepseek")[0]], ["in_use", "in_use"]);
});

test("a failure, too many at once or a request taken back change nothing; the one before counts", () => {
  for (const said of [{ status: 429, err: "rate_limit_error" }, { status: 429 }, { status: 502 }, { status: 499 }]) {
    const failed = line("2026-12-27T11:00:00", said), instead = line("2026-12-27T09:00:00", { by: "kimi-code-cn", req: "codex/gpt-9" }), states = (...lines: string[]) => of(today([...lines, failed]), "codex").state;
    assert.deepEqual([states(), states(line("2026-12-27T08:00:00")), states(line("2026-12-27T08:00:00"), spent("2026-12-27T09:00:00", "codex")), states(line("2026-12-27T08:00:00"), instead)], ["no_answer", "in_use", "spent", "others_answer"], JSON.stringify(said));
  }
});

test("while several Sessions are answered by it and by another one in turn, it is in use; five minutes after its own last answer it is not, whether or not anybody still asks", () => {
  const lines = [line("2026-12-27T09:00:00"), line("2026-12-27T09:00:05", { by: "kimi-code-cn", req: "codex/gpt-9", thread: "thread-b" }), line("2026-12-27T09:04:58", { by: "kimi-code-cn", req: "codex/gpt-9", thread: "thread-b" })], asked = (when: string) => state(today(lines, { now: at(when) }), "codex");
  assert.deepEqual(asked("2026-12-27T09:04:59"), ["in_use", null, null, null]);
  for (const when of ["2026-12-27T09:05:00", "2026-12-27T12:00:00", "2026-12-27T23:00:00"]) assert.deepEqual(asked(when), ["others_answer", null, by("kimi", utc("2026-12-27T09:00:05")), null], when);
});

test("who is not told what the rest of this computer used gets no sum it could be worked out from", () => {
  const lines = [line("2026-12-27T09:00:00"), line("2026-12-27T09:01:00", { thread: "nobody-knows", tokens: [7, 7, 0] }), line("2026-12-27T09:02:00", { thread: "thread-b", tokens: [900, 0, 0] }), line("2026-12-27T09:03:00", { by: "elsewhere", thread: null })];
  const used = [use(), use({ sessionId: "session-d", thread: "other", hidden: true, inputTokens: 77, outputTokens: 1 })], sessions = new Map([["thread-a", { sessionId: "session-a", roleId: "role-a", hidden: false }], ["thread-b", { sessionId: "session-b", roleId: "role-b", hidden: true }]]);
  const read = today(lines, { sessions, withRest: false, own: { timeZone: zone, used } });
  assert.deepEqual(read.providers.map(({ id, inputTokens, outputTokens, answers, rest }) => [id, inputTokens, outputTokens, answers, rest]), [["codex", 110, 5, 1, null], ["claude", 1000, 10, 0, null], ["kimi", 0, 0, 0, null], ["deepseek", 0, 0, 0, null]]);
  assert.deepEqual(today(lines, { sessions, withRest: false, own: { timeZone: "UTC", used } }).apart?.providers.map(one => one.inputTokens), [1000]);
  assert.deepEqual([of(today(lines, { sessions, own: { timeZone: zone, used } }), "codex").rest, today(lines, { sessions, own: { timeZone: "UTC", used } }).apart?.providers.map(one => one.inputTokens)], [{ inputTokens: 907, outputTokens: 7 }, [1077]]);
});

test("who answered each Session last, also yesterday evening, and who was asked", () => {
  const read = today([line("2026-12-27T09:00:00"), line("2026-12-27T10:00:00", { by: "kimi-code-cn", req: "codex/gpt-9", model: "k9" }), line("2026-12-27T11:00:00", { status: 502 }), line("2026-12-26T20:00:00", { thread: "thread-b", req: "gateway-picks" })]);
  assert.deepEqual(read.answeredBy, [{ sessionId: "session-a", wanted: "codex", by: "kimi", model: "k9", at: utc("2026-12-27T10:00:00") }, { sessionId: "session-b", wanted: null, by: "codex", model: "some-model", at: utc("2026-12-26T20:00:00") }]);
});

test("a Session that does not go through the gateway is counted by the service, and none is counted twice", () => {
  const read = today([line("2026-12-27T09:00:00")], { own: { timeZone: zone, used: [use(), use({ sessionId: "session-a", thread: "thread-a", engine: "codex" }), use({ sessionId: "session-d", thread: "other", hidden: true, inputTokens: 1, outputTokens: 1 })] } });
  assert.deepEqual([of(read, "claude").sessions, of(read, "claude").rest, of(read, "claude").state], [[{ sessionId: "session-c", roleId: "role-c", inputTokens: 1000, outputTokens: 10 }], { inputTokens: 1, outputTokens: 1 }, "in_use"]);
  assert.deepEqual([of(read, "codex").inputTokens, read.apart], [110, null]);
});

test("counted by another day than that of the project, it stands beside the others and is not added to them", () => {
  const used = [use(), use({ sessionId: "session-a", thread: "thread-a", engine: "codex" })], read = today([line("2026-12-26T20:00:00")], { own: { timeZone: "UTC", used } });
  assert.deepEqual(read.apart, { day: "2026-12-27", timeZone: "UTC", providers: [{ id: "claude", name: "Claude", inputTokens: 1000, outputTokens: 10 }] });
  assert.deepEqual([of(read, "claude").inputTokens, of(read, "claude").state, of(read, "codex").inputTokens], [0, "in_use", 0]);
  assert.equal(today([], { own: { timeZone: "Asia/Singapore", used } }).apart, null, "another name for the same day");
  assert.equal(sameDay(dayFinder("Asia/Shanghai"), dayFinder("Asia/Kolkata"), noon), false);
});

test("a book that begins within the day says from when", () => {
  assert.equal(today([line("2026-12-27T09:00:00")], { from: at("2026-12-27T09:00:00") }).from, utc("2026-12-27T09:00:00"));
  assert.equal(today([line("2026-12-27T09:00:00")], { from: at("2026-12-26T23:00:00") }).from, null);
});

test("the person the project belongs to is told of the rest, and its coordinator; a Session that goes by that person's name is not", () => {
  const other = "22222222-2222-4222-8222-222222222222", loaded = { projectOwners: [{ projectId: project, actorId: "owner" }], leaderResultNotices: { targets: [{ projectId: project, receiverActorId: "coordinator" }] } };
  const told = (actorId: string, identityKind?: "human" | "agent", where = project, from: Parameters<typeof seesRest>[0] = loaded) => seesRest(from, where, { actorId, identityKind, projectIds: [where] } as unknown as Principal);
  assert.deepEqual([told("owner", "human"), told("coordinator", "agent"), told("owner", "agent"), told("owner"), told("somebody", "human"), told("owner", "human", other), told("coordinator", "agent", other), told("coordinator", "agent", project, { projectOwners: [] })], [true, true, false, false, false, false, false, false]);
});

async function place(t: TestContext, limits?: { chunk?: number; most?: number }) {
  const dir = await mkdtemp(join(tmpdir(), "subscriptions-")), file = join(dir, "usage.jsonl");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const book = new GatewayBook(file, limits);
  const outputs = async (now = noon) => { const read = await book.read(now); return read && [read.answers.map(one => one.outputTokens), read.skipped]; };
  return { dir, file, book, outputs };
}
const numbered = (when: string, number: number) => `${line(when, { tokens: [0, number, 0] })}\n`;

test("it reads on from where it stopped; half a line waits for its end; a broken one is left out and counted", async t => {
  const { file, book, outputs } = await place(t);
  assert.equal(await outputs(), null, "there is none");
  await writeFile(file, numbered("2026-12-27T09:00:00", 1));
  assert.deepEqual(await outputs(), [[1], 0]);
  const next = numbered("2026-12-27T09:01:00", 2);
  await appendFile(file, `{ broken\n${next.slice(0, 40)}`);
  assert.deepEqual(await outputs(), [[1], 1]);
  assert.deepEqual(await outputs(), [[1], 1], "nothing new, nothing twice");
  await appendFile(file, next.slice(40));
  assert.deepEqual(await outputs(), [[1, 2], 1]);
  await appendFile(file, `${"x".repeat(300_000)}`); await outputs();
  await appendFile(file, `${"x".repeat(300_000)}\n${numbered("2026-12-27T09:02:00", 3)}`);
  assert.deepEqual(await outputs(), [[1, 2, 3], 2], "one line without an end is one");
  // Whoever still counts what it was given before is not given more meanwhile.
  const before = (await book.read(noon))!.answers;
  await appendFile(file, numbered("2026-12-27T09:03:00", 4));
  assert.deepEqual([(await outputs())![0], before.length], [[1, 2, 3, 4], 3]);
});

test("another file in its place, or one that was cut, is read from the beginning", async t => {
  const { dir, file, outputs } = await place(t);
  await writeFile(file, numbered("2026-12-27T09:00:00", 1) + numbered("2026-12-27T09:01:00", 2));
  assert.deepEqual(await outputs(), [[1, 2], 0]);
  await writeFile(join(dir, "new"), numbered("2026-12-27T10:00:00", 3) + numbered("2026-12-27T10:01:00", 4) + numbered("2026-12-27T10:02:00", 5));
  await rename(join(dir, "new"), file);
  assert.deepEqual(await outputs(), [[3, 4, 5], 0]);
  await truncate(file, 0);
  assert.deepEqual(await outputs(), [[], 0]);
  await writeFile(file, numbered("2026-12-27T11:00:00", 6));
  assert.deepEqual(await outputs(), [[6], 0]);
  // Cut and already longer again than where it stopped: what stands before that place is something else.
  await writeFile(file, numbered("2026-12-27T11:10:00", 77) + numbered("2026-12-27T11:11:00", 8));
  assert.deepEqual(await outputs(), [[77, 8], 0]);
});

test("of a long book only the end is read, whatever the pieces are cut into; what is older than a day is let go", async t => {
  const lines = Array.from({ length: 400 }, (_, index) => numbered(new Date(at("2026-12-20T00:00:00") + index * 27 * 60_000 + 8 * 3_600_000).toISOString().slice(0, 19), index + 1)), whole = lines.join("");
  const wanted = lines.flatMap((text, index) => { const { end } = answerOf(text)!; return end >= noon - 25 * 3_600_000 && end <= noon + 3_600_000 ? [index + 1] : []; });
  assert.ok(wanted.length > 40);
  for (const chunk of [97, 1000, 4096, whole.length, whole.length * 2]) {
    const { file, book, outputs } = await place(t, { chunk });
    await writeFile(file, whole);
    assert.deepEqual((await outputs())![0], wanted, `in pieces of ${chunk}`);
    assert.equal((await book.read(noon))!.from, null);
    assert.deepEqual((await book.read(noon + 48 * 3_600_000))!.answers, []);
  }
  const { file, book } = await place(t, { chunk: 512, most: 3000 });
  await writeFile(file, whole);
  const read = (await book.read(noon + 3_600_000))!;
  assert.ok(read.answers.length > 2 && read.answers.length < 12);
  assert.equal(read.from, (read.answers as Answer[])[0]!.end, "no more than so much is read, and it says from when");
});

test("a reading that broke off is begun again, and nothing of it is there twice", async t => {
  const lines = (from: number) => Array.from({ length: 40 }, (_, index) => numbered("2026-12-27T09:00:00", from + index)).join("");
  let asked = 0, breaks = Infinity;
  const { file, book, outputs } = await place(t, { chunk: { valueOf: () => { if ((asked += 1) === breaks) throw new Error("made up"); return 4096; } } as unknown as number });
  await writeFile(file, lines(1)); assert.equal((await book.read(noon))!.answers.length, 40);
  await appendFile(file, lines(41)); breaks = asked + 3;
  assert.equal(await outputs(), null);
  assert.deepEqual((await outputs())![0], Array.from({ length: 80 }, (_, index) => index + 1));
});

test("cut to nothing while it is read, and long again by the next time: what is new is read from its beginning", async t => {
  const lines = (from: number) => Array.from({ length: 60 }, (_, index) => numbered("2026-12-27T09:00:00", from + index)), old = lines(1).join(""), size = Math.ceil(old.length / 4), wanted = lines(1000);
  let asked = 0, cut = () => {};
  // How long a piece is, is asked twice for each of the four going back, and once for each going forward: two are read, and then it is cut.
  const { file, book } = await place(t, { chunk: { valueOf: () => { if ((asked += 1) === 11) cut(); return size; } } as unknown as number });
  await writeFile(file, old); cut = () => truncateSync(file, 0);
  assert.ok((await book.read(noon))!.answers.length < 60);
  await writeFile(file, wanted.join(""));
  assert.deepEqual((await book.read(noon))!.answers.map(one => one.outputTokens), wanted.map((_, index) => 1000 + index));
});

const reader = { actorId: "somebody", projectIds: [project] } as unknown as Principal;
async function service(t: TestContext) {
  const { dir, file } = await place(t), pointer = join(dir, "gateway-usage.json"), logged: string[] = [];
  const asked: string[] = [], rows = { sessions: [{ native_thread_id: "thread-a", session_id: "session-a", role_id: "role-a" }], used: [] as unknown[], pauses: [] as unknown[] };
  const pool = { query: async (sql: string) => { const which = /runtime_provider_hold/.test(sql) ? "pauses" : /session_usage_daily/.test(sql) ? "used" : "sessions"; asked.push(which); return { rows: rows[which] }; } };
  let hidden: string[] = [], now = noon;
  const deps: SubscriptionsDeps = { pointer, pool: pool as never, timeZone: async () => zone, ownTimeZone: async () => zone, hidden: async () => hidden, seesRest: async (_, { actorId }) => { if (actorId === "unreadable") throw new Error("made up"); return actorId === "somebody"; }, now: () => now, log: text => { logged.push(text); } };
  const made = (keepMs = 0, at: string | null = pointer) => new Subscriptions({ ...deps, pointer: at, keepMs });
  return { deps, dir, file, pointer, logged, asked, rows, made, hide: (...ids: string[]) => { hidden = ids; }, clock: (time: number) => { now = time; } };
}

test("where nothing is written down there is nothing; what makes no sense is said to make none, once, and without a path", async t => {
  const at = await service(t), one = at.made();
  const nothing = (book: string) => ({ book, day: "2026-12-27", timeZone: zone, from: null, skipped: 0, providers: [], answeredBy: [], apart: null });
  assert.deepEqual(await one.read(reader, project), nothing("none"));
  assert.deepEqual(await at.made(0, null).read(reader, project), nothing("none"));
  assert.deepEqual([at.logged, at.asked], [[], []]);
  for (const text of ["{", "[]", "{}", '{"file":"relative/usage.jsonl"}', '{"file":7}', JSON.stringify({ file: at.file, more: 1 })]) {
    await writeFile(at.pointer, text);
    assert.deepEqual(await one.read(reader, project), nothing("unreadable"), text);
  }
  assert.equal(at.logged.length, 1);
  await writeFile(at.pointer, JSON.stringify({ file: at.file }));
  assert.equal((await one.read(reader, project)).book, "unreadable");
  await mkdir(at.file);
  assert.equal((await one.read(reader, project)).book, "unreadable");
  assert.equal(at.logged.length, 2);
  assert.ok(at.logged.every(text => !text.includes(at.dir) && !text.includes("usage.jsonl")), at.logged.join());
  assert.equal(besideConfiguration("/etc/somewhere/integrations.json"), "/etc/somewhere/gateway-usage.json");
  assert.equal(besideConfiguration(undefined), null);
});

test("only a member of the project is answered, and nothing of where a request came from is in the answer", async t => {
  const at = await service(t), one = at.made();
  await writeFile(at.pointer, JSON.stringify({ file: at.file })); await writeFile(at.file, `${line("2026-12-27T09:00:00")}\n${spent("2026-12-27T09:01:00", "codex")}\n{ broken\n`);
  await assert.rejects(one.read({ actorId: "stranger", projectIds: [] } as unknown as Principal, project), { code: "FORBIDDEN" });
  const read = await one.read(reader, project), text = JSON.stringify(read) + at.logged.join();
  assert.deepEqual([read.book, read.skipped, of(read, "codex").state, of(read, "codex").sessions.length], ["read", 1, "spent", 1]);
  for (const value of [...Object.values(PRIVATE), at.dir, "words of the provider"]) assert.ok(!text.includes(value), value);
  at.hide("session-a");
  assert.deepEqual([of(await one.read(reader, project), "codex").sessions, of(await one.read(reader, project), "codex").rest?.inputTokens], [[], 110]);
  for (const actorId of ["another-member", "unreadable"]) assert.deepEqual([of(await one.read({ ...reader, actorId }, project), "codex").rest, of(await one.read({ ...reader, actorId }, project), "codex").inputTokens], [null, 0], actorId);
});

test("the service is asked for its own day in its own time zone, and it is said when that is another one", async t => {
  const at = await service(t), days: unknown[] = [], one = new Subscriptions({ ...at.deps, ownTimeZone: async () => "UTC", keepMs: 0,
    pool: { query: async (sql: string, values: unknown[]) => { if (/session_usage_daily/.test(sql)) days.push(values[1]); return { rows: /session_usage_daily/.test(sql) ? [{ session_id: "session-c", role_id: "role-c", native_thread_id: "direct", runtime_provider: "claude", input_tokens: "1000", output_tokens: "10" }] : [] }; } } as never });
  await writeFile(at.pointer, JSON.stringify({ file: at.file })); await writeFile(at.file, numbered("2026-12-27T01:00:00", 1));
  // Three in the morning in Shanghai is still the evening before in UTC.
  at.clock(Date.parse("2026-12-27T03:00:00+08:00"));
  const read = await one.read(reader, project);
  assert.deepEqual([read.day, days, read.apart], ["2026-12-27", ["2026-12-26"], { day: "2026-12-26", timeZone: "UTC", providers: [{ id: "claude", name: "Claude", inputTokens: 1000, outputTokens: 10 }] }]);
});

test("those who ask at once do not read the same lines twice", async t => {
  const at = await service(t), one = at.made();
  await writeFile(at.pointer, JSON.stringify({ file: at.file })); await writeFile(at.file, Array.from({ length: 3000 }, () => numbered("2026-12-27T09:00:00", 1)).join(""));
  assert.deepEqual(await Promise.all(Array.from({ length: 5 }, async () => of(await one.read(reader, project), "codex").outputTokens)), [3000, 3000, 3000, 3000, 3000]);
});

test("one reading serves those who ask at the same time, and is made again after a while", async t => {
  const at = await service(t), one = at.made(15_000), outputs = async () => of(await one.read(reader, project), "codex").outputTokens;
  await writeFile(at.pointer, JSON.stringify({ file: at.file })); await writeFile(at.file, numbered("2026-12-27T09:00:00", 1));
  assert.deepEqual(await Promise.all([outputs(), outputs(), outputs()]), [1, 1, 1]);
  await appendFile(at.file, numbered("2026-12-27T09:01:00", 2));
  assert.equal(await outputs(), 1);
  at.clock(noon + 15_000);
  assert.deepEqual(await Promise.all([outputs(), outputs()]), [3, 3]);
});

test("the page asks for it by project; a service that does not read it says so", async t => {
  const at = await service(t), token = "a".repeat(40), headers = { authorization: `Bearer ${token}` };
  await writeFile(at.pointer, JSON.stringify({ file: at.file })); await writeFile(at.file, `${line("2026-12-27T09:00:00")}\n`);
  const credentials = authConfigSchema.parse([{ token, actorId: "somebody", projectIds: [project], permissions: ["task"], decisions: false, identityKind: "human" }]);
  // The server takes these from the service when it is built.
  const queries = { listRoles: async () => ({ items: [], nextCursor: null }), listRoleRevisions: async () => [], listRoleReviews: async () => [], listRoleHandoffs: async () => [], listRoleSessionBindings: async () => [],
    listSchedules: async () => [], listScheduleRevisions: async () => [], listScheduleOccurrences: async () => [], getProject: async () => ({ id: project }) } as unknown as WorkflowService;
  for (const subscriptions of [at.made(), undefined]) {
    const app = await buildServer({ credentials, service: queries, ...(subscriptions ? { subscriptions } : {}) } as never);
    try {
      const get = (who: string, more = {}) => app.inject({ url: `/api/projects/${who}/subscriptions/today`, headers, ...more }), read = await get(project);
      if (!subscriptions) { assert.ok(read.statusCode >= 400 && read.body.includes("CAPABILITY_UNAVAILABLE"), read.body); continue; }
      assert.deepEqual([read.statusCode, read.json().book, read.json().providers.length], [200, "read", 4], read.body);
      assert.deepEqual([(await get("22222222-2222-4222-8222-222222222222")).statusCode, (await get("no-project")).statusCode, (await get(project, { headers: {} })).statusCode], [403, 400, 401]);
    } finally { await app.close(); }
  }
});
