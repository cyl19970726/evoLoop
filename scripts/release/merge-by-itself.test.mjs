// Pull requests that go by themselves: nobody presses, so everything has to hold, and what only the owner may allow is asked first.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { askTheOwner, ownerQuestion, readAnswer, sendQuestion } from "./ask-first.mjs";
import { riskReasons } from "./architecture-review.mjs";
import { checkPr, goesByItself, loadConfig, mergePr } from "./merge-gate.mjs";
import { sweep } from "./merge-worker.mjs";

const sha = prefix => prefix.padEnd(40, "0");
const TASK = "1a886c5b-d5cb-4d62-b026-58d2660f236b", OTHER = "bcce4633-1111-4222-8333-444455556666";
const HEAD = sha("abcdef12"), MAIN = sha("1111aaaa"), UPDATED = sha("2222bbbb"), PUSHED = sha("3333cccc");
const url = "https://github.com/cyl19970726/evoLoop/pull/12";
const checks = ["app", "unit", "integration", "docs", "browser"].map(name => ({ name, conclusion: "SUCCESS" }));
const clear = "碰钱：没有\n退得回去：能";
const passed = (number = 1, seen = "有日期") => ({ number, condition: "点导出", result: "passed", seen });
const review = (over = {}) => ({ taskId: TASK, head: HEAD, passed: true, at: "2026-12-13", verdict: "通过", relaxed: ["没有"], ...over });

/** One PR its Task handed in, tried and right. The description names no Task: it was registered after the PR was opened. */
function world(over = {}) {
  const delivery = { id: "d1", createdAt: "2026-12-12T10:00:00Z", submittedByActorId: "own-session", artifactRef: url, artifactRevision: HEAD, taskRevisionId: "rev", technicalResult: "passed", technicalEvidence: "", reason: "" };
  const observation = { id: "o1", deliveryId: "d1", observer: "tester", actorId: "tester", observerKind: "agent", result: "used", evidence: "照每一条试了", reason: "都对", createdAt: "2026-12-12T11:00:00Z",
    conditionReview: { taskRevisionId: "rev", format: "perCondition", results: [passed()] } };
  const task = { task: { id: TASK, title: "导出带日期", state: "in_progress", currentRevisionId: "rev" }, deliveries: [delivery], observations: [observation],
    proposal: { consumer: "tester", completionBoundary: "used", acceptanceMode: "independent_agent", acceptanceItems: [{ how: "点导出", expect: "有日期" }], parts: [{ kind: "pull_request", name: "PR", fromMethod: true }] } };
  const pr = { number: 12, title: "导出带日期", state: "OPEN", isDraft: false, baseRefName: "main", baseRefOid: MAIN, headRefName: "own/x", headRefOid: HEAD, url, body: `改了导出。\n${clear}`, statusCheckRollup: checks, mergeStateStatus: "CLEAN" };
  const state = { pr, files: ["apps/workbench/src/export.ts"], deleted: [], tasks: new Map([[TASK, task]]), open: [12], log: [], requests: new Map(), operations: new Map(),
    facts: { reviews: [], nominatedTasks: [], leaderActorId: "leader", deliveredBy: [TASK] }, options: { acceptors: ["tester"], owner: "owner" }, ...over };
  const read = (id, from = state.requests) => { const found = from.get(id); if (!found) throw Object.assign(Error("404"), { status: 1, stderr: JSON.stringify({ error: { status: 404, code: "NOT_FOUND" } }) }); return found; };
  /** The service's own answer to a command: what the owner and the Leader would then be shown. */
  const cli = (action, target, file) => {
    if (action === "get") return read(target.split("/").at(-1), target.includes("/operations/") ? state.operations : undefined);
    const command = JSON.parse(readFileSync(file, "utf8")), known = state.operations.get(command.operationId);
    if (known) return known.result;
    if (state.refuse) { const result = { status: "rejected", operationId: command.operationId, code: state.refuse }; state.operations.set(command.operationId, { id: command.operationId, projectId: "project", result }); return result; }
    state.log.push([command.type, command.requestedFrom ?? null]);
    if (command.type === "decision.request.create") state.requests.set(command.requestId, { ...command, id: command.requestId, state: "open", version: 1 });
    else Object.assign(state.requests.get(command.requestId), { state: "withdrawn", version: 2 });
    const result = { status: "applied", operationId: command.operationId, entityId: command.requestId };
    state.operations.set(command.operationId, { id: command.operationId, projectId: "project", result }); return result;
  };
  const adapter = {
    repository: () => "cyl19970726/evoLoop", prView: number => ({ ...state.pr, number }), prFiles: () => state.files, prDeleted: () => state.deleted,
    reviewFacts: () => state.facts, taskIds: () => [...state.tasks.keys()],
    task: id => state.tasks.get(id) ?? (() => { throw Error("unreadable"); })(), openNumbers: () => state.open,
    commit: id => ({ [UPDATED]: { sha: UPDATED, parents: [HEAD, MAIN], tree: "t2" }, [HEAD]: { sha: HEAD, parents: [sha("9")], tree: "t1" }, [PUSHED]: { sha: PUSHED, parents: [HEAD], tree: "t3" } })[id],
    onMain: id => id === MAIN, cleanMergeTree: (first, second) => first === HEAD && second === MAIN ? "t2" : null,
    notifyReview: (_pr, _task, _leader, unsaid) => { state.log.push([unsaid ? "one line asked for" : "review asked for"]); }, updateBranch: () => { state.log.push(["update"]); }, merge: (number, head) => { state.log.push(["merge", number, head]); Object.assign(state.pr, { state: "MERGED", mergeCommit: { oid: MAIN }, mergedAt: "2026-12-14T12:00:00Z" }); },
    ownerAnswer: ask => readAnswer(id => read(id), { ...ask, project: "project" }), askOwner: (asked, ask) => sendQuestion(cli, { ...ask, project: "project", title: asked.title }),
  };
  const lines = [], check = async (options = {}) => (await checkPr({ adapter, number: 12, options: { ...state.options, ...options } })).result;
  const merge = (options = {}) => mergePr({ adapter, number: 12, execute: true, options: { ...state.options, ...options }, log: line => lines.push(line) });
  const reports = [], journal = { intent: null, remember(value) { this.intent = value; }, publish: (...args) => reports.push(args), refresh() {} };
  const say = (more = {}) => sweep({ adapter, journal, checkPr, mergePr, baseBranch: "main", ...state.options, ...more });
  const answer = text => { const [last] = [...state.requests.values()].filter(value => value.requestedFrom === "owner").slice(-1); Object.assign(last, { state: "answered", answer: text, answeredBy: "owner" }); };
  const asked = () => [...state.requests.values()].filter(value => value.requestedFrom === "owner");
  return { state, task, delivery, observation, adapter, check, merge, say, reports, journal, lines, answer, asked };
}
const why = result => result.reasons.join("\n");

