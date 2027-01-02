#!/usr/bin/env node
/**
 * A program that answers as `codex app-server` does and never asks a model anything: for trying the client against a real coordinator.
 * How long a thread's history is comes from the name of its directory: `talk-20000` has 20,000 items, ten to a Turn; `steps-800` is Turns of 400 steps.
 * What is said while it runs is kept in <state>/threads.jsonl, so a restart of the coordinator loses nothing. Each Turn has a line `asked` there: the model and the effort it was to run with, and the process that was asked.
 *
 * Words in a message that make a Turn do something else than the usual three steps:
 *   慢慢说  a long Turn, to try saying more while it works.
 *   发张图  an answer with two pictures, drawn here by the program.
 *   让我选  a question with options. The coordinator passes it on only with `runtime.nativeUserInput` on and the thread's role in
 *           `runtime.nativeUserInputRoles` (integrations.json); stand.ts turns both on for the stand's own roles.
 *   读几个文件  six files read and two commands run, then an answer with a list, a table and a block of code.
 *   列计划  a list of three steps, told on as each is done, a second and a half apart, and an answer.
 *   听开关的  goes on until told otherwise, and says what it used as it begins and at each new word in <stand>/switch/turn: `用` and it goes
 *           on, `完` and it ends, `满` and it fails half way because the conversation no longer fits the model, `断` and this program ends without another word.
 *   出错    the same test fails twice, then the Turn ends in an error: the model service is out of reach.
 *   不收这个型号  the model service refuses the request at once, and there is no answer: what a Session's next model gives when its account may not use it.
 *   没额度  the same, with its quota spent.
 *   先整理  the same, while the engine has the conversation summed up for the next model by the one before it.
 *   认不出型号  the engine says it does not know the model, before the Turn begins; the next Turn is without it. Goes with the others.
 *   原地打转    compacts again and again with the window 91% full after each, until it is stopped.
 * A question outside every Session (an ephemeral thread told in one line what it is for, as when a Session is to be named) is answered with what stands in
 * <stand>/switch/name, `无` without one, once there is no <stand>/switch/name-later, and leaves nothing but a line in <state>/questions.jsonl.
 * Asked to look at what a Session changed (an ephemeral thread with instructions beside the engine's own), it reads the changed files of the copy it is given, runs
 * its tests, tries to write beside it, and finds two places; <stand>/switch/review says something else in its place, and it waits while there is a <stand>/switch/review-later.
 * Asked again after changes, it finds one place less.
 * In a stand made with `--own`, the words in scenes.mjs make it really change the working tree of its thread (有哪些场面 lists them).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { FEATURE_METHODS, USED_NOTIFICATIONS, USED_REQUESTS } from "../../../../packages/adapter-codex-app-server/dist/protocol-surface.js";
import { note as writeDown } from "./pids.mjs";
import { playScene, sceneOf } from "./scenes.mjs";

const args = process.argv.slice(2), value = name => args[args.indexOf(name) + 1];
if (args.includes("--version")) { console.log("codex-cli 0.170.0"); process.exit(0); }
if (args.includes("generate-json-schema")) {
  const root = process.env.EVOLOOP_STAND_STATE && dirname(process.env.EVOLOOP_STAND_STATE), pictures = !!root && existsSync(join(root, "switch/pictures")) && readFileSync(join(root, "switch/pictures"), "utf8").trim() === "on";
  // The real one is thousands of lines. The coordinator's `surface` check looks for the methods it uses, and this says it has them.
  const names = [...new Set([...Object.keys(USED_REQUESTS), ...USED_NOTIFICATIONS, ...Object.values(FEATURE_METHODS).flat()])].filter(name => !["thread/compact/start", "thread/settings/update", ...pictures ? [] : ["localImage"]].includes(name));
  mkdirSync(value("--out"), { recursive: true });
  writeFileSync(join(value("--out"), "codex_app_server_protocol.v2.schemas.json"), JSON.stringify({ definitions: Object.fromEntries(names.map(name => [name, { properties: { method: { const: name }, params: { type: "object", properties: {} } } }])) }));
  process.exit(0);
}

const state = process.env.EVOLOOP_STAND_STATE;
writeDown(dirname(state), process.pid, "假引擎");
const book = join(state, "threads.jsonl"), send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const words = "把这一段写长一点，读的人才看得出换行和间距。先说结论，再说依据，最后说接下来做什么。".repeat(8), firstTurnAt = Date.UTC(2026, 10, 1) / 1000;
/** @type {Map<string, { id: string; cwd: string; model: string; effort?: string | null; name?: string; made: number; perTurn: number; turns: any[]; items: any[]; active: null | { id: string; stop: boolean } }>} */
const threads = new Map();
const note = record => appendFileSync(book, `${JSON.stringify(record)}\n`);
const apply = record => {
  if (record.kind === "thread") { const [, kind, count] = /^(talk|steps)-(\d+)/.exec(basename(record.cwd)) ?? []; threads.set(record.id, { ...record, made: Number(count ?? 0), perTurn: kind === "steps" ? 400 : 10, turns: [], items: [], active: null }); return; }
  const thread = threads.get(record.threadId);
  if (record.kind === "name") thread.name = record.name;
  if (record.kind === "asked") Object.assign(thread, { model: record.model, effort: record.effort });
  if (record.kind === "used") thread.used = record.used;
  if (record.kind === "turn") { const at = thread.turns.findIndex(turn => turn.id === record.turn.id); if (at < 0) thread.turns.push(record.turn); else thread.turns[at] = record.turn; }
  if (record.kind === "item") { const at = thread.items.findIndex(row => row.item.id === record.row.item.id); if (at < 0) thread.items.push(record.row); else thread.items[at] = record.row; }
};
if (existsSync(book)) for (const line of readFileSync(book, "utf8").split("\n")) if (line) apply(JSON.parse(line));
// As Codex 0.170 does: a thread with no Turn and no name was never written to disk, so after a restart there is no such thread.
for (const thread of [...threads.values()]) if (!thread.turns.length && !thread.made && !thread.name) threads.delete(thread.id);
// Whatever was running when the program ended was cut off.
for (const thread of threads.values()) for (const turn of thread.turns) if (turn.status === "inProgress") Object.assign(turn, { status: "interrupted", completedAt: turn.startedAt + 1 });
const keep = record => { note(record); apply(record); };
/** The threads this program has begun or been given back since it started. As Codex 0.170 does: one it has not is `notLoaded`, and takes the model it is given back with; one it has keeps its own. */
const loaded = new Set();

