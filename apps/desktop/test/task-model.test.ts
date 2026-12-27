import assert from "node:assert/strict";
import test from "node:test";
import { observationOf } from "../src/renderer/pages/task/judge";
import { conversationSessionOf, othersWrote, ownWords, phaseOf, placesOf, personsWords, recordOf, stepsOf, toldByService, unwritten } from "../src/renderer/pages/task/model";

const at = (day: number) => `2026-01-0${day}T08:00:00.000Z`;
const items = [{ how: "打开一张单子", expect: "说明在步骤上面" }, { how: "看默认说明", expect: "一看就懂" }, { how: "换一张单子", expect: "说明跟着换" }];
const delivery = (more: object = {}) => ({ id: "d1", taskRevisionId: "r1", technicalResult: "passed", createdAt: at(3), ...more });
const facts = (more: { state?: string; [key: string]: unknown } = {}) => {
  const { state = "in_progress", ...rest } = more;
  return { task: { state, owner: "role-dev" }, revision: { id: "r1", createdAt: at(1), acceptance: "1. 甲\n2. 乙\n3. 丙" },
    proposal: { consumer: "me", acceptanceMode: "human_required", acceptanceItems: items }, deliveries: [delivery()], observations: [], closures: [], ...rest } as never;
};
const seen = (results: string[], more: { createdAt?: string; result?: string; observer?: string } = {}) => ({ deliveryId: "d1", observer: "me", createdAt: at(4), result: "notUsed", ...more,
  conditionReview: { results: results.map((result, index) => ({ number: index + 1, result, ...result === "failed" ? { reason: "不是这样" } : {} })) } });
const name = (id: string) => ({ me: "你", "role-dev": "开发" })[id] ?? id;

test("which of the four times a Task is at", () => {
  assert.equal(phaseOf(facts({ state: "todo", deliveries: [] }), "me"), "draft");
  assert.equal(phaseOf(facts({ deliveries: [] }), "me"), "doing");
  assert.equal(phaseOf(facts(), "me"), "review");
  // Waiting for somebody else is not mine to look at.
  assert.equal(phaseOf(facts(), "someone"), "doing");
  assert.equal(phaseOf(facts({ proposal: { consumer: "me", acceptanceMode: "independent_agent" } }), "me"), "doing");
  assert.equal(phaseOf(facts({ deliveries: [delivery({ technicalResult: "failed" })] }), "me"), "doing");
  // A delivery of the Task as it was before is not waiting any more.
  assert.equal(phaseOf(facts({ deliveries: [delivery({ taskRevisionId: "r0" })] }), "me"), "doing");
  assert.equal(phaseOf(facts({ state: "done" }), "me"), "done");
  assert.equal(phaseOf(facts({ completion: { handedOver: { handedOverAt: at(4) } } }), "me"), "done");
  assert.equal(phaseOf(facts({ state: "cancelled" }), "me"), "cancelled");
});

test("it waits while places are left, and stops waiting once sent back or accepted", () => {
  assert.equal(phaseOf(facts({ observations: [seen(["passed", "notChecked", "notChecked"])] }), "me"), "review");
  assert.equal(phaseOf(facts({ observations: [seen(["passed", "failed", "notChecked"], { result: "failed" })] }), "me"), "doing");
  assert.equal(phaseOf(facts({ observations: [seen(["passed", "passed", "passed"], { result: "used" })] }), "me"), "doing");
});

test("each place keeps what was last said of it, and an unchecked record takes nothing back", () => {
  const places = placesOf(facts({ observations: [seen(["passed", "notChecked", "notChecked"]), seen(["notChecked", "failed", "notChecked"], { createdAt: at(5) }),
    seen(["failed", "failed", "failed"], { observer: "someone", createdAt: at(6) })] }), "me");
  assert.deepEqual(places.map(place => [place.how, place.expect, place.mine, place.said]), [
    ["打开一张单子", "说明在步骤上面", "passed", null], ["看默认说明", "一看就懂", "failed", "不是这样"], ["换一张单子", "说明跟着换", null, null]]);
  // Written as free text: its conditions are what there is to try.
  assert.deepEqual(placesOf(facts({ proposal: { consumer: "me" } }), "me").map(place => [place.how, place.expect]), [["甲", null], ["乙", null], ["丙", null]]);
});

