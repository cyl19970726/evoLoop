// The column beside a Task spread over the window: whose turn it is, who has to do with it, and whether its first words are set larger.
import assert from "node:assert/strict";
import test from "node:test";
import { addressIn, askedInChat, leadFirst, knownName, linkedOf, neighboursOf, peopleOf, whoseTurn } from "../src/renderer/pages/task/side";

const at = (day: number) => `2026-01-0${day}T08:00:00.000Z`;
const facts = (more: { state?: string; [key: string]: unknown } = {}) => {
  const { state = "in_progress", ...rest } = more;
  return { task: { state, owner: "role-dev" }, revision: { id: "r1", createdAt: at(1), acceptance: "1. 甲", content: "导出对不上" },
    proposal: { consumer: "role-tester", acceptanceMode: "human_required" }, deliveries: [{ id: "d1", taskRevisionId: "r1", technicalResult: "passed", createdAt: at(3) }],
    observations: [], closures: [], completion: null, personalHandoff: null, ...rest } as never;
};
const on = (more: object) => ({ place: "waiting_you", forYou: true, closed: false, waitingOn: null, waitingTaskId: null, ...more }) as never;
const titles = (id: string) => ({ t2: "门铃第 2 版" })[id];

test("whose turn it is: the first that holds, and nothing is guessed", () => {
  const turn = (detail: never, standing: never, asked: "card" | "chat" | null = null) => whoseTurn(detail, "me", standing, titles, asked);
  // Not read, or older than the Task.
  assert.equal(turn(facts(), null as never), null);
  // Over: really used, dropped, closed.
  assert.equal(turn(facts(), on({ place: "used", forYou: false })), null);
  assert.equal(turn(facts(), on({ place: "cancelled", forYou: false })), null);
  assert.equal(turn(facts({ state: "done" }), on({ place: "handed_over" })), null);
  assert.equal(turn(facts(), on({ place: "handed_over", closed: true, forYou: false })), null);
  // Mine: the question first, then an opinion, then what 今天 says is asked, and no more than 你 where it says nothing.
  assert.deepEqual(turn(facts(), on({}), "card"), { who: "你", what: "回答问题", mine: true, taskId: null });
  // One that stands in the conversation is gone to there.
  assert.deepEqual(turn(facts(), on({ place: "doing", forYou: false }), "chat"), { who: "你", what: "回答问题", mine: true, taskId: null, side: "chat" });
  assert.equal(turn(facts({ proposal: { acceptancePurpose: "opinion", consumer: "role-tester" } }), on({}))!.what, "给意见");
  assert.equal(turn(facts(), on({}))!.what, "验收");
  assert.equal(turn(facts({ completion: { liveUse: { plan: { where: "订单页" } } } }), on({ place: "handed_over" }))!.what, "去用一次");
  assert.deepEqual(turn(facts({ deliveries: [] }), on({})), { who: "你", what: null, mine: true, taskId: null });
  // Waiting for another Task: its name, to go to; then for somebody: the name and no more.
  assert.deepEqual(turn(facts(), on({ place: "waiting_other", forYou: false, waitingTaskId: "t2", waitingOn: "开发" })), { who: "门铃第 2 版", what: null, mine: false, taskId: "t2" });
  assert.deepEqual(turn(facts(), on({ place: "waiting_other", forYou: false, waitingOn: "独立体验" })), { who: "独立体验", what: null, mine: false, taskId: null });
  assert.equal(turn(facts(), on({ place: "doing", forYou: false })), null);
  // A question of the Task is mine to answer wherever the map has the Task: sent back, the map says it is another's turn.
  assert.deepEqual(turn(facts(), on({ place: "rework", forYou: false, waitingOn: "开发" }), "card"), { who: "你", what: "回答问题", mine: true, taskId: null });
  assert.equal(turn(facts({ state: "done" }), on({ place: "handed_over", forYou: false }), "card"), null);
  // An opinion is what is asked only where the thing to do is to look at it.
  const opinion = facts({ proposal: { acceptancePurpose: "opinion", consumer: "role-tester" }, completion: { liveUse: { plan: { by: "me", where: "订单页" } } } });
  assert.equal(turn(opinion, on({ place: "handed_over" }))!.what, "去用一次");
  // Never an identifier; and a use of mine that is not due yet names nobody.
  assert.equal(turn(facts(), on({ place: "waiting_other", forYou: false, waitingOn: id })), null);
  assert.equal(turn(facts({ completion: { liveUse: { plan: { by: "me" } } } }), on({ place: "handed_over", forYou: false, waitingOn: "我自己" })), null);
});

test("whose turn it is says what the map says it waits for me to do; where an opinion is asked it is still that", () => {
  const what = (detail: never, forYouTo: "accept" | "use" | null) => whoseTurn(detail, "me", on({ forYouTo }), titles, null)!.what;
  // Nothing in the record shows a delivery, and the map says it is to be accepted.
  const bare = facts({ deliveries: [] });
  assert.equal(what(bare, "accept"), "验收");
  assert.equal(what(bare, "use"), "去用一次");
  assert.equal(what(facts({ deliveries: [], proposal: { acceptancePurpose: "opinion", consumer: "role-tester" } }), "accept"), "给意见");
  assert.equal(what(facts(), null), "验收");
});

const id = "0b7e6c1a-1111-4222-8333-944444444444";
const members = [{ name: "开发甲", roleId: "role-dev", sessionIds: ["s1"] }] as never;