test("a Task that goes by itself: the PR piece its method page asks for, not taken off, and no Flow", () => {
  const { task } = world(); assert.equal(goesByItself(task), true);
  for (const change of [{ completionBoundary: "merged" }, { completionBoundary: "delivered" }, { flowName: "development" }, { parts: undefined }, { parts: [{ kind: "document", name: "文档", fromMethod: true }] },
    { parts: [{ kind: "pull_request", name: "PR" }] }, { parts: [{ kind: "pull_request", name: "PR", fromMethod: true, without: "不用" }] }])
    assert.equal(goesByItself({ ...task, proposal: { ...task.proposal, ...change } }), false, JSON.stringify(change));
  assert.equal(goesByItself(undefined), false);
});

test("found by what was handed in, tried in every condition: it may go, by hand as well", async () => {
  const one = world(), result = await one.check();
  assert.deepEqual([result.verdict, result.reasons, result.goesByItself, result.accepted.taskId], ["allow", [], TASK, TASK]);
  assert.equal((await one.merge()).merged, true); assert.deepEqual(one.state.log, [["merge", 12, HEAD]]);
});

test("what is missing stops it, whichever command is run", async () => {
  for (const [change, reason] of [
    [w => { w.observation.conditionReview.results = [passed(), { number: 2, condition: "手机上", result: "not_checked", seen: "没有手机" }]; }, /有 1 条不是“对”：第 2 条/],
    [w => { delete w.observation.conditionReview; }, /没有逐条写结果/],
    [w => { w.task.proposal.acceptanceItems.push({ how: "再点", expect: "也有" }); }, /没有逐条写结果/],
    [w => { w.observation.conditionReview.taskRevisionId = "earlier"; }, /没有逐条写结果/],
    [w => { w.observation.result = "failed"; }, /最新观察是 failed/],
    [w => { w.task.observations.length = 0; }, /还没有验收观察/],
    [w => { w.delivery.submittedByActorId = "tester"; }, /不是独立验收/],
    [w => { w.delivery.submittedByActorId = null; }, /缺少可核实的提交者/],
    [w => { w.observation.observer = w.observation.actorId = "friend"; }, /约定验收者是 tester/],
    [w => { w.observation.actorId = "friend"; }, /tester 本人的独立验收签名/],
    [w => { w.observation.observerKind = "human"; }, /tester 本人的独立验收签名/],
    [w => { w.state.options.acceptors = undefined; }, /关卡配置里点名的是 dev-check/],
    [w => { w.task.task.state = "cancelled"; }, /任务不在进行中\(cancelled\)/],
    [w => { w.task.task.state = "todo"; }, /任务不在进行中\(todo\)/],
    [w => { w.task.task.currentRevisionId = "later"; }, /不属于当前任务修订/],
    [w => { w.delivery.technicalResult = "failed"; }, /没做成/],
    [w => { w.task.deliveries.push({ ...w.delivery, id: "d2", artifactRef: url.replace("12", "13") }); }, /最新的交付不是这个 PR/],
    [w => { w.state.pr.headRefOid = PUSHED; }, /要重新交付、重新试/],
    [w => { w.state.pr.mergeStateStatus = "BLOCKED"; }, /GitHub 尚未允许合并/],
    [w => { w.state.pr.mergeStateStatus = "DIRTY"; }, /有冲突,需要作者解决/],
    [w => { w.state.pr.statusCheckRollup = checks.slice(1); }, /等待必需检查通过：app/],
    [w => { w.state.tasks.clear(); }, /交付过这个 PR 的任务读不到/],
  ]) {
    const one = world(); change(one); const result = await one.check();
    assert.equal(result.verdict, "refuse", String(reason)); assert.match(why(result), reason);
    // Named by hand, by its Delivery or as a change of documents, it is held to the same.
    for (const options of [{ manual: { taskId: TASK, deliveryId: "d1" } }, { noTaskReason: "文档" }]) {
      try { assert.equal((await one.merge(options)).merged, false, `${reason} ${JSON.stringify(options)}`); } catch (error) { assert.match(error.message, /不是这个项目的 Task/); }
    }
    assert.deepEqual(one.state.log.filter(([what]) => what === "merge"), [], String(reason));
  }
});