test("what still lacks a side before it can start", () => {
  assert.deepEqual(unwritten(facts({ proposal: { acceptanceItems: [{ how: "试", expect: "见" }, { how: "再试" }, { expect: "见到" }] } })),
    [{ number: 2, missing: "expect" }, { number: 3, missing: "how" }]);
});

test("the five steps say only what is stored, and drop the ones this work does not go through", () => {
  const short = (detail: never) => stepsOf(detail, "me", name, null, null, null, "Asia/Shanghai").map(step => `${step.name}/${step.state}/${step.note}`);
  assert.deepEqual(short(facts({ state: "todo", deliveries: [], proposal: { consumer: "me", acceptanceItems: [{ how: "试" }] } })),
    ["写清/now/还差 1 样", "做/ahead/开发", "试/ahead/你"]);
  assert.deepEqual(short(facts()), ["写清/done/", "做/done/", "试/now/等你看"]);
  assert.deepEqual(short(facts({ observations: [seen(["failed", "notChecked", "notChecked"], { result: "failed" })] })), ["写清/done/", "做/now/开发返工", "试/ahead/你"]);
  assert.deepEqual(short(facts({ completion: { boundary: "used", pullRequest: 12, fact: { state: "not_merged" } } })),
    ["写清/done/", "做/done/PR 12", "试/now/等你看", "上线/ahead/", "真用过/ahead/"]);
  assert.deepEqual(short(facts({ completion: { boundary: "used", pullRequest: 12, fact: { state: "merged" }, handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "me", dueAt: "2026-03-09T08:00:00.000Z", where: "订单页" }, records: [] } } })),
    ["写清/done/", "做/done/PR 12", "试/done/你", "上线/done/", "真用过/ahead/还没读到"]);
});

test("only the goal map says it was used: a good record on the Task, with no map read, is not taken for it", () => {
  const detail = facts({ completion: { boundary: "used", handedOver: { handedOverAt: at(5) },
    liveUse: { plan: { by: "me", where: "订单页" }, records: [{ id: "u1", deliveryId: "d1", result: "good", usedAt: at(6) }] } } });
  const step = (standing: object | null) => stepsOf(detail, "me", name, null, standing as never, null, "Asia/Shanghai").at(-1)!;
  assert.deepEqual([step(null).state, step(null).note], ["ahead", "还没读到"]);
  assert.equal(step({ id: "t", place: "used" }).state, "done");
});

test("real use whose day has not come says when and where, not that it waits for the person", () => {
  const detail = facts({ completion: { boundary: "used", handedOver: { handedOverAt: at(5) }, liveUse: { plan: { by: "me", dueAt: "2026-03-09T08:00:00.000Z", where: "订单页" }, records: [] } } });
  const note = (forYou: boolean, zone: string | null = "Asia/Shanghai") => stepsOf(detail, "me", name, null, { id: "t", place: "handed_over", forYou } as never, null, zone).at(-1)!.note;
  assert.equal(note(false), "约了 03-09 去订单页用一次");
  // With no zone heard of, the day agreed is not written by this computer's calendar.
  assert.equal(note(false, null), "到订单页用一次");
  assert.equal(note(true), "到订单页用一次");
  // Not the person's turn yet: no colour of 等你, and nothing has been waiting.
  const step = (forYou: boolean) => stepsOf(detail, "me", name, null, { id: "t", place: "handed_over", forYou } as never, null, "Asia/Shanghai").at(-1)!;
  assert.deepEqual([step(false).tone, step(false).since, step(true).tone, step(true).since], ["working", null, "yours", at(5)]);
});