/** Item `n` of the history nobody had to say. */
const madeItem = (thread, n) => {
  const turnId = `made-${Math.floor(n / thread.perTurn)}`, place = n % thread.perTurn, id = `item-${n}`, startedAtMs = (firstTurnAt + n * 60) * 1000;
  const command = () => ({ type: "commandExecution", id, command: `npm test -- --only ${n}`, cwd: thread.cwd, status: "completed", commandActions: [], aggregatedOutput: `ok ${n}\n`.repeat(n % 23), exitCode: n % 29 ? 0 : 1, durationMs: 300 + n % 900 });
  const text = `第 ${n} 段。${words.slice(0, 20 + n * 37 % 300)}`;
  let item;
  if (thread.perTurn === 400) item = place === 0 ? { type: "userMessage", id, clientId: null, content: [{ type: "text", text: `请把第 ${turnId} 批都跑一遍。` }] }
    : place === 399 ? { type: "agentMessage", id, phase: "final_answer", text: `${text}\n${words.repeat(60)}`.slice(0, 16_000) } : place % 40 === 39 ? { type: "agentMessage", id, phase: "commentary", text } : command();
  else item = place === 0 ? { type: "userMessage", id, clientId: null, content: [{ type: "text", text: `第 ${n} 句：接着往下做。` }] } : place === 9 ? { type: "agentMessage", id, phase: "final_answer", text }
    : place === 1 ? { type: "reasoning", id, summary: [`想一想第 ${n} 步`], content: [] } : place % 3 === 2 ? { type: "agentMessage", id, phase: "commentary", text } : command();
  return { turnId, item, startedAtMs };
};
const madeTurns = thread => Math.ceil(thread.made / thread.perTurn);
const madeTurn = (thread, n) => ({ id: `made-${n}`, status: "completed", startedAt: firstTurnAt + n * thread.perTurn * 60, completedAt: firstTurnAt + (n + 1) * thread.perTurn * 60 - 30, items: [], itemsView: "notLoaded" });
/** Newest first, from a place counted from the oldest, so a place stays right while more is said. */
const page = (count, at, { limit = 25, cursor }) => {
  const end = cursor ? Number(cursor) : count, from = Math.max(0, end - limit);
  return { data: Array.from({ length: end - from }, (_, n) => at(end - 1 - n)), nextCursor: from > 0 ? String(from) : null };
};
const itemAt = (thread, n) => n < thread.made ? madeItem(thread, n) : thread.items[n - thread.made];
const turnAt = (thread, n) => n < madeTurns(thread) ? madeTurn(thread, n) : thread.turns[n - madeTurns(thread)];
const shown = thread => ({ id: thread.id, sessionId: thread.id, cwd: thread.cwd, model: thread.model, ...(thread.effort ? { reasoningEffort: thread.effort } : {}), source: "appServer", historyMode: "paginated", name: thread.name ?? null,
  status: thread.active ? { type: "active", activeFlags: [] } : { type: loaded.has(thread.id) ? "idle" : "notLoaded" } });
