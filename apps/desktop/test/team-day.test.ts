/** 团队 · 今天 (canvas board 84): from the service's scheduling events to the bars of one agent. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ownSessionNoted } from "@evoloop/contracts/own-session-store";
import type { SchedEvent } from "@evoloop/contracts/work-board";
import { ServiceError, UnreachableError, type Api } from "../src/main/api";
import { maxDayPages, readTeamDay } from "../src/main/team-day";
import { axisOf, hoursOf, seenTo, stretchesOf, tasksOf, withEvents, type DayTurn, type Standing } from "../src/shared/team-day";
import { vendorOf } from "../src/shared/team";

const zone = "Asia/Shanghai", projectId = randomUUID();
/** `9:05` of the day the tests are about. */
const at = (time: string, day = 15) => { const [hour, minute, second = "0"] = time.split(":"); return new Date(Date.UTC(2026, 0, day, Number(hour) - 8, Number(minute), Number(second))).toISOString(); };
const ms = (time: string) => Date.parse(at(time)), start = at("0:00");
let seq = 0;
const event = (time: string, kind: string, subject: [kind: string, id: string], prior: string | null, next: string | null, more: Partial<SchedEvent> & { title?: string } = {}): SchedEvent =>
  ({ seq: ++seq, at: at(time), category: kind.startsWith("task") ? "task" : "message", kind, from: null, to: null, sessionId: "s1", taskId: null, prior, next, ...more,
    subject: { kind: subject[0] as "run", id: subject[1], title: more.title ?? null, link: null } });
const run = (id: string, from: string, to: string | null, taskId: string, more: object = {}, end = "completed") => [
  event(from, "task.run_requested", ["run", id], null, "requested", { taskId, title: taskId, ...more }), event(from, "task.run_started", ["run", id], "dispatching", "running", { taskId, title: taskId, ...more }),
  ...to ? [event(to, "task.run_ended", ["run", id], "running", end, { taskId, title: taskId, ...more })] : []];
const words = (id: string, from: string, to: string | null, more: object = {}, end = "replied") => [
  event(from, "message.queued", ["message", id], null, "queued", more), event(from, "message.processing", ["message", id], "queued", "processing", more),
  ...to ? [event(to, `message.${end}`, ["message", id], "processing", end, more)] : []];
const turnsOf = (...events: SchedEvent[]) => withEvents([], events, start);
const spans = (turns: DayTurn[]) => turns.map(turn => [turn.id, turn.from, turn.to]);
const standing = (now: string, more: Partial<Standing> = {}): Standing => ({ start: Date.parse(start), at: ms(now), whole: true, works: () => true, ...more });
const clock = (value: number) => new Date(value + 8 * 3_600_000).toISOString().slice(11, 16);
const drawn = (turns: DayTurn[], how: Standing) => stretchesOf(turns, how).map(bar => `${clock(bar.from)}-${clock(bar.to)} ${bar.look} ${bar.taskId ?? "-"}`);

test("a Turn is from where it began to where it ended: of a Run, of words that waited, and of words said straight in", () => {
  assert.deepEqual(spans(turnsOf(...run("r", "9:00", "9:30", "t"), ...words("m", "10:00", "10:05"),
    // Said straight in: its beginning is told of the input, its end of the message with the same id.
    event("11:00", "message.started", ["input", "d"], null, "accepted"), event("11:01", "message.replied", ["message", "d"], "processing", "replied"))),
  [["r", at("9:00"), at("9:30")], ["m", at("10:00"), at("10:05")], ["d", at("11:00"), at("11:01")]]);
});