test("one hand-in makes one record: all seen accepts, something wrong sends back with the words, anything less makes none", () => {
  const detail = { task: { id: "t", version: 3, currentRevisionId: "r1" }, proposal: { acceptanceMode: "human_required" } } as never;
  const three = placesOf(facts(), "me");
  const of = (places: typeof three, said: Array<[number, string | null]>) => {
    const record = observationOf(detail, { id: "d1" }, places, "me", said.map(([number, wrong]) => ({ number, wrong })));
    return record && { result: record.result, reason: record.reason, results: record.conditionResults?.map(item => item.result), baseline: record.acceptanceBaseline };
  };
  const baseline = { taskRevisionId: "r1", expectedVersion: 3 };
  assert.deepEqual(of(three, [[1, null], [2, null], [3, null]]), { result: "used", reason: "3 处都看到了", results: ["passed", "passed", "passed"], baseline });
  assert.deepEqual(of(three, [[1, null], [2, "没跟着换\n还是旧的"], [3, "按钮没了"]]),
    { result: "failed", reason: "第 2 处：没跟着换 还是旧的；第 3 处：按钮没了", results: ["passed", "failed", "failed"], baseline });
  // Something wrong sent back before the rest was looked at: the rest is said to be unchecked.
  assert.deepEqual(of(three, [[2, "不对"]])?.results, ["notChecked", "failed", "notChecked"]);
  // Only partly looked at and nothing wrong: no record, for a Task with a flow would take it as sent back.
  assert.equal(of(three, [[1, null]]), null);
  assert.equal(of(three, []), null);
  // Recorded elsewhere as seen, the last one now: that completes it.
  const recorded = placesOf(facts({ observations: [seen(["passed", "passed", "notChecked"])] }), "me");
  assert.equal(of(recorded, [[3, null]])?.result, "used");
  // Nothing written to try.
  assert.deepEqual(of([], [[0, null]]), { result: "used", reason: "看到了", results: undefined, baseline });
  assert.equal(of([], [[0, "打不开"]])?.reason, "打不开");
});

test("sent back is what the last word on this delivery says: a later pass ends it, and \"not used\" that asks for a change counts", () => {
  const look = (result: string, createdAt: string, more: object = {}) => ({ deliveryId: "d1", observer: "checker", createdAt, result, ...more });
  const step = (observations: object[], flowName?: string) => stepsOf(facts({ proposal: { consumer: "me", acceptanceMode: "human_required", ...flowName && { flowName } }, observations }), "me", name, null, null, null, "Asia/Shanghai")[1]!.note;
  assert.equal(step([look("failed", at(4))]), "开发返工");
  assert.equal(step([look("failed", at(4)), look("used", at(5))]), "", "a later pass ends it");
  assert.equal(phaseOf(facts({ observations: [look("failed", at(4)), look("used", at(5))] }), "me"), "review");
  // "Not used" of a Task with a flow is a return; one that only could not check something sends nothing back.
  assert.equal(step([look("notUsed", at(4))], "check"), "开发返工");
  assert.equal(step([look("notUsed", at(4), { conditionReview: { results: [{ number: 1, result: "notChecked" }] } })]), "");
  // What has to happen first is said, and nothing is asked of the person yet.
  assert.deepEqual(stepsOf(facts(), "me", name, "发布", null, null, "Asia/Shanghai")[2], { name: "试", state: "now", note: "等发布", tone: "idle", since: at(3) });
});

test("when writing ended is when the work first got under way, not when the words were last written; unknown is left out", () => {
  const revisions = [{ state: "todo", createdAt: at(1) }, { state: "in_progress", createdAt: at(2) }, { state: "in_progress", createdAt: at(5) }];
  const detail = facts({ revision: { id: "r1", createdAt: at(5), acceptance: "1. 甲\n2. 乙\n3. 丙" } });
  assert.equal(stepsOf(detail, "me", name, null, null, revisions, "Asia/Shanghai")[0]!.since, at(2));
  assert.equal(stepsOf(detail, "me", name, null, null, null, "Asia/Shanghai")[0]!.since, null, "not read yet");
  assert.equal(stepsOf(detail, "me", name, null, null, [{ state: "todo", createdAt: at(1) }], "Asia/Shanghai")[0]!.since, null);
});