test("another Task named by hand does not get round the one that goes by itself, and every one of them has to hold", async () => {
  const one = world(), hand = { ...structuredClone(one.task), proposal: { consumer: "tester", completionBoundary: "delivered" } };
  hand.task.id = OTHER; hand.deliveries[0].id = "d9"; hand.observations[0].deliveryId = "d9"; one.state.tasks.set(OTHER, hand);
  one.observation.result = "failed";
  assert.match(why(await one.check({ manual: { taskId: OTHER, deliveryId: "d9" } })), /有自动走的任务，要按它核对/);
  // Named by hand with the Delivery before the newest one, which was tried and right.
  const old = world(); old.task.deliveries.unshift({ ...old.delivery, id: "d0" }); old.task.observations.unshift({ ...old.observation, id: "o0", deliveryId: "d0" });
  assert.match(why(await old.check({ manual: { taskId: TASK, deliveryId: "d0" } })), /指定的交付已不是最新的/); assert.equal((await old.check()).verdict, "allow");
  // Two Tasks handed the same PR in: one that holds does not carry the other.
  const two = world(), second = structuredClone(two.task); second.task.id = OTHER; second.observations = []; two.state.tasks.set(OTHER, second); two.state.facts.deliveredBy.push(OTHER);
  assert.match(why(await two.check()), /bcce4633.*还没有验收观察/);
  // Both hold: what the tester of either wrote is read.
  second.observations = [{ ...structuredClone(two.observation), deliveryId: "d1", evidence: "都对\n碰钱：有，扣了一次" }]; assert.match(why(await two.check()), /要先问所有者[^]*试的人写的碰钱：有，扣了一次/);
  // One of the older kind that the description names is held to its own rules as well, with a person's name where it asks for one.
  const older = world(), signed = structuredClone(older.task); signed.task.id = OTHER; Object.assign(signed.proposal, { completionBoundary: "merged", parts: undefined }); older.state.tasks.set(OTHER, signed);
  older.state.pr.body += `\nTask ${OTHER}`; assert.equal((await older.check()).verdict, "allow");
  for (const [change, reason] of [[() => { signed.observations[0].result = "failed"; }, /说明里写的 Task bcce4633：.*最新观察是 failed/], [() => { signed.observations[0].result = "used"; signed.proposal.acceptanceMode = "human_required"; }, /使用者本人的签名/],
    [() => { signed.deliveries[0].artifactRevision = PUSHED; }, /不在最新交付验收头/], [() => { signed.deliveries[0].artifactRef = url.replace("12", "13"); }, /须指向本仓库的这个 PR/]]) {
    change(); assert.match(why(await older.check()), reason); assert.equal((await older.merge()).merged, false);
  }
  // Only mentioned in a description: it is not this PR's Task, and its Delivery's words do not make it so.
  const three = world(); three.state.facts.deliveredBy = []; three.delivery.artifactRef = "https://github.com/cyl19970726/evoLoop/pull/99"; three.delivery.technicalEvidence = `#12 ${HEAD.slice(0, 8)}`;
  three.state.pr.body += `\nTask ${TASK}`; const result = await three.check();
  assert.equal(result.verdict, "refuse"); assert.match(why(result), /没有交付过这个 PR/); assert.equal(result.goesByItself, undefined);
});

test("every other Task the description names and that handed the PR in is held to its own rules; one that cannot be read stops it", async () => {
  const beside = (change, over = {}) => {
    const one = world(), other = structuredClone(one.task); other.task.id = OTHER; Object.assign(other.proposal, { parts: undefined, ...over }); other.deliveries[0].technicalEvidence = `#12 ${HEAD.slice(0, 8)}`;
    one.state.tasks.set(OTHER, other); one.state.pr.body += `\nTask ${OTHER}`; change(other, one); return one;
  };
  for (const [change, reason, over] of [
    [other => { other.observations[0].result = "failed"; }, /说明里写的 Task bcce4633：.*最新观察是 failed/], [other => { other.observations.length = 0; }, /bcce4633：.*还没有验收观察/],
    [() => {}, /bcce4633：.*使用者本人的签名/, { acceptanceMode: "human_required" }], [other => { other.deliveries[0].technicalEvidence = ""; }, /bcce4633：.*没有交付写明 "#12 abcdef12"/],
    [other => { other.deliveries[0].technicalEvidence = `#12 ${PUSHED.slice(0, 8)}`; other.deliveries[0].artifactRef = "报告"; }, /bcce4633：.*交付里写的是 3333cccc/],
    [(_, one) => { one.state.tasks.set(OTHER, undefined); }, /说明里写的 Task bcce4633：读不到/],
  ]) {
    const one = beside(change, over); assert.match(why(await one.check()), reason); assert.equal((await one.merge()).merged, false); assert.equal((await one.say({ press: true })).merged, false, String(reason)); assert.deepEqual(one.state.log, [], String(reason));
  }
  const right = beside(() => {}); assert.equal((await right.check()).verdict, "allow");
  // Reviewed under either name: it is asked for under both, as it was before.
  right.state.files = ["package.json"]; right.state.facts.reviews = [review()]; assert.deepEqual((await right.check()).awaitingReview.tasks, [OTHER]);
  right.state.facts.reviews.push(review({ taskId: OTHER })); assert.equal((await right.check()).verdict, "allow");
  // Only mentioned, with nothing of this PR handed in: it is not this PR's Task.
  assert.equal((await beside(other => { other.deliveries.length = other.observations.length = 0; }).check()).verdict, "allow");
  // What cannot be read is listed, whatever kind it is of; an older service names no Delivery, so only the description tells of it.
  const lost = beside((_, one) => { one.state.tasks.set(OTHER, undefined); }); assert.deepEqual((await lost.say()).unread, [{ pr: 12, why: "说明里写的任务读不到：bcce4633" }]);
  const older = world(); older.state.facts.deliveredBy = undefined; older.state.tasks.set(TASK, undefined); older.state.pr.body += `\nTask ${TASK}`;
  assert.deepEqual([(await older.say()).unread, older.reports], [[{ pr: 12, why: "说明里写的任务读不到：1a886c5b" }], []]);
});

test("only main taken in: nothing is tried or asked again; behind main it is updated first", async () => {
  const one = world(); one.state.pr.headRefOid = UPDATED;
  const result = await one.check(); assert.deepEqual([result.verdict, result.accepted.headSha], ["allow", HEAD]);
  const behind = world(); behind.state.pr.mergeStateStatus = "BEHIND"; const late = await behind.check();
  assert.deepEqual([late.verdict, late.canUpdate], ["refuse", true]);
});

