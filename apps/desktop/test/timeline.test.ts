/** One handing-on of a Task, step by step (canvas board 56): what the records say, and what the one it waits for was at meanwhile. */
import assert from "node:assert/strict";
import test from "node:test";
import type { PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { TaskDetail } from "@evoloop/contracts";
import type { Item } from "../src/shared/steps";
import type { TeamMember } from "../src/shared/team";
import type { DayTurn } from "../src/shared/team-day";
import { longWords } from "../src/renderer/pages/team/handed";
import { beganAt, checksOf, marksOf, saidOf, type Known, givenHistory } from "../src/renderer/pages/team/timeline";

/** `11:55` on the day of the tests, in UTC. */
const at = (time: string, day = 15) => `2026-01-${day}T${time.padStart(5, "0")}:00.000Z`;
const seat = (name: string, more: Partial<TeamMember> = {}) => ({ id: `m-${name}`, name, roleId: `role-${name}`, sessionId: `s-${name}`, sessionIds: [`s-${name}`], state: "idle", chat: null, ...more }) as TeamMember;
const dev = seat("开发"), tester = seat("独立体验"), lead = seat("统筹", { lead: true }), members = [dev, tester, lead];
const made = (more: object = {}) => ({ id: "d1", taskId: "t1", taskRevisionId: "r1", technicalResult: "passed", technicalEvidence: "修好了，照这样试。", actorId: "role-开发", artifactRef: "x", artifactRevision: "1", createdAt: at("11:55"), ...more });
const saw = (result: string, time: string, more: object = {}) => ({ id: `o-${time}`, deliveryId: "d1", observer: "role-独立体验", actorId: "role-独立体验", result, reason: "点了没反应。", evidence: "", createdAt: at(time), ...more });
const task = (more: { state?: string; [key: string]: unknown } = {}) => { const { state = "in_progress", ...rest } = more;
  return { task: { id: "t1", state, owner: "role-开发" }, revision: { id: "r1", state, actorId: "role-统筹", reason: "", createdAt: at("9:00") }, proposal: { consumer: "role-独立体验", acceptanceMode: "independent_agent" }, deliveries: [made()], observations: [], closures: [], completion: null, ...rest } as unknown as TaskDetail; };
const item = (more: Partial<Item> = {}): Item => ({ key: "t1", taskId: "t1", title: "交接报错", step: "试", waits: "try", since: at("11:55"), by: "role-独立体验", from: "s-开发", back: false, yours: false, going: false, over: false, ...more });
const turn = (who: string, from: string, to: string | null, taskId: string | null, title: string | null = null, day = 15): DayTurn => ({ id: `${who} ${from}`, sessionId: `s-${who}`, from: at(from, day), to: to && at(to), last: at(to ?? from), taskId, title });
const known = (more: Partial<Known> & { turns?: DayTurn[]; whole?: boolean } = {}): Known => {
  const { turns = [], whole = true, ...rest } = more, detail = rest.detail ?? task(), handoffs = rest.handoffs ?? [], assignment = rest.assignment ?? null, team = rest.members ?? members;
  return { detail, handoffs, assignment, revisions: null, followUp: null, began: beganAt(detail, handoffs, assignment), item: item(), late: true, words: "等它试", day: { turns, owners: {}, whole, start: Date.parse(at("0:00")) }, members: team, awaited: tester, stops: 0, me: "me",
    now: Date.parse(at("14:42")), who: id => team.find(each => each.roleId === id || each.sessionIds.includes(id)) ?? { id, name: id.startsWith("role-") || id.startsWith("s-") ? null : id }, clock: when => new Date(when).toISOString().slice(11, 16), ...rest };
};
const seen = (more: Parameters<typeof known>[0] = {}) => marksOf(known(more)).map(mark => [mark.at && mark.at.slice(11, 16), mark.text, mark.look]);

test("from when it was handed over: what the one it waits for was at instead, and what was written of it", () => {
  const busy = { ...tester, state: "working" as const };
  assert.deepEqual(seen({ members: [dev, busy, lead], awaited: busy, followUp: { at: at("14:10"), text: "统筹：叫过它一次" }, turns: [turn("独立体验", "11:30", "12:48", "t2", "导出"), turn("独立体验", "14:20", null, "t3", "登录页")] }), [
    ["11:55", "开发交了", "done"],
    ["11:55", "独立体验在忙“导出”，到 12:48", "quiet"],
    ["14:10", "统筹：叫过它一次", "quiet"],
    ["14:20", "独立体验正在忙“登录页”", "now"],
  ]);
});

test("one the service tries again is not said to have nothing in hand, and when is said on the way over the line", () => {
  const waiting = { ...tester, retryAt: at("15:00") };
  const last = (more: Partial<Known> = {}) => marksOf(known({ awaited: waiting, members: [dev, waiting, lead], ...more })).at(-1)!;
  assert.deepEqual([last().text, last().title], ["独立体验正在接上", "15:00 再试"]);
  assert.equal(last({ now: Date.parse(at("15:01")) }).title, undefined, "the time has passed");
  assert.equal(last({ offline: true }).text, "独立体验手上空着，这件还没动静");
});

test("at nothing any more, and it lies there: since when is said, red once it waits too long", () => {
  const free = { turns: [turn("独立体验", "11:30", "12:48", "t2", "导出"), turn("独立体验", "13:00", "13:05", null)], followUp: { at: at("14:10"), text: "统筹：叫过它一次" } };
  assert.deepEqual(seen(free).slice(2), [["13:05", "独立体验手上空了，这件还没动静", "late"], ["14:10", "统筹：叫过它一次", "quiet"]], "a word said is no work, but until then they were at something");
  assert.equal(seen({ ...free, late: false })[2]![2], "quiet");
  assert.deepEqual(seen().at(-1), [null, "独立体验手上空着，这件还没动静", "late"], "at nothing the whole time");
  // Begun, and put down with nothing said of it.
  assert.deepEqual(seen({ turns: [turn("独立体验", "12:00", "12:30", "t1")] }).slice(1), [["12:00", "独立体验在试这件，到 12:30", "quiet"], ["12:30", "独立体验停下了，还没说结果", "late"]]);
});

test("what is not known is not said: a day not read to its end, a Session not known to rest, a handing from before today", () => {
  assert.deepEqual(seen({ whole: false, turns: [turn("独立体验", "12:00", null, "t2", "导出")] }), [["11:55", "开发交了", "done"], ["12:00", "独立体验在忙“导出”", "quiet"]], "whether it goes on is not known");
  assert.deepEqual(seen({ turns: [turn("独立体验", "12:00", null, "t2", "导出")] }).slice(1), [["12:00", "独立体验在忙“导出”", "quiet"], [null, "独立体验手上空着，这件还没动静", "late"]], "it rests, and when that Turn ended was never told");
  assert.deepEqual(seen({ day: null }), [["11:55", "开发交了", "done"]]);
  const starting = { ...tester, state: "starting" as const };
  assert.equal(seen({ awaited: starting, members: [dev, starting, lead] }).length, 1);
  assert.deepEqual(seen({ detail: task({ deliveries: [made({ createdAt: at("20:00", 14) })] }), item: item({ since: at("20:00", 14) }) }).at(-1), [null, "独立体验手上空着", "late"], "whether they looked at it yesterday is not among today's");
  assert.deepEqual(seen({ awaited: null }), [["11:55", "开发交了", "done"]], "a person, or somebody the team does not list");
  assert.deepEqual(seen({ who: () => null, awaited: null })[0], ["11:55", "有人交了", "done"]);
  assert.deepEqual(seen({ awaited: null, words: "还没人试" }), [["11:55", "开发交了", "done"], [null, "还没人试", "late"]], "nobody was asked to: over the lines there is no name that says whom it waits for");
});

test("sent back: tried before that and made again after it, each by whoever's it was", () => {
  const maker = { ...dev, state: "working" as const }, detail = task({ observations: [saw("failed", "12:40")] });
  const back = { detail, item: item({ step: "做", waits: "work", by: "s-开发", from: "role-独立体验", back: true, going: true }), awaited: maker, members: [maker, tester, lead], late: false, words: "返工" };
  assert.deepEqual(seen({ ...back, turns: [turn("开发", "11:00", "11:58", "t1"), turn("独立体验", "12:10", "12:41", "t1"), turn("统筹", "12:45", "12:50", "t1"), turn("开发", "13:00", null, "t1")] }), [
    ["11:55", "开发交了", "done"],
    ["12:10", "独立体验在试这件，到 12:41", "quiet"],
    ["12:40", "独立体验退回了", "bad"],
    ["13:00", "开发正在做这件", "now"],
  ], "its own Turn that was still ending, and a word of the lead's about it, are neither");
  assert.deepEqual(seen({ ...back, item: item({ step: "做", waits: "again", by: "s-开发", from: "role-独立体验", back: true }), awaited: dev, members, turns: [turn("开发", "13:00", "13:20", "t1")] }).slice(2),
    [["13:00", "开发在做这件，到 13:20", "quiet"], ["13:20", "开发停下了，还没交", "quiet"]]);
  assert.deepEqual(seen({ ...back, day: null }).at(-1), [null, "返工", "now"], "at work by the list, and the day was not read");
});

test("what was said of it: not looked at is not passed", () => {
  const told = (...observations: object[]) => seen({ detail: task({ observations }), item: item({ step: "上线", waits: "close", by: "leader" }), awaited: null, late: false, words: "试过了，等关掉" }).slice(1);
  assert.deepEqual(told(saw("used", "12:00")), [["12:00", "独立体验试过，通过", "done"], [null, "试过了，等关掉", "quiet"]]);
  assert.equal(told(saw("used", "12:00", { conditionReview: { results: [{ result: "passed" }, { result: "notChecked" }] } }))[0]![1], "独立体验试过，有 1 条没看成");
  assert.deepEqual(told(saw("notUsed", "12:00", { conditionReview: { results: [{ result: "notChecked" }] } }))[0], ["12:00", "独立体验试过，还有没核到的", "quiet"]);
  assert.deepEqual(seen({ detail: task({ deliveries: [made({ technicalResult: "failed" })] }), awaited: null })[0], ["11:55", "开发交了，自己检查没过", "bad"]);
});

test("nothing handed over yet: from when it was given to whoever has it", () => {
  const given = (state: string, more: object = {}) => ({ taskId: "t1", state, target: { kind: "owned", sessionId: "s-开发" }, recipientActorId: "role-开发", actorId: "role-统筹", updatedAt: at("10:00"), ack: null, ...more }) as unknown as Known["assignment"];
  const take = { detail: task({ state: "todo", deliveries: [] }), item: item({ step: "写清", waits: "take", by: "s-开发", from: null }), awaited: dev };
  assert.deepEqual(seen({ ...take, assignment: given("assigned") }), [["10:00", "统筹交给开发", "done"], [null, "开发手上空着，这件还没动静", "late"]]);
  const accepted = given("accepted", { ack: { at: at("10:20"), actorId: "role-开发" }, actorId: "role-开发", updatedAt: at("10:20") });
  assert.deepEqual(seen({ ...take, assignment: accepted, item: item({ step: "写清", waits: "turn", by: "s-开发", place: 1 }), late: false }), [["10:20", "开发接了", "done"], [null, "下一件就是这件", "now"]]);
  assert.deepEqual(seen({ ...take, assignment: accepted, item: item({ step: "写清", waits: "turn", by: "s-开发", place: 3 }), late: false, words: "排在第 3 个" }).at(-1), [null, "排在第 3 个", "quiet"]);
  // What was delivered on an older wording is no part of it.
  assert.equal(beganAt(task({ deliveries: [made({ taskRevisionId: "r0" })] }), [], accepted), at("10:20"));
  assert.equal(beganAt(task({ deliveries: [] }), [], given("released")), at("9:00"), "nobody has it: from when it was last written");
  const revisions = [{ id: "r0", state: "todo", actorId: "role-统筹", reason: "Initial task", createdAt: at("8:00") }, { id: "r1", state: "in_progress", actorId: "role-开发", reason: "", createdAt: at("10:30") }] as unknown as Known["revisions"];
  assert.deepEqual(seen({ detail: task({ deliveries: [] }), assignment: accepted, revisions, item: item({ step: "做", waits: "work", going: true, by: "s-开发" }), awaited: dev, words: "正在做", day: null }), [["10:20", "开发接了", "done"], ["10:30", "开工了", "done"], [null, "正在做", "now"]]);
});

test("given to a person by hand: each step of the last time, and what was said with it", () => {
  const step = (version: number, state: string, time: string, note: string, actorId = "me") => ({ taskId: "t1", version, state, at: at(time), note, assignedBy: "role-统筹", recipientActorId: "me", actorId }) as unknown as Known["handoffs"][number];
  const handoffs = [step(6, "submitted", "11:00", "办完了，单子在桌上。"), step(5, "accepted", "10:10", "接手了"), step(4, "assigned", "10:00", "把单子理一下。", "role-统筹"), step(3, "released", "9:50", "换个人", "role-统筹"), step(1, "assigned", "9:40", "旧的", "role-统筹")];
  const detail = task({ deliveries: [] }), of = { detail, handoffs, item: item({ step: "做", waits: "check", by: "leader", from: "me" }), awaited: lead, words: "等它核对", who: (id: string) => ({ id, name: id === "me" ? "你" : "统筹" }) };
  assert.deepEqual(seen(of), [["10:00", "统筹交给你", "done"], ["10:10", "你接了", "done"], ["11:00", "你交回来了", "done"], [null, "等它核对", "late"]]);
  assert.deepEqual(saidOf(detail, handoffs, at("10:00")).map(({ by, words }) => [by, words]), [["role-统筹", "把单子理一下。"], ["me", "办完了，单子在桌上。"]], "what a button writes by itself is nobody's word");
  assert.deepEqual(seen({ ...of, handoffs: [step(5, "returned", "10:30", "没有权限"), ...handoffs.slice(2)] }).slice(1, 2), [["10:30", "你退回了", "bad"]]);
});

test("what stands still ends with the stop, which is said by the page; what waits for the person is told where", () => {
  assert.deepEqual(seen({ item: item({ step: "做", waits: "held", stop: { id: "x", memberId: dev.id, since: at("12:36") } }), stops: 1, awaited: null }), [["11:55", "开发交了", "done"]]);
  assert.deepEqual(seen({ item: item({ yours: true, going: false }), awaited: null }).at(-1), [null, "在“今天”等你", "yours"]);
  assert.deepEqual(seen({ item: item({ step: "做", waits: "again", back: true, yours: true, stop: { id: "x", memberId: dev.id, since: at("12:36") } }), stops: 1, awaited: null }).at(-1), [null, "在“今天”等你", "yours"], "who has it stands still, and it is for the person all the same");
  assert.deepEqual(seen({ item: item({ waits: "task", over: true, task: { id: "t9", title: "测试库", over: "cancelled" } }), awaited: null, words: "“测试库”取消了" }).at(-1), [null, "“测试库”取消了", "late"]);
  assert.deepEqual(seen({ item: null, detail: task({ state: "done", closures: [{ id: "c", deliveryId: "d1", actorId: "role-统筹", reason: "", createdAt: at("14:00") }], deliveries: [made({ taskRevisionId: "r0" })] }) }), [["11:55", "开发交了", "done"], ["14:00", "办完了", "done"]], "gone from the list while it was open");
});

test("who has it stands still at another: that stands over the lines, and is not said again as how it is now", () => {
  const hand = { step: "做", waits: "turn", back: true, from: "role-独立体验", by: "s-开发" } as const, now = (more: Partial<Item>) => seen({ item: item({ ...hand, ...more }), words: more.halted ? "停住了" : "返工", awaited: dev }).filter(([at]) => at === null);
  assert.deepEqual([now({}).length, now({ halted: true }).length], [1, 0]);
});

test("what the service did for a Session of a person's own is not said to be done by the one of the team it signs as", () => {
  const forThem = "检查过了，服务替自己开的会话交付。", detail = task({ deliveries: [made({ reason: forThem })] });
  assert.deepEqual([seen({ detail })[0], seen({ detail: task({ deliveries: [made({ reason: "改好了。" })] }) })[0]], [["11:55", "有人交了", "done"], ["11:55", "开发交了", "done"]]);
  assert.deepEqual(saidOf(detail, [], at("10:00")).map(({ by, words }) => [by, words]), [[null, "修好了，照这样试。"]]);
  const revisions = (reason: string) => [{ id: "r0", state: "in_progress", actorId: "role-统筹", reason: "", createdAt: at("8:00") }, { id: "r1", state: "cancelled", actorId: "role-统筹", reason, createdAt: at("12:30") }] as unknown as Known["revisions"];
  const last = (reason: string) => seen({ item: null, detail: task({ state: "cancelled" }), revisions: revisions(reason) }).at(-1);
  assert.deepEqual([last("PR 没合就关了，服务代办取消。"), last("不做了")], [["12:30", "有人取消了", "quiet"], ["12:30", "统筹取消了", "quiet"]]);
});

test("six lines at most: what was written down before what somebody was at, the newest of both", () => {
  const observations = ["12:00", "12:10", "12:20"].map(time => saw("notUsed", time, { observer: "somebody", conditionReview: { results: [{ result: "notChecked" }] } })), turns = ["12:05", "12:30", "12:50", "13:10"].map((from, n) => turn("独立体验", from, `13:${20 + n}`, `t${n + 2}`, `活 ${n}`));
  const marks = seen({ detail: task({ observations }), turns });
  assert.equal(marks.length, 6); assert.equal(marks[0]![1], "开发交了"); assert.deepEqual(marks.at(-1), ["13:23", "独立体验手上空了，这件还没动静", "late"]);
  assert.equal(marks.filter(([, text]) => text!.includes("在忙")).length, 1, "of what they were at, only the last fits"); assert.ok(marks.some(([, text]) => text!.includes("活 3")));
  assert.equal(seen({ detail: task({ observations }), turns, stops: 3, item: item({ stop: { id: "x", memberId: dev.id, since: null } }) }).length, 3);
  assert.equal(seen({ detail: task({ observations }), turns, stops: 9, item: item({ stop: { id: "x", memberId: dev.id, since: null } }) }).length, 0);
});

test("two seats of one role: who made it does not try it, whichever of them speaks", () => {
  const other = seat("开发 2", { roleId: "role-开发", state: "working" });
  assert.deepEqual(seen({ members: [dev, other, tester, lead], turns: [turn("开发 2", "12:00", null, "t1")], awaited: null }), [["11:55", "开发交了", "done"]]);
  // Asked for by its Session, it is that seat that tries it.
  const asked = { ...other, state: "idle" as const }, of = { members: [dev, asked, tester, lead], awaited: asked, detail: task({ deliveries: [made({ actorId: "s-开发" })] }), item: item({ by: "s-开发 2" }) };
  assert.deepEqual(seen({ ...of, turns: [turn("开发 2", "12:00", "12:30", "t1")] }).slice(1), [["12:00", "开发 2在试这件，到 12:30", "quiet"], ["12:30", "开发 2停下了，还没说结果", "late"]]);
  // Nobody was written down to try it, so it lies with who made it: that they did not take it up is no news.
  assert.deepEqual(seen({ awaited: dev, item: item({ by: "role-开发" }), turns: [turn("开发", "11:00", "11:58", "t1")] }), [["11:55", "开发交了", "done"], ["11:58", "开发手上空了", "late"]]);
});

test("the words they gave with it, in the order they were said", () => {
  const detail = task({ observations: [saw("failed", "12:40"), saw("notUsed", "10:00")], completion: { liveUse: { handedOver: null, plan: null, records: [{ id: "u", deliveryId: "d1", actorId: "me", seen: "用着卡。", result: "bad", createdAt: at("13:00") }] } } });
  assert.deepEqual(saidOf(detail, [], at("11:55")).map(({ by, at, words }) => [by, at.slice(11, 16), words]), [["role-开发", "11:55", "修好了，照这样试。"], ["role-独立体验", "12:40", "点了没反应。"], ["me", "13:00", "用着卡。"]]);
  assert.deepEqual(saidOf(task({ deliveries: [made({ technicalEvidence: "  " })] }), [], at("11:55")), []);
  assert.deepEqual(saidOf(detail, [], at("11:55"), { by: "as-lead", at: at("12:50"), words: "先看日志。再重跑。" }).map(({ by, words, signed }) => [by, words, signed]).slice(1, 3), [["role-独立体验", "点了没反应。", undefined], ["as-lead", "先看日志。再重跑。", true]], "what was written on it goes among them, by when it was");
  assert.equal(saidOf(detail, [], at("12:45"), { by: "as-lead", at: at("12:41"), words: "先看日志。再重跑。" })[0]!.words, "先看日志。再重跑。", "it is of the stop, though the work was given out again since");
});

test("the checks of a pull request: not read is not passed, and those of a later state are not of what was handed in", () => {
  const sha = "a".repeat(40), status = (checks: string[], more: Partial<PullRequestStatus> = {}, headSha = sha) => ({ number: 3, stale: false, error: null, fetchedAt: at("12:00"), snapshot: { number: 3, title: "", url: "", state: "open", headBranch: "", baseBranch: "", headSha, commitCount: 1, checks: checks.map(status => ({ name: "x", status, detailsUrl: null })) }, ...more }) as PullRequestStatus;
  const words = (...of: Parameters<typeof status>) => { const checks = checksOf(status(...of), sha); return checks && [checks.text, checks.look]; };
  assert.deepEqual(words(["success", "skipped"]), ["PR 的检查全过", "good"]);
  assert.deepEqual(words(["success", "failure", "pending", "cancelled"]), ["PR 的检查，2 项没过", "bad"]);
  assert.deepEqual(words(["success", "pending"]), ["PR 的检查还在跑", "going"]);
  assert.equal(words([]), null);
  assert.deepEqual(words(["success"], { stale: true }), ["PR 的检查没读到", "unread"]);
  assert.deepEqual(words([], { snapshot: null }), ["PR 的检查没读到", "unread"]);
  assert.deepEqual(words(["success"], {}, "b".repeat(40)), ["PR 的检查全过，交了以后又改过", "good"]);
  // Written down short, it is the same one as far as it goes.
  const short = (revision: string) => checksOf(status(["success"]), revision)!.text;
  assert.deepEqual([short("aaaaaaa"), short("bbbbbbb"), short("1")], ["PR 的检查全过", "PR 的检查全过，交了以后又改过", "PR 的检查全过"]);
});

test("sent back today: that they did not take it up is said from then on, not from when they had handed it over", () => {
  const detail = task({ observations: [saw("failed", "12:40")] }), of = { detail, item: item({ step: "做", waits: "again", by: "s-开发", from: "role-独立体验", back: true, since: at("12:40") }), awaited: dev };
  assert.deepEqual(seen({ ...of, turns: [turn("开发", "11:00", "11:58", "t1")] }), [["11:55", "开发交了", "done"], ["12:40", "独立体验退回了", "bad"], [null, "开发手上空着，这件还没动静", "late"]], "at nothing since before it came back");
  assert.deepEqual(seen({ ...of, turns: [turn("开发", "12:20", "13:10", "t2", "导出")] }).at(-1), ["13:10", "开发手上空了，这件还没动静", "late"]);
  // To be tried only from later on: until then it was not theirs to take up.
  assert.deepEqual(seen({ item: item({ since: at("13:30") }), turns: [turn("独立体验", "11:00", "12:10", "t2", "导出")] }).at(-1), [null, "独立体验手上空着，这件还没动静", "late"]);
  assert.deepEqual(seen({ ...of, detail: task({ deliveries: [made({ createdAt: at("20:00", 14) })], observations: [saw("failed", "12:40")] }) }).at(-1), [null, "开发手上空着，这件还没动静", "late"], "handed over yesterday, and theirs again since today");
});

test("made again without a new wording: after a bad use, a check of its own that failed, and whatever others say since", () => {
  const again = { item: item({ step: "做", waits: "again", by: "s-开发", back: true, since: at("13:00") }), awaited: dev, late: false }, redone = [turn("开发", "11:00", "11:58", "t1"), turn("开发", "13:10", "13:40", "t1")];
  const after = [["13:10", "开发在做这件，到 13:40", "quiet"], ["13:40", "开发停下了，还没交", "quiet"]];
  const badUse = task({ observations: [saw("used", "12:10")], completion: { liveUse: { handedOver: null, plan: null, records: [{ id: "u", deliveryId: "d1", actorId: "me", seen: "用着卡。", result: "bad", createdAt: at("13:00") }] } } });
  // Of a bad use the list does not say since when.
  const worse = { ...again, item: item({ step: "做", waits: "again", by: "s-开发", back: true, since: null }), detail: badUse };
  assert.deepEqual(seen({ ...worse, turns: redone }).slice(-2), after);
  assert.deepEqual(seen({ ...worse, turns: redone.slice(0, 1) }).slice(-2), [["13:00", "me用过，不好用", "bad"], [null, "开发手上空着，这件还没动静", "quiet"]], "it was theirs again from then on only");
  const own = { ...again, item: item({ step: "做", waits: "again", by: "s-开发", since: at("11:55") }), detail: task({ deliveries: [made({ technicalResult: "failed" })] }) };
  assert.deepEqual(seen({ ...own, turns: redone }), [["11:55", "开发交了，自己检查没过", "bad"], ...after], "the Turn that handed it over is no new one");
  assert.deepEqual(seen({ ...own, turns: redone.slice(0, 1) }).at(-1), ["11:58", "开发手上空了", "quiet"], "it never left them");
  const heard = task({ observations: [saw("failed", "12:40"), saw("notUsed", "12:50", { observer: "someone", conditionReview: { results: [{ result: "notChecked" }] } })] });
  assert.deepEqual(seen({ ...again, item: item({ step: "做", waits: "again", by: "s-开发", back: true, since: at("12:40") }), detail: heard, turns: redone }).slice(-2), after);
});

test("they did say something of it, or were at something nobody wrote down: that is not held against them", () => {
  const part = saw("notUsed", "12:40", { conditionReview: { results: [{ result: "notChecked" }] } });
  assert.deepEqual(seen({ detail: task({ observations: [part] }), turns: [turn("独立体验", "12:10", "12:41", "t1")] }).slice(1), [["12:10", "独立体验在试这件，到 12:41", "quiet"], ["12:40", "独立体验试过，还有没核到的", "quiet"], ["12:41", "独立体验手上空了", "late"]]);
  // Under the identity it signs with, it is still them.
  const signs = (id: string) => id === "acceptor" ? tester : [dev, tester, lead].find(each => each.roleId === id) ?? null;
  assert.equal(seen({ who: signs, detail: task({ observations: [{ ...part, observer: "acceptor" }] }), turns: [turn("独立体验", "12:10", "12:41", "t1")] }).at(-1)![1], "独立体验手上空了");
  assert.deepEqual(seen({ turns: [turn("独立体验", "12:00", "12:40", null)] }).at(-1), ["12:40", "独立体验手上空了", "late"], "forty minutes at nothing that is told");
});

test("who tries it: only who was asked to, where that is one of the team, as the list has it", () => {
  const architect = seat("架构", { state: "working" }), team = [dev, tester, architect, lead], about = [turn("架构", "14:30", null, "t1")];
  assert.deepEqual(seen({ members: team, turns: about }), [["11:55", "开发交了", "done"], [null, "独立体验手上空着，这件还没动静", "late"]], "a message about it is no trying");
  assert.deepEqual(seen({ members: team, turns: about, item: item({ yours: true, by: "me" }), awaited: null, detail: task({ proposal: { consumer: "me", acceptanceMode: "human_required" } }) }), [["11:55", "开发交了", "done"], [null, "在“今天”等你", "yours"]]);
  // Tried by whom it was asked of, and since then it waits for somebody else.
  assert.deepEqual(seen({ members: team, turns: [turn("独立体验", "12:00", "12:30", "t1"), turn("架构", "12:05", "12:10", "t1")], detail: task({ observations: [saw("used", "12:28")] }), item: item({ step: "上线", waits: "close", by: "leader" }), awaited: null, late: false, words: "等关掉" }).map(([, text]) => text),
    ["开发交了", "独立体验在试这件，到 12:30", "独立体验试过，通过", "等关掉"]);
  // Asked of an identity nobody in the team is known by, it may be any but who made it and the lead.
  assert.equal(seen({ members: team, turns: about, item: item({ by: "outside", going: true }), awaited: null, detail: task({ proposal: { consumer: "outside", acceptanceMode: "independent_agent" } }) }).at(-1)![1], "架构正在试这件");
});

test("who handed it over is told by the one they are, also under the identity they sign with", () => {
  const who = (id: string) => id === "worker" ? dev : members.find(each => each.roleId === id || each.sessionIds.includes(id)) ?? null;
  const signed = task({ task: { id: "t1", state: "in_progress", owner: null }, deliveries: [made({ actorId: "leader", submittedByActorId: "worker" })] });
  assert.deepEqual(seen({ who, detail: signed, item: item({ from: null, by: "outside" }), awaited: null, turns: [turn("开发", "11:00", "12:05", "t1")] }), [["11:55", "开发交了", "done"]], "its Turn that was still ending is not one of trying it");
});

test("who has it to make is making it, also while it stands still or waits for the person", () => {
  const of = { detail: task({ deliveries: [], task: { id: "t1", state: "in_progress", owner: null } }), awaited: null, turns: [turn("开发", "12:00", "12:30", "t1"), turn("统筹", "12:40", "12:50", "t1")] };
  assert.deepEqual(seen({ ...of, item: item({ step: "做", waits: "work", by: "s-开发", yours: true, asked: true }) }), [["12:00", "开发在做这件，到 12:30", "quiet"], [null, "在“今天”等你", "yours"]]);
  assert.deepEqual(seen({ ...of, item: item({ step: "做", waits: "unsure", by: "s-开发", stop: { id: "x", memberId: dev.id, since: at("12:36") } }), stops: 1 }), [["12:00", "开发在做这件，到 12:30", "quiet"]]);
});

test("handed back by hand, and written down after it was looked at: nobody spoke of a check", () => {
  const step = (version: number, state: string, time: string, note: string, more: object = {}) => ({ taskId: "t1", version, state, at: at(time), note, assignedBy: "role-统筹", recipientActorId: "me", actorId: "me", ...more }) as unknown as Known["handoffs"][number];
  const reviewed = step(3, "reviewed", "11:55", "看过了。", { actorId: "role-统筹", deliveryId: "d1" }), detailOf = (technicalResult: string) => task({ deliveries: [made({ technicalResult, technicalEvidence: "没有权限，做不了。", submittedByActorId: "me" })] });
  const of = (state: string, technicalResult: string, handoffs = [reviewed, step(2, state, "9:30", "没有权限，做不了。"), step(1, "assigned", "9:00", "把单子理一下。")]) => seen({ handoffs, detail: detailOf(technicalResult), who: id => ({ id, name: id === "me" ? "你" : "统筹" }), awaited: null, item: null });
  assert.deepEqual(of("returned", "failed"), [["09:30", "你退回了", "bad"], ["11:55", "统筹核对过了", "done"]], "when they did it, not when it was looked at");
  assert.deepEqual(of("submitted", "passed"), [["09:30", "你交回来了", "done"], ["11:55", "统筹核对过了", "done"]]);
  const handoffs = [reviewed, step(2, "returned", "9:30", "没有权限，做不了。")], detail = detailOf("failed");
  assert.deepEqual(saidOf(detail, handoffs, beganAt(detail, handoffs, null)).map(({ at, words }) => [at.slice(11, 16), words]), [["09:30", "没有权限，做不了。"], ["11:55", "看过了。"]], "once, when they said it");
  // What came before it was not read: it is not told by the wrong hour.
  assert.deepEqual(of("returned", "failed", [reviewed]), [["11:55", "统筹核对过了", "done"]]);
});

test("a wording the service wrote for its own ends, and an assignment it wrote anew at the start, say what they are", () => {
  const revisions = [{ id: "r0", state: "todo", actorId: "role-统筹", reason: "Initial task", createdAt: at("8:00") }, { id: "r1", state: "in_progress", actorId: "role-开发", reason: "", createdAt: at("10:30") },
    { id: "r2", state: "in_progress", actorId: "worker", reason: "修好了", createdAt: at("11:55") }, { id: "r3", state: "in_progress", actorId: "role-统筹", reason: "多加一条", createdAt: at("13:00") }] as unknown as Known["revisions"];
  const given = (more: object) => ({ taskId: "t1", state: "assigned", target: { kind: "owned", sessionId: "s-开发" }, recipientActorId: "worker", actorId: "role-统筹", updatedAt: at("10:26"), ack: null, reason: "先做这件", ...more }) as unknown as Known["assignment"];
  const making = { detail: task({ deliveries: [made({ taskRevisionId: "r2" })], revision: { id: "r3", state: "in_progress", actorId: "role-统筹", reason: "", createdAt: at("13:00") } }), item: item({ step: "做", waits: "work", going: true, by: "s-开发" }), awaited: dev, words: "正在做", day: null, revisions };
  assert.deepEqual(seen({ ...making, assignment: given({}) }).map(([, text]) => text), ["统筹交给开发", "开工了", "开发交了", "统筹改了任务", "正在做"]);
  for (const reason of ["Session line: assigned on the started revision (entry 5f0c)", "Runtime dispatch reserved with unchanged Task input"])
    assert.deepEqual(seen({ ...making, detail: task({ deliveries: [] }), revisions: null, assignment: given({ reason, actorId: "controller" }) }), [["10:26", "开工了", "done"], [null, "正在做", "now"]], reason);
});

test("asked whether they take it, a Turn on it is one in which they read it, and not one in which they make it", () => {
  const given = { taskId: "t1", state: "assigned", target: { kind: "owned", sessionId: "s-开发" }, recipientActorId: "role-开发", actorId: "role-统筹", updatedAt: at("10:00"), ack: null } as unknown as Known["assignment"];
  const take = { detail: task({ state: "todo", deliveries: [] }), item: item({ step: "写清", waits: "take", since: at("10:00"), by: "s-开发", from: null }), awaited: dev, assignment: given };
  assert.deepEqual(seen({ ...take, turns: [turn("开发", "10:02", "10:06", "t1")] }), [["10:00", "统筹交给开发", "done"], ["10:02", "开发在看这件，到 10:06", "quiet"], ["10:06", "开发停下了，还没说接不接", "late"]]);
  // Before it was given to them it was theirs, too: that is not what they were asked now.
  assert.deepEqual(seen({ ...take, assignment: null, turns: [turn("开发", "9:30", "9:50", "t1")] })[0], ["09:30", "开发在做这件，到 09:50", "quiet"]);
  const busy = { ...dev, state: "working" as const }, going = { ...take, members: [busy, tester, lead], awaited: busy, item: item({ step: "写清", waits: "take", since: at("10:00"), by: "s-开发", from: null, going: true }), late: false, words: "正在看" };
  assert.deepEqual(seen({ ...going, turns: [turn("开发", "14:40", null, "t1")] }).at(-1), ["14:40", "开发正在看这件", "now"]);
});

test("a Task that was over and is written as to be done again was opened again, whatever words it was given", () => {
  const revisions = (...states: string[]) => states.map((state, index) => ({ id: `r${index}`, state, actorId: "role-统筹", reason: index ? "再看看" : "Initial task", createdAt: at(`${8 + index}:00`) })) as unknown as Known["revisions"];
  const told = (...states: string[]) => seen({ detail: task({ deliveries: [], state: "todo", revision: { id: "r0", state: "todo", actorId: "role-统筹", reason: "", createdAt: at("8:00") } }), revisions: revisions(...states), item: null, day: null }).map(([, text]) => text);
  assert.deepEqual(told("todo", "in_progress", "done", "todo"), ["统筹写下的", "开工了", "统筹重开了"]);
  assert.deepEqual(told("todo", "cancelled", "todo"), ["统筹写下的", "统筹取消了", "统筹重开了"]);
  assert.deepEqual(told("todo", "in_progress", "todo"), ["统筹写下的", "开工了", "统筹退回待办"], "begun, and put back to be done: the words 记录 has for it");
  assert.deepEqual(told("todo", "todo"), ["统筹写下的", "统筹改了任务"]);
});

test("over the opened one: how long only where it is told since when", () => {
  assert.equal(longWords(item({ going: true }), "正在试", 45 * 60_000, null), "正在试", "that long ago it was handed over, not taken up");
  assert.equal(longWords(item({ going: true, waits: "work" }), "正在做", 45 * 60_000, null), "正在做 45 分钟");
  assert.equal(longWords(item(), "等它试", 45 * 60_000, null), "等了 45 分钟");
  const stop = { id: "x", memberId: "dev", since: null };
  assert.deepEqual([longWords(item({ stop }), "停住了", 45 * 60_000, null), longWords(item({ stop, back: true }), "返工", 45 * 60_000, null), longWords(item({ stop, back: true }), "返工", null, null), longWords(item({ waits: "again", back: true }), "返工", 45 * 60_000, null), longWords(item({ waits: "again", back: true }), "返工", null, null), longWords(item({ waits: "work", back: true, going: true }), "返工", 45 * 60_000, null)], ["停了 45 分钟", "返工", "返工", "返工，等了 45 分钟", "返工", "返工 45 分钟"], "sent back, it is to be made again whoever stands still: for how long they do is said in their own line");
  // Somebody at it is told by the Turns of the day: by an old reading of them it is not said any more, as in the lines under it. A Run the list tells.
  const old = { whole: false }, byTurns = { going: true, byTurns: true as const };
  assert.deepEqual([longWords(item(byTurns), "正在试", 45 * 60_000, old), longWords(item({ going: true, waits: "work" }), "正在做", 45 * 60_000, old), longWords(item(), "等它试", 45 * 60_000, old), longWords(item(byTurns), "正在试", null, { whole: true }), longWords(item({ going: true, waits: "assign" }), "正在做", null, old)], ["", "正在做 45 分钟", "等了 45 分钟", "正在试", "正在做"], "the goal map tells it, too");
  assert.equal(longWords(item({ ...byTurns, waits: "again", back: true }), "返工", 45 * 60_000, old), "返工", "that it was sent back no Turn tells");
});

test("it was at it, and has handed nothing over: whichever of two clocks was read first, and also in the Turn it handed over in", () => {
  const ms = (time: string, more: number) => new Date(Date.parse(at(time)) + more).toISOString(), ran = { ...turn("开发", "12:00", "12:30", "t1"), to: ms("12:30", 12), last: ms("12:30", 12) };
  const hand = { detail: task({ deliveries: [] }), item: item({ step: "做", waits: "hand", by: "s-开发", from: null, since: ms("12:30", 21) }), awaited: dev };
  assert.deepEqual(seen({ ...hand, turns: [ran] }).slice(-2), [["12:00", "开发在做这件，到 12:30", "quiet"], ["12:30", "开发停下了，还没交", "late"]]);
  assert.deepEqual(seen({ ...hand, item: item({ step: "做", waits: "again", by: "s-开发", from: null, since: ms("12:30", 21) }), turns: [ran] }).at(-1), ["12:30", "开发停下了，还没交", "late"]);
  assert.equal(seen(hand).at(-1)![1], "开发手上空着，还没交", "it did take that one up");
  // Sent back while the Turn it was handed over in still went on.
  const back = { detail: task({ observations: [saw("failed", "12:40")] }), item: item({ step: "做", waits: "again", by: "s-开发", from: "role-独立体验", back: true, since: at("12:40") }), awaited: dev };
  assert.deepEqual(seen({ ...back, turns: [turn("开发", "11:00", "13:30", "t1")] }).at(-1), ["13:30", "开发停下了，还没交", "late"]);
});

test("whom it waits for is only making it, or trying it, where that is what is waited for", () => {
  const architect = seat("架构"), team = [dev, tester, architect, lead], about = (who: string) => [turn(who, "12:21", "12:26", "t1")], none = task({ deliveries: [] });
  const does = (who: string, more: Partial<Item>, detail = none) => seen({ members: team, detail, awaited: team.find(each => each.name === who)!, turns: about(who), item: item({ from: "s-开发", ...more }) }).map(([, text]) => text).filter(text => text!.includes("这件，"));
  assert.deepEqual(does("架构", { step: "做", waits: "answer", by: null }), ["架构在办这件，到 12:26"]);
  assert.deepEqual(does("统筹", { step: "做", waits: "check", by: "leader" }), ["统筹在办这件，到 12:26"]);
  assert.deepEqual(does("统筹", { step: "写清", waits: "assign", by: "leader" }), ["统筹在办这件，到 12:26"]);
  assert.deepEqual(does("统筹", { step: "试", waits: "held", why: "ended", over: true, by: "leader" }, task()), ["统筹在办这件，到 12:26"]);
});

test("left to the lead by a Session of a person's own: that is said once, as it is now, and not by the service's note as well", () => {
  const of = { detail: task({ deliveries: [] }), awaited: lead, words: "PR 已经合了，等统筹收", followUp: { at: at("13:20"), text: "统筹：PR 已经合了，任务还没交付好，等统筹收", noted: true as const } };
  const says = (waits: Item["waits"], late: boolean) => seen({ ...of, late, item: item({ step: "做", waits, by: "leader", from: null }) }).filter(([, text]) => text!.includes("PR 已经合了"));
  assert.deepEqual([says("lead", false), says("lead", true)], [[[null, "PR 已经合了，等统筹收", "quiet"]], [[null, "PR 已经合了，等统筹收", "late"]]]);
  // What the lead wrote of it is theirs, and is said.
  assert.deepEqual(seen({ ...of, followUp: { at: at("13:20"), text: "统筹：我来收" }, item: item({ step: "做", waits: "lead", by: "leader", from: null }) }).slice(-2), [["13:20", "统筹：我来收", "quiet"], [null, "PR 已经合了，等统筹收", "late"]]);
  // Where the last line says something else, what was written is still to be read.
  assert.equal(seen({ ...of, words: "等你定", item: item({ step: "做", waits: "lead", by: "leader", from: null, yours: true }) }).filter(([, text]) => text!.includes("PR 已经合了")).length, 1);
  // An older service does not say that it was left: then the note is all there is of it.
  assert.equal(says("assign", true).length, 2);
});

test("who gave their word on it and speaks of it once more is not trying it again", () => {
  const architect = seat("架构", { state: "working" }), team = [dev, tester, architect, lead];
  const of = { members: team, detail: task({ observations: [saw("used", "12:00", { observer: "role-架构" })] }), turns: [turn("架构", "11:56", "12:01", "t1"), turn("架构", "14:30", null, "t1")] };
  assert.deepEqual(seen(of), [["11:55", "开发交了", "done"], ["11:56", "架构在试这件，到 12:01", "quiet"], ["12:00", "架构试过，通过", "done"], [null, "独立体验手上空着，这件还没动静", "late"]]);
});

test("by an old reading of the day nobody is said to be at it now", () => {
  const busy = { ...tester, state: "working" as const }, of = { members: [dev, busy, lead], awaited: busy, whole: false, turns: [turn("独立体验", "13:57", null, "t1")], words: "正在试", late: false };
  assert.deepEqual(seen({ ...of, item: item({ going: true, byTurns: true }) }), [["11:55", "开发交了", "done"], ["13:57", "独立体验在试这件", "quiet"]]);
  // The goal map tells it as well, and that is not read with the day.
  assert.deepEqual(seen({ ...of, detail: task({ deliveries: [] }), awaited: null, turns: [], words: "正在做", item: item({ step: "写清", waits: "assign", by: null, going: true }) }).at(-1), [null, "正在做", "now"]);
  // That a Run is under way the list itself tells.
  assert.deepEqual(seen({ ...of, detail: task({ deliveries: [] }), awaited: dev, turns: [], words: "正在做", item: item({ step: "做", waits: "work", by: "s-开发", going: true }) }).at(-1), [null, "正在做", "now"]);
});

test("what a Session was given and was taken from it, out of every version of that: said when it changes hands, not when it is written anew", () => {
  const version = (n: number, state: "assigned" | "accepted" | "released", reason = "派给它", seat = "s-开发") => ({ projectId: "p", taskId: "t1", taskRevisionId: "rev", version: n,
    target: { kind: "owned" as const, sessionId: seat }, recipientActorId: "role-开发", state, ack: null, actorId: "role-统筹", reason, updatedAt: at(`${8 + n}:00`) });
  const who = (id: string) => ({ "role-统筹": "统筹", "s-开发": "开发", "s-试用": "试用" })[id] ?? "别人";
  const said = (...versions: Array<ReturnType<typeof version>>) => givenHistory(versions, who).map(line => `${line.by}${line.did}${line.why ? `：${line.why}` : ""}`);
  // The latest first, as the service gives them.
  assert.deepEqual(said(version(4, "released", "先做别的"), version(3, "assigned", "Session line: assigned on the started revision (entry e1)"), version(2, "accepted"), version(1, "assigned")),
    ["统筹交给开发", "开发接了", "统筹收回了：先做别的"]);
  assert.deepEqual(said(version(1, "assigned"), version(2, "assigned", "改过任务，再发一遍"), version(3, "released", "Returned by the Session: 缺样张; 缺账号"), version(4, "assigned", "派给它", "s-试用")),
    ["统筹交给开发", "开发退回了：缺样张; 缺账号", "统筹交给试用"]);
  assert.deepEqual(said(version(1, "assigned"), version(2, "released", "任务已结束")), ["统筹交给开发"], "办完了 says that");
  assert.deepEqual(said(version(1, "assigned"), version(2, "accepted"), version(3, "accepted")), ["统筹交给开发", "开发接了"], "taken once");
  assert.deepEqual(said(version(1, "assigned"), version(2, "accepted"), version(3, "assigned"), version(4, "accepted")),
    ["统筹交给开发", "开发接了", "统筹交给开发", "开发接了"], "taken, then given to them anew: finished, opened again, or sent back to be made again");
  assert.deepEqual(said(version(1, "assigned"), version(2, "released", "Removed from the Session line: 先做别的")), ["统筹交给开发", "统筹收回了：先做别的"]);
});


test("closing or cancelling lets go of a hand-off by itself: nobody is said to have taken it back", () => {
  const step = (version: number, state: string, time: string) => ({ taskId: "t1", version, state, at: at(time), note: "做完了", assignedBy: "role-统筹", recipientActorId: "role-开发", actorId: "role-统筹" }) as unknown as NonNullable<Known["handoffs"]>[number];
  const handoffs = [step(2, "released", "13:00"), step(1, "assigned", "12:00")];
  const taken = (more: Parameters<typeof known>[0]) => seen({ handoffs, ...more }).map(mark => mark[1] as string).filter(text => text.includes("收回了"));
  assert.deepEqual(taken({}), ["统筹收回了"]);
  assert.deepEqual(taken({ detail: task({ closures: [{ id: "c1", createdAt: at("13:00") }] }) }), []);
  assert.deepEqual(taken({ revisions: [{ id: "r0", state: "cancelled", actorId: "role-统筹", reason: "", createdAt: at("13:00") }] as unknown as Known["revisions"] }), []);
});