test("a name that is not known is not written, and never an identifier", () => {
  assert.equal(knownName("me", "me", members), "你");
  assert.equal(knownName("role-dev", "me", members), "开发甲");
  assert.equal(knownName("s1", "me", members), "开发甲");
  assert.equal(knownName(`schedule:${id}`, "me", members), "日程");
  // One identity may be several seats': nobody is named then, rather than the wrong one. A Session is one seat's.
  const shared = [...members, { name: "开发乙", roleId: "role-dev", sessionIds: ["s2"] }];
  assert.deepEqual([knownName("role-dev", "me", shared), knownName("s2", "me", shared), knownName("s1", "me", shared)], [null, "开发乙", "开发甲"]);
  assert.equal(knownName(id, "me", members), null);
  assert.equal(knownName("role-tester", "me", members), "tester");
});

test("who has to do with a Task: who wrote it down, who does it, who tries it", () => {
  const name = (each: string) => knownName(each, "me", members);
  assert.deepEqual(peopleOf(facts(), [{ actorId: "me" }, { actorId: "role-dev" }], name), [["登记", "你"], ["做", "开发甲"], ["来试", "tester"]]);
  // The wordings not read: who wrote it down is left out, not taken from the current one.
  assert.deepEqual(peopleOf(facts({ proposal: { consumer: id } }), null, name), [["做", "开发甲"]]);
});

test("the first block is set larger only where it is one short paragraph", () => {
  assert.equal(leadFirst("助手正忙时客户又发一条，没人叫它。\n\n## 出了什么事\n…"), true);
  for (const content of ["## 出了什么事\n导出对不上", "- 第一条\n- 第二条", "1. 甲", "![图](a.png)", "> 引的话", "```\nx\n```", "| a |\n|---|", "长".repeat(81), ""])
    assert.equal(leadFirst(content), false, content.slice(0, 12));
});

test("a question in the Task's conversation is this Task's only where it says so", () => {
  const now = new Date(at(2)), question = { id: "q", sessionId: "s1", taskId: "t1", questions: [{ id: "a" }] };
  const asked = (sessionQuestions: unknown[], items: unknown[] = []) => askedInChat({ items, sessionQuestions, observedAt: at(1) } as never, ["s1"], "t1", now);
  assert.equal(asked([question]), true);
  // Another Task's in the same conversation; one a message started; one from a service before this.
  assert.equal(asked([{ ...question, taskId: "t2" }]), false);
  assert.equal(asked([{ ...question, taskId: null }]), false);
  assert.equal(asked([{ ...question, taskId: undefined }]), false);
  // It is answered in this conversation or not said here at all.
  assert.equal(asked([{ ...question, sessionId: "s2" }]), false);
  // A request made in the conversation that names no Task is not this one's; one that names it is its card.
  assert.equal(asked([], [{ kind: "decision_request", id: "d", sessionId: "s1", taskId: null }]), false);
  assert.equal(asked([], [{ kind: "decision_request", id: "d", sessionId: "s1", taskId: "t1" }]), false);
  assert.equal(askedInChat(null, ["s1"], "t1", now), false);
});

test("a hand-in's address is the one it writes, whatever stands behind the number", () => {
  for (const ref of ["https://github.com/Other/Thing/pull/12", "https://github.com/other/thing/pull/12/checks", "https://github.com/other/thing/pull/12/commits/1a2b3c4", "https://github.com/other/thing/pull/12#note"])
    assert.equal(addressIn(ref), "https://github.com/other/thing/pull/12", ref);
  for (const ref of ["#12", "docs/export.md", "repo:pull/x"]) assert.equal(addressIn(ref), null, ref);
});

test("a linked number that the hand-ins name of another repository is not listed", () => {
  const items = [{ number: 12, snapshot: { url: "https://github.com/this/repo/pull/12" } }, { number: 7, snapshot: null }];
  const listed = (...refs: string[]) => linkedOf(items, refs.map(artifactRef => ({ artifactRef }))).map(item => item.number);
  assert.deepEqual(listed("https://github.com/other/thing/pull/12", "docs/export.md"), [7]);
  assert.deepEqual(listed("https://github.com/This/Repo/pull/12/files"), [12, 7]);
  assert.deepEqual(listed("#12", "https://github.com/other/thing/pull/12"), [12, 7]);
  assert.deepEqual(listed(), [12, 7]);
});

test("before and after a Task: side by side, said to be unread where they are, nothing where the service does not say", () => {
  const task = (id: string, dependsOn?: string[]) => ({ id, ...dependsOn ? { dependsOn } : {} });
  const map = (tasks: unknown[], truncated = false) => ({ tasks, truncated }) as never;
  const found = neighboursOf(map([task("a", []), task("b", []), task("me", ["a", "b", "gone"]), task("c", ["me"]), task("d", ["x", "me"]), task("e", [])]), "me")!;
  assert.deepEqual([found.before.map(each => each.id), found.unread, found.after.map(each => each.id), found.more], [["a", "b"], 1, ["c", "d"], false]);
  // Nothing on either side is no part at all.
  assert.equal(neighboursOf(map([task("me", []), task("e", [])]), "me"), null);
  // A service from before says nothing of it: that is not the same as there being none.
  assert.equal(neighboursOf(map([task("me"), task("c")]), "me"), null);
  assert.equal(neighboursOf(null, "me"), null);
  assert.equal(neighboursOf(map([task("a", []), task("me", ["a"])], true), "me")!.more, true);
  // Not all read and none found: there may still be some waiting for it, and that is said.
  assert.equal(neighboursOf(map([task("me", [])], true), "me")!.more, true);
});