test("money, no way back, the gate itself, a method page, a loosened check: asked first; the words of the PR do not cover the list", () => {
  const ask = over => ownerQuestion({ repository: "cyl19970726/evoLoop", files: ["apps/a.ts"], body: clear, tested: [], relaxed: [], ...over });
  assert.deepEqual(ask({}), { facts: [], category: "irreversible" });
  assert.deepEqual(ask({ files: ["packages/adapter-postgres/migrations/216_x.mjs"] }).facts, [], "a migration is asked about when it is installed");
  for (const [over, fact, category] of [
    [{ files: ["scripts/release/merge-gate.mjs"] }, /改了关卡自己：scripts\/release\/merge-gate\.mjs/, "irreversible"],
    [{ files: ["bin/merge-gate"] }, /改了关卡自己/, "irreversible"], [{ files: ["bin/release"] }, /改了关卡自己/, "irreversible"],
    [{ files: ["apps/coordinator/src/merge-review.ts"] }, /改了关卡自己：apps\/coordinator\/src\/merge-review\.ts/, "irreversible"],
    [{ files: [".agents/skills/method-daily-use/SKILL.md"] }, /改了手册页/, "irreversible"],
    [{ relaxed: ["有，少跑了一组"] }, /放松检查：有，少跑了一组/, "irreversible"], [{ relaxed: ["没有", "说不准，要看"] }, /说不准/, "irreversible"], [{ relaxed: [""] }, /空的/, "irreversible"],
    [{ body: "碰钱：有，改前 1，改后 2\n退得回去：能" }, /PR 写的碰钱：有，改前 1，改后 2/, "spend"],
    [{ body: "碰钱：没有，大概\n退得回去：能" }, /没有，大概/, "spend"],
    [{ body: `${clear}\n碰钱：有` }, /碰钱：有/, "spend"],
    [{ body: "碰钱：没有\n退得回去：不能，因为发出去了" }, /退得回去：不能/, "irreversible"],
    [{ body: "改了导出。" }, /没写“碰钱”那一行/, "spend"], [{ body: "碰钱：没有" }, /没写“退得回去”那一行/, "irreversible"],
    [{ body: `<!--\n${clear}\n-->` }, /没写“碰钱”/, "spend"], [{ body: "```\n" + clear + "\n```" }, /没写“碰钱”/, "spend"],
    [{ body: "````\n```\n" + clear + "\n```\n````" }, /没写“碰钱”/, "spend"], [{ body: "```\n```js\n" + clear + "\n```" }, /没写“碰钱”/, "spend"], [{ body: "说明\n\n    碰钱：没有\n    退得回去：能" }, /没写“碰钱”/, "spend"],
    [{ body: `说明 <!--\n${clear}\n-->` }, /没写“碰钱”/, "spend"], [{ body: `${clear}\n用 \`<!--\` 写注释\n碰钱：有` }, /碰钱：有/, "spend"], [{ body: `${clear}\n\`\`\`\n碰钱：有\n\`\`\`` }, /碰钱：有/, "spend"], [{ body: `${clear}\r碰钱：有` }, /碰钱：有/, "spend"],
    [{ body: `${clear}\n说明 <!--\n碰钱：有\n-->` }, /碰钱：有/, "spend"],
    [{ tested: ["都对\n碰钱：有，扣了一次"] }, /试的人写的碰钱：有，扣了一次/, "spend"], [{ tested: ["退得回去：不能"] }, /试的人写的退得回去/, "irreversible"],
  ]) { const result = ask(over); assert.match(result.facts.join("\n"), fact, JSON.stringify(over)); assert.equal(result.category, category, JSON.stringify(over)); }
  assert.deepEqual(ask({ body: "- **碰钱**: 没有。\n> 退得回去: 能" }).facts, [], "the marks of a list, a quotation and bold are no other words");
  assert.deepEqual(ask({ body: `<!-- 写清楚 -->\n<!--\n说明\n-->\n\`\`\`js\na\n\`\`\`\n${clear}` }).facts, [], "a comment and code end where they end");
  assert.deepEqual(ask({ body: `用 \`<!--\` 写注释\n${clear}` }).facts, [], "a comment written about does not hide what comes after it");
  // In whatever marks, wherever in the line, or behind what looks like a comment: a line that has the word and does not clear is asked about.
  for (const line of ["## 碰钱：有，扣一次", "碰钱（合并以后）：有，扣一次", "注意，碰钱：有，扣一次", "| 碰钱 | 有，扣一次 |", "- [x] 碰钱：有，扣一次", "碰钱 有，扣一次", "① 碰钱：有，扣一次", "“碰钱：有，扣一次”", "    <!-- 模板\n\n碰钱：有，扣一次", "- ```html\n  <!--\n  ```\n碰钱：有，扣一次", "<!-->\n碰钱：有，扣一次", "<!-- 碰钱：有，扣一次 -->"])
    for (const over of [{ body: `${clear}\n${line}` }, { tested: [`都对\n${line}`] }]) { const result = ask(over); assert.match(result.facts.join("\n"), /写的.*碰钱.*有，扣一次/, JSON.stringify(over)); assert.equal(result.category, "spend"); }
  assert.deepEqual(ask({ tested: ["退不回去：发出去了"] }), { facts: ["试的人写的退不回去：发出去了"], category: "irreversible" });
  assert.deepEqual(ask({ body: clear.replace("\n", "\r") }).facts, []); assert.match(ask({ body: "碰钱：没有\n退得回去：能，大概" }).facts.join("\n"), /PR 写的退得回去：能，大概/);
  assert.deepEqual(ask({ body: "## 碰钱：没有\n退得回去：能", tested: ["碰钱：没有\n退得回去：能。", "都对"] }).facts, []);
  // More than a question holds: what does not fit is counted, and is still part of what is answered.
  const many = last => ask({ tested: [[...Array(60).keys()].map(n => `第 ${n} 条，碰钱：有，${"扣".repeat(50)}`).join("\n") + last] }).facts;
  assert.ok(many("").join("\n").length < 3200); assert.match(many("").at(-1), /^还有 \d+ 条写不下：试的人写的第 \d+ 条/); assert.notEqual(many("").at(-1), many("了").at(-1)); assert.equal(many("").length + Number(/^还有 (\d+)/.exec(many("").at(-1))[1]) - 1, 60);
  // One line each, however it was written, so that a yes can be held against the very words.
  assert.deepEqual(ask({ files: ["bin/release", ".agents/skills/method-x/a\n1. 别的.md"], relaxed: ["有"], body: "" }).facts,
    ["改了关卡自己：bin/release", "改了手册页：.agents/skills/method-x/a 1. 别的.md", "架构审写的放松检查：有", "PR 没写“碰钱”那一行", "PR 没写“退得回去”那一行"]);
  const long = tail => ask({ body: `碰钱：有，${"改".repeat(400)}${tail}\n退得回去：能` }).facts[0]; assert.notEqual(long("1"), long("2"), "the end that is not shown is still part of the words"); assert.ok(long("1").length < 400);
  assert.equal(ask({ repository: "somebody/else" }).unlisted, true);
});

