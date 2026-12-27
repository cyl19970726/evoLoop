// How often something happened before a change and after it: what is counted, who may ask, and what each asker may open. All names and times are made up.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AuthConfig, Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { NumbersTooSlow, type DeliveryJudged, type GroupTalk, type NumbersReads, type NumbersWindow, type WorkRecorded, type WorkStep } from "@evoloop/adapter-postgres/numbers";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../src/configuration-sections.js";
import { groupsSignedBy, numbersAccess, numbersReaderProblems, ownPeople, projectsNamingReaders, whoStopped, type NumbersSettings, type StoppedBy } from "../src/numbers/access.js";
import { firstReplies, stretchesOf, type OwnPeople } from "../src/numbers/first-reply.js";
import { numbers, SHOWN, windowsOf, type NumbersDeps, type NumbersQuery } from "../src/numbers/service.js";
import { inHand, stalledWork } from "../src/numbers/work.js";
import { buildServer } from "../src/server.js";

const projectId = randomUUID(), now = "2026-12-20T00:00:00.000Z";
const day = (n: number, hour = 0) => `2026-12-${String(n).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`;
/** Before: 12-01 to 12-09. After: 12-12 to 12-20. */
const asked = { installed: day(9), checked: day(12) };
const reader: Principal = { actorId: "reader", projectIds: [projectId], permissions: ["task", "session"] };

// ---- the two stretches ----

test("before is as long as after, ends where it was installed, and what lies between counts for neither", () => {
  assert.deepEqual(windowsOf(asked, now), { before: { from: day(1), to: day(9) }, after: { from: day(12), to: day(20) } });
  const long = windowsOf({ installed: "2026-06-01T08:00:00+08:00", checked: "2026-06-01T08:00:00+08:00" }, now);
  assert.deepEqual(long.after, { from: "2026-06-01T00:00:00.000Z", to: "2026-08-30T00:00:00.000Z" }, "ninety days at most");
  assert.deepEqual(long.before, { from: "2026-03-03T00:00:00.000Z", to: "2026-06-01T00:00:00.000Z" });
  assert.throws(() => windowsOf({ installed: day(12), checked: day(9) }, now), /不能早于/);
  assert.throws(() => windowsOf({ installed: day(12), checked: now }, now), /还没到/);
});

// ---- in whose hands ----

const task = "task-a", session = "session-a", other = "session-b";
type To = Extract<WorkStep, { to: string }>["kind"];
const step = (kind: WorkStep["kind"], at: string, to = session, taskId = task) =>
  ({ taskId, at, kind, ...((["lined", "dispatched", "refused", "unlined", "released"] as To[]).includes(kind as To) ? { to, session: !to.includes(":") } : {}) }) as WorkStep;
const after: NumbersWindow = { from: day(12), to: day(20) }, before: NumbersWindow = { from: day(1), to: day(9) };

test("a Task is sent out again only when nobody has it or somebody else gets it", () => {
  const at = (...steps: WorkStep[]) => inHand(steps).sent.map(one => one.at);
  assert.deepEqual(at(step("lined", day(12)), step("dispatched", day(13)), step("dispatched", day(14))), [day(12)], "its place in the line, the assignment and a started Run are the same sending");
  assert.deepEqual(at(step("dispatched", day(12)), step("dispatched", day(13), other)), [day(12), day(13)], "somebody else");
  assert.deepEqual(at(step("dispatched", day(12), "outside:a"), step("dispatched", day(13), "outside:b")), [day(12), day(13)], "somebody else outside");
  assert.deepEqual(at(step("dispatched", day(12)), step("released", day(13)), step("dispatched", day(14))), [day(12), day(14)]);
  assert.deepEqual(at(step("dispatched", day(12)), step("delivered", day(13)), step("sentBack", day(14)), step("dispatched", day(15))), [day(12)], "sent back it is in the same hands");
  assert.deepEqual(at(step("dispatched", day(12)), step("delivered", day(13)), step("dispatched", day(15))), [day(12), day(15)], "handed in, and sent out once more");
  assert.deepEqual(at(step("dispatched", day(15)), step("dispatched", day(12))), [day(12)], "in the order of time, however they come");
  assert.deepEqual(at(step("dispatched", day(12)), step("delivered", day(14)), step("dispatched", day(14))), [day(12)], "a Run and what it delivered in one moment");
  // What sends it back puts it in the line as well, in one moment: the ordinary way of doing it over.
  assert.deepEqual(at(step("dispatched", day(5)), step("delivered", day(7)), step("lined", day(13)), step("sentBack", day(13))), [day(5)]);
  assert.deepEqual(at(step("dispatched", day(5)), step("delivered", day(7)), step("lined", day(13), other), step("sentBack", day(13))), [day(5), day(13)], "to somebody else");
  // A start that was refused before there was a Run sends out what nobody has.
  assert.deepEqual(at(step("refused", day(12)), step("refused", day(13)), step("dispatched", day(14))), [day(12)]);
  assert.deepEqual(at(step("dispatched", day(12)), step("refused", day(13), other)), [day(12)], "and takes nothing from who has it");
});

test("from when until when it is in a hand", () => {
  const spans = (...steps: WorkStep[]) => inHand(steps).held.map(one => [one.to, one.from, one.until]);
  assert.deepEqual(spans(step("lined", day(12)), step("unlined", day(13))), [[session, day(12), day(13)]], "taken out of the line");
  assert.deepEqual(spans(step("lined", day(12)), step("dispatched", day(13)), step("unlined", day(14))), [[session, day(12), null]], "still assigned");
  assert.deepEqual(spans(step("dispatched", day(12)), step("lined", day(13)), step("unlined", day(14))), [[session, day(12), null]], "and so it is when that came first");
  assert.deepEqual(spans(step("lined", day(12)), step("dispatched", day(13)), step("released", day(14))), [[session, day(12), day(14)]], "given back");
  assert.deepEqual(spans(step("dispatched", day(12)), step("dispatched", day(13), other), step("released", day(13))), [[session, day(12), day(13)], [other, day(13), null]], "taken from the one, not from the other");
  assert.deepEqual(spans(step("dispatched", day(12)), step("delivered", day(13)), step("sentBack", day(15))), [[session, day(12), day(13)], [session, day(15), null]]);
  assert.deepEqual(spans(step("dispatched", day(12)), step("closed", day(13)), step("sentBack", day(14))), [[session, day(12), day(13)]], "nobody has it after it was closed");
  assert.deepEqual(spans(step("dispatched", day(12)), step("released", day(13)), step("sentBack", day(14))), [[session, day(12), day(13)]], "nor after a release");
  assert.deepEqual(spans(step("dispatched", day(12)), step("delivered", day(13)), step("released", day(14)), step("sentBack", day(15))), [[session, day(12), day(13)]]);
  // What somebody else delivered before is sent back while this one has it: it stays where it is.
  assert.deepEqual(spans(step("dispatched", day(12)), step("delivered", day(13)), step("dispatched", day(14), other), step("sentBack", day(15))), [[session, day(12), day(13)], [other, day(14), null]]);
});

// ---- standing still ----

type Turn = WorkRecorded["turns"][number]; type Stall = WorkRecorded["stalls"][number];
/** Ran, and ended as `state`; without an end it runs. */
const turn = (id: string, from: string, until: string | null, more: Partial<Turn> = {}): Turn => ({ id, sessionId: session, taskId: task, from, until, state: until ? "failed" : "running", category: null, begun: true, since: from, ...more });
const stall = (from: string, until: string | null, more: Partial<Stall> = {}): Stall => ({ sessionId: session, cause: "recovery_blocked", from, until, sourceId: "turn-1", nextTaskId: null, ...more });
const waits = (from: string, until: string | null, more: Partial<Stall> = {}) => stall(from, until, { cause: "queue_overdue", sourceId: "message-1", ...more });
const stop = (by: string, at: string, more: Partial<WorkRecorded["stops"][number]> = {}) => ({ turnId: "turn-1", sessionId: session, taskId: task, by, at, expected: false, ...more });
const stopper = (actorId: string): StoppedBy => actorId === "owner" || actorId === "leader" ? "hand" : actorId === "another-agent" ? "agent" : "unknown";
const nothing = { stalls: [], turns: [], stops: [], holds: [], opened: [], startFailures: [] };
const work = (steps: WorkStep[], more: Partial<WorkRecorded> = {}, window = after) => stalledWork({ steps, ...nothing, ...more }, window, now, stopper);
const minute = (n: number, on = 13) => `2026-12-${on}T${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}:00.000Z`;
/** Which Tasks stood, why and how often, and how often it was none of them. */
const said = (found: ReturnType<typeof work>) => [found.hits.map(hit => [hit.taskId, ...hit.causes, hit.times]), found.idle];
const four = ["task-a", "task-b", "task-c", "task-d"].map(taskId => step("lined", day(12), session, taskId));

test("a Session that stands still stands at one Task: the one its Turn was for, not the others it has", () => {
  const found = work(four, { turns: [turn("turn-1", day(12), day(13), { category: "quota_exhausted" })], stalls: [stall(day(13), null)] });
  assert.deepEqual([found.of, found.idle, found.hits], [4, 0, [{ taskId: task, at: day(12), sessionId: session, causes: ["quota_exhausted"], times: 1, open: true }]]);
  // Which one cannot be told, or it is none of those in its hands: beside, and nobody guesses.
  for (const [name, turns, stalls] of [["no Turn", [], [stall(day(13), null)]], ["another Turn", [turn("turn-7", day(12), day(13))], [stall(day(13), null)]], ["a Turn for no Task", [turn("turn-1", day(12), day(13), { taskId: null })], [stall(day(13), null)]],
    ["somebody else's Task", [turn("turn-1", day(12), day(13), { taskId: "task-z" })], [stall(day(13), null)]]] as const)
    assert.deepEqual([work(four, { turns: [...turns], stalls: [...stalls] }).hits.length, name], [0, name]);
  assert.deepEqual([work(four, { stalls: [stall(day(13), null)] }).idle, work(four, { stalls: [stall(day(11), null)] }).idle], [1, 0], "in the window it began in");
  assert.deepEqual(said(work([step("dispatched", day(12), other)], { turns: [turn("turn-1", day(12), day(13))], stalls: [stall(day(13), null)] })), [[], 1], "another Session has it");
  // Closed at something that cannot be told it is not at what waits, until it is open again.
  assert.deepEqual([null, minute(30)].map(until => said(work(four, { stalls: [stall(minute(0), until), waits(minute(0), minute(60), { nextTaskId: "task-b" })] }))), [[[], 1], [[["task-b", "not_started", 1]], 1]]);
});

