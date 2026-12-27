import assert from "node:assert/strict";
import { test } from "node:test";
import { readerName } from "../src/shared/readerNames.ts";
import { legacyTeamAddress } from "../src/shared/routes.ts";
import { amountText, changedParts, conclusionSentence, dutyChanges, historyDuties, firstSentence, flagRowLimit, flags, groupPeople, heldTasks, holdingCount, taskWord, unreadHolding, taskTail, tasksToAskLater, peopleLine, personState, shortQuestion, spanText, suggestionOf, teamDecisions, trialText, yiFigure,
  type DutyGroup, type Person } from "../src/features/team/teamModel.ts";
import { identityLook } from "../src/features/sessions/identityLook.ts";

test("团队页: one plain name per identity and duty, exact names only", () => {
  assert.equal(readerName("Leader"), "统筹");
  assert.equal(readerName("Evocation · 专项组织复盘"), "复盘");
  assert.equal(readerName("User · 独立体验"), "独立体验");
  assert.equal(readerName("功能开发 · 实现 · 难任务"), "功能开发 · 疑难");
  assert.equal(readerName(" 独立验收会话 "), "功能开发 · 验收");
  assert.equal(readerName("Leader 每日排程对账"), "Leader 每日排程对账", "running text is not rewritten");
});

test("团队页: old addresses open 团队, 复盘 opens in 文档, a duty's page and the proposal form stay reachable", () => {
  assert.equal(legacyTeamAddress("/p/a/arrangement"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/sessions"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/roles"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/reviews"), "/p/a/documents?kind=organization_review");
  assert.equal(legacyTeamAddress("/p/a/roles?role=r1"), null);
  assert.equal(legacyTeamAddress("/p/a/roles?propose=1"), null, "提一项新职责 on the duty page opens the proposal form");
  assert.equal(legacyTeamAddress("/p/a/roles?propose=0"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/sessions?session=s1"), null);
});

test("团队页: spans, amounts in 万 and 亿, never the unit's own name", () => {
  assert.equal(spanText(30_000), "不到 1 分钟");
  assert.equal(spanText(12 * 60_000), "12 分钟");
  assert.equal(spanText(5 * 3_600_000 + 60_000), "5 小时");
  assert.equal(spanText((3 * 24 + 9) * 3_600_000), "3 天 9 小时");
  assert.equal(amountText(91_390_000), "9139 万");
  assert.equal(amountText(2_890_000_000), "28.9 亿");
  assert.equal(amountText(123_000), "12 万");
  assert.equal(yiFigure(990_000_000), "9.9");
  assert.equal(yiFigure(91_000_000), "0.91");
  assert.equal(yiFigure(2_000_000_000), "20");
  for (const n of [0, 5e3, 3e7, 9e9]) assert.doesNotMatch(amountText(n), /token/iu);
});

test("团队页: a person's state and a duty's people line", () => {
  assert.equal(personState("working"), "doing");
  assert.equal(personState("held"), "stopped");
  assert.equal(personState("unread"), "unknown");
  assert.equal(peopleLine([]), "还没有人");
  assert.equal(peopleLine([{ state: "idle" }, { state: "idle" }]), "2 人 · 都闲着");
  assert.equal(peopleLine([{ state: "doing" }]), "1 人 · 正在做");
  assert.equal(peopleLine([{ state: "idle" }, { state: "doing" }, { state: "stopped" }]), "3 人 · 1 个正在做，1 个停住了，1 个闲着");
});

test("团队页: a trial says when it is due and how late", () => {
  const now = new Date(2026, 11, 12, 10).getTime();
  const role = (state: string, reviewAtUtc: string) => ({ state, reviewAtUtc }) as never;
  assert.deepEqual(trialText(role("trial", new Date(2026, 11, 10, 9).toISOString()), now), { text: "试行到 12-10 · 已过 2 天", late: true });
  assert.deepEqual(trialText(role("trial", new Date(2026, 11, 12, 20).toISOString()), now), { text: "试行到今天 · 该回看了", late: true });
  assert.deepEqual(trialText(role("trial", new Date(2026, 11, 18, 9).toISOString()), now), { text: "试行到 12-18", late: false });
  assert.deepEqual(trialText(role("active", ""), now), { text: "正式", late: false });
  assert.equal(trialText(null, now), null);
});

test("团队页: only decisions about the team come up, with the question's first clause and the agent's own suggestion", () => {
  const ask = (title: string, detail = "") => ({ kind: "decision_request", title, detail }) as never;
  const items = [ask("五个试行中的职责都已到回看时间，怎么处理？", "已经看过用量。建议先留下三个。其余撤掉。"), ask("里程碑编制要不要改"), { kind: "role_proposal", title: "加一个职责" } as never];
  const team = teamDecisions(items);
  assert.equal(team.length, 2);
  assert.equal(shortQuestion((team[0] as { title: string }).title), "五个试行中的职责都已到回看时间");
  assert.equal(suggestionOf(team[0]!), "建议先留下三个。");
  assert.equal(suggestionOf(team[1]!), null);
});

test("团队页: a record's first readable sentence skips headings, list marks and raw identifiers", () => {
  assert.equal(firstSentence("# 复盘\n- **提交 3f9a2c1d4e5b6f70 已合并。** 分工改成两人一组。"), "分工改成两人一组。");
  assert.equal(firstSentence("报告观察截止北京时间 08:18:58。后面还有。"), "报告观察截止北京时间 08:18:58。");
  assert.equal(firstSentence(""), "");
  assert.ok(firstSentence("字".repeat(200)).length <= 119);
});

// The opening of 统筹's response of 2026-12-11 (document b6b717bb, current revision), word for word.
const leaderResponse = `# 每日排程对账 · 2026 年 12 月 11 日（北京时间）

## 对《每日复盘》第七版的排程回应

08:20 左右读回复盘第七版固定原件，正文 SHA-256 为 \`4a63a43e0befecb1e9390de9e724d2777a88a64420b01b9a59ced56186b28689\`。报告观察截止北京时间 08:18:58。以下决定在截止后登记。 [复盘第七版](/p/f7ebb738-2025-4609-b9a7-2b4120627c9f/documents/e22b4fa7-b167-4d6a-8d4b-3b0840cfc6f5?revision=414b8388-f390-41a2-b43d-334fe0fcf126)

1. **采纳由需求复核恢复条件，发布暂缓。** 需求 08:04 通报可用约 4.0 GB。我在 08:19 用同一工作卷读回 4.7 GiB，保留两个时点和单位。`;

test("团队页: 统筹怎么回 and 复盘怎么说 take the first sentence that says a decision, passing over times, cutoffs, checksums and versions", () => {
  assert.equal(conclusionSentence(leaderResponse), "采纳由需求复核恢复条件，发布暂缓。");
  assert.equal(conclusionSentence("今早从首页能看清谁正在做事，但点开接手记录，仍可能催错人。"), "今早从首页能看清谁正在做事，但点开接手记录，仍可能催错人。");
  // Nothing but bookkeeping: no sentence at all, so the page shows only that it was written and the link.
  assert.equal(conclusionSentence("# 回应\n\n报告观察截止北京时间 08:18:58。08:35:16 读回第八版原件。[复盘第八版](/p/x/documents/y)"), "");
  assert.equal(conclusionSentence("12-11 09:00。"), "", "a time alone says nothing");
});

test("团队页: a task being done says how long it has been done; the others how long they have waited", () => {
  const task = (elapsedMs: number) => ({ timing: { current: { elapsedMs } } }) as never;
  assert.equal(taskTail(task(15 * 60_000), "doing"), "已做 15 分钟");
  assert.equal(taskTail(task(15 * 60_000), "take"), "已等 15 分钟");
  assert.equal(taskTail(task(3_600_000), "you"), "等你定，已等 1 小时");
});

test("团队页: a duty change says what changed first, then why", () => {
  const proposal = { title: "复盘", goal: "看清一天", triggers: ["每天 08:00"], workflow: "读记录", evidence: [{ kind: "effect" }] };
  assert.deepEqual(changedParts(proposal, { ...proposal, triggers: ["每天 07:30"] }), ["开工时机"]);
  assert.deepEqual(changedParts(proposal, { ...proposal, triggers: ["每天 07:30"], workflow: "先读走查" }), ["开工时机", "做法"]);
  assert.deepEqual(changedParts(proposal, { ...proposal }), []);
  const role = { id: "r1", proposal: { title: "复盘" } } as never;
  const revision = (version: number, at: string, fields: object, reason = "") => ({ version, state: "trial", createdAtUtc: at, reviewAtUtc: "2026-12-10T12:00:00Z", reason, proposal: { ...proposal, ...fields } });
  // As the service records it: a candidate proposes the new text, the next revision puts it in force with the same text; a session bound is a
  // revision with the same text and a reason of the service's own.
  const changes = dutyChanges([{ role, bindings: [], revisions: [
    revision(1, "2026-12-05T00:00:00Z", {}),
    revision(2, "2026-12-05T01:00:00Z", {}, "runtime session binding"),
    { ...revision(3, "2026-12-08T00:00:00Z", { triggers: ["每天 07:30"] }, "提议改开工时间。"), state: "candidate" },
    revision(4, "2026-12-08T00:01:00Z", { triggers: ["每天 07:30"] }, "使用者要求每天自己复盘。后面一句。"),
  ] as never }], () => null, Date.parse("2026-12-11T00:00:00Z"));
  assert.deepEqual(changes.map(change => change.text), ["复盘改了开工时机。理由：使用者要求每天自己复盘。", "加了复盘这项职责，试行到 12-10。"]);
});

test("团队页: the changes of a deferred duty that is still at work are read; one that never started has none to read", () => {
  const role = (id: string, state: string, trialStartedAtUtc: string | null = null) => ({ id, state, trialStartedAtUtc }) as never;
  assert.deepEqual(historyDuties([role("trial", "trial"), role("revision-put-off", "deferred", "2026-12-01T00:00:00Z"), role("never-started", "deferred"),
    role("turned-down", "rejected"), role("closed", "retired", "2026-11-01T00:00:00Z")]).map(item => item.id), ["trial", "revision-put-off", "closed"]);
});

// The exceptions of 2026-12-12 on the instance: four tasks sent back (one of them nobody took back), and two tasks nobody holds (one of them that
// same return, the other with a look agreed for the next morning). The task list says 被打回 4 and files the other under 约好以后再看.
const hourMs = 3_600_000, dayMs = 24 * hourMs;
const openTask = (taskId: string, phase: string, waitedMs: number, owner: string, more: object = {}) =>
  ({ taskId, title: `任务 ${taskId}`, phase, taskState: "in_progress", owner, responsible: { kind: "role", id: owner }, sessionLine: null, assignment: null,
    currentRevisionId: `${taskId}-r1`, timing: { current: { elapsedMs: waitedMs } }, ...more }) as never;
const teamPerson = (name: string, tasks: unknown[], more: Partial<Person> = {}): Person =>
  ({ key: `owned:${name}`, session: { key: `owned:${name}` } as never, name, state: "idle", idleMs: null, moved: null, tasks: tasks as never, usedToday: null, flagged: false, ...more });
const duty = (id: string, name: string, people: Person[], unheld: unknown[] = []): DutyGroup =>
  ({ id, name, layer: "business", role: null, people, unheld: unheld as never, usedToday: null, flagged: false });

test("团队页: 被打回 counts a return nobody took back too, and 看这 N 项 opens exactly the tasks the row counts", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const a = openTask("a", "rework", 4 * dayMs + 16 * hourMs, "dev"), b = openTask("b", "rework", dayMs + 12 * hourMs, "use"), c = openTask("c", "rework", dayMs + 11 * hourMs, "review");
  const loose = openTask("d", "rework", 2 * dayMs, "staff"), fresh = openTask("e", "rework", 2 * hourMs, "dev");
  const waiting = openTask("f", "unassigned", 2 * dayMs, "use");
  const groups = [duty("dev", "功能开发", [teamPerson("功能开发 · 实现", [a, fresh])]), duty("use", "独立体验", [teamPerson("独立体验", [b])], [waiting]),
    duty("review", "复盘", [teamPerson("复盘", [c])]), duty("staff", "分工", [teamPerson("分工", [])], [loose])];
  const rows = flags(groups, [loose, waiting], [], now, true, new Map([["f", "2026-12-13T01:00:00Z"]]));
  const back = rows.find(row => row.kind === "back")!;
  assert.deepEqual(back.tasks?.map(task => task.taskId), ["a", "d", "b", "c"], "longest first; the return of two hours ago is not one left for a day");
  assert.equal(back.link.label, "看这 4 项");
  assert.deepEqual(back.link.to, { kind: "tasks" });
  assert.equal(back.who, "3 个智能体");
  assert.match(back.lead, /^4 项任务被打回后搁了一天以上，最久的 4 天 16 小时，其中 1 项还没人接。$/u);
  assert.equal(back.rest, "没人接的等统筹指定人，其余是各自的事。");
  const none = rows.find(row => row.kind === "none")!;
  assert.deepEqual(none.tasks?.map(task => task.taskId).sort(), ["d", "f"]);
  assert.equal(none.link.label, "看这 2 项");
  assert.equal(none.who, "独立体验、分工");
  assert.match(none.lead, /^名下各有 1 项任务还没人接，都等了 2 天。其中 1 项是被打回的，1 项约好 .+ 再看。$/u);
  assert.equal(rows.every(row => row.link.to.kind !== "tasks" || row.tasks!.length === Number(/\d+/u.exec(row.link.label)![0])), true, "a row never names a number its list does not have");
});

test("团队页: one return, one unheld task, and the cap of five rows", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const only = openTask("a", "rework", 3 * dayMs + 9 * hourMs, "dev");
  const one = flags([duty("dev", "功能开发", [teamPerson("功能开发 · 实现", [only])])], [], [], now, true);
  assert.equal(one[0]!.lead, "“任务 a”被打回后搁了 3 天 9 小时。");
  assert.deepEqual(one[0]!.link, { label: "看这项任务", to: { kind: "task", taskId: "a" } });
  assert.equal(one[0]!.tasks, undefined);
  const waiting = openTask("f", "unassigned", 18 * hourMs, "use");
  const unheld = flags([duty("use", "独立体验", [], [waiting])], [waiting], [], now, true, new Map([["f", "2026-12-13T01:00:00Z"]]));
  assert.match(unheld[0]!.lead, /^名下有 1 项任务还没人接，等了 18 小时。约好 .+ 再看。$/u);
  assert.equal(unheld[0]!.rest, "接下来是统筹的事：照约定到时指定人。");
  assert.equal(flagRowLimit, 5);
});

// With the queues not read, a task no one is assigned to may be waiting in somebody's line.
test("团队页: with the queues not read nothing is called 没人接 and nobody is asked to name a person", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const returned = openTask("a", "rework", 3 * dayMs, "dev"), waiting = openTask("f", "unassigned", 18 * hourMs, "use");
  const groups = [duty("dev", "功能开发", [teamPerson("功能开发 · 实现", [])], [returned]), duty("use", "独立体验", [], [waiting])];
  const one = flags(groups, [returned, waiting], [], now, true, new Map(), false);
  assert.deepEqual(one.map(row => row.kind), ["back"], "no 没人接 row");
  assert.equal(one[0]!.lead, "“任务 a”被打回后搁了 3 天。");
  assert.equal(one[0]!.rest, "之后没有再交付。排队情况没读到，说不准在谁那里。");
  const held = openTask("b", "rework", 2 * dayMs, "dev");
  const two = flags([duty("dev", "功能开发", [teamPerson("功能开发 · 实现", [held])], [returned])], [returned], [], now, true, new Map(), false);
  assert.equal(two[0]!.lead, "2 项任务被打回后搁了一天以上，最久的 3 天。");
  assert.equal(two[0]!.rest, "其中 1 项排队情况没读到，其余是各自的事。");
  const loose = flags([duty("dev", "功能开发", [], [returned, held])], [returned, held], [], now, true, new Map(), false);
  assert.equal(loose[0]!.rest, "排队情况没读到，说不准在谁那里。");
  for (const row of [...one, ...two, ...loose]) assert.doesNotMatch(row.lead + row.rest, /没人接|指定人/u);
});

test("团队页: an agent free for a day with one task says the look agreed for it; only those tasks and the unheld ones are asked", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const held = openTask("a", "awaiting_acceptance", 4 * dayMs + 16 * hourMs, "dev"), loose = openTask("b", "unassigned", dayMs, "dev"), busy = openTask("c", "running", hourMs, "dev");
  const groups = [duty("dev", "功能开发", [teamPerson("功能开发 · 疑难", [held], { idleMs: dayMs + 13 * hourMs }), teamPerson("功能开发 · 实现", [busy], { state: "doing" })], [loose])];
  assert.deepEqual(tasksToAskLater(groups, [loose]).map(task => task.taskId).sort(), ["a", "b"]);
  const idle = flags(groups, [loose], [], now, true, new Map([["a", "2026-12-13T01:00:00Z"]])).find(row => row.kind === "idle")!;
  assert.equal(idle.lead, "手上有 1 项任务，已等 4 天 16 小时，");
  assert.match(idle.rest, /^约好 .+ 再看。接下来是统筹的事：现在派它去做，或者照约定等。$/u);
  const plain = flags(groups, [loose], [], now, true).find(row => row.kind === "idle")!;
  assert.equal(plain.rest, "它一直没有动。接下来是统筹的事：现在派它去做，或者换人。");
});