const settings = thread => ({ thread: shown(thread), model: thread.model, modelProvider: "openai", cwd: thread.cwd, approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } });

const pause = ms => new Promise(done => setTimeout(done, ms));
const tokens = total => ({ inputTokens: total, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: total });
/** One request to the model used this much; zero is what Codex says right after it has compacted. */
const spend = (thread, turnId, last, modelContextWindow = null) => {
  if (last) keep({ kind: "used", threadId: thread.id, used: (thread.used ?? 0) + last });
  send({ method: "thread/tokenUsage/updated", params: { threadId: thread.id, turnId, tokenUsage: { total: tokens(thread.used ?? 0), last: tokens(last), modelContextWindow } } });
};

/** A made-up sign-in screen of a phone, its button off the screen or on it, as a PNG. */
const screen = cut => {
  const width = 330, height = 470, raw = Buffer.alloc((width * 3 + 1) * height);
  const paint = (x, y) => {
    const inside = (a, b, c, d) => x >= a && x < c && y >= b && y < d;
    if (inside(24, 30, 120, 40)) return [30, 32, 38];
    if (inside(24, 90, 80, 112)) return [20, 22, 26];
    for (const top of [150, 215]) if (inside(24, top, 306, top + 40)) return inside(26, top + 2, 304, top + 38) ? [255, 255, 255] : [207, 211, 218];
    if (inside(24, 270, 90, 280)) return [47, 98, 201];
    return (cut ? inside(110, 440, width, height) : inside(24, 400, 306, 438)) ? [27, 29, 33] : [255, 255, 255];
  };
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) raw.set(paint(x, y), y * (width * 3 + 1) + 1 + x * 3);
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = table[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};
/** Questions asked of the client, by request id, until it answers. */
const asked = new Map();
let lastAsked = 1000;
const question = (threadId, turnId) => new Promise(done => {
  const id = lastAsked += 1; asked.set(id, done);
  send({ id, method: "item/tool/requestUserInput", params: { threadId, turnId, itemId: `ask-${randomUUID()}`, isBlocking: true, questions: [{ id: "where", header: "位置", question: "设置页的搜索框放在哪里", isOther: true,
    options: [{ label: "页面顶部，始终可见 (Recommended)", description: "" }, { label: "页头右侧，点击后展开", description: "" }] }] } });
});
const answered = ["问题不在设置页。登录页的容器高度用了 `100vh`，手机地址栏展开时会溢出。", "", "改法：", "", "1. 容器高度改成 `100dvh`", "2. 按钮跟随内容，不固定在底部",
  "", "| 宽度 | 改之前 | 改之后 |", "| --- | --- | --- |", "| 390 | 按钮超出屏幕 | 正常 |", "| 360 | 按钮超出屏幕 | 正常 |", "", "```css", ".login { min-height: 100dvh; }", "```"].join("\n");