test("asked once for a tried commit, by the owner's word only; another fact is another question", async () => {
  const one = world(); one.state.files = ["scripts/release/merge-gate.mjs"]; one.state.facts.reviews = [review()];
  const { asked } = one;
  assert.match(why(await one.check()), /合并前要先问所有者：\n改了关卡自己/); assert.deepEqual(one.state.log, [], "only looking asks nobody");
  assert.equal((await one.merge()).merged, false); assert.equal((await one.merge()).merged, false);
  assert.deepEqual(one.state.log, [["decision.request.create", "owner"]]);
  const [question] = asked(); assert.deepEqual([question.options, question.category, question.taskId, question.state], [["可以上线", "先不改"], "irreversible", TASK, "open"]);
  assert.match(question.question, /「导出带日期」试过了，检查也过了。合并前要你点头：\n1\. 改了关卡自己/); assert.match(why(await one.check()), /问过了，等答复/);
  // Somebody else's answer, one that is neither of the two, or one taken down in a group is none.
  for (const change of [{ answeredBy: "leader" }, { answer: "行吧" }, { answerRelay: { channel: "group" } }]) {
    Object.assign(question, { state: "answered", answer: "可以上线", answeredBy: "owner", answerRelay: undefined }, change); assert.match(why(await one.check()), /答复认不准/, JSON.stringify(change));
  }
  delete question.answerRelay; one.answer("可以上线"); assert.equal((await one.check()).verdict, "allow");
  one.state.pr.headRefOid = UPDATED; assert.equal((await one.check()).verdict, "allow", "asked again for main alone");
  one.state.pr.headRefOid = HEAD; one.state.pr.body = "碰钱：有，改前 1，改后 2\n退得回去：能";
  assert.match(why(await one.check()), /合并前要先问所有者[^]*碰钱/, "a yes covers what was asked and nothing more");
  await one.merge(); assert.equal(asked().length, 2); one.answer("可以上线"); assert.equal((await one.merge()).merged, true);
});

test("a yes is to the very words: other words are asked again with the new one marked, fewer reasons are not", async () => {
  const one = world(), body = (money, back = "能") => { one.state.pr.body = `碰钱：${money}\n退得回去：${back}`; }, last = () => one.asked().at(-1).question;
  body("有，改前 1，改后 23", "不能"); await one.merge(); assert.doesNotMatch(last(), /新添的/); one.answer("可以上线"); assert.equal((await one.check()).verdict, "allow");
  assert.equal((await one.check()).verdict, "allow", "the same words again"); assert.equal(one.asked().length, 1);
  body("没有", "不能"); assert.equal((await one.check()).verdict, "allow", "one reason less");
  // The beginning of the words he saw is not what he saw.
  body("有，改前 1，改后 2", "不能"); assert.match(why(await one.check()), /合并前要先问所有者/); await one.merge();
  assert.equal(one.asked().length, 2); assert.match(last(), /\n1\. 新添的，PR 写的碰钱：有，改前 1，改后 2\n2\. PR 写的退得回去：不能$/);
  assert.equal(one.asked()[0].state, "answered", "what was answered stays"); assert.deepEqual(one.state.log.map(([type]) => type), ["decision.request.create", "decision.request.create"]);
  one.answer("可以上线"); assert.equal((await one.check()).verdict, "allow"); body("有，改前 1，改后 23", "不能"); assert.equal((await one.check()).verdict, "allow", "what he said yes to earlier still stands");
});

test("先不改 holds for the commit, whatever the description says afterwards; a question still open is waited for", async () => {
  for (const later of [clear, "碰钱：有，扣两次\n退得回去：能", "碰钱：有，扣一次\n退得回去：不能"]) {
    const one = world(); one.state.pr.body = "碰钱：有，扣一次\n退得回去：能"; await one.merge(); one.answer("先不改"); one.state.pr.body = later;
    for (const options of [{}, { manual: { taskId: TASK, deliveryId: "d1" } }]) assert.equal((await one.merge(options)).merged, false, later);
    assert.match(why(await one.check()), /所有者说先不改，这个提交停在这里[^]*碰钱：有，扣一次/); assert.equal(one.asked().length, 1, "not asked again");
    assert.deepEqual(one.state.log.filter(([, to]) => to === "leader").length, 1, "and the Leader is told once");
    one.delivery.artifactRevision = one.state.pr.headRefOid = PUSHED; one.state.pr.body = clear; assert.equal((await one.check()).verdict, "allow", "another commit starts anew");
  }
  // Tried again with main alone taken in, or another Task of it tried there: it is the same change, and 先不改 to it still holds.
  for (const again of [one => { one.delivery.artifactRevision = UPDATED; }, one => { const second = structuredClone(one.task); second.task.id = OTHER; second.deliveries[0].artifactRevision = UPDATED; one.state.tasks.set(OTHER, second); one.state.facts.deliveredBy.push(OTHER); one.state.pr.body += `\nTask ${OTHER}`; }]) {
    const one = world(); one.state.pr.body = "碰钱：有，扣一次\n退得回去：能"; await one.merge(); one.answer("先不改"); one.state.pr.body = clear; one.state.pr.headRefOid = UPDATED; again(one);
    assert.match(why(await one.check()), /所有者说先不改/); assert.equal((await one.merge()).merged, false); assert.equal(one.asked().length, 1);
    // Whether it is the same change cannot be told: not merged.
    const read = one.adapter.commit; one.adapter.commit = id => { if (id === UPDATED) throw Error("offline"); return read(id); }; assert.equal((await one.check()).verdict, "refuse");
  }
  // A yes to it is one as well.
  const yes = world(); yes.state.files = ["bin/release"]; await yes.merge(); yes.answer("可以上线"); yes.delivery.artifactRevision = yes.state.pr.headRefOid = UPDATED; assert.equal((await yes.check()).verdict, "allow");
  // A yes given first is no way round a later 先不改.
  const two = world(); two.state.files = ["bin/release"]; await two.merge(); two.answer("可以上线"); two.state.pr.body = "碰钱：有\n退得回去：能"; await two.merge(); two.answer("先不改");
  two.state.pr.body = clear; assert.match(why(await two.check()), /先不改/); assert.equal((await two.merge()).merged, false);
  // Nor is the reason taken out before he answered, or an answer in other words.
  const open = world(); open.state.pr.body = "碰钱：有\n退得回去：能"; await open.merge(); open.state.pr.body = clear; assert.match(why(await open.check()), /等答复|先问所有者/); assert.equal((await open.merge()).merged, false); assert.equal(open.asked().length, 1);
  open.answer("别合"); assert.match(why(await open.check()), /答复认不准：别合/); assert.equal((await open.merge()).merged, false);
  // What was asked cannot be read: not merged, though nothing is to be asked now.
  const dark = world(); dark.adapter.ownerAnswer = () => { throw Error("offline"); }; assert.match(why(await dark.check()), /读不到问过没有：offline/);
});