test("words put into a Turn that goes on, words that only wait, and a Run that never began are no Turns", () => {
  const turns = turnsOf(event("9:00", "message.inserted", ["input", "i"], null, "accepted"), event("9:01", "message.queued", ["message", "q"], null, "queued"), event("9:02", "message.cancelled", ["message", "q"], "queued", "cancelled"),
    event("9:03", "task.run_requested", ["run", "r"], null, "requested", { taskId: "t" }), event("9:04", "task.run_ended", ["run", "r"], "requested", "failed", { taskId: "t" }),
    event("9:05", "task.run_requested", ["run", "w"], null, "requested", { taskId: "u" }));
  assert.deepEqual(drawn(turns, standing("10:00")), []);
  assert.equal(tasksOf(turns), 0, "a Task nobody has begun was not worked on");
});

test("what began before midnight begins with the day, also when its beginning is not known here", () => {
  const ended = turnsOf(event("0:40", "task.run_ended", ["run", "r"], "running", "completed", { taskId: "t" }));
  assert.deepEqual(drawn(ended, standing("9:00")), ["00:00-00:40 done t"]);
  const carried: DayTurn = { id: "r", sessionId: "s1", from: at("22:00", 14), to: null, last: at("8:00"), taskId: "t", title: "t" };
  assert.deepEqual(drawn([carried], standing("9:00")), ["00:00-09:00 now t"]);
  assert.deepEqual(spans(withEvents([carried], [event("8:30", "task.run_ended", ["run", "r"], "running", "completed", { taskId: "t" })], start)), [["r", at("22:00", 14), at("8:30")]]);
});

test("a Turn whose end was never told goes up to now only while its agent works; else to the last that was told of it", () => {
  const turns = turnsOf(...run("r", "9:00", null, "t"));
  assert.deepEqual(drawn(turns, standing("12:00")), ["09:00-12:00 now t"]);
  assert.deepEqual(drawn(turns, standing("12:00", { works: () => false })), ["09:00-09:00 done t"]);
  // Not known how it went: it is drawn to where that began, also when it is settled hours later.
  const lost = turnsOf(...run("r", "9:00", "9:20", "t", {}, "unknown"));
  assert.deepEqual(drawn(lost, standing("12:00")), ["09:00-09:20 done t"]);
  assert.deepEqual(drawn(withEvents(lost, [event("11:00", "task.run_ended", ["run", "r"], "unknown", "failed", { taskId: "t" })], start), standing("12:00")), ["09:00-09:20 done t"]);
  assert.deepEqual(drawn(withEvents(lost, [event("9:25", "task.run_started", ["run", "r"], "unknown", "running", { taskId: "t" })], start), standing("12:00")), ["09:00-12:00 now t"]);
});

test("words the model had no room for are put back and tried again later: nobody was at them in between", () => {
  const turns = turnsOf(...words("m", "9:00", null), event("9:01", "message.queued", ["message", "m"], "processing", "queued"),
    event("11:00", "message.processing", ["message", "m"], "queued", "processing"), event("11:05", "message.replied", ["message", "m"], "processing", "replied"));
  assert.deepEqual(drawn(turns, standing("12:00")), ["09:00-09:01 done -", "11:00-11:05 done -"]);
});

test("the service restarted while a Run was being started: it begins when it is known to go on, not with the day", () => {
  const asked = [event("10:00", "task.run_requested", ["run", "r"], null, "requested", { taskId: "t" }), event("10:01", "task.run_ended", ["run", "r"], "dispatching", "unknown", { taskId: "t" })];
  const on = event("10:03", "task.run_started", ["run", "r"], "unknown", "running", { taskId: "t" });
  assert.deepEqual(drawn(turnsOf(...asked), standing("12:00")), []);
  assert.deepEqual(drawn(turnsOf(...asked, on), standing("12:00")), ["10:03-12:00 now t"]);
  assert.deepEqual(drawn(turnsOf(on), standing("12:00")), ["00:00-12:00 now t"], "nothing of it today before that: it is from before the day");
  // Asked for the evening before: the same, whether the day is read from its beginning now or the board named it first.
  const board: DayTurn = { id: "r", sessionId: "s1", from: at("22:00", 14), to: null, last: at("8:00"), taskId: "t", title: "t" };
  for (const held of [[], [board], [{ ...board, waits: true as const }]]) {
    assert.deepEqual(drawn(withEvents(held, [asked[1]!, on], start), standing("12:00")), ["10:03-12:00 now t"]);
    assert.deepEqual(drawn(withEvents(held, [asked[1]!, on, event("10:30", "task.run_ended", ["run", "r"], "running", "completed", { taskId: "t" })], start), standing("12:00")), ["10:03-10:30 done t"]);
  }
  // It turns out hours later to have been done: how long it took nobody knows, and the hours until then are not said to be work.
  const done = turnsOf(...asked, event("13:00", "task.run_ended", ["run", "r"], "unknown", "completed", { taskId: "t" }));
  assert.deepEqual([drawn(done, standing("14:00")), tasksOf(done)], [["10:01-10:01 done t"], 1]);
});