test("团队页: a return nobody took back and a look agreed for later are said after the task", () => {
  const task = (elapsedMs: number) => ({ timing: { current: { elapsedMs } } }) as never;
  assert.equal(taskTail(task(18 * hourMs), "back", { unheld: true }), "被打回后还没人接，已等 18 小时");
  assert.equal(taskTail(task(18 * hourMs), "back"), "已搁 18 小时");
  assert.match(taskTail(task(2 * dayMs), "none", { laterAt: "2026-12-13T01:00:00Z", now: Date.parse("2026-12-12T12:00:00Z") }), /^已等 2 天，约好 .+ 再看$/u);
});

test("团队页: every agent is drawn as itself: its saved colour and mark, or the service's stable fallback", () => {
  assert.deepEqual(identityLook({ key: "owned:11111111-1111-4111-8111-111111111111", identity: { color: "copper", mark: "dot" } as never }), { color: "copper", mark: "dot" });
  const first = identityLook({ key: "owned:11111111-1111-4111-8111-111111111111", identity: null });
  assert.deepEqual(identityLook({ key: "owned:11111111-1111-4111-8111-111111111111", identity: null }), first, "the same agent keeps the same look");
});

test("团队页: a closed Session is not a person of the team: the old 统筹 closed after a swap is not read as 停住了 or as the 统筹", () => {
  const session = (id: string, runtimeState: string) => ({ key: `owned:${id}`, kind: "owned", runtimeState, lastProgressAt: null,
    roles: [{ id: "lead-duty", title: "统筹", templateKey: "lead" }] }) as never;
  const old = session("old", "closed"), current = session("new", "ready");
  const groups = groupPeople({ sessions: [old, current], roles: null, tasksOf: () => [], unassigned: [], usedToday: new Map(), now: Date.now(),
    // The status judgement the page uses reads a closed Session as 生命周期 not ready, i.e. stopped.
    kindOf: s => (s as { runtimeState: string }).runtimeState === "ready" ? "idle" : "lifecycle",
    isLeader: s => (s as { roles: Array<{ templateKey: string }> }).roles.some(role => role.templateKey === "lead"), nameOf: s => (s as { key: string }).key });
  const people = groups.flatMap(group => group.people);
  assert.deepEqual(people.map(person => person.key), ["owned:new"]);
  assert.equal(people.filter(person => person.state === "stopped").length, 0);
  assert.equal(groups.some(group => group.flagged), false);
  assert.equal(peopleLine(groups[0]!.people), "1 人 · 闲着");
  // A Session that is closing, or whose lifecycle is unreadable, is still read as it was: that is a stop worth saying.
  const closing = groupPeople({ sessions: [session("c", "closing")], roles: null, tasksOf: () => [], unassigned: [], usedToday: new Map(), now: Date.now(),
    kindOf: () => "lifecycle", isLeader: () => true, nameOf: () => "c" });
  assert.equal(closing[0]!.people[0]!.state, "stopped");
});