test("a question the service refused is asked again once what was wrong is put right", async () => {
  const one = world(); one.state.files = ["bin/release"]; one.state.refuse = "INVALID_DECIDER";
  for (const _ of [1, 2]) assert.match(why((await one.merge()).result), /问题没有发成：INVALID_DECIDER/); assert.equal(one.asked().length, 0);
  one.state.refuse = null; await one.merge(); assert.equal(one.asked().length, 1);
  await one.merge(); assert.equal(one.asked().length, 1); one.answer("可以上线"); assert.equal((await one.merge()).merged, true);
});

test("the description is read once more at the very end: changed since, it is judged from the beginning", async () => {
  const one = world(); let reads = 0; const view = one.adapter.prView;
  one.adapter.prView = number => ({ ...view(number), ...++reads === 4 && { body: "碰钱：有\n退得回去：能" } });
  const outcome = await one.merge(); assert.equal(reads, 4, "the last thing before the merge"); assert.equal(outcome.merged, false); assert.match(why(outcome.result), /刚刚变了/); assert.deepEqual(one.state.log, []);
  const dark = world(); reads = 0; const seen = dark.adapter.prView; dark.adapter.prView = number => { if (++reads === 4) throw Error("offline"); return seen(number); };
  assert.equal((await dark.merge()).merged, false); assert.deepEqual(dark.state.log, []);
});

test("an older service that names no Delivery and no line about the checks: judged as before", async () => {
  const one = world(); one.state.facts = { reviews: [], nominatedTasks: [], leaderActorId: "leader" };
  // Such a service knows no pieces either.
  delete one.task.proposal.parts; Object.assign(one.task.proposal, { completionBoundary: "delivered" }); one.delivery.technicalEvidence = `#12 ${HEAD.slice(0, 8)}`;
  assert.match(why(await one.check()), /没有关联到项目里的 Task/); one.state.pr.body = `Task ${TASK}`;
  const result = await one.check(); assert.deepEqual([result.verdict, result.goesByItself, result.unknownTask], ["allow", undefined, undefined]);
  one.state.files = ["package.json"]; const { relaxed: _none, ...plain } = review(); one.state.facts.reviews = [plain]; assert.equal((await one.check()).verdict, "allow", "the line is asked for only where the Task goes by itself");
  assert.equal((await one.merge()).merged, true); assert.deepEqual(one.asked(), []);
});

test("an open question is taken back when there is more to ask; 先不改 keeps it unmerged and tells the Leader once", async () => {
  const one = world(); one.state.files = ["bin/release"]; await one.merge(); one.state.pr.body = "退得回去：能"; await one.merge();
  assert.deepEqual(one.state.log, [["decision.request.create", "owner"], ["decision.request.withdraw", null], ["decision.request.create", "owner"]]);
  one.answer("先不改"); assert.match(why(await one.check()), /所有者说先不改/); const before = one.state.log.length;
  assert.equal((await one.merge()).merged, false); assert.deepEqual(one.state.log.slice(before), [["decision.request.create", "leader"]]);
  const [told] = [...one.state.requests.values()].slice(-1); assert.match(told.subject, /使用者说先不改/); assert.match(told.question, /当时问的是：\n1\. 改了关卡自己：bin\/release\n2\. [^\n]*碰钱/);
});