test("why it stood: what the Turn failed on, that its end is not known, or that nothing says why", () => {
  const why = (more: Partial<Turn>, cause = "recovery_blocked") => said(work([step("dispatched", day(12))], { turns: [turn("turn-1", day(12), day(13), more)], stalls: [stall(day(13), null, { cause })] }));
  assert.deepEqual([why({ category: "authentication_failed" }), why({ state: "unknown" }), why({ state: "unknown" }, "message_unknown"), why({}), why({ state: "interrupted" })],
    ["authentication_failed", "outcome_unknown", "outcome_unknown", "unread", "unread"].map(cause => [[[task, cause, 1]], 0]));
  // Its end was lost, then found: it stood because it was lost, whenever one asks.
  const lost = [turn("turn-1", day(12), minute(10), { state: "unknown" }), turn("turn-1", minute(60), minute(90), { state: "completed" })];
  assert.deepEqual(said(work([step("dispatched", day(12))], { turns: lost, stalls: [stall(minute(10), minute(60))] })), [[[task, "outcome_unknown", 1]], 0]);
  assert.deepEqual(said(work([step("dispatched", day(12))], { turns: lost, stalls: [waits(minute(5), minute(61))] })), [[[task, "outcome_unknown", 1]], 0]);
});

test("what the user or the Leader stopped is no fault; what an agent stopped, or nobody is known to have, is", () => {
  const stopped = (by: string, at = day(13), more: Partial<Turn> = {}) => { const { taskId = task, ...rest } = more;
    const all = work([step("dispatched", day(12))], { turns: [turn("turn-1", day(12), day(13), { taskId, ...rest })], stops: [stop(by, at, { taskId })], stalls: [stall(day(13), null)] }); return [...said(all), all.stopped]; };
  for (const by of ["owner", "leader"]) assert.deepEqual(stopped(by), [[], 0, 1]);
  assert.deepEqual(stopped("another-agent"), [[[task, "stopped", 1]], 0, 0]);
  assert.deepEqual(stopped("a-name-nobody-wrote-down"), [[[task, "unread", 1]], 0, 0], "it may have been somebody, it may not");
  assert.deepEqual(stopped("owner", day(13), { category: "quota_exhausted" }), [[[task, "quota_exhausted", 1]], 0, 1], "it failed by itself as well");
  assert.deepEqual(stopped("owner", day(14)), [[[task, "unread", 1]], 0, 1], "it stood already when it was stopped");
  assert.deepEqual(stopped("owner", day(13), { taskId: null }), [[], 0, 0], "a Turn for no Task: not beside the share either");
  // Another Turn was stopped, not the one it stands at.
  assert.deepEqual(said(work([step("dispatched", day(12))], { turns: [turn("turn-1", day(12), day(13))], stops: [stop("owner", day(12), { turnId: "turn-9" })], stalls: [stall(day(13), null)] })), [[[task, "unread", 1]], 0]);
  // Stopped, and gone on at once: nothing stood, and it is said all the same. Of work sent out before, it is not.
  assert.deepEqual([work([step("dispatched", day(12))], { stops: [stop("owner", day(13))] }).stopped, work([step("dispatched", day(5))], { stops: [stop("owner", day(13))] }).stopped], [1, 0]);
  for (const steps of [[step("dispatched", day(12), other)], [step("dispatched", day(14))], [step("dispatched", day(11)), step("released", day(12)), step("lined", day(14))], [step("dispatched", day(12)), step("delivered", day(12))]])
    assert.equal(work(steps, { stops: [stop("owner", day(13))] }).stopped, 0, "not in that hand then");
});

test("the gate that closes at a Turn is written a little before the end of that Turn", () => {
  const at = (ms: number) => new Date(Date.parse(day(13)) + ms).toISOString();
  const found = (ms: number, more: Partial<Turn>, ...stops: Array<ReturnType<typeof stop>>) => { const all = work([step("dispatched", day(12))], { turns: [turn("turn-1", day(12), at(-60_000), { state: "running", begun: false }), turn("turn-1", at(-60_000), at(ms), more)], stops, stalls: [stall(day(13), null)] });
    return [...said(all), all.stopped]; };
  for (const ms of [0, 3, 4000]) {
    assert.deepEqual(found(ms, { category: "quota_exhausted" }), [[[task, "quota_exhausted", 1]], 0, 0]);
    assert.deepEqual(found(ms, { state: "unknown" }), [[[task, "outcome_unknown", 1]], 0, 0]);
    assert.deepEqual(found(ms, { category: "quota_exhausted" }, stop("owner", at(-1000))), [[[task, "quota_exhausted", 1]], 0, 1]);
    assert.deepEqual(found(ms, { state: "interrupted" }, stop("owner", at(-1000))), [[], 0, 1]);
  }
  // Lost, found, and lost again a day later: each time it stands for what was so then.
  const again = [turn("turn-1", day(12), at(3), { state: "unknown" }), turn("turn-1", minute(60), day(14), { category: "native_failure" })];
  assert.deepEqual(said(work([step("dispatched", day(12))], { turns: again, stalls: [stall(day(13), minute(60), { cause: "message_unknown" }), stall(day(14), null)] })), [[[task, "outcome_unknown", "native_failure", 2]], 0]);
});

test("a Turn that was lost, found, and then failed by itself stands still once: the gate was closed all the while, and there is one record of it", () => {
  const found = (taskId: string | null, opened: string[], end: Partial<Turn> = { category: "quota_exhausted" }) => said(work([step("dispatched", day(12))], { opened: opened.map(at => ({ sessionId: session, at })), stalls: [stall(day(13), minute(181))],
    turns: [turn("turn-1", day(12), day(13), { taskId, state: "unknown" }), turn("turn-1", minute(5), minute(90), { taskId, ...end })] }));
  // Somebody opened it, or nobody did and the Session was closed.
  for (const opened of [[minute(180)], []]) assert.deepEqual([found(null, opened), found(task, opened)], [[[], 1], [[[task, "quota_exhausted", 1]], 0]]);
  // Found, and done after all: it stands because it was lost.
  assert.deepEqual(found(task, [], { state: "completed" }), [[[task, "outcome_unknown", 1]], 0]);
});

test("one time a Session stood is one, however many wait behind and are written down after", () => {
  // Four messages came one after the other, none could begin for an hour, then all did. Each is written down from when it came until it began.
  const ids = ["task-a", "task-b", "task-c", "task-d"], hold = { sessionId: session, category: "quota_exhausted", from: day(13), until: minute(60) };
  const queue = (about: Array<string | null>, more: Partial<WorkRecorded> = {}) => said(work(four, { holds: [hold], stalls: about.map((nextTaskId, n) => waits(minute(n), minute(61 + n * 5), { sourceId: `message-${n}`, nextTaskId })),
    turns: about.map((taskId, n) => turn(`message-${n}`, minute(60 + n * 5), minute(65 + n * 5), { taskId, state: "completed", since: minute(n) })), ...more }));
  assert.deepEqual(queue(ids), [[["task-a", "quota_exhausted", 1]], 0]);
  assert.deepEqual(queue(["task-a", null, null, null]), [[["task-a", "quota_exhausted", 1]], 0]);
  assert.deepEqual(queue([null, "task-b", "task-c", "task-d"]), [[], 1], "what came next was about no Task");
  // Nothing has begun so far: it is the one that waits by the record that is open.
  assert.deepEqual(queue(ids, { turns: [], stalls: [waits(minute(0), minute(20), { nextTaskId: "task-b" }), waits(minute(1), null, { nextTaskId: "task-c" })] }), [[["task-c", "quota_exhausted", 1]], 0]);
  // Or, when none did begin, the one that waited last.
  for (const [b, c] of [[20, 40], [40, 20]] as const) assert.deepEqual(queue(ids, { turns: [], stalls: [waits(minute(0), minute(b), { nextTaskId: "task-b" }), waits(minute(1), minute(c), { nextTaskId: "task-c" })] }), [[[b > c ? "task-b" : "task-c", "quota_exhausted", 1]], 0]);
  assert.deepEqual(queue(ids, { turns: [], stalls: [waits(minute(0), minute(30), { nextTaskId: "task-b" }), waits(minute(1), minute(8), { nextTaskId: "task-c" })] }), [[["task-b", "quota_exhausted", 1]], 0], "as long as either of them");
  // task-b was in the line before the message about task-c came, and began first.
  const began = (since: string) => queue([], { turns: [turn("message-9", minute(60), minute(65), { taskId: "task-b", state: "completed", since })], stalls: [waits(minute(5), minute(70), { nextTaskId: "task-c" })] });
  assert.deepEqual([began(minute(0)), began(minute(50))], [[[["task-b", "quota_exhausted", 1]], 0], [[["task-b", "quota_exhausted", 1]], 0]]);
  // What began first came only at the end: the other had waited.
  assert.deepEqual(began(minute(51)), [[["task-c", "quota_exhausted", 1]], 0]);
  const gone = work([step("dispatched", day(13), session, "task-d")], { stalls: [waits(day(12), minute(5)), waits(day(13), null, { nextTaskId: "task-d" })] });
  assert.deepEqual([gone.hits.map(hit => [hit.taskId, hit.times]), gone.idle], [[["task-d", 1]], 0], "as long as it was sent out");
});

test("after a Run that somebody asked to stop the Session goes on: what comes next and does not begin stands", () => {
  const after = (expected: boolean, cause: string, more: Partial<Turn> = {}, turnId = "run-a") => { const all = work(four, { turns: [turn("run-a", day(12), day(13), { state: "interrupted", ...more })], stops: [stop("owner", day(13), { turnId, expected })],
    stalls: [stall(cause === "idle_queue" ? day(13) : "2026-12-12T23:30:00.000Z", minute(180), { cause, sourceId: "message-1", nextTaskId: "task-b" })] }); return [...said(all), all.stopped]; };
  for (const cause of ["queue_overdue", "idle_queue"]) assert.deepEqual(after(true, cause), [[["task-b", "not_started", 1]], 0, 1], cause);
  // Interrupted in the middle, its Session is closed until somebody opens it: that is their doing, and nothing behind it is a fault.
  assert.deepEqual(after(false, "queue_overdue"), [[], 0, 1]);
  assert.deepEqual(after(true, "queue_overdue", { state: "unknown" }), [[], 0, 1], "asked to stop, and nobody knows whether it did");
  assert.deepEqual(after(true, "queue_overdue", {}, "run-z"), [[[task, "unread", 1]], 0, 1], "it was another that was stopped");
  // An idle Session is only written down as one while its gate is open.
  assert.deepEqual(after(false, "idle_queue"), [[["task-b", "not_started", 1]], 0, 1]);
});