test("with nothing written: that it served is recorded as pressed; what did not has to be said", () => {
  assert.deepEqual(recordOf("good", "  ", true), { words: "没写字，按了‘好用’" });
  // Asked for in the box itself, where nothing is written.
  assert.deepEqual(recordOf("bad", "", true), { missing: "写一句哪里不对，再按", inBox: true });
  // Only a person may leave it unsaid: the service asks an agent what it saw.
  assert.deepEqual(recordOf("good", "", false), { missing: "写一句你看到了什么，再按", inBox: true });
  assert.deepEqual(recordOf("bad", " 点了没反应 \n", true), { words: "点了没反应" });
  // Written under 哪里不对, the words are a complaint: they are never recorded as what served.
  assert.deepEqual(recordOf("good", "第三列还是英文", true, true), { missing: "框里写的是哪里不对，清掉再按“好用”" });
  assert.deepEqual(recordOf("good", "", true, true), { words: "没写字，按了‘好用’" });
  // Words that did not get through go back into the box; those the press stood in for do not.
  assert.deepEqual([ownWords("没写字，按了‘好用’"), ownWords("点了没反应")], ["", "点了没反应"]);
});

test("what others wrote of a Task goes by who wrote it down: a record somebody made in the person's name is theirs", () => {
  const record = (actorId: string) => ({ id: "o1", deliveryId: "d1", observer: "me", actorId, createdAt: at(4), result: "used" });
  assert.ok(othersWrote(facts({ observations: [record("lead")] }), "me").includes("o1"));
  assert.ok(!othersWrote(facts({ observations: [record("me")] }), "me").includes("o1"));
});

test("an ended Task keeps the conversation of the Session it was given to, though ending released the unconfirmed assignment", () => {
  const given = (state: string) => ({ state, target: { kind: "owned", sessionId: "s1" } });
  assert.equal(conversationSessionOf(given("released"), "cancelled"), "s1");
  assert.equal(conversationSessionOf(given("released"), "done"), "s1");
  assert.equal(conversationSessionOf(given("released"), "in_progress"), null, "an open Task released on purpose has none");
  assert.equal(conversationSessionOf(given("assigned"), "in_progress"), "s1");
  assert.equal(conversationSessionOf({ state: "assigned", target: { kind: "external" } }, "done"), null);
});

test("what the service writes as the reason of a wording is told in Chinese with no identifier; what a person wrote stays", () => {
  const id = "0b7e6c1a-1111-4222-8333-944444444444", at = "2026-01-04T00:00:00.000Z";
  for (const [reason, told] of [["Initial task", "写下任务"], ["Runtime dispatch reserved", "派出去做一轮"], [`Managed dispatch ${id}`, "自动派出去做"],
    [`schedule ${id} at ${at}`, "按日程生成的"], [`Task timing series ${id} at ${at}`, "按每天重复生成的"], ["Task content updated for future occurrences", "以后各次也照这样改"],
    [`Session line: started after the Session's execution confirmation (entry ${id})`, "开工"], [`division-transfer:${id}`, "换了负责的职责"],
    ["照着改", null], ["Initial task 我又改过", null], ["schedule the follow-up", null]] as const) assert.equal(toldByService(reason), told, reason);
  // English the service put before a person's words: theirs stay, it does not.
  for (const [reason, words] of [["External reference accept: 换成新的接口文档", "换成新的接口文档"], ["Scheduled Task cancelled when taken out of the line: 不做了", "不做了"],
    ["照着改: 第二处", "照着改: 第二处"]] as const) assert.equal(personsWords(reason), words, reason);
});