test("a question taken back is asked anew; one that cannot be read, or is not this one, is no answer; one that cannot be sent is said", async () => {
  const one = world(); one.state.files = ["bin/release"]; await one.merge(); const [first] = one.state.requests.values();
  for (const state of ["withdrawn", "expired"]) { Object.assign(first, { state, answer: "可以上线", answeredBy: "owner" }); assert.equal((await one.check()).ask.state, "unasked", state); }
  await one.merge(); assert.equal(one.state.requests.size, 2);
  const ask = { project: "project", repository: "cyl19970726/evoloop", number: 12, head: HEAD, facts: [], owner: "owner" }, gone = { status: 1, stderr: JSON.stringify({ error: { status: 404 } }) };
  const found = over => { let read = 0; return id => { if (read++) throw Object.assign(Error("404"), gone); return { ...first, id, state: "open", ...over }; }; };
  assert.equal(readAnswer(found({}), ask).state, "open");
  for (const over of [{ id: OTHER }, { projectId: "another" }, { requestedFrom: "leader" }]) assert.throws(() => readAnswer(found(over), ask), /不是问所有者的这一条/, JSON.stringify(over));
  for (const error of [{ status: 1, stderr: JSON.stringify({ error: { status: 500 } }) }, { status: 1, stderr: "" }, { status: 7, stderr: JSON.stringify({ error: { status: 404 } }) }])
    assert.throws(() => readAnswer(() => { throw Object.assign(Error("unreadable"), error); }, ask), /unreadable/, JSON.stringify(error));
  const lost = { reasons: [], ask: { state: "unasked" } }; await askTheOwner({ askOwner: () => { throw Error("offline"); } }, {}, lost); assert.deepEqual(lost.reasons, ["问题没有发成：offline"]);
  // What the service refuses was not asked.
  assert.throws(() => sendQuestion(action => { if (action === "get") throw Object.assign(Error("404"), gone); return { status: "rejected", code: "FORBIDDEN" }; }, { ...ask, title: "", taskId: TASK, category: "spend", state: "unasked", requestId: TASK, before: null }));
  // Whether it was tried before cannot be read: nothing is sent.
  const sent = []; assert.throws(() => sendQuestion((...said) => { sent.push(said[0]); throw Object.assign(Error("unreadable"), { status: 1, stderr: "" }); }, { ...ask, title: "", taskId: TASK, category: "spend", state: "unasked", requestId: TASK, before: null }), /unreadable/); assert.deepEqual(sent, ["get"]);
});

test("the owner is asked last: not while anything else is missing, nor when it cannot be read or nobody is named", async () => {
  const early = world(); early.state.files = ["scripts/release/merge-gate.mjs"]; await early.merge();
  assert.deepEqual(early.state.log, [["review asked for"]]);
  const unnamed = world(); unnamed.state.files = ["bin/release"]; unnamed.state.options.owner = undefined;
  assert.match(why(await unnamed.check()), /没写所有者是谁/); assert.equal((await unnamed.merge()).merged, false); assert.deepEqual(unnamed.state.log, []);
  const dark = world(); dark.state.files = ["bin/release"]; dark.adapter.ownerAnswer = () => { throw Error("offline"); };
  assert.match(why(await dark.check()), /读不到问过没有：offline/); await dark.merge(); assert.deepEqual(dark.state.log, []);
  const elsewhere = world(); elsewhere.adapter.repository = () => "somebody/else"; assert.match(why(await elsewhere.check()), /改到哪些文件要先问，不自己合/);
});

test("the architecture review says whether a check is loosened: without that line it is not done, and the owner is not asked", async () => {
  const one = world(); one.state.files = ["package.json"]; one.state.facts.reviews = [review({ relaxed: [] })];
  let result = await one.check(); assert.match(why(result), /缺架构审核通过（检查怎么跑[^]*没写“放松检查”那一行/); assert.deepEqual(result.awaitingReview.tasks, [TASK]);
  // Whoever reviewed it is asked for that line; the request to review was answered already.
  await one.merge(); one.state.facts.reviews = []; await one.merge(); assert.deepEqual(one.state.log, [["one line asked for"], ["review asked for"]]);
  // Before it was tried nobody is asked to review.
  const early = world(); early.state.files = ["package.json"]; early.task.observations.length = 0; await early.merge(); await early.say({ press: true }); assert.deepEqual(early.state.log, []);
  one.state.facts.reviews = [review()]; assert.equal((await one.check()).verdict, "allow");
  one.state.facts.reviews = [review({ relaxed: ["有，少跑了一组"] })]; result = await one.check(); assert.match(why(result), /要先问所有者[^]*有，少跑了一组/); assert.equal(result.awaitingReview, undefined);
  // An older review that said 没有 does not stand for the newest one.
  one.state.facts.reviews = [review({ at: "2026-12-14", relaxed: ["说不准，要看"] }), review()]; assert.match(why(await one.check()), /说不准/);
  // Nor does what an older one said of a check loosened then, or its line when the newest has none.
  one.state.facts.reviews = [review({ at: "2026-12-14" }), review({ relaxed: ["有，少跑了一组"] })]; assert.equal((await one.check()).verdict, "allow");
  one.state.facts.reviews = [review({ at: "2026-12-14", relaxed: [] }), review()]; assert.match(why(await one.check()), /没写“放松检查”那一行/);
});

test("how the checks run needs an architecture review, and so does a whole test taken away", () => {
  for (const file of ["package.json", ".oxlintrc.json", "scripts/check-material-cli-capability.mjs", "scripts/test-integration.mjs", "scripts/lib/script-tests.mjs", "scripts/docs/cli.js", "apps/workbench/bundle-budget.json"])
    assert.deepEqual(riskReasons([file]), ["检查怎么跑"], file);
  for (const file of ["scripts/lib/browser-tests.mjs", "scripts/lib/browser-test-times.mjs", "scripts/lib/x/browser-test-times.json"]) assert.deepEqual(riskReasons([file]), ["检查怎么跑"], file);
  // How long each file took only says which group it runs in; every one runs all the same.
  for (const file of ["scripts/lib/browser-test-times.json", "apps/workbench/package.json.md", "scripts/checklist.mjs", "scripts/frontend/screenshots.mjs"]) assert.deepEqual(riskReasons([file]), [], file);
  for (const file of ["packages/core/test/a.test.ts", "tests/integration/a.test.ts", "apps/x/src/a.spec.tsx", "apps/x/test/helper.ts"]) {
    assert.deepEqual(riskReasons([file], [file]), ["检查怎么跑"], file); assert.deepEqual(riskReasons([file]), [], `${file} changed`);
  }
  assert.deepEqual(riskReasons(["docs/a.md"], ["docs/a.md"]), []);
});