test("团队页: a task waiting in an agent's line is in its hands, with its place", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const lined = openTask("b", "unassigned", 2 * dayMs, "dev", { sessionLine: { sessionId: "s", state: "queued" } });
  const held = heldTasks({ running: [], assigned: [], queued: [{ taskId: "b", title: "任务 b", position: 2, held: false, holdCode: null }] }, new Map([["b", lined]]));
  assert.deepEqual(held.map(task => [task.taskId, task.place]), [["b", 2]]);
  assert.equal(taskTail(held[0]!, taskWord(held[0]!)), "排第 2，已等 2 天");
  assert.equal(taskTail({ ...held[0]!, place: null }, "take"), "在排队，已等 2 天", "a line that gives no rank still says it waits");

  // Free for two days with only a task in line: it has something in hand, and nobody is asked whether to close the seat.
  const idleRow = (person: Person) => flags([duty("dev", "功能开发", [person])], [], [], now, false).find(row => row.kind === "idle")!;
  const lineOnly = idleRow(teamPerson("功能开发 · 实现", held, { idleMs: 2 * dayMs }));
  assert.doesNotMatch(lineOnly.lead + lineOnly.rest, /手上没有任务|撤/u);
  // A line that was not read is not an empty one.
  const unread = idleRow(teamPerson("功能开发 · 实现", [], { idleMs: 2 * dayMs, unread: "排队的任务没读到，说不准手上有什么。" }));
  assert.doesNotMatch(unread.lead + unread.rest, /手上没有任务|撤/u);
  assert.match(unread.lead + unread.rest, /排队的任务没读到/u);
  assert.match(idleRow(teamPerson("功能开发 · 实现", [], { idleMs: 2 * dayMs })).rest, /撤/u);
});