test("a message that waits behind a working Session is no standing still; each stretch in which nothing ran is", () => {
  const runs = (n: number, from: string, until: string | null, more: Partial<Turn> = {}) => turn(`turn-${n}`, from, until, { state: until ? "completed" : "running", ...more });
  const found = (turns: Turn[], ...stalls: Stall[]) => said(work([step("dispatched", day(12)), step("dispatched", day(12), session, "task-b")], { turns, stalls }));
  assert.deepEqual(found([runs(1, minute(0), minute(40))], waits(minute(5), minute(41))), [[], 0], "one long Turn");
  assert.deepEqual(found([runs(1, minute(0), minute(20)), runs(2, minute(25), minute(60))], waits(minute(5), minute(61))), [[], 0], "one after the other");
  assert.deepEqual(found([runs(1, minute(0), null)], waits(minute(5), null)), [[], 0], "it runs now");
  assert.deepEqual(found([], waits(minute(5), minute(30))), [[], 1], "nothing ran, and the message is about no Task");
  assert.deepEqual(found([runs(1, minute(0), minute(10))], waits(minute(5), minute(30))), [[], 1], "nothing ran after it");
  assert.deepEqual(found([runs(1, minute(0), minute(40)), runs(2, minute(10), minute(20))], waits(minute(5), minute(41))), [[], 0], "two at once");
  assert.deepEqual(found([runs(2, minute(60), minute(90))], waits(minute(5), minute(15))), [[], 1], "what ran later says nothing");
  assert.deepEqual(found([runs(1, minute(0), minute(29), { sessionId: other })], waits(minute(5), minute(30))), [[], 1], "another Session's Turn");
  // The Turn before it failed: that is what closed the Session, and the Task it was for stands.
  assert.deepEqual(found([runs(1, minute(0), minute(10), { state: "failed", category: "native_failure" })], waits(minute(5), null)), [[[task, "native_failure", 1]], 0]);
  // One record, two stretches: first another Task did not begin, or had only just come; then its Turn ran out of quota.
  const twice = (since: string) => found([runs(2, minute(20), minute(70), { taskId: "task-b", state: "failed", category: "quota_exhausted", since })], waits(minute(0), minute(490)));
  assert.deepEqual([twice(minute(0)), twice(minute(20))], [[[["task-b", "not_started", "quota_exhausted", 2]], 0], [[["task-b", "quota_exhausted", 1]], 1]]);
});

test("a gate that closes in the middle of a stretch leaves one before it and one behind it, each with its own", () => {
  const next = turn("message-2", minute(300), minute(310), { taskId: "task-c", state: "completed", since: minute(0) });
  const stalls = [waits(minute(0), minute(100), { nextTaskId: "task-b" }), stall(minute(100), minute(200)), waits(minute(200), minute(301), { nextTaskId: "task-d" })];
  assert.deepEqual(said(work(four, { turns: [turn("turn-1", day(12), minute(0), { category: "quota_exhausted" }), next], stalls })),
    [[["task-a", "quota_exhausted", 1], ["task-b", "not_started", 1], ["task-c", "not_started", 1]], 0]);
});

test("a Task given to a Session that stands still already stands from then on", () => {
  const given = (at: string) => { const found = work([step("lined", at, session, "task-b")], { stalls: [waits(minute(0), minute(300), { nextTaskId: "task-b" })] }); return [found.hits.map(hit => hit.at), found.idle]; };
  assert.deepEqual([given(minute(20)), given(minute(295))], [[[minute(20)], 0], [[], 1]]);
});

test("a message that cannot be delivered waits for a day: the Session that works on meanwhile does not stand at what it does", () => {
  const did = [[60, 90, "task-a"], [360, 370, "task-b"], [720, 730, "task-c"], [1200, 1205, "task-a"]] as const, turns = did.map(([from, until, taskId], n) => turn(`message-${n}`, minute(from), minute(until), { taskId, state: "completed" }));
  const found = (nextTaskId: string | null) => work(four, { turns, stalls: [waits(minute(50), minute(1205), { sourceId: "message-9", nextTaskId })] });
  assert.deepEqual(said(found(null)), [[], 4], "beside, as often as the Session had nothing to do");
  assert.deepEqual(said(found("task-d")), [[["task-d", "not_started", 4]], 0], "what it is about does stand");
});