test("read to the half only: what has no end is drawn to the last that was told of it, and a stop still goes up to now", () => {
  const turns = turnsOf(...run("r", "9:00", null, "t"), ...words("m", "9:30", null, { sessionId: "s2" }));
  assert.deepEqual(drawn(turns, standing("12:00", { whole: false })), ["09:00-09:00 done t", "09:30-09:30 done -"]);
  assert.deepEqual(drawn(turns, standing("12:00", { whole: false, stopped: { since: ms("11:36") } })), ["09:00-09:00 done t", "09:30-09:30 done -", "11:36-12:00 stopped -"]);
});

test("the same Task taken up again within two minutes is one bar, and so are words in quick succession; a Turn of a second is still there", () => {
  const turns = turnsOf(...run("a", "9:00", "9:10", "t"), ...run("b", "9:11:30", "9:20", "t"), ...run("c", "9:21", "9:30", "u"), ...run("d", "9:32", "9:40", "u"),
    ...words("e", "10:00", "10:00:01"), ...words("f", "10:01", "10:02"), ...words("g", "11:00", "11:00:01"));
  assert.deepEqual(drawn(turns, standing("12:00")), ["09:00-09:20 done t", "09:21-09:30 done u", "09:32-09:40 done u", "10:00-10:02 done -", "11:00-11:00 done -"]);
  assert.equal(tasksOf(turns), 2);
});

test("two Sessions of one agent at once: one row, nothing over another, and a word does not hide a Task", () => {
  const second = { sessionId: "s2" };
  assert.deepEqual(drawn(turnsOf(...run("a", "9:00", "11:00", "t"), ...words("m", "9:30", "9:40", second), ...words("n", "10:50", "11:20", second)), standing("12:00")), ["09:00-11:00 done t", "11:00-11:20 done -"]);
  assert.deepEqual(drawn(turnsOf(...run("a", "9:00", "11:00", "t"), ...run("b", "9:30", "9:40", "u", second)), standing("12:00")), ["09:00-09:30 done t", "09:30-09:40 done u", "09:40-11:00 done t"]);
  assert.deepEqual(drawn(turnsOf(...words("m", "9:00", "10:00"), ...run("a", "9:20", "9:40", "t", second)), standing("12:00")), ["09:00-09:20 done -", "09:20-09:40 done t", "09:40-10:00 done -"]);
});