test("团队页: nothing is concluded from a read that is not whole", () => {
  const known = new Map([["b", openTask("b", "unassigned", dayMs, "dev")]]);
  const row = (entries: string[]) => ({ queued: entries.map(taskId => ({ taskId, title: taskId, position: 1, held: false, holdCode: null })) });
  const whole = { tasksComplete: true, queuesRead: true };
  assert.equal(unreadHolding(whole, row(["b"]), known), null);
  assert.equal(unreadHolding(whole, undefined, known), null);
  assert.equal(unreadHolding({ ...whole, tasksComplete: false }, row([]), known), "任务没读全，说不准手上有什么。", "the page limit or a partial answer");
  assert.equal(unreadHolding({ ...whole, queuesRead: false }, row([]), known), "排队的任务没读到，说不准手上有什么。");
  assert.equal(unreadHolding(whole, row(["gone"]), known), "排队的任务没读到，说不准手上有什么。");

  // How many have something in hand is written only when nobody without a task might have one.
  const holds = teamPerson("甲", [openTask("a", "running", hourMs, "dev")], { unread: "排队的任务没读到，说不准手上有什么。" });
  const free = teamPerson("乙", []), perhaps = teamPerson("丙", [], { unread: "任务没读全，说不准手上有什么。" });
  assert.equal(holdingCount([holds, free], true), 1);
  assert.equal(holdingCount([holds], true), 1, "everyone holds something, whatever was not read");
  assert.equal(holdingCount([holds, perhaps], true), null);
  assert.equal(holdingCount([holds, free], false), null);

  // A stopped agent whose tasks were not read is not said to take none with it.
  const stopped = flags([duty("dev", "功能开发", [teamPerson("甲", [], { state: "stopped", unread: "任务没读全，说不准手上有什么。" })])], [], [], Date.now(), false)
    .find(flag => flag.kind === "stopped")!;
  assert.doesNotMatch(stopped.rest, /手上 0 项/u);
  assert.match(stopped.rest, /没读全/u);

  // Nor is an idle agent with one task read said to have just that one.
  const partly = flags([duty("dev", "功能开发", [teamPerson("甲", [openTask("a", "awaiting_acceptance", 4 * dayMs, "dev")], { idleMs: 2 * dayMs, unread: "任务没读全，说不准手上有什么。" })])], [], [], Date.now(), false)
    .find(flag => flag.kind === "idle")!;
  assert.match(partly.lead, /^手上的任务没读全，读到的最久已等 /u);
  assert.equal(partly.link.label, "看它");
});