test("a Session is closed as long as its gate is; what comes next and does not begin after that is another time", () => {
  const at = (minutes: number, seconds = 0) => new Date(Date.parse(minute(0)) + (minutes * 60 + seconds) * 1000).toISOString();
  const first = (more: Partial<Turn> = {}) => turn("turn-1", day(12), minute(0), { category: "native_failure", ...more });
  // The record of the first is closed when the service next looks, seconds after the next has failed as well.
  const again = turn("turn-2", at(30, 1), at(30, 3), { taskId: "task-b", category: "authentication_failed" });
  for (const seconds of [2, 4]) {
    const stalls = [stall(minute(0), at(30, seconds)), stall(at(30, 2), minute(300), { sourceId: "turn-2" })];
    assert.deepEqual(said(work(four, { turns: [first(), again], stalls })), [[["task-a", "native_failure", 1], ["task-b", "authentication_failed", 1]], 0]);
    assert.deepEqual(said(work(four, { turns: [first({ category: null }), again], stalls, stops: [stop("owner", at(-1))] })), [[["task-b", "authentication_failed", 1]], 0]);
  }
  // Another message had waited since long before, so that is what is written down next, and not that it closed at the second.
  const written = [stall(minute(0), at(30, 5)), waits(minute(5), minute(300), { nextTaskId: "task-c" })];
  assert.deepEqual(said(work(four, { turns: [first(), again], stalls: written, opened: [{ sessionId: session, at: minute(30) }] })), [[["task-a", "native_failure", 1], ["task-b", "authentication_failed", 1]], 0]);
  // Interrupted by the owner, opened after twenty minutes, and then nothing began for hours.
  const late = turn("message-2", minute(300), minute(310), { taskId: "task-b", state: "completed", since: minute(20) });
  const opened = (stops: Array<ReturnType<typeof stop>>, more: Partial<WorkRecorded>) => said(work(four, { turns: [first({ category: null }), late], stops, ...more }));
  // The gate is written down a little before the end of the Turn.
  const shut = { stalls: [stall(at(0, -1), minute(20)), waits(minute(20), minute(300), { nextTaskId: "task-b" })] };
  assert.deepEqual(opened([stop("owner", at(-1))], shut), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(opened([], shut), [[["task-a", "unread", 1], ["task-b", "not_started", 1]], 0]);
  // Something waited already when it closed, so that is what is written down; when it was opened is known by who decided it.
  const behind = (...opened: string[]) => ({ stalls: [waits(at(-30), minute(300), { nextTaskId: "task-b" })], opened: opened.map(at => ({ sessionId: session, at })) });
  assert.deepEqual(opened([stop("owner", at(-1))], behind()), [[], 0]);
  assert.deepEqual(opened([stop("owner", at(-1))], behind(minute(20))), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(opened([], behind(at(-5), minute(20), minute(200))), [[["task-a", "unread", 1], ["task-b", "not_started", 1]], 0]);
  assert.deepEqual(opened([], behind(minute(295))), [[["task-a", "unread", 1]], 0], "it began five minutes later");
  assert.deepEqual(opened([], { ...behind(), opened: [{ sessionId: other, at: minute(20) }] }), [[["task-a", "unread", 1]], 0], "another Session's");
});

test("a Run whose start could not be sent is tried again and again, and has waited all the while", () => {
  const tried = Array.from({ length: 40 }, (_, n) => [turn("run-b", minute(n * 3), minute(n * 3 + 2), { taskId: "task-b", state: "running", begun: false }), turn("run-b", minute(n * 3 + 2), minute(n * 3 + 3), { taskId: "task-b", state: "requested", begun: false })]).flat();
  const found = (turns: Turn[], more: Partial<WorkRecorded> = {}) => said(work(four, { turns, stalls: [waits(minute(0), minute(130), { nextTaskId: "task-c" })], ...more }));
  assert.deepEqual(found(tried), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(found([...tried, turn("run-b", minute(120), minute(130), { taskId: "task-b", state: "completed" })], { holds: [{ sessionId: session, category: "quota_exhausted", from: minute(5), until: minute(119) }] }), [[["task-b", "quota_exhausted", 1]], 0]);
  // Two that waited for a short while each are not one that waited long.
  assert.deepEqual(found([turn("run-a", minute(0), minute(6), { begun: false }), turn("run-b", minute(6), minute(12), { taskId: "task-b", begun: false })]), [[["task-c", "not_started", 1]], 0]);
});

test("a message put back in the queue again and again: what it ran is not standing still, and one stretch counts once", () => {
  const tried = [turn("message-1", minute(0), minute(25), { taskId: null, category: "rate_limited" }), turn("message-1", minute(26), minute(40), { taskId: null, state: "completed" })];
  assert.deepEqual(said(work(four, { turns: tried, stalls: [waits(minute(0), minute(26))] })), [[], 0], "it stood for a minute");
  // Each time it is put back, it is written down again from the message's own beginning.
  const again = [30, 60, 90].map(n => waits(minute(0), minute(n)));
  assert.deepEqual(said(work(four, { stalls: again })), [[], 1]);
  assert.deepEqual(said(work(four, { stalls: again.map(one => ({ ...one, nextTaskId: "task-b" })) })), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(said(work(four, { stalls: [...again, waits(minute(120), minute(150))] })), [[], 2], "a second time");
  assert.deepEqual(said(work(four, { stalls: [waits(minute(0), minute(30)), waits(minute(0), minute(30), { sessionId: other })] })), [[], 2], "in two Sessions");
});

test("what comes next and does not begin stands still; the ones behind it do not", () => {
  const idle = (more: Partial<Stall>, rest: Partial<WorkRecorded> = {}) => said(work(four, { stalls: [stall(minute(0), minute(60), { cause: "idle_queue", sourceId: session, ...more })], ...rest }));
  assert.deepEqual(idle({ nextTaskId: "task-b" }), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(idle({}), [[], 1], "a message about no Task");
  // Its turn had come, and the message that asks whether to begin waits.
  assert.deepEqual(idle({ cause: "queue_overdue", sourceId: "message-1", nextTaskId: "task-b" }), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(idle({ cause: "connection_unavailable", sourceId: "message-1", nextTaskId: "task-b" }), [[["task-b", "connection_unavailable", 1]], 0]);
  // A Run is reserved and nothing dispatches it: it is that one that stands, whatever else waits.
  assert.deepEqual(idle({ cause: "queue_overdue", nextTaskId: "task-b" }, { turns: [turn("run-c", minute(0), null, { taskId: "task-c", state: "requested", begun: false })] }), [[["task-c", "not_started", 1]], 0]);
  // Reserved only at the end of an hour in which something else waited, it is not what stood.
  for (const cause of ["queue_overdue", "idle_queue"]) assert.deepEqual(idle({ cause, nextTaskId: "task-b" }, { turns: [turn("run-c", minute(55), minute(61), { taskId: "task-c", state: "running", begun: false })] }), [[["task-b", "not_started", 1]], 0]);
  assert.deepEqual(idle({ nextTaskId: "task-b" }, { turns: [turn("run-c", minute(0), minute(5), { taskId: "task-c", begun: false })] }), [[["task-b", "not_started", 1]], 0], "nor one that was given up soon");
  // The quota of the whole provider was used up by another Session.
  const held = (from: string, until: string | null, category = "quota_exhausted", sessionId = session) => ({ holds: [{ sessionId, category, from, until }] });
  for (const cause of ["idle_queue", "queue_overdue", "connection_unavailable"]) assert.deepEqual(idle({ cause, nextTaskId: "task-b" }, held(minute(5), null)), [[["task-b", "quota_exhausted", 1]], 0], cause);
  assert.deepEqual(idle({ nextTaskId: "task-b" }, held(minute(0), minute(30), "authentication_failed")), [[["task-b", "authentication_failed", 1]], 0]);
  for (const not of [held(minute(60), null), held(day(12), minute(0)), held(day(12), null, "quota_exhausted", other)]) assert.deepEqual(idle({ nextTaskId: "task-b" }, not), [[["task-b", "not_started", 1]], 0]);
});

test("ten minutes, as long as the work is in that hand", () => {
  const stands = (until: string, ...more: WorkStep[]) => { const all = work([step("dispatched", day(12)), ...more], { turns: [turn("turn-1", day(12), day(13))], stalls: [stall(day(13), until)] }); return [all.hits.length, all.idle]; };
  assert.deepEqual([stands(minute(10)), stands(minute(9))], [[1, 0], [0, 0]]);
  assert.deepEqual(stands(minute(60), step("dispatched", minute(3), other)), [0, 1], "given to somebody else after three minutes: the Session stood, that Task did not");
  assert.deepEqual(stands(minute(60), step("dispatched", minute(30), other)), [1, 0]);
  const later = work([step("dispatched", day(12)), step("closed", day(14))], { turns: [turn("turn-1", day(12), day(13))], stalls: [stall(day(13), null)] });
  assert.deepEqual(later.hits.map(hit => hit.open), [false], "the Session still stands, the Task no longer waits for it");
});

test("a start that failed is a number of its own: for the Task it was a start of, until that Task did start", () => {
  const failed = (from: string, until: string | null, taskId = task) => ({ sessionId: session, taskId, cause: "BUSINESS_IDENTITY_UNBOUND", from, until });
  const hits = (failures: Array<ReturnType<typeof failed>>, sent = day(12)) => work([step("dispatched", sent)], { startFailures: failures }).unstarted.map(hit => [hit.causes, hit.times, hit.open]);
  assert.deepEqual(hits([failed(day(13), null)]), [[["BUSINESS_IDENTITY_UNBOUND"], 1, true]]);
  assert.deepEqual(hits([failed(day(13), minute(30)), failed(minute(5), minute(30)), failed(minute(9), minute(30))]), [[["BUSINESS_IDENTITY_UNBOUND"], 1, false]], "tried three times it stood once");
  assert.deepEqual(hits([failed(day(13), minute(5))]), [], "it began five minutes later");
  assert.deepEqual([hits([failed(day(13), null)], day(5)), hits([failed(day(13), null)], day(14)), hits([failed(day(13), null, "task-b")])], [[], [], []], "of a sending before, before it was sent out, of another Task");
  assert.equal(work([step("dispatched", day(12))], { startFailures: [failed(day(13), null, "task-b")] }).idle, 0);
  // Three Tasks failed once each: all three stand, not the third.
  const three = ["task-a", "task-b", "task-c"];
  assert.equal(work(three.map(id => step("dispatched", day(12), session, id)), { startFailures: three.map(id => failed(day(13), null, id)) }).unstarted.length, 3);
  // The newest first.
  assert.deepEqual(work([13, 15, 14, 14].map((n, i) => step("dispatched", day(n), session, `task-${"xzyw"[i]}`)), { startFailures: ["x", "y", "z", "w"].map(id => failed(day(16), null, `task-${id}`)) }).unstarted.map(hit => hit.taskId), ["task-z", "task-w", "task-y", "task-x"]);
  // Refused before anything else was written about it: it was sent out, and stands.
  const refused = work([step("refused", day(13))], { startFailures: [failed(day(13), null)] });
  assert.deepEqual([refused.of, refused.hits.length, refused.unstarted.length], [1, 0, 1]);
  // The start that failed closes the Session as well: the Task is in both numbers, each with its own cause.
  const both = work([step("dispatched", day(12))], { startFailures: [failed(day(13), null)], turns: [turn("turn-1", day(12), day(13))], stalls: [stall(day(13), null)] });
  assert.deepEqual([both.of, both.hits.map(hit => [hit.taskId, hit.causes, hit.times]), both.unstarted.map(hit => [hit.taskId, hit.causes, hit.times])], [1, [[task, ["unread"], 1]], [[task, ["BUSINESS_IDENTITY_UNBOUND"], 1]]]);
});

test("both numbers go by when the work was sent out, and one is part of the other", () => {
  // Sent out before, stood still long after: it belongs to before.
  const early = [step("dispatched", day(5))], late = { turns: [turn("turn-1", day(12), day(15))], stalls: [stall(day(15), null)] };
  assert.deepEqual([work(early, late).of, work(early, late).hits.length, work(early, late).idle], [0, 0, 0]);
  assert.deepEqual([work(early, late, before).of, work(early, late, before).hits.length], [1, 1]);
  // Sent out on both sides it is counted on both, once each, and shown by its last sending that stood still.
  const twice = [step("dispatched", day(5)), step("released", day(6)), step("dispatched", day(13)), step("released", day(14)), step("dispatched", day(15))];
  assert.deepEqual([work(twice, {}, before).of, work(twice).of], [1, 1]);
  const both = work(twice, { turns: [turn("turn-1", day(13), day(13)), turn("turn-2", day(15), day(16), { category: "native_failure" })], stalls: [stall(day(16), null, { sourceId: "turn-2" }), stall(day(13), day(14))] });
  assert.deepEqual([both.of, both.hits], [1, [{ taskId: task, at: day(15), sessionId: session, causes: ["unread", "native_failure"], times: 2, open: true }]]);
  // In the gap between the two it is in neither.
  assert.deepEqual([work([step("dispatched", day(10))], late).of, work([step("dispatched", day(10))], late, before).of], [0, 0]);
  // The first moment of a stretch is in it, its last is not.
  assert.deepEqual([work([step("dispatched", day(12))]).of, work([step("dispatched", day(20))]).of], [1, 0]);
});

test("what no Session was given is not in the share, and is said", () => {
  const found = work([step("dispatched", day(12)), step("dispatched", day(13), "person:somebody", "task-b"), step("dispatched", day(13), "outside:a", "task-c"), step("dispatched", day(14), "outside:b", "task-c"),
    step("dispatched", day(13), "person:somebody", "task-d"), step("dispatched", day(14), other, "task-d")]);
  assert.deepEqual([found.of, found.outside], [2, 2], "given to a Session later it is in");
});

// ---- the answer ----

type Fake = Partial<{ [Name in keyof NumbersReads]: NumbersReads[Name] }>;
const answer = (query: Partial<NumbersQuery> & { measure: NumbersQuery["measure"] }, reads: Fake, extra: Partial<NumbersDeps> = {}, who = reader) => numbers({
  store: () => ({ at: work => work(reads as NumbersReads) }), mayOpenTask: async () => true, mayOpenSession: async () => true, whoStopped: async (_project, actorId) => stopper(actorId), ownPeople: async () => new Map(), now: () => now, ...extra }, who, projectId, { ...asked, ...query });
const inAfter = (window: NumbersWindow) => window.from === day(12);
const turns = (value: Partial<Awaited<ReturnType<NumbersReads["platformTurns"]>>>) => ({ of: 0, unreadable: 0, unseen: 0, hits: [], ...value });
const hit = (n: number, at: string, times = 1) => ({ sessionId: `session-${n}`, turnId: `turn-${n}`, at, times });
const code = "EXAMPLE_CODE";

test("platform rejections: Turns, not times, and out of how many", async () => {
  const seen: string[] = [];
  const found = await answer({ measure: "platform-rejections", code }, { platformSince: async () => day(1), platformTurns: async (window, wanted) => {
    seen.push(wanted);
    return inAfter(window) ? turns({ of: 30, hits: [hit(1, day(14))] }) : turns({ of: 40, unreadable: 2, unseen: 3, hits: [hit(2, day(3), 4), hit(3, day(2))] }); } });
  assert.deepEqual(seen, [code, code]);
  assert.deepEqual([found.before!.of, found.before!.hit, found.after!.of, found.after!.hit], [40, 2, 30, 1]);
  assert.equal(found.before!.words, "40 轮跟平台打过交道，2 轮退过，一共退了 5 次；另有 2 轮读不出来；另有 3 轮没看过");
  assert.deepEqual(found.before!.items[0], { sessionId: "session-2", turnId: "turn-2", at: day(3), times: 4 });
  assert.equal(found.words.length, 2, "eight days are enough, and it was written down all along");
  assert.match(found.words[0]!, /^改前，\d{4}-\d\d-\d\d \d\d:\d\d 到 \d{4}-\d\d-\d\d \d\d:\d\d（北京时间）：40 轮跟平台打过交道，.*。$/);
});

test("not met, not known and too few days are three things, and none of them is 0", async () => {
  const platform = (since: string | null, value: Parameters<typeof turns>[0]) => answer({ measure: "platform-rejections", code }, { platformSince: async () => since, platformTurns: async () => turns(value) });
  const none = await platform(day(1), {});
  assert.deepEqual([none.after!.state, none.after!.hit, none.after!.words], ["notMet", null, "还没碰上，这段里一回也没有，没法比"]);
  const blind = await platform(day(1), { unreadable: 2 });
  assert.deepEqual([blind.after!.state, blind.after!.of, blind.after!.hit, blind.after!.words], ["unread", null, null, "读不到；另有 2 轮读不出来"], "how many asked is not known either");
  assert.equal((await platform(null, {})).after!.state, "unread", "nobody ever looked");
  const later = await platform(day(12), { of: 5 });
  assert.deepEqual([later.before!.state, later.before!.hit, later.after!.state, later.after!.hit], ["unread", null, "counted", 0], "before it was written down, none is no answer");
  assert.match(later.words.at(-1)!, /才开始记，以前有没有不知道/);
  const short = await numbers({ store: () => ({ at: work => work({ platformSince: async () => day(1), platformTurns: async () => turns({ of: 1 }) } as unknown as NumbersReads) }),
    mayOpenTask: async () => true, mayOpenSession: async () => true, now: () => day(15) }, reader, projectId, { ...asked, measure: "platform-rejections", code });
  assert.ok(short.words.includes("才几天：后一段不满 7 天。"));
});

// ---- the first word in a group ----

const group = "group-a", talkOf = (heard: Array<[at: string, text?: string | null, sender?: string | null]>, sent: Array<[at: string, more?: Partial<GroupTalk["sent"][number]>]> = [], more: Partial<GroupTalk> = {}): GroupTalk => ({
  heard: heard.map(([at, text = "单子好了吗", sender = "other"]) => ({ groupId: group, at, sender, text })), sent: sent.map(([at, more]) => ({ groupId: group, sessionId: session, turnId: "turn-1", from: at, at, ...more })),
  undated: [], turns: [], groups: [{ groupId: group, sessionId: session, since: day(1), retired: false }], ...more });
const ours: OwnPeople = new Map([[group, [{ senderId: "boss", label: "老板" }, { senderId: "boss-2", label: "老板二" }]]]);
const replied = async (talk: GroupTalk, at = now) => { const { of, hit, unanswered, half, quiet, early } = firstReplies(talk, await stretchesOf(talk, ours), after, at); return { of, hit, unanswered, half, quiet, early }; };
/** Minutes, or both ends where only the Turn is known. */
const waited = async (talk: GroupTalk) => (await stretchesOf(talk, ours)).map(one => one.waited && (one.waited[0] === one.waited[1] ? one.waited[0] : [...one.waited]));

test("the first word: from the first thing they said since the assistant spoke, whatever they said after it", async () => {
  assert.deepEqual(await waited(talkOf([[minute(0)], [minute(3)], [minute(20)]], [[minute(5)], [minute(6)], [minute(31)]])), [5, 11]);
  assert.deepEqual(await waited(talkOf([[minute(5)]], [[minute(5)]])), [0], "in the same moment what they said comes first");
  assert.deepEqual(await waited(talkOf([], [[minute(5)]])), [], "it spoke by itself");
  // Ten minutes are not slow; what follows is.
  assert.deepEqual(await replied(talkOf([[minute(0)], [minute(20)]], [[minute(10)], [minute(31)]])), { of: 2, hit: 1, unanswered: 0, half: 10, quiet: 0, early: 0 });
});

test("the first word: an hour after the last thing they said it is a notice, and what they say after an hour is another matter", async () => {
  assert.deepEqual(await waited(talkOf([[minute(0)], [minute(50)]], [[minute(110)]])), [110], "an hour from the last, not from the first");
  assert.deepEqual(await waited(talkOf([[minute(0)], [minute(50)], [minute(100)]], [[minute(101)]])), [101], "and so does another matter");
  assert.deepEqual(await waited(talkOf([[minute(0)]], [[minute(61)]])), [null]);
  assert.deepEqual(await waited(talkOf([[minute(0)], [minute(61)]], [[minute(62)]])), [null, 1]);
  assert.deepEqual(await waited(talkOf([[minute(0)]], [[minute(61)], [minute(62)]])), [null], "and it is over then");
});

test("the first word: without one, only what asks for it counts", async () => {
  const none = async (text: string | null, sender = "other") => { const { of, unanswered, quiet } = await replied(talkOf([[minute(0), text, sender]])); return [of, unanswered, quiet]; };
  for (const text of ["单子好了吗", "什么时候到？", "人在么\n急", "@小助手 看一下", "好的 @小助手", "@老板娘 看一下", "@老板 @小助手 看一下"]) assert.deepEqual(await none(text), [1, 1, 0], text);
  for (const text of ["收到", null, "发到 a@example.com 了", "看 https://example.com/x?id=1", "看 https://example.com/@channel", "@老板 看一下", "@老板二 看一下", "@老板，看一下", "@老板"]) assert.deepEqual(await none(text), [0, 0, 1], String(text));
  // One of ours asks the others; the assistant when they name it.
  assert.deepEqual([await none("单子好了吗", "boss"), await none("@小助手 单子好了吗", "boss")], [[0, 0, 1], [1, 1, 0]]);
  assert.deepEqual(await replied(talkOf([[minute(0), "收到", "boss"]], [[minute(12)]])), { of: 1, hit: 1, unanswered: 0, half: 12, quiet: 0, early: 0 }, "what had a reply counts, whoever said what");
  assert.deepEqual(await replied(talkOf([[minute(0), "在吗"], [minute(1), "收到"]])), { of: 1, hit: 1, unanswered: 1, half: null, quiet: 0, early: 0 }, "anywhere in it");
  const talk = talkOf([[day(19, 23)]]);
  assert.deepEqual(await Promise.all([10, 11].map(n => replied(talk, new Date(Date.parse(day(19, 23)) + n * 60_000).toISOString()))), [{ of: 0, hit: 0, unanswered: 0, half: null, quiet: 0, early: 1 }, { of: 1, hit: 1, unanswered: 1, half: null, quiet: 0, early: 0 }], "asked a moment ago");
});

test("the first word: where only the Turn is known, it is slow when it was so at the start already, and nobody can tell when it became so in it", async () => {
  const within = async (from: string, at: string) => { const talk = talkOf([[minute(5)]], [[at, { from }]]), { of, hit, unanswered, unsure, half } = firstReplies(talk, await stretchesOf(talk, ours), after, now); return [...await waited(talk), of, hit, unanswered, unsure, half]; };
  assert.deepEqual([await within(minute(6), minute(15)), await within(minute(6), minute(75)), await within(minute(15), minute(16)), await within(minute(16), minute(17)), await within(minute(0), minute(7)), await within(minute(66), minute(67))],
    [[[1, 10], 1, 0, 0, 0, 10], [[1, 70], 1, 0, 0, 1, 70], [[10, 11], 1, 0, 0, 1, 11], [[11, 12], 1, 1, 0, 0, 12], [[0, 2], 1, 0, 0, 0, 2], [null, 1, 1, 1, 0, null]], "not before they wrote, and no reply when that Turn began too late");
});

test("the first word: beside one that is known, another may have been earlier, and where none is known to have come, one may have", async () => {
  type Sent = Array<[at: string, more?: Partial<GroupTalk["sent"][number]>]>;
  const found = async (heard: string[], sent: Sent) => { const talk = talkOf(heard.map(at => [at]), sent), { of, hit, unanswered, unsure, half } = firstReplies(talk, await stretchesOf(talk, ours), after, now); return [await waited(talk), of, hit, unanswered, unsure, half]; };
  const turn: Sent[number] = [minute(14), { from: minute(1) }], late: Sent[number] = [minute(120), { from: minute(1) }];
  assert.deepEqual(await found([minute(0)], [[minute(12)], turn]), [[[1, 12]], 1, 0, 0, 1, 12], "of the same Turn, one that was noted and one that was not");
  assert.deepEqual(await found([minute(0), minute(30)], [[minute(31)], late]), [[[1, 31]], 1, 0, 0, 1, 31], "judged a minute after, and written down two hours after");
  assert.deepEqual(await found([minute(20)], [[minute(35)], late]), [[[0, 15]], 1, 0, 0, 1, 15], "judged before they wrote");
  assert.deepEqual(await found([minute(0)], [[minute(12)], [minute(40), { from: minute(11) }]]), [[[11, 12]], 1, 1, 0, 0, 12], "slow either way");
  assert.deepEqual(await found([minute(0), minute(20)], [[minute(5)], [minute(21)], turn]), [[[1, 5], 1], 2, 0, 0, 0, 1], "that Turn is over before they wrote again");
  // They wrote again more than an hour later, or it spoke of something else then: whether the first had a reply nobody knows.
  assert.deepEqual(await found([minute(0), minute(70)], [late]), [[[1, Infinity], [0, 50]], 2, 0, 0, 2, 50]);
  assert.deepEqual(await found([minute(0)], [[minute(65)], late]), [[[1, Infinity]], 1, 0, 0, 1, null]);
  assert.deepEqual(await found([minute(0), minute(80)], [[minute(90), { from: minute(20) }]]), [[[20, Infinity], [0, 10]], 2, 1, 0, 0, 10], "at the earliest that was slow");
  assert.deepEqual(await found([minute(0), minute(80)], [[minute(90), { from: minute(61) }]]), [[null, [0, 10]], 2, 1, 1, 0, 10], "that would be a notice");
  // It counts only when it asks for one, as when none came.
  const talk = talkOf([[minute(0), "收到"], [minute(70)]], [late]), { of, unsure, quiet } = firstReplies(talk, await stretchesOf(talk, ours), after, now);
  assert.deepEqual([of, unsure, quiet], [1, 1, 1]);
});

test("the first word: whether the assistant was in a Turn when they wrote, half of them, and each group by itself", async () => {
  const talk = talkOf([[minute(0)], [minute(100)], [minute(200)], [minute(300)]], [[minute(20)], [minute(101)], [minute(204)]], { turns: [[minute(0), minute(19)], [minute(90), minute(100)], [minute(299), null]].map(([from, until]) => ({ groupId: group, from: from!, until: until! })) });
  const found = firstReplies(talk, await stretchesOf(talk, ours), after, now);
  assert.deepEqual([found.busy, found.idle, found.half], [{ of: 2, hit: 2, unanswered: 1, unsure: 0, half: 20 }, { of: 2, hit: 0, unanswered: 0, unsure: 0, half: 1 }, 4]);
  assert.deepEqual(found.slow.map(one => [one.at, one.waited?.[0], one.busy]), [[minute(300), undefined, true], [minute(0), 20, true]], "the newest first");
  const other = { groupId: "group-b", sessionId: "session-b", since: day(1), retired: false };
  const two = talkOf([[minute(0)]], [[minute(3), { groupId: "group-b" }]], { groups: [...talk.groups, other, { ...other, groupId: "group-c", retired: true }, { ...other, groupId: "group-d", since: day(20) }], undated: [minute(4), day(11)], turns: [{ groupId: "group-b", from: minute(0), until: null }] });
  const apart = firstReplies(two, await stretchesOf(two, ours), after, now);
  assert.deepEqual([apart.of, apart.unanswered, apart.idle.of, apart.silent, apart.undated], [1, 1, 1, 1, 1], "neither the reply nor the Turn of another group; one group of which nothing is kept, one thing said without a time");
});

test("the first word: what our own people begin counts, and is said beside, as it may have been for somebody else", async () => {
  const talk = talkOf([[minute(0), "收到", "boss"], [minute(1)], [minute(100)], [minute(200), "收到", "boss-2"], [minute(300), "收到", "boss"]], [[minute(12)], [minute(101)], [minute(203)]]);
  const { of, hit, ours: own, slow } = firstReplies(talk, await stretchesOf(talk, ours), after, now);
  assert.deepEqual([of, hit, own, slow.map(one => one.ours)], [3, 1, { of: 2, hit: 1, unanswered: 0, unsure: 0, half: 3 }, [true]], "by who spoke first, and not where nothing was asked and nothing came");
});

test("the first word: what was said before the assistant was there is not for it, and is only counted beside", async () => {
  const later = { groupId: "group-b", sessionId: "session-b", since: minute(200), retired: false }, heard = (at: string) => ({ groupId: "group-b", at, sender: "other", text: "单子好了吗" });
  const talk = talkOf([[minute(0)]], [[minute(2)], [minute(201), { groupId: "group-b" }]]); talk.groups.push(later, { ...later, groupId: "group-c", since: day(20) }); talk.heard.push(heard(minute(100)), heard(minute(199)), heard(minute(200)));
  const { of, unanswered, half, earlier, silent } = firstReplies(talk, await stretchesOf(talk, ours), after, now);
  assert.deepEqual([of, unanswered, half, earlier, silent], [2, 0, 1, 2, 0]);
  talk.heard.pop();
  assert.deepEqual([firstReplies(talk, await stretchesOf(talk, ours), after, now)].map(found => [found.of, found.earlier, found.silent]), [[1, 2, 1]], "a group of which only that is kept has nothing kept");
});

test("the first word: a group that had to answer and of which nothing sent was written down is said, as the send command may be the one nobody knows", async () => {
  const windows: NumbersWindow[] = [];
  const said = async (talk: GroupTalk, looked: string[] = [group, "group-b"]) => {
    const found = await answer({ measure: "group-first-reply" }, { talkSince: async () => day(1), groupTurnsMissed: async () => ({ unreadable: 0, unseen: 0 }), groupTalk: async () => talk, groupsNeverPastGate: async window => { windows.push(window); return looked; } });
    assert.doesNotMatch(JSON.stringify(found), /group-[ab]/);
    return [found.before!, found.after!].map(({ words }) => Number(/另有 (\d+) 个群这段里一句发话都没记到，先核发送命令认不认得/.exec(words)?.[1] ?? 0));
  };
  const asks: Parameters<typeof talkOf>[0] = [[day(2)], [day(13)]];
  assert.deepEqual(await said(talkOf(asks)), [1, 1]); assert.deepEqual(windows.map(({ from }) => from), [day(1), day(12)]);
  assert.deepEqual(await said(talkOf(asks, [[day(13, 1)]])), [1, 0], "of that part of the time");
  assert.deepEqual(await said(talkOf(asks, [[day(3)], [day(15)]])), [0, 0], "of its own accord a day later: that is no reply, and it was noted");
  assert.deepEqual(await said(talkOf(asks, [[day(10)], [day(21)]])), [1, 1], "in neither part");
  assert.deepEqual(await said(talkOf(asks, [[day(20, 1), { from: day(19) }]])), [1, 0], "sometime in a Turn that went on beyond the end");
  assert.deepEqual(await said(talkOf(asks, [[new Date(Date.parse(day(12)) + 60_000).toISOString(), { from: day(11) }]])), [1, 0], "or in one that had begun before");
  assert.deepEqual(await said(talkOf([[new Date(Date.parse(day(9)) - 60_000).toISOString()]], [[day(9, 0)]])), [0, 0], "the reply came when that part was over");
  assert.deepEqual(await said(talkOf(asks), []), [0, 0], "no Turn was looked at, or a command for it is known: that is another matter");
  assert.deepEqual(await said(talkOf([[day(2), "收到"], [day(13), "收到"]])), [0, 0], "there was nothing to answer");
  const both = talkOf(asks, [[day(13, 1)]]), other = (at: string) => ({ groupId: "group-b", at, sender: "other", text: "单子好了吗" });
  assert.deepEqual(await said({ ...both, heard: [...both.heard, other(day(13))], groups: [...both.groups, { ...both.groups[0]!, groupId: "group-b" }] }), [1, 1], "each group for itself");
});

test("the first word: what is said of it, by when the first thing was said", async () => {
  const moment = (seconds: number) => new Date(Date.parse(day(13)) + seconds * 1000).toISOString(), windows: NumbersWindow[] = [];
  const talk = talkOf([[day(2)], [day(9)], [day(13), "看一下", "boss"], [day(14), "收到"], [day(15)], [day(16)]], [[moment(754)], [day(15, 1), { from: day(15), turnId: null }], [day(16, 1), { from: new Date(Date.parse(day(16)) + 11 * 60_000).toISOString() }]]);
  const reads = (since: string | null, said = talk): Fake => ({ talkSince: async () => since, groupTurnsMissed: async window => inAfter(window) ? { unreadable: 1, unseen: 2 } : { unreadable: 0, unseen: 0 }, groupsNeverPastGate: async window => inAfter(window) ? [group] : [], groupTalk: async window => { windows.push(window); return said; } });
  const found = await answer({ measure: "group-first-reply" }, reads(day(1)), { ownPeople: async () => ours });
  assert.deepEqual(windows, [{ from: "2026-11-30T00:00:00.000Z", to: now }], "from a day before");
  assert.deepEqual([found.before!.of, found.before!.hit, found.before!.items], [1, 1, [{ at: day(2), sessionId: session, waited: null, busy: false }]]);
  assert.equal(found.before!.words, "该回 1 段，慢了 1 段，其中 1 段没回；回了的不到一半；来话时正忙的，没有，闲着的，1 段慢了 1 段");
  assert.deepEqual(found.after!.items, [{ at: day(16), sessionId: session, turnId: "turn-1", waited: 11, atLeast: true, busy: false }, { at: day(13), sessionId: session, turnId: "turn-1", waited: 12.6, busy: false, ours: true }]);
  assert.deepEqual(found.after!.replies, { unanswered: 0, unsure: 1, half: 60, busy: { of: 0, hit: 0, unanswered: 0, unsure: 0, half: null }, idle: { of: 3, hit: 2, unanswered: 0, unsure: 1, half: 60 }, ours: { of: 1, hit: 1, unanswered: 0, unsure: 0, half: 12.6 } });
  assert.equal(found.after!.words, "该回 3 段，慢了 2 段，其中 0 段没回；一半在 60 分钟以内；来话时正忙的，没有，闲着的，3 段慢了 2 段；其中 1 段是我方的人起的，慢了 1 段；1 段说不准慢没慢，没存下准的发出时间，没算进慢的；另有 1 段没回，也不像在问，没算；另有 1 轮读不出来；另有 2 轮没看过");
  assert.ok(["看一下", "单子好了吗", group, "boss", "老板"].every(word => !JSON.stringify(found).includes(word)), "nothing that was said, no group and nobody");
  // What is kept no longer is no 0; and part of it is said.
  const gone = await answer({ measure: "group-first-reply" }, reads(day(10)), { ownPeople: async () => ours });
  assert.deepEqual([gone.before!.state, gone.before!.of, gone.before!.hit, gone.before!.items, gone.before!.replies], ["unread", null, null, [], undefined]);
  assert.match(gone.words[2]!, /^群里来话只留一段时间，2026-12-10 08:00.*以前的不全。$/);
  assert.equal((await answer({ measure: "group-first-reply" }, reads(null))).after!.state, "unread", "nothing is kept");
  const nothing = await answer({ measure: "group-first-reply" }, reads(day(1), talkOf([])), { ownPeople: async () => null });
  assert.deepEqual([nothing.before!.state, nothing.after!.state], ["notMet", "unread"], "a Turn that could not be read may have had some");
  assert.equal(nothing.words.at(-1), "配置里的负责人读不出来，我方的人问的也算进去了。");
  assert.deepEqual((await answer({ measure: "group-first-reply" }, reads(day(1)), { mayOpenSession: async () => false })).after!.items, []);
});

test("our own people are those of the project, by group; where that is written wrongly nobody is", async () => {
  const owners = [{ senderId: "boss", label: "老板" }], read = (more: object) => ownPeople(async () => ({ groupHarness: [{ projectId, groups: [{ groupId: group, owners, dailyTodo: true }] }, { projectId: randomUUID(), groups: [{ groupId: "group-b", owners }] }], ...more }) as never)(projectId);
  assert.deepEqual([[...(await read({}))!], await read({ groupHarnessError: "wrong" }), [...(await read({ groupHarness: undefined }))!]], [[[group, owners]], null, []]);
});

const delivery = (n: number, observations: Array<Partial<DeliveryJudged["observations"][number]>>, more: Partial<DeliveryJudged> = {}): DeliveryJudged => ({ deliveryId: `delivery-${n}`, taskId: `task-${n}`, title: `第 ${n} 件`,
  at: day(14), flowName: null, observations: observations.map(one => ({ result: "used", reviewVerdict: null, conditionReview: null, reason: "", ...one })), ...more });

test("Deliveries sent back: each once, however many judged it, and who has not been judged is said", async () => {
  const unchecked = { result: "notUsed" as const, conditionReview: { results: [{ number: 1, result: "notChecked" }] } };
  const all = [delivery(1, [{ result: "failed", reason: "打不开" }, { result: "notUsed", reviewVerdict: "changes", reason: "少一格" }, { result: "failed", reason: "打不开" }]),
    delivery(2, [{ result: "failed", reason: "看错了" }, { result: "used" }]), delivery(3, [{ result: "used" }]), delivery(4, []),
    delivery(5, [{ result: "notUsed", reviewVerdict: "owner", reason: "等人定" }]), delivery(6, [unchecked]), delivery(7, [unchecked], { flowName: "检查" })];
  const found = await answer({ measure: "deliveries-sent-back" }, { deliveries: async window => inAfter(window) ? all : [] });
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.words], [7, 3, "交了 7 份，3 份被打回；另有 3 份还没判"]);
  assert.deepEqual(found.after!.items.map(item => [item.deliveryId, item.reasons]), [["delivery-1", ["打不开", "少一格"]], ["delivery-2", ["看错了"]], ["delivery-7", []]]);
  assert.equal(found.before!.words, "还没碰上，这段里一回也没有，没法比");
  const nobody = await answer({ measure: "deliveries-sent-back" }, { deliveries: async () => [delivery(4, []), delivery(5, [])] });
  assert.deepEqual([nobody.after!.state, nobody.after!.hit, nobody.after!.words], ["unjudged", null, "没人看过；另有 2 份还没判"]);
});

test("the first line of a reason, and the Task's name, are for whoever may open the Task; the count is for everybody", async () => {
  const reads: Fake = { deliveries: async () => [delivery(1, [{ result: "failed", reason: "客户甲说打不开" }]), delivery(2, [{ result: "failed", reason: "看得见的" }])] };
  const found = await answer({ measure: "deliveries-sent-back" }, reads, { mayOpenTask: async (_who, _project, taskId) => taskId === "task-2" });
  assert.deepEqual([found.after!.hit, found.after!.hidden, found.after!.items.map(item => item.taskId)], [2, 1, ["task-2"]]);
  assert.match(found.after!.words, /有 1 件你看不了/);
  assert.doesNotMatch(JSON.stringify(found), /客户甲|第 1 件|task-1/);
});

test("a Turn is listed for whoever may open its Session; a Task without the Session's name for whoever may not", async () => {
  const one = await answer({ measure: "platform-rejections", code }, { platformSince: async () => day(1), platformTurns: async () => turns({ of: 3, hits: [hit(1, day(14)), hit(2, day(13))] }) },
    { mayOpenSession: async (_who, _project, sessionId) => sessionId === "session-2" });
  assert.deepEqual([one.after!.hit, one.after!.hidden, one.after!.items.map(item => item.sessionId)], [2, 1, ["session-2"]]);
  assert.doesNotMatch(JSON.stringify(one), /session-1|turn-1/);
  const reads: Fake = { stallsSince: async () => day(1), work: async () => ({ steps: [step("dispatched", day(13)), step("dispatched", day(13), other, "task-b"), step("dispatched", day(13), "person:somebody", "task-c")],
    turns: [turn("turn-1", day(13), day(14), { category: "quota_exhausted" }), turn("turn-2", day(13), day(14), { sessionId: other, taskId: "task-b" })], stops: [stop("owner", day(14), { turnId: "turn-2", sessionId: other, taskId: "task-b" })], holds: [], opened: [],
    stalls: [stall(day(14), null), stall(day(14), null, { sessionId: other, sourceId: "turn-2" }), stall(day(15), null, { sessionId: "session-c", sourceId: "turn-3" })], startFailures: [], titles: new Map([[task, "改页面"]]) }) };
  const open = await answer({ measure: "work-stalled" }, reads), shut = await answer({ measure: "work-stalled" }, reads, { mayOpenSession: async () => false });
  const item = { at: day(13), taskId: task, title: "改页面", causes: ["quota_exhausted"], times: 1, stillStalled: true };
  assert.deepEqual([open.after!.items, shut.after!.items], [[{ ...item, sessionId: session }], [item]]);
  assert.deepEqual(open.after!.causes, [{ cause: "quota_exhausted", words: "额度用完", hit: 1 }]);
  assert.equal(open.after!.words, "派出去 2 件，1 件停住过，共 1 回（额度用完 1 件），1 件还没解开；0 件没能开工；另有 1 件是人按停的；另有 1 回停住时没挂在活上；另有 1 件派给真人或外面的，没算");
  assert.deepEqual([open.before!.words, "causes" in open.before!, "unstarted" in open.before!], ["还没碰上，这段里一回也没有，没法比", false, false]);
});

test("what failed to start is listed by itself, past the same doors, and the answer says that the two are no sum", async () => {
  const failed = (taskId: string, sessionId: string) => ({ sessionId, taskId, cause: "BUSINESS_IDENTITY_UNBOUND", from: day(14), until: null });
  const reads = (stalls: SessionStall[]): Fake => ({ stallsSince: async () => day(1), work: async () => ({ steps: [step("dispatched", day(13)), step("dispatched", day(13), other, "task-b")], turns: [turn("turn-1", day(13), day(14))], stops: [], holds: [], opened: [], stalls,
    startFailures: [failed(task, session), failed("task-b", other)], titles: new Map([[task, "改页面"], ["task-b", "改接口"]]) }) });
  const open = (await answer({ measure: "work-stalled" }, reads([stall(day(14), null)]))).after!;
  assert.deepEqual([open.of, open.hit, open.items.map(item => [item.taskId, item.causes])], [2, 1, [[task, ["unread"]]]]);
  assert.deepEqual([open.unstarted!.hit, open.unstarted!.causes, open.unstarted!.items.map(item => [item.taskId, item.title, item.sessionId, item.causes])],
    [2, [{ cause: "BUSINESS_IDENTITY_UNBOUND", words: "没绑业务身份", hit: 2 }], [[task, "改页面", session, ["BUSINESS_IDENTITY_UNBOUND"]], ["task-b", "改接口", other, ["BUSINESS_IDENTITY_UNBOUND"]]]]);
  assert.equal(open.words, "派出去 2 件，1 件停住过，共 1 回（原因没读到 1 件），1 件还没解开；2 件没能开工，共 2 回（没绑业务身份 2 件），2 件还没解开。同一件可能两边都有，不能相加");
  assert.doesNotMatch((await answer({ measure: "work-stalled" }, reads([]))).after!.words, /不能相加/);
  const shut = (await answer({ measure: "work-stalled" }, reads([stall(day(14), null)]), { mayOpenTask: async (_who, _project, taskId) => taskId === task, mayOpenSession: async () => false })).after!;
  assert.deepEqual([shut.hidden, shut.unstarted!.hit, shut.unstarted!.hidden, shut.unstarted!.items.map(item => [item.taskId, item.sessionId])], [0, 2, 1, [[task, undefined]]]);
  assert.match(shut.words, /；没能开工的有 1 件你看不了$/);
  assert.doesNotMatch(JSON.stringify(shut), /改接口|task-b/);
});

test("real use that went badly, out of the times it was written down", async () => {
  const use = (result: "good" | "bad", n: number) => ({ taskId: `task-${n}`, title: `第 ${n} 件`, deliveryId: `delivery-${n}`, at: day(14), result });
  const found = await answer({ measure: "bad-use" }, { usesSince: async () => day(1), uses: async window => inAfter(window) ? { uses: [use("bad", 1), use("good", 2), use("good", 2)], waiting: 1 } : { uses: [], waiting: 2 } });
  assert.deepEqual([found.after!.of, found.after!.hit, found.after!.words], [3, 1, "真用记了 3 次，1 次不好；另有 1 件交了还没人用"]);
  assert.deepEqual([found.before!.state, found.before!.words], ["unjudged", "没人看过；另有 2 件交了还没人用"]);
});

test("only the newest are listed, and each Task is asked about once", async () => {
  let times = 0;
  const many = Array.from({ length: SHOWN + 3 }, (_, n) => delivery(n % 2, [{ result: "failed", reason: "不行" }]));
  const found = await answer({ measure: "deliveries-sent-back" }, { deliveries: async window => inAfter(window) ? many : [] }, { mayOpenTask: async () => { times++; return true; } });
  assert.deepEqual([found.after!.hit, found.after!.items.length, found.after!.more, times], [SHOWN + 3, SHOWN, 3, 2]);
  assert.match(found.after!.words, /只列最近 50 件/);
  const ids = Array.from({ length: SHOWN + 1 }, (_, n) => `task-${n}`);
  const { unstarted, words } = (await answer({ measure: "work-stalled" }, { stallsSince: async () => day(1), work: async () => ({ steps: ids.map(id => step("dispatched", day(13), session, id)), turns: [], stops: [], holds: [], opened: [], stalls: [],
    startFailures: ids.map(taskId => ({ sessionId: session, taskId, cause: "AUTHORIZATION", from: day(14), until: null })), titles: new Map() }) })).after!;
  assert.deepEqual([unstarted!.hit, unstarted!.items.length, unstarted!.more], [SHOWN + 1, SHOWN, 1]);
  assert.match(words, /只列最近 50 件/);
});

test("a Task that stood twice is one, and the words say how often", async () => {
  const { words } = (await answer({ measure: "work-stalled" }, { stallsSince: async () => day(1), work: async () => ({ steps: [step("dispatched", day(13))], ...nothing, titles: new Map(),
    turns: [turn("turn-1", day(13), day(14), { category: "quota_exhausted" }), turn("turn-2", day(15), day(16), { category: "quota_exhausted" })], stalls: [stall(day(14), day(15)), stall(day(16), day(17), { sourceId: "turn-2" })] }) })).after!;
  assert.equal(words, "派出去 1 件，1 件停住过，共 2 回（额度用完 1 件），0 件还没解开；0 件没能开工");
});

test("what was seen by chance before it was written down is no answer, and is not listed", async () => {
  const early = await answer({ measure: "platform-rejections", code }, { platformSince: async () => day(10), platformTurns: async window => turns({ of: 1, hits: [hit(1, inAfter(window) ? day(14) : day(3))] }) });
  assert.deepEqual([early.before!.state, early.before!.hit, early.before!.items, early.after!.hit, early.after!.items.length], ["unread", null, [], 1, 1]);
});

test("too slow is no number at all; what is not in the database is not 0; a code belongs to the platform's rejections", async () => {
  const slow = await answer({ measure: "bad-use" }, { usesSince: async () => day(1), uses: async window => { if (inAfter(window)) throw new NumbersTooSlow(); return { uses: [], waiting: 0 }; } });
  assert.deepEqual([slow.state, slow.before, slow.after, slow.words], ["tooSlow", null, null, ["太慢，没数完。"]]);
  const speed = await answer({ measure: "pull-requests" }, {});
  assert.deepEqual([speed.state, speed.before, speed.after, speed.words], ["notInDatabase", null, null, ["库里没有，看账。"]]);
  await assert.rejects(answer({ measure: "platform-rejections" }, {}), /哪个码/);
  await assert.rejects(answer({ measure: "bad-use", code }, {}), /只有数平台退回/);
  await assert.rejects(answer({ measure: "bad-use" }, { usesSince: async () => { throw new Error("connection lost"); } }), /connection lost/, "a failure is not slowness");
});

// ---- who may ask ----

const settings = (more: Partial<NumbersSettings> = {}): NumbersSettings => ({ numbers: [{ projectId, readerActorIds: ["reader"] }], projectOwners: [{ projectId, actorId: "owner" }],
  leaderResultNotices: { enabled: true, pollIntervalMs: 2000, packets: false, targets: [{ projectId, sessionId: randomUUID(), receiverRoleId: randomUUID(), receiverActorId: "leader", senderActorId: "herald" }] }, ...more });
const closed = (section: "numbers" | "leaderResultNotices") => Object.defineProperty(settings(), section, { get() { throw new ConfigurationSectionClosed(section); } });
const mayAsk = (from: NumbersSettings | Error, groups = 0, identities: () => Promise<AuthConfig> = async () => []) => {
  const access = numbersAccess({ configuration: async () => { if (from instanceof Error) throw from; return from; }, identities, groupsServedBy: async () => groups });
  return (actorId: string, more: Partial<Principal> = {}, project = projectId) => access({ ...reader, actorId, ...more }, project);
};

test("the owner, the Leader and whoever is named may ask, and only where the project is listed", async () => {
  const may = mayAsk(settings());
  assert.deepEqual([await may("owner"), await may("leader"), await may("reader")], [true, true, true]);
  assert.deepEqual([await may("herald"), await may("somebody"), await may("Reader")], [false, false, false]);
  assert.deepEqual([await may("owner", {}, randomUUID()), await may("reader", {}, randomUUID())], [false, false], "another project");
  for (const actorId of ["owner", "leader", "reader"]) {
    assert.equal(await may(actorId, { origin: "hub" }), false, `a Hub account called ${actorId}`);
    assert.equal(await mayAsk(settings({ numbers: [] }))(actorId), false, "not written is off");
  }
  assert.equal(await mayAsk(settings({ numbers: [{ projectId, readerActorIds: [] }] }))("reader"), false);
  // Two projects, each with a Leader of its own: neither may ask about the other's.
  const elsewhere = randomUUID(), notices = settings().leaderResultNotices!, [here] = notices.targets;
  const both = mayAsk(settings({ numbers: [elsewhere, projectId].map(projectId => ({ projectId, readerActorIds: [] })), leaderResultNotices: { ...notices, targets: [{ ...here!, projectId: elsewhere, receiverActorId: "other-leader" }, here!] } }));
  const asks = (actorId: string) => Promise.all([projectId, elsewhere].map(project => both(actorId, { projectIds: [projectId, elsewhere] }, project)));
  assert.deepEqual([await asks("leader"), await asks("other-leader")], [[true, false], [false, true]]);
});

test("an identity several groups share is not let in by its name; the assistant of one group is", async () => {
  assert.deepEqual([await mayAsk(settings(), 1)("reader"), await mayAsk(settings(), 2)("reader")], [true, false]);
  assert.equal(await mayAsk(settings(), 2)("owner"), true);
  // By who signs in the Session, not by who reserved it. Who cannot be told may be anybody.
  const sessions = ["one", "two"], signers = (known: Record<string, string>) => async (id: string) => { if (!known[id]) throw new Error("not told"); return known[id]; };
  assert.deepEqual([await groupsSignedBy(sessions, signers({ one: "reader", two: "reader" }), "reader"), await groupsSignedBy(sessions, signers({ one: "reader", two: "other" }), "reader"),
    await groupsSignedBy(sessions, signers({ one: "other", two: "other" }), "reader"), await groupsSignedBy(sessions, signers({ one: "reader" }), "reader")], [2, 1, 0, 2]);
});

test("whoever is named and shut out is said by /health, and nobody who is let in: with how many groups, without the name", async () => {
  const identity = (actorId: string, projectIds = [projectId]) => ({ actorId, projectIds, permissions: ["task"] });
  const people = [...["owner", "leader", "checker", "assistant"].map(actorId => identity(actorId)), identity("elsewhere", [randomUUID()])] as unknown as AuthConfig;
  const names = ["checker", "owner", "assistant", "leader", "elsewhere", "chekcer"];
  const said = (signs: Array<string | null>, from = settings({ numbers: [{ projectId: randomUUID(), readerActorIds: [] }, { projectId, readerActorIds: names }] }), known = people) =>
    numbersReaderProblems(from, known, asked => { assert.equal(asked, projectId); return signs; });
  const nobody = (n: number) => `1.readerActorIds.${n}: not in the identity file for this project`;
  const out = (n: number, own: number, untold: number) => `1.readerActorIds.${n}: shut out, as it may speak for several groups: it signs for ${own}, and for ${untold} nobody can tell who signs`;
  const cases: Array<[Array<string | null>, string[]]> = [[[], []], [["assistant", null], [out(2, 1, 1)]], [["assistant", "assistant", "owner", "owner", "leader", "leader"], [out(2, 2, 0)]],
    [["checker", "assistant"], []], [[null, "somebody"], []], [[null, null], [out(0, 0, 2), out(2, 0, 2)]]];
  for (const [signs, shut] of cases) {
    const problems = said(signs);
    assert.deepEqual(problems, [{ section: "numbers", state: "partly", detail: [...shut, nobody(4), nobody(5)].join("; ") }], JSON.stringify(signs));
    assert.doesNotMatch(JSON.stringify(problems), new RegExp([...names, projectId].join("|")));
    // The door itself, asked by each of them who can come at all: it lets in whom /health says nothing of, and nobody else.
    const access = numbersAccess({ configuration: async () => settings({ numbers: [{ projectId, readerActorIds: names }] }), identities: async () => people,
      groupsServedBy: async (_project, actorId) => groupsSignedBy(signs.map((_, at) => `${at}`), async at => signs[Number(at)] ?? null, actorId) });
    for (const [n, actorId] of names.slice(0, 4).entries()) assert.equal(await access({ ...reader, actorId }, projectId), !problems[0]!.detail.includes(`1.readerActorIds.${n}:`), `${actorId} ${JSON.stringify(signs)}`);
  }
  // The Leader is one as long as it is written who that is, and the section itself wrong is said already, as closed.
  assert.match(said(["leader", "leader"], Object.defineProperty(settings({ numbers: [{ projectId: randomUUID(), readerActorIds: [] }, { projectId, readerActorIds: ["leader"] }] }), "leaderResultNotices", { get() { throw new ConfigurationSectionClosed("leaderResultNotices"); } }))[0]!.detail, /^1\.readerActorIds\.0: shut out/);
  assert.deepEqual([said([null, null], closed("numbers")), said([null, null], settings({ numbers: [] })), said(["checker", "somebody"], settings({ numbers: [{ projectId, readerActorIds: ["checker"] }] }))], [[], [], []]);
});

test("who signs is asked in the projects where somebody is named, for either, and in each once", () => {
  const [found, both, off, read, none] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
  const groupHarness = [[found, true, ["reviewer"]], [both, true, ["reviewer"]], [off, false, ["reviewer"]], [none, true, []]].map(([projectId, enabled, findReaderActorIds]) => ({ projectId, enabled, findReaderActorIds }));
  const from = { groupHarness, numbers: [{ projectId: both, readerActorIds: ["reader"] }, { projectId: read, readerActorIds: ["reader"] }, { projectId: none, readerActorIds: [] }] } as unknown as Parameters<typeof projectsNamingReaders>[0];
  assert.deepEqual(projectsNamingReaders(from), [found, both, read]);
  assert.deepEqual(projectsNamingReaders({ ...from, groupHarness: undefined }), [both, read]);
  assert.deepEqual(projectsNamingReaders(Object.defineProperty({ ...from }, "numbers", { get() { throw new ConfigurationSectionClosed("numbers"); } })), [found, both], "the one is not kept from its answer by the other");
});

test("an identity file that cannot be read says nothing to those it names nothing for", async () => {
  const torn = async () => { throw new SyntaxError("half written"); };
  const may = mayAsk(settings(), 0, torn), unlisted = mayAsk(settings({ numbers: [] }), 0, torn);
  assert.deepEqual([await may("owner"), await may("leader"), await may("reader"), await may("somebody")], [true, false, true, false]);
  assert.deepEqual([await unlisted("owner"), await unlisted("somebody")], [false, false]);
});

test("who stopped it: the user or the Leader, another agent, or nobody can tell", async () => {
  const people = [{ actorId: "person", projectIds: [projectId], identityKind: "human" }, { actorId: "seat", projectIds: [projectId], identityKind: "agent", senderClass: "session" },
    { actorId: "needs", projectIds: [projectId], identityKind: "agent", senderClass: "requirements" }, { actorId: "plain", projectIds: [projectId], identityKind: "agent" }] as unknown as AuthConfig;
  const stopped = whoStopped({ configuration: async () => settings({ numbers: [] }), identities: async () => people }), blind = whoStopped({ configuration: async () => settings(), identities: async () => { throw new SyntaxError("half written"); } });
  assert.deepEqual(await Promise.all(["owner", "leader", "person", "seat", "needs", "plain", "herald", "gone"].map(actorId => stopped(projectId, actorId))),
    ["hand", "hand", "hand", "agent", "agent", "unknown", "unknown", "unknown"]);
  assert.deepEqual([await stopped(randomUUID(), "owner"), await stopped(randomUUID(), "seat"), await blind(projectId, "owner"), await blind(projectId, "seat")], ["unknown", "unknown", "hand", "unknown"]);
});

test("a section written wrongly is told to the owner and the Leader, and is off for everybody else", async () => {
  const may = mayAsk(closed("numbers"));
  await assert.rejects(may("owner"), ConfigurationSectionClosed);
  await assert.rejects(may("leader"), ConfigurationSectionClosed);
  assert.deepEqual([await may("reader"), await may("somebody")], [false, false]);
  const noNotices = mayAsk(closed("leaderResultNotices"));
  assert.deepEqual([await noNotices("owner"), await noNotices("leader"), await noNotices("reader")], [true, false, true], "who the Leader is stands there");
  assert.equal(await mayAsk(new ConfigurationRefused())("owner"), false);
});

// ---- the address ----

test("who may not ask gets what an address gets that nothing is at, whatever the question", async t => {
  const token = (name: string) => name.repeat(40).slice(0, 40), taskId = "11111111-1111-4111-8111-111111111111";
  const identity = (actorId: string, projectIds = [projectId]) => ({ token: token(actorId), actorId, projectIds, permissions: ["task", "session"] as Array<"task" | "session"> });
  let opened = 0;
  const service = { getProject: async () => ({ id: projectId }), getTaskOrigin: async (_who: Principal, _project: string, id: string) => { opened++; if (id !== taskId) throw new DomainError("FORBIDDEN", "no"); return null; } };
  const webRoot = await mkdtemp(join(tmpdir(), "evoloop-numbers-"));
  await writeFile(join(webRoot, "index.html"), "<!doctype html>");
  t.after(() => rm(webRoot, { recursive: true, force: true }));
  for (const web of [{}, { webRoot }]) await t.test("webRoot" in web ? "with the workbench" : "without it", async t => {
    opened = 0;
    const app = await buildServer({ ...web, service: new Proxy(service, { get: (known, name) => known[name as keyof typeof known] ?? (async () => null) }) as unknown as WorkflowService, credentials: [identity("reader"), identity("somebody"), identity("stranger", [randomUUID()])], ready: async () => true,
      numbers: { now: () => now, whoStopped: async () => "unknown", ownPeople: async () => new Map(), mayAsk: async who => who.actorId === "reader" || who.actorId === "stranger",
        store: () => ({ at: work => work({ deliveries: async () => [delivery(1, [{ result: "failed", reason: "看得见" }], { taskId }), delivery(2, [{ result: "failed", reason: "看不见" }])] } as unknown as NumbersReads) }) } } as never);
    t.after(() => app.close());
    const get = async (actorId: string, path: string) => { const { statusCode, body, headers } = await app.inject({ url: `/api/projects/${projectId}/${path}`, headers: { authorization: `Bearer ${token(actorId)}` } });
      return { statusCode, body: body.replaceAll("numberz", "numbers"), headers: { ...headers, date: "", "content-length": "" } }; };
    const times = `installed=${encodeURIComponent(day(9))}&checked=${encodeURIComponent(day(12))}`;
    for (const actorId of ["somebody", "stranger"]) for (const question of [`deliveries-sent-back?${times}`, "deliveries-sent-back", "nonsense?x=1", "x".repeat(300), "bad-use/more", ""]) {
      const answered = await get(actorId, `numbers/${question}`);
      assert.equal(answered.statusCode, 404);
      assert.deepEqual(answered, await get(actorId, `numberz/${question}`), `${actorId}: ${question}`);
    }
    assert.equal(opened, 0);
    const right = await get("reader", `numbers/deliveries-sent-back?${times}`), said = JSON.parse(right.body);
    assert.equal(right.statusCode, 200, right.body);
    assert.deepEqual([said.after.hit, said.after.hidden, said.after.items.map((item: { reasons: string[] }) => item.reasons)], [2, 1, [["看得见"]]]);
    assert.match((await get("reader", "numbers/nonsense?x=1")).body, /能数的是/);
    assert.match((await get("reader", "numbers/bad-use?installed=昨天&checked=今天")).body, /带时区的时间/);
    assert.equal((await get("reader", `numbers/bad-use?${times}&since=1`)).statusCode, 400);
  });
});

test("a Session is listed for whom it is given to, and never one that somebody opened for themself", async t => {
  const [given, kept, own] = [randomUUID(), randomUUID(), randomUUID()] as const, token = "r".repeat(40), asks: unknown[] = [];
  const app = await buildServer({ service: new Proxy({}, { get: () => async () => null }) as unknown as WorkflowService, ready: async () => true,
    credentials: [{ token, actorId: "reader", projectIds: [projectId], permissions: ["task", "session"], sessionIds: [given, own] }],
    ownSessions: { hidden: async (...asked: [string, string[], string]) => { asks.push(asked); return asked[1].filter(id => id === own); } },
    numbers: { now: () => now, whoStopped: async () => "unknown", ownPeople: async () => new Map(), mayAsk: async () => true, store: () => ({ at: work => work({ platformSince: async () => day(1),
      platformTurns: async () => turns({ of: 3, hits: [given, kept, own].map((sessionId, n) => ({ ...hit(n + 1, day(14)), sessionId })) }) } as unknown as NumbersReads) }) } } as never);
  t.after(() => app.close());
  const { statusCode, body } = await app.inject({ url: `/api/projects/${projectId}/numbers/platform-rejections?code=${code}&installed=${encodeURIComponent(day(9))}&checked=${encodeURIComponent(day(12))}`, headers: { authorization: `Bearer ${token}` } });
  assert.equal(statusCode, 200, body);
  const { after } = JSON.parse(body) as { after: { hit: number; hidden: number; items: Array<{ sessionId: string }> } };
  assert.deepEqual([after.hit, after.hidden, after.items.map(item => item.sessionId)], [3, 2, [given]]);
  assert.ok(!body.includes(kept) && !body.includes(own));
  assert.ok(asks.some(asked => JSON.stringify(asked) === JSON.stringify([projectId, [own], "reader"])));
});