test("waiting for the person and standing still are drawn from when they began", () => {
  const busy = turnsOf(...run("a", "9:00", null, "t"));
  assert.deepEqual(drawn(busy, standing("12:00", { asks: { since: ms("11:00"), holds: true } })), ["09:00-11:00 done t", "11:00-12:00 waits -"], "what came before it is over");
  // A decision asked for holds nobody up: at work on something else, that is what is drawn.
  assert.deepEqual(drawn(busy, standing("12:00", { asks: { since: ms("11:00"), holds: false } })), ["09:00-12:00 now t"]);
  const done = turnsOf(...run("a", "9:00", "11:30", "t"));
  assert.deepEqual(drawn(done, standing("12:00", { asks: { since: ms("11:00"), holds: false } })), ["09:00-11:30 done t", "11:30-12:00 waits -"]);
  assert.deepEqual(drawn(turnsOf(...run("a", "9:00", "11:00", "t", {}, "failed")), standing("12:00", { works: () => false, stopped: { since: ms("11:00") } })), ["09:00-11:00 done t", "11:00-12:00 stopped -"]);
  const yesterday = Date.parse(at("20:00", 14)), [bar] = stretchesOf([], standing("12:00", { works: () => false, stopped: { since: yesterday } }));
  assert.deepEqual([clock(bar!.from), clock(bar!.to), bar!.look, bar!.began], ["00:00", "12:00", "stopped", yesterday], "stopped yesterday: drawn since the day began, and it is known since when");
});

test("what is being done about a stop is what was written on its Task since it stopped", () => {
  const wrote = { actionTaken: "已让它先清旧的测试库。清完再起。\n细节另写。", nextCheckAt: at("15:00"), publication: null, actorId: "lead", updatedAt: at("12:40") };
  assert.deepEqual(seenTo(wrote, at("12:36")), { by: "lead", what: "已让它先清旧的测试库", again: at("15:00"), whole: wrote.actionTaken });
  assert.deepEqual(["先清旧的测试库。", "先清旧的测试库", " 先清旧的测试库。\n", "先别放行！等我确认磁盘。", "处理办法：\n1. 先看日志"].map(actionTaken => { const seen = seenTo({ ...wrote, actionTaken }, at("12:36"))!; return [seen.what, seen.whole]; }),
    [["先清旧的测试库", undefined], ["先清旧的测试库", undefined], ["先清旧的测试库", undefined], ["先别放行！", "先别放行！等我确认磁盘。"], ["处理办法：", "处理办法：\n1. 先看日志"]], "all of it only where the first sentence is not all");
  assert.equal(seenTo({ ...wrote, updatedAt: at("12:30") }, at("12:36")), null, "written before it stopped");
  assert.equal(seenTo(wrote, null), null, "it is not known when it stopped");
  assert.equal(seenTo({ ...wrote, publication: { publishedAt: at("12:39"), publicationRef: "x" } }, at("12:36")), null, "the words are from before the publication");
  assert.deepEqual(seenTo({ ...wrote, reason: ownSessionNoted }, at("12:36"))?.again, null, "written by the service: the lead said nothing of when they look at it again");
  assert.deepEqual([seenTo(wrote, at("12:36"))?.noted, seenTo({ ...wrote, reason: ownSessionNoted }, at("12:36"))?.noted], [undefined, true]);
  assert.equal(seenTo({ ...wrote, reason: ownSessionNoted, actionTaken: "PR 已经合了，任务还没交付好，等组长收。" }, at("12:36"))?.what, "PR 已经合了，任务还没交付好，等统筹收", "written by an earlier service: said as it is said now");
  assert.equal(seenTo(null, at("12:36")), null); assert.equal(seenTo(undefined, at("12:36")), null);
});