test("团队页: a task in line that is held does not read as next", () => {
  const lined = openTask("b", "unassigned", 2 * dayMs, "dev", { sessionLine: { sessionId: "s", state: "suspended" } });
  const held = heldTasks({ running: [], assigned: [], queued: [{ taskId: "b", title: "b", position: 1, held: true, holdCode: "dependency" }] }, new Map([["b", lined]]));
  assert.equal(taskTail(held[0]!, "take"), "排第 1，暂停中，已等 2 天");
  assert.equal(taskTail({ ...held[0]!, place: null }, "take"), "在排队，暂停中，已等 2 天");
});

test("团队页: a duty with a revision waiting over approved text keeps its row with nobody on it; one never approved has none", () => {
  const role = (id: string, title: string, state: string, trialStartedAtUtc: string | null) =>
    ({ id, state, trialStartedAtUtc, createdAtUtc: `2026-11-0${id}T00:00:00Z`, proposal: { title, roleClass: "business" } });
  const roles = [role("1", "改着的", "candidate", "2026-11-02T00:00:00Z"), role("2", "放一放的", "deferred", "2026-11-02T00:00:00Z"), role("3", "还没批过的", "candidate", null)];
  const groups = groupPeople({ sessions: [], roles: roles as never, tasksOf: () => [], usedToday: new Map(), now: Date.now(), kindOf: () => "idle" as never,
    isLeader: () => false, nameOf: () => "", unassigned: [{ taskId: "t1", owner: "1", taskState: "todo" }] as never });
  assert.deepEqual(groups.map(group => [group.name, group.unheld.length]), [["改着的", 1], ["放一放的", 0]]);
});