/** The Turns a keyword asks for. False when the message has none; an object with `error` when the Turn is to fail. */
async function special(thread, turnId, text, item) {
  const say = (said, phase = "final_answer") => { const value = { type: "agentMessage", id: `say-${randomUUID()}`, phase, text: said }; item("item/started", value); item("item/completed", value); };
  const step = async (command, commandActions, durationMs, aggregatedOutput = "ok\n", exitCode = 0) => {
    const value = { type: "commandExecution", id: `run-${randomUUID()}`, command, cwd: thread.cwd, status: "inProgress", commandActions, aggregatedOutput: null, exitCode: null, durationMs: null };
    item("item/started", value); await pause(60);
    item("item/completed", { ...value, status: exitCode ? "failed" : "completed", aggregatedOutput, exitCode, durationMs });
  };
  if (text.includes("不收这个型号")) return { error: { message: JSON.stringify({ status: 400, error: { type: "invalid_request_error", message: "The requested model is not available" } }), codexErrorInfo: "badRequest" } };
  if (text.includes("没额度") || text.includes("先整理")) {
    // As Codex 0.170 does: it says that it begins, never that it is done, and nothing of it is in the history.
    if (text.includes("先整理")) send({ method: "item/started", params: { threadId: thread.id, turnId, item: { type: "contextCompaction", id: `compact-${randomUUID()}` }, startedAtMs: Date.now() } });
    return { error: { message: JSON.stringify({ status: 429, error: { type: "usage_limit_reached", message: "The usage limit has been reached" } }), codexErrorInfo: "usageLimitExceeded" } };
  }
  if (text.includes("读几个文件")) {
    for (const file of ["login.tsx", "login.css", "shell.tsx", "settings.tsx", "settings.css", "breakpoints.css"]) await step(`cat web/${file}`, [{ type: "read", path: join(thread.cwd, "web", file) }], 800);
    await step("npm run check:layout", [], 41_000, "390  ok\n360  ok\n");
    await step("npm test -- layout", [], 26_000, "42 passed\n");
    say(answered);
  } else if (text.includes("出错")) {
    const failing = () => step("npm test -- --only layout", [], 9_000, "1 failed: 按钮超出 360 宽度\n", 1);
    await failing();
    say("测试在 360 宽度上没过，我再跑一次。", "commentary");
    await failing();
    return { error: { message: "stream disconnected before completion: the model service is unavailable", codexErrorInfo: "other" } };
  } else if (text.includes("发张图")) {
    writeFileSync(join(thread.cwd, "before.png"), screen(true)); writeFileSync(join(thread.cwd, "after.png"), screen(false));
    say("改之前和改之后各一张：\n\n![修改前](before.png) ![修改后](after.png)");
  } else if (text.includes("列计划")) {
    const steps = ["看现在的样子", "改结算页", "补测试并跑通"];
    for (let done = 0; done <= steps.length && !thread.active.stop; done += 1) {
      send({ method: "turn/plan/updated", params: { threadId: thread.id, turnId, explanation: null, plan: steps.map((step, n) => ({ step, status: n < done ? "completed" : n === done ? "inProgress" : "pending" })) } });
      if (done < steps.length) { await step(`npm test -- --part ${done}`, [], 1_400); await pause(1_400); }
    }
    if (!thread.active.stop) say("三步都做完了。");
  } else if (text.includes("听开关的")) {
    const { active } = thread, file = join(dirname(state), "switch", "turn"), word = () => existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    const uses = () => spend(thread, turnId, 1000);
    let heard = word(); uses();
    while (!active.stop) {
      const now = word();
      if (now && now !== heard) { heard = now; uses(); if (now.startsWith("完")) break; if (now.startsWith("满")) { say("做了一半。", "commentary"); return { error: { message: "The conversation is too long for this model", codexErrorInfo: "contextWindowExceeded" } }; } if (now.startsWith("断")) process.exit(1); }
      await pause(50);
    }
  } else if (text.includes("原地打转")) {
    const { active } = thread, size = 258_400;
    for (let n = 0; !active.stop; n += 1) {
      await step(`cat docs/part-${n % 4}.md`, [{ type: "read", path: join(thread.cwd, "docs", `part-${n % 4}.md`) }], 800);
      const value = { type: "contextCompaction", id: `compact-${randomUUID()}` };
      item("item/started", value); spend(thread, turnId, Math.round(size * 0.97), size); spend(thread, turnId, 0, size); item("item/completed", value);
      spend(thread, turnId, Math.round(size * 0.91), size);
      for (let waited = 0; waited < (n < 2 ? 200 : 3000) && !active.stop; waited += 100) await pause(100);
      // Going in circles already, it asks the person once, and goes on in circles when it is answered.
      if (n === 2 && text.includes("让我选")) await question(thread.id, turnId);
    }
  } else if (text.includes("让我选")) {
    say("搜索框的位置会影响页头高度，需要你定：", "commentary");
    const reply = await question(thread.id, turnId);
    say(`好，按“${(reply?.answers?.where?.answers?.[0] ?? "没有选").replace(" (Recommended)", "")}”做。`);
  } else return false;
  return true;
}
/** The helpers that were opened, each by the id of its own Thread: only a stop of that one ends it. */
const helpers = new Map();
/** One Turn: it reads, runs three steps, and answers in growing text. `慢慢说` in the message makes it a long one. */
async function run(thread, turnId, input, clientId) {
  const { id: threadId } = thread, now = () => Math.floor(Date.now() / 1000), startedAt = now(), active = thread.active;
  const turn = more => { const value = { id: turnId, status: "inProgress", startedAt, completedAt: null, items: [], itemsView: "notLoaded", error: null, ...more }; keep({ kind: "turn", threadId, turn: value }); return value; };
  const item = (method, value) => { keep({ kind: "item", threadId, row: { turnId, item: value, startedAtMs: Date.now() } }); send({ method, params: { threadId, turnId, item: value, startedAtMs: Date.now(), completedAtMs: Date.now() } }); };
  active.say = (text, inputId) => { const value = { type: "userMessage", id: `in-${randomUUID()}`, clientId: inputId, content: text }; item("item/started", value); item("item/completed", value); };
  send({ method: "turn/started", params: { threadId, turn: turn({}) } });
  active.say(input, clientId);
  const text = input.map(part => part.text ?? "").join("\n"), slow = text.includes("慢慢说");
  // Asked only to confirm a Task, whose title may hold a keyword: that is for its Run to play.
  const confirming = text.includes("请先做执行确认"), scene = confirming ? null : sceneOf(text), root = dirname(state);
  // Only a stand made for this has the switches and the programs the scenes use.
  const made = scene && existsSync(join(root, "switch"))
    ? await playScene(scene, { root, thread, turnId, item, pause, stopped: () => active.stop, refuseStop: () => { active.refuses = true; }, helps: (helper, turnId) => { const working = { turnId, stop: false, over: false }; helpers.set(helper, working); return working; }, note: (method, more) => send({ method, params: { threadId, turnId, ...more } }),
      say: (said, phase = "final_answer") => { const value = { type: "agentMessage", id: `say-${randomUUID()}`, phase, text: said }; item("item/started", value); item("item/completed", value); } })
      // A scene that goes wrong ends its Turn saying why, and the program stays.
      .catch(error => ({ error: { message: `scene ${scene} failed: ${String(error.stderr ?? error.message ?? error).slice(0, 2000)}`, codexErrorInfo: "other" } }))
    : !confirming && await special(thread, turnId, text, item);
  if (made) {
    thread.active = null;
    const ended = made.error ? { status: "failed", error: made.error } : { status: active.stop ? "interrupted" : "completed" };
    send({ method: "turn/completed", params: { threadId, turn: turn({ ...ended, completedAt: now() }) } });
    return;
  }
  for (let n = 0; n < (slow ? 12 : 3) && !active.stop; n += 1) {
    const command = { type: "commandExecution", id: `run-${randomUUID()}`, command: `npm test -- --part ${n}`, cwd: thread.cwd, status: "inProgress", commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null };
    item("item/started", command); await pause(slow ? 500 : 60);
    item("item/completed", { ...command, status: "completed", aggregatedOutput: "ok\n", exitCode: 0, durationMs: 60 });
  }
  const answer = { type: "agentMessage", id: `say-${randomUUID()}`, phase: "final_answer", text: "" }, whole = `收到。${words.repeat(slow ? 6 : 1)}`;
  if (!active.stop) item("item/started", answer);
  for (let at = 0; at < whole.length && !active.stop; at += 6) { answer.text += whole.slice(at, at + 6); send({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: answer.id, delta: whole.slice(at, at + 6) } }); await pause(slow ? 30 : 8); }
  if (answer.text) item("item/completed", { ...answer });
  thread.active = null;
  send({ method: "turn/completed", params: { threadId, turn: turn({ status: active.stop ? "interrupted" : "completed", completedAt: now() }) } });
}