test("the hours begin with the one in which the first was at something, and are as many as fit", () => {
  const rows = [stretchesOf(turnsOf(...run("a", "9:12", "10:00", "t")), standing("14:42")), stretchesOf([], standing("14:42", { stopped: { since: ms("3:00") } }))];
  const axis = axisOf(rows, Date.parse(start), ms("14:42"));
  assert.deepEqual([clock(axis.from), clock(axis.to)], ["09:00", "14:42"]);
  const texts = (width: number, room = 50) => hoursOf(axis, width, room, zone).map(hour => hour.text);
  assert.deepEqual(texts(600), ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"]);
  assert.deepEqual(texts(300), ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00"].slice(0, 6));
  assert.deepEqual(texts(150), ["09:00", "11:00", "13:00"]);
  assert.deepEqual(texts(40), ["09:00"]);
  // Nobody has begun: the hour it is.
  assert.equal(clock(axisOf([[]], Date.parse(start), ms("14:42")).from), "14:00");
});

test("whose model it is: by the name of the model, not by the engine it runs in", () => {
  const vendor = (provider: "codex" | "claude", model: string | null) => vendorOf({ provider, model });
  assert.deepEqual([vendor("codex", "gpt-5.6"), vendor("claude", "claude-opus-5-6"), vendor("claude", "opus"), vendor("claude", "kimi-k2"), vendor("claude", "deepseek-v4"), vendor("claude", "glm-5"), vendor("codex", null), vendor("claude", null)],
    ["ChatGPT", "Claude", "Claude", "Kimi", "DeepSeek", "glm-5", "ChatGPT", "Claude"]);
});

/** Pages events as the service does: by category, from a time, behind a position. */
function service(events: SchedEvent[], more: (path: string, url: URL) => unknown = () => undefined) {
  const asked: URL[] = [];
  const api = { read: async (path: string) => {
    const url = new URL(path, "http://service"), rest = url.pathname.split(projectId)[1]!; asked.push(url);
    const other = more(rest, url); if (other !== undefined) return other;
    if (rest === "/work-board") return { projectId, observedAt: at("9:00"), eventSeq: 0, sessions: [{ sessionId: "s1", roleId: "role-1", current: null }] };
    if (rest === "/seats") return [];
    if (rest !== "/work-board/events") throw new ServiceError(404, "NOT_FOUND", rest);
    const after = Number(url.searchParams.get("after") ?? 0), rows = events.filter(item => item.category === url.searchParams.get("category") && item.at >= url.searchParams.get("from")! && item.seq > after), page = rows.slice(0, 500);
    return { items: page, cursor: page.at(-1)?.seq ?? Math.max(after, seq), head: seq, resetRequired: false, more: rows.length > page.length };
  } } as unknown as Api;
  const events_ = () => asked.filter(url => url.pathname.endsWith("/events"));
  return { api, asked, events: events_ };
}
const now = new Date(at("12:00"));

test("a day of 700 Turns is read to its end once, and then only what is new", async () => {
  const events = Array.from({ length: 700 }, (_, n) => words(`m${n}`, `9:${String(n % 60).padStart(2, "0")}`, `10:${String(n % 60).padStart(2, "0")}`)).flat().map((item, n) => ({ ...item, seq: n + 1 })); seq = events.length;
  const from = service(events), first = await readTeamDay(from.api, projectId, zone, null, now);
  assert.deepEqual([first.turns.length, first.whole, first.day, first.zone], [700, true, "2026-01-15", zone]);
  assert.equal(from.events().length, 5 + 1, "2100 events of messages in five pages, none of Tasks in one");
  assert.equal(from.events()[0]!.searchParams.get("from"), start);
  events.push(...run("r", "11:30", null, "t")); from.asked.length = 0;
  const second = await readTeamDay(from.api, projectId, zone, first, now);
  assert.equal(second.turns.length, 701);
  assert.deepEqual(from.asked.map(url => url.pathname.split(projectId)[1]), ["/work-board/events", "/work-board/events"]);
});

test("the day turned, or is counted in another zone: it is begun anew, and what went on over midnight is taken from the board", async () => {
  const began = at("23:00", 14), board = { projectId, observedAt: at("0:10"), eventSeq: 0, sessions: [{ sessionId: "s1", roleId: "role-1", current: { kind: "run", id: "r", taskId: "t", taskTitle: "跨零点的活", startedAt: began } }] };
  const from = service([], path => path === "/work-board" ? board : path === "/runtime/runs/r" ? { id: "r", state: "running" } : undefined), early = new Date(at("0:10"));
  const before = { day: "2026-01-14", zone, turns: [{ id: "old", sessionId: "s1", from: at("10:00", 14), to: at("11:00", 14), last: at("11:00", 14), taskId: null, title: null }], said: [], owners: {}, after: { task: 9, message: 9 }, whole: true };
  const day = await readTeamDay(from.api, projectId, zone, before, early);
  assert.deepEqual(day.turns.map(turn => [turn.id, turn.title, turn.from]), [["r", "跨零点的活", began]]);
  assert.ok(from.events().every(url => !url.searchParams.has("after")));
  assert.equal((await readTeamDay(from.api, projectId, "America/Los_Angeles", day, early)).day, "2026-01-14");
});

test("what the board has from before midnight is drawn only when it is really going on, and one that began today begins then", async () => {
  const ids = ["held", "starting", "on", "lost", "later"], states: Record<string, string> = { held: "requested", starting: "dispatching", on: "running", lost: "unknown", later: "running" };
  const board = { projectId, observedAt: at("11:00"), eventSeq: 0, sessions: [...ids.map(id => ({ sessionId: `s-${id}`, roleId: "role-1", current: { kind: "run", id, taskId: id, taskTitle: id, startedAt: at("20:00", 14) } })),
    ...["said", "gone", "stuck"].map(id => ({ sessionId: `s-${id}`, roleId: "role-1", current: { kind: "message", id, taskId: null, taskTitle: null, startedAt: at("23:50", 14) } }))] };
  const from = service([event("10:00", "task.run_started", ["run", "later"], "dispatching", "running", { taskId: "later", sessionId: "s-later" })], path => {
    const [, kind, id = ""] = /^\/(runtime\/runs|session-messages)\/(.+)$/.exec(path) ?? [];
    if (id === "gone") throw new ServiceError(404, "NOT_FOUND", id);
    return path === "/work-board" ? board : kind === "runtime/runs" ? { id, state: states[id] } : kind ? { message: { id, state: id === "said" ? "processing" : "unknown" }, processing: null } : undefined;
  });
  const { turns } = await readTeamDay(from.api, projectId, zone, null, new Date(at("11:00")));
  assert.deepEqual(turns.flatMap(turn => drawn([turn], standing("11:00"))).sort(), ["00:00-11:00 now -", "00:00-11:00 now on", "10:00-11:00 now later"]);
  assert.equal(tasksOf(turns), 2, "one that has not begun is no work of today");
  // Begun after that: from then on.
  const begun = withEvents(turns, [event("11:30", "task.run_started", ["run", "held"], "dispatching", "running", { taskId: "held", sessionId: "s-held" })], start).find(turn => turn.id === "held")!;
  assert.deepEqual([begun.from, begun.waits], [at("11:30"), undefined]);
});

test("whose a Session was cannot be read now: the day is not said to be whole, and that is asked for again", async () => {
  let broken = true;
  const from = service(words("m", "9:00", "9:05"), path => { if (broken && path === "/seats") throw new UnreachableError("断了"); return undefined; });
  const first = await readTeamDay(from.api, projectId, zone, null, now);
  assert.deepEqual([first.whole, first.owners], [false, {}]);
  broken = false;
  const second = await readTeamDay(from.api, projectId, zone, first, now);
  assert.deepEqual([second.whole, "s1" in second.owners, second.turns.length], [true, true, 1]);
});

test("broken off half way: what came is kept and said not to be the whole, and the next reading goes on behind it", async () => {
  const events = Array.from({ length: 400 }, (_, n) => words(`m${n}`, "9:00", "9:01")).flat().map((item, n) => ({ ...item, seq: n + 1 })); seq = events.length;
  let broken = true;
  const from = service(events, (path, url) => { if (broken && path === "/work-board/events" && url.searchParams.get("after") === "1000") throw new UnreachableError("断了"); return undefined; });
  const half = await readTeamDay(from.api, projectId, zone, null, now);
  assert.deepEqual([half.whole, half.after.message], [false, 1000]);
  broken = false; from.asked.length = 0;
  const rest = await readTeamDay(from.api, projectId, zone, half, now);
  assert.deepEqual([rest.whole, rest.turns.length, rest.turns.every(turn => turn.to !== null)], [true, 400, true]);
  assert.deepEqual(from.events().map(url => url.searchParams.get("after")).sort(), ["1000", "1200"]);
  // Nothing came at all: the reading failed, and what was here before stays as it was.
  await assert.rejects(readTeamDay(service([], path => { if (path === "/work-board/events") throw new UnreachableError("断了"); return undefined; }).api, projectId, zone, rest, now), UnreachableError);
});

test("more than is read at once is said not to be the whole", async () => {
  let page = 0;
  const day = await readTeamDay(service([], (path, url) => path === "/work-board/events" && url.searchParams.get("category") === "message" ? { items: words(`m${page}`, "9:00", "9:01"), cursor: ++page, head: 99_999, resetRequired: false, more: true } : undefined).api, projectId, zone, null, now);
  assert.deepEqual([page, day.whole, day.after.message], [maxDayPages, false, maxDayPages]);
});

test("a Session that was changed for another keeps its row: by its seat, or by the role of one that has none", async () => {
  const events = [...words("a", "9:00", "9:05", { sessionId: "old" }), ...words("b", "9:10", "9:15", { sessionId: "now" }), ...words("c", "9:20", "9:25", { sessionId: "lone" }), ...words("d", "9:30", "9:35", { sessionId: "gone" })];
  const seats = [{ seatId: "seat-1", roleId: "dev", current: { sessionId: "other" } }, { seatId: "seat-2", roleId: "dev", current: { sessionId: "now" } }];
  const from = service(events, path => path === "/seats" ? seats : path === "/seats/seat-1" ? { segments: [{ sessionKey: "owned:other" }] } : path === "/seats/seat-2" ? { segments: [{ sessionKey: "owned:now" }, { sessionKey: "owned:old" }] }
    : path === "/session-work/owned%3Aold" ? { session: { roles: [{ id: "dev" }] } } : path === "/session-work/owned%3Alone" ? { session: { roles: [{ id: "one" }] } } : undefined);
  const day = await readTeamDay(from.api, projectId, zone, null, now);
  assert.deepEqual(day.owners, { old: "seat-2", now: "seat-2", lone: "one", gone: null });
  from.asked.length = 0;
  await readTeamDay(from.api, projectId, zone, day, now);
  assert.ok(from.asked.every(url => url.pathname.endsWith("/events")), "asked once a day, also of one that nobody knows");
});

test("a service that refuses is not read as an empty day", async () => {
  const refuse = (status: number) => readTeamDay(service([], path => { if (path === "/work-board/events") throw new ServiceError(status, "X", "x"); return undefined; }).api, projectId, zone, null, now);
  for (const status of [401, 403, 404]) await assert.rejects(refuse(status), (error: ServiceError) => error.status === status);
});

test("the messages of the day are kept with who sent them, whose Session it was is found out for those as well, and a copy without them is read anew", async () => {
  const sent = (id: string, time: string, from: string | null, sessionId: string): SchedEvent => ({ ...words(id, time, null)[0]!, kind: "message.queued", at: at(time), from, sessionId, next: "queued" });
  const from = service([sent("m1", "9:01", "as-1", "s1"), sent("m2", "9:02", "as-2", "s-late"), sent("m3", "9:03", null, "s1")].map((item, n) => ({ ...item, seq: n + 1 }))); seq = 3;
  const first = await readTeamDay(from.api, projectId, zone, null, now);
  assert.deepEqual(first.said.map(one => [one.id, one.from, one.sessionId]), [["m1", "as-1", "s1"], ["m2", "as-2", "s-late"]]); assert.equal("s-late" in first.owners, true);
  from.asked.length = 0; const { said: _, ...old } = first;
  assert.equal((await readTeamDay(from.api, projectId, zone, old as typeof first, now)).said.length, 2); assert.ok(from.events().every(url => !url.searchParams.has("after")));
});