test("a tick only says what it would do unless the deployment lets it press: nothing merged, updated, sent or asked", async () => {
  const seen = async (change, more) => { const one = world(); change(one); const outcome = await one.say(more); return { one, outcome, row: outcome.said?.[0] }; };
  for (const [change, verdict, words] of [
    [() => {}, "会合", ""], [w => { w.state.pr.mergeStateStatus = "BEHIND"; }, "会合", /先把主线并进来/],
    [w => { w.state.files = ["bin/release"]; }, "会问你", /改了关卡自己/], [w => { w.state.files = ["bin/release"]; w.state.pr.mergeStateStatus = "BEHIND"; }, "会问你", /改了关卡自己/],
    [w => { w.task.observations.length = 0; w.state.files = ["bin/release"]; }, "不会合", /还没有验收观察[^]*这些齐了，还差所有者点头/],
    [w => { w.state.files = ["scripts/release/merge-gate.mjs"]; }, "不会合", /缺架构审核通过/],
    [w => { w.state.files = ["bin/release"]; w.state.options.owner = undefined; }, "不会合", /没写所有者是谁/], [w => { w.state.files = ["bin/release"]; w.adapter.ownerAnswer = () => { throw Error("offline"); }; }, "不会合", /读不到问过没有/],
    [w => { w.state.files = ["bin/release"]; w.adapter.ownerAnswer = () => ({ state: "no", asked: ["改了关卡自己：bin/release"] }); }, "不会合", /先不改/], [w => { w.state.files = ["bin/release"]; w.adapter.ownerAnswer = () => ({ state: "open" }); }, "会问你", /改了关卡自己/],
    [w => { w.state.pr.mergeStateStatus = "UNKNOWN"; }, "再看一次", /GitHub 还没算好/], [w => { w.state.pr.mergeStateStatus = "UNKNOWN"; w.task.observations.length = 0; }, "不会合", /还没有验收观察/],
  ]) {
    const { one, outcome, row } = await seen(change);
    assert.deepEqual([outcome.merged, row.pr, row.verdict, one.state.log], [false, 12, verdict, []]); if (words) assert.match(row.why, words);
    assert.equal(one.reports.length, 1); assert.deepEqual(one.reports[0].slice(0, 2), [12, TASK]); assert.match(one.reports[0][2], new RegExp(`这个${verdict}[^]*现在只说，不按`));
  }
  const waits = world(); waits.state.pr.body = "碰钱：有\n退得回去：能"; await waits.merge(); waits.state.pr.body = clear; const [row] = (await waits.say()).said; assert.equal(row.verdict, "会问你"); assert.match(row.why, /等答复/, "the reason was taken out before it was answered");
  // An intent left by a merge by hand is that command's to finish.
  const held = world(); held.journal.intent = { kind: "merge", number: 7, head: HEAD }; assert.equal((await held.say()).said.length, 1); assert.equal(held.journal.intent.number, 7);
  held.reports.length = 0; held.journal.intent.number = 12; assert.deepEqual([(await held.say()).said[0].verdict, held.reports], ["等对账", []], "what waits for GitHub is not written over");
  const asks = await seen(w => { w.state.files = ["bin/release"]; }, { press: true }); assert.deepEqual([asks.outcome.merged, asks.one.state.log], [false, [["decision.request.create", "owner"]]]);
  const { one, outcome } = await seen(() => {}, { press: true }); assert.deepEqual([outcome.merged, one.state.log[0][0]], [true, "merge"]);
});

test("a tick writes nothing on any other PR, and says which it could not read; what a migration means is said and stops nothing", async () => {
  const other = world(); other.task.proposal.parts = undefined; other.state.pr.body += `\nTask ${TASK}`; let outcome = await other.say({ press: true });
  assert.deepEqual([outcome.merged, other.reports, other.state.log], [false, [], []]);
  const dark = world(); dark.adapter.prView = () => { throw Error("offline"); }; outcome = await dark.say(); assert.deepEqual([outcome.said, outcome.unread.length, dark.reports], [[], 1, []]);
  const broken = world(); outcome = await broken.say({ checkPr: () => { throw Error("unexpected\nmore"); } }); assert.deepEqual([outcome.said, outcome.unread], [[], [{ pr: 12, why: "unexpected" }]]);
  const unknown = world(); unknown.adapter.reviewFacts = () => { throw Error("offline"); }; outcome = await unknown.say(); assert.deepEqual([outcome.said, outcome.unread.length, unknown.reports], [[], 1, []]);
  const lost = world(); lost.state.tasks.clear(); outcome = await lost.say(); assert.deepEqual([outcome.said, outcome.unread], [[], [{ pr: 12, why: "交付过这个 PR 的任务读不到：1a886c5b" }]]);
  // Between the look and the merge the Task stopped going by itself: the looser rules a person is held to are not the timer's.
  const slack = world(); slack.state.pr.statusCheckRollup = []; slack.delivery.technicalEvidence = `#12 ${HEAD.slice(0, 8)}`; slack.state.pr.body += `\nTask ${TASK}`;
  outcome = await slack.say({ press: true, checkPr: async () => { slack.state.pr.statusCheckRollup = checks; const seen = await checkPr({ adapter: slack.adapter, number: 12, options: slack.state.options }); slack.task.proposal.parts = undefined; return seen; } });
  assert.deepEqual([outcome.merged, slack.state.log], [false, []]);
  const file = "packages/adapter-postgres/migrations/216_x.mjs", moved = world(); moved.state.files = [file]; moved.state.facts.reviews = [review()];
  outcome = await moved.say(); assert.deepEqual([outcome.said[0].verdict, outcome.said[0].migrations], ["会合", [file]]); assert.match(moved.reports[0][2], /带数据库改动：.*216_x\.mjs/);
});

test("who tries, who owns and whether it presses are the deployment's to write; anything else is refused", () => {
  const config = { cli: ["/bin/cli"], project: TASK, apiUrl: "http://127.0.0.1:1" }, load = over => loadConfig(JSON.stringify({ ...config, ...over }), "/etc/evoloop/merge-gate.json");
  assert.deepEqual([load({}).acceptors, load({}).owner], [undefined, undefined]); assert.deepEqual(load({ acceptors: ["tester"], owner: "owner", automation: { press: true } }).acceptors, ["tester"]);
  for (const over of [{ acceptors: [] }, { acceptors: "tester" }, { acceptors: [""] }, { owner: "" }, { owner: 3 }, { automation: { press: "yes" } }]) assert.throws(() => load(over), /config\./, JSON.stringify(over));
});