/** What a thread was told besides the user's words, as Codex takes it from the config: one line per thread/start and thread/resume. */
const told = (method, threadId, config) => appendFileSync(join(state, "told.jsonl"), `${JSON.stringify({ method, threadId, cwd: threads.get(threadId)?.cwd ?? null,
  developerInstructions: config?.developer_instructions ?? null, listsSteps: config?.["tools.update_plan"]?.enabled === true })}\n`);
const known = (threadId, missing) => { const thread = threads.get(threadId); if (!thread) throw { code: -32600, message: missing }; return thread; };

/** Threads for one question, by id: in no list and in no book. */
const passing = new Map();
const passingTurn = (threadId, input) => {
  const thread = passing.get(threadId), id = randomUUID(), file = join(dirname(state), "switch", "name");
  appendFileSync(join(state, "questions.jsonl"), `${JSON.stringify({ ...thread, text: input[0].text })}\n`);
  const said = existsSync(file) ? readFileSync(file, "utf8").trim() : "无", answer = () => {
    if (existsSync(`${file}-later`)) return void setTimeout(answer, 50).unref();
    send({ method: "item/completed", params: { threadId, turnId: id, item: { type: "agentMessage", id: `say-${id}`, phase: "final_answer", text: said } } });
    send({ method: "turn/completed", params: { threadId, turn: { id, status: "completed" } } });
  };
  setImmediate(answer);
  return { turn: { id, status: "inProgress" } };
};
/** One that looks at a copy of a Session's files. */
const reviewTurn = (threadId, input) => {
  const thread = passing.get(threadId), id = randomUUID(), file = join(dirname(state), "switch", "review");
  let over = false;
  thread.stop = () => { if (over) return; over = true; send({ method: "turn/completed", params: { threadId, turn: { id, status: "interrupted" } } }); };
  const git = (...args) => execFileSync("git", args, { cwd: thread.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  const base = /git diff ([0-9a-f]{40}|HEAD)/.exec(input[0].text)?.[1] ?? "HEAD";
  const changed = [...git("diff", "--name-only", base).split("\n"), ...git("ls-files", "--others", "--exclude-standard").split("\n")].filter(Boolean);
  // Written down once it has read what changed: whoever waits for this may touch the copy.
  appendFileSync(join(state, "reviews.jsonl"), `${JSON.stringify({ ...thread, text: input[0].text, pid: process.pid })}\n`);
  const began = (text, commandActions) => { const item = { type: "commandExecution", id: randomUUID(), command: text, cwd: thread.cwd, status: "inProgress", commandActions }; send({ method: "item/started", params: { threadId, turnId: id, startedAtMs: Date.now(), item } }); return item; };
  const ended = (item, aggregatedOutput = "") => send({ method: "item/completed", params: { threadId, turnId: id, completedAtMs: Date.now(), item: { ...item, status: "completed", exitCode: 0, durationMs: 20, aggregatedOutput } } });
  const command = (text, commandActions, output) => ended(began(text, commandActions), output);
  // Looked at again, there is one less each time.
  const before = /一处一处看改好没有.*\n((?:- .*\n?)*)/.exec(input[0].text)?.[1]?.split("\n").filter(line => line.startsWith("- ") && !line.includes("上次没挑出来")).length;
  const [first, second = first] = changed, made = { findings: (first ? [
    { says: "金额是负数的时候，减号跑到了钱的符号后面，看的人会当成写错了。", how: "写了一个小脚本，传 -5 进去，出来的是“¥-5”。", ran: "node 试.mjs -5", file: first, line: 1 },
    { says: "没有填东西的时候会显示 undefined。", how: null, file: second, line: null }] : []).slice(0, before === undefined ? 2 : Math.max(0, before - 1)), untried: ["没有在真的手机上看过。"] };
  send({ method: "item/completed", params: { threadId, turnId: id, item: { type: "agentMessage", id: `first-${id}`, phase: "commentary", text: "先看改了什么，再自己跑一遍。" } } });
  // At work as long as it waits: whoever watches sees it, and one that is stopped has a step without a result.
  const trying = began(`/bin/zsh -lc 'cd ${thread.cwd} && node 试.mjs -5'`, [{ type: "unknown", command: "node 试.mjs -5" }]);
  const answer = () => {
    if (over) return; if (existsSync(`${file}-later`)) return void setTimeout(answer, 50).unref();
    over = true;
    ended(trying, "¥-5\n");
    for (const path of changed.slice(0, 5)) command(`cat ${path}`, [{ type: "read", command: `cat ${path}`, name: basename(path), path: join(thread.cwd, path) }], "文件里的字\n");
    command("npm test", [{ type: "unknown", command: "npm test" }]);
    writeFileSync(join(thread.cwd, "审的时候写的.txt"), "只在副本里\n");
    const text = existsSync(file) ? readFileSync(file, "utf8").trim() : `\`\`\`json\n${JSON.stringify(made)}\n\`\`\``;
    send({ method: "item/completed", params: { threadId, turnId: id, item: { type: "agentMessage", id: `say-${id}`, phase: "final_answer", text } } });
    send({ method: "turn/completed", params: { threadId, turn: { id, status: "completed" } } });
  };
  setImmediate(answer);
  return { turn: { id, status: "inProgress" } };
};
const methods = {
  "initialize": () => ({ userAgent: "evoloop-stand", platformFamily: "unix" }),
  "thread/start": ({ cwd, model, config, sandbox, ephemeral, baseInstructions, developerInstructions }) => { const id = randomUUID();
    if (ephemeral && developerInstructions) { passing.set(id, { id, cwd, model, sandbox, developerInstructions, config, review: true }); return { thread: { id } }; }
    if (ephemeral && baseInstructions) { passing.set(id, { id, cwd, model, sandbox, baseInstructions, config }); return { thread: { id } }; }
    keep({ kind: "thread", id, cwd, model: model ?? "gpt-6-sol" }); loaded.add(id); told("thread/start", id, config); return settings(threads.get(id)); },
  "thread/resume": ({ threadId, model, config }) => { const thread = known(threadId, `no rollout found for thread id ${threadId}`); if (!loaded.has(threadId)) { loaded.add(threadId); thread.model = model ?? thread.model; } told("thread/resume", threadId, config); return settings(thread); },
  "thread/read": ({ threadId }) => ({ thread: shown(known(threadId, `thread not loaded: ${threadId}`)) }),
  "thread/turns/list": ({ threadId, ...where }) => { const thread = threads.get(threadId); return page(madeTurns(thread) + thread.turns.length, n => turnAt(thread, n), where); },
  "thread/items/list": ({ threadId, turnId, ...where }) => {
    const thread = threads.get(threadId);
    if (!turnId) return page(thread.made + thread.items.length, n => itemAt(thread, n), where);
    const made = /^made-(\d+)$/.exec(turnId), rows = made ? Array.from({ length: Math.min(thread.perTurn, thread.made - made[1] * thread.perTurn) }, (_, n) => madeItem(thread, made[1] * thread.perTurn + n)) : thread.items.filter(row => row.turnId === turnId);
    return page(rows.length, n => rows[n], where);
  },
  "thread/items/read": ({ threadId, itemIds }) => { const thread = threads.get(threadId), made = /^item-(\d+)$/.exec(itemIds[0]); return { data: [made ? madeItem(thread, Number(made[1])) : thread.items.find(row => row.item.id === itemIds[0])].filter(Boolean) }; },
  "thread/name/set": ({ threadId, name }) => { known(threadId, `thread not loaded: ${threadId}`); keep({ kind: "name", threadId, name }); return {}; },
  // In no list of items, as in the real one.
  "thread/inject_items": ({ threadId, items }) => { known(threadId, `thread not found: ${threadId}`); note({ kind: "ahead", threadId, text: items.map(item => item.content[0].text).join("\n") }); return {}; },
  "thread/archive": () => ({}),
  "thread/unsubscribe": ({ threadId }) => { passing.delete(threadId); return {}; },
  "thread/list": () => ({ data: [...threads.values()].map(shown), nextCursor: null }),
  "turn/start": ({ threadId, input, clientUserMessageId, model, effort }) => {
    if (passing.has(threadId)) return (passing.get(threadId).review ? reviewTurn : passingTurn)(threadId, input);
    const thread = threads.get(threadId), id = randomUUID();
    if (thread.active) throw { code: -32600, message: "a turn is active" };
    thread.active = { id, stop: false };
    keep({ kind: "asked", threadId, turnId: id, pid: process.pid, model: model ?? thread.model, effort: effort ?? thread.effort ?? null });
    // Codex says it before it answers, and long before the Turn begins.
    if (input.some(part => part.text?.includes("认不出型号"))) send({ method: "warning", params: { threadId, message: `Model metadata for \`${thread.model}\` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.` } });
    setImmediate(() => void run(thread, id, input, clientUserMessageId ?? null));
    return { turn: { id, status: "inProgress", items: [], itemsView: "notLoaded", startedAt: Math.floor(Date.now() / 1000), completedAt: null } };
  },
  "turn/steer": ({ threadId, expectedTurnId, input, clientUserMessageId }) => {
    const { active } = threads.get(threadId);
    if (active?.id !== expectedTurnId) throw { code: -32600, message: `expected active turn id ${expectedTurnId} but found ${active?.id ?? "none"}` };
    active.say(input, clientUserMessageId);
    return { turnId: active.id };
  },
  "turn/interrupt": ({ threadId, turnId }) => {
    if (passing.has(threadId)) { passing.get(threadId).stop?.(); return {}; }
    const helper = helpers.get(threadId);
    if (helper) { if (helper.over || helper.turnId !== turnId) throw { code: -32600, message: "no active turn to interrupt" }; helper.stop = true; return {}; }
    const { active } = threads.get(threadId);
    if (active?.refuses) throw { code: -32603, message: "the Turn cannot be interrupted" };
    if (active) active.stop = true;
    return {};
  },
  "model/list": () => ({ data: [["gpt-6-sol", "GPT", ["low", "medium", "high", "xhigh"], "medium"], ["kimi-code/kimi-for-coding", "Kimi", ["low", "high"], "high"]].map(([model, displayName, efforts, defaultReasoningEffort], n) => ({ id: model, model, displayName,
    description: "", hidden: false, isDefault: n === 0, supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort, description: "" })), defaultReasoningEffort })), nextCursor: null }),
  "skills/list": () => ({ data: [] }), "plugin/list": () => ({ marketplaces: [] }), "mcpServerStatus/list": () => ({ data: [], nextCursor: null }),
};
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (!method && asked.has(id)) { asked.get(id)(result); asked.delete(id); }
  if (id === undefined || !method) continue;
  try { if (!methods[method]) throw { code: -32601, message: `unknown method ${method}` }; send({ id, result: methods[method](params ?? {}) }); }
  catch (error) { send({ id, error: { code: error.code ?? -32603, message: String(error.message ?? error) } }); }
}
process.exit(0);
