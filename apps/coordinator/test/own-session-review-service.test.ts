// Another AI looks at what an own Session changed, on the whole built service with the stand's engine (docs/architecture/own-sessions.md, 请另一个 AI 审).
// The parts are tested by themselves in own-session-review.test.ts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { OwnSessionReviews, OwnSessionReviewSteps } from "@evoloop/contracts/own-session-review";
import { press, say } from "./own-session-commands.js";
import { as, at, crash, mine, ok, origin, over, projectId, restart, rows, tokens, until, wait } from "./own-session-harness.js";

const kimi = "kimi-code/kimi-for-coding", later = () => writeFileSync(at("switch/review-later"), ""), now = () => rmSync(at("switch/review-later"), { force: true });
const tree = (id: string) => join(at("own-worktrees"), id), copies = () => existsSync(at("reviews")) ? readdirSync(at("reviews")) : [];
const asked = () => !existsSync(at("codex/reviews.jsonl")) ? [] : readFileSync(at("codex/reviews.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { cwd: string; model: string; sandbox: string; developerInstructions: string; text: string; pid: number });
const reviews = (id: string): Promise<OwnSessionReviews> => ok(`/own-sessions/${id}/review`);
/** What it did, as whoever watches reads it: each time only what is new. */
const steps = (id: string, reviewId: string, after?: string): Promise<OwnSessionReviewSteps> => ok(`/own-sessions/${id}/review/${reviewId}/steps${after === undefined ? "" : `?after=${after}`}`);
const told = ({ steps }: OwnSessionReviewSteps) => steps.map(step => [step.n, step.kind === "entry" ? step.entry.kind === "tool" ? `${step.entry.state} ${step.entry.preview}` : step.entry.kind === "message" ? step.entry.body : step.entry.kind : step.kind]);
const start = (id: string, model?: string): Promise<OwnSessionReviews> => ok(`/own-sessions/${id}/review`, { operationId: randomUUID(), ...model ? { model } : {} });
const done = (id: string, state = "done") => until(`the review is ${state}`, () => reviews(id), value => value.review?.state === state).then(value => value.review!);
async function opened(): Promise<OwnSession> {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "金额是负数的时候，减号放在前面", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  await over(id);
  writeFileSync(join(tree(id), "src/money.js"), "export const money = value => value < 0 ? `-¥${-value}` : `¥${value}`;\n");
  writeFileSync(join(tree(id), "src/new.js"), "export const added = 1;\n");
  return ok(`/own-sessions/${id}`);
}
/** Another model beside the one the harness has. */
const withKimi = () => {
  const now = JSON.parse(readFileSync(at("integrations.json"), "utf8")), [project] = now.ownSessions.projects;
  if (project.models.length === 1) project.models.push({ model: kimi, name: "Kimi", runtime: "codex" });
  writeFileSync(at("integrations.json"), JSON.stringify(now), { mode: 0o600 });
};

test("it looks at a copy, by the first GPT, which wrote it too; what it writes there never reaches the Session, and what it found is there for its owner alone", async () => {
  const one = await opened();
  assert.deepEqual((await reviews(one.id)).reviewers, [{ model: "gpt-6-sol", name: "gpt-6-sol", runtime: "codex", maker: "gpt", same: true, default: true }], "it says so");
  assert.equal("review" in one, false);
  withKimi();
  const before = await reviews(one.id);
  assert.deepEqual(before.past, []);
  assert.deepEqual([before.review, before.blocked, before.reviewers.map(value => [value.name, value.same, value.default])], [null, null, [["gpt-6-sol", true, true], ["Kimi", false, false]]]);
  // As a real project names them; and where there is no GPT, somebody else than whoever wrote it.
  const defaults = async (...models: string[]) => { const was = readFileSync(at("integrations.json"), "utf8"), now = JSON.parse(was); now.ownSessions.projects[0].models = models.map(model => ({ model, name: model, runtime: "codex" }));
    writeFileSync(at("integrations.json"), JSON.stringify(now), { mode: 0o600 }); const { reviewers } = await reviews(one.id); writeFileSync(at("integrations.json"), was, { mode: 0o600 }); return reviewers.filter(value => value.default).map(value => value.model); };
  assert.deepEqual(await defaults(kimi, "codex/gpt-6.2-sol", "codex/gpt-6.1-sol"), ["codex/gpt-6.2-sol"]); assert.deepEqual(await defaults("other/one", kimi), ["other/one"]);
  later();
  const operationId = randomUUID(), begun: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review`, { operationId });
  assert.deepEqual([begun.review!.id, begun.review!.state, begun.review!.by], [operationId, "waiting", { model: "gpt-6-sol", name: "gpt-6-sol" }]);
  assert.equal((await ok(`/own-sessions/${one.id}/review`, { operationId })).review.id, operationId, "pressed twice it is one");
  assert.equal((await mine(`/own-sessions/${one.id}/review`, { operationId: randomUUID() })).body.error?.code ?? (await mine(`/own-sessions/${one.id}/review`, { operationId: randomUUID() })).body.code, "INVALID_STATE");
  assert.equal((await as(tokens.other)(`/own-sessions/${one.id}/review`)).status, 404);
  assert.equal((await mine(`/own-sessions/${one.id}/review`, { operationId, model: kimi })).body.code, "OPERATION_REUSED");
  await done(one.id, "looking"); await until("its engine looks", async () => asked().length, value => value === 1); assert.equal(copies().length, 1);
  // The git directory of the copy is its own to write: git told there to fetch what it misses with a program of its choice is not started by the service.
  const own = join(at("reviews"), operationId, ".git"), ran = at("ran-outside"); writeFileSync(at("fetch.sh"), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  rmSync(join(own, "objects/info/alternates")); writeFileSync(join(own, "config"), `[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = ${at("app")}\n\tuploadpack = ${at("fetch.sh")}\n\tpromisor = true\n`);
  now();
  const review = await done(one.id);
  assert.deepEqual([review.files, review.commands, review.untried, review.problem, review.changedSince], [2, 4, ["没有在真的手机上看过。"], null, 0]);
  assert.equal(existsSync(ran), false);
  assert.deepEqual(review.findings.map(({ id: _, ...value }) => value), [
    { says: "金额是负数的时候，减号跑到了钱的符号后面，看的人会当成写错了。", how: "写了一个小脚本，传 -5 进去，出来的是“¥-5”。", file: "src/money.js", line: 1, changed: false, sent: false, skipped: false, step: 2 },
    { says: "没有填东西的时候会显示 undefined。", how: null, file: "src/new.js", line: null, changed: false, sent: false, skipped: false, step: 4 }]);
  const [said] = asked();
  assert.deepEqual([said!.sandbox, said!.model, said!.cwd], ["danger-full-access", "gpt-6-sol", join(realpathSync(at("reviews")), operationId)]);
  assert.match(said!.text, /> 金额是负数的时候，减号放在前面/); assert.match(said!.text, /git diff [0-9a-f]{40}/); assert.match(said!.developerInstructions, /你来审另一个 AI 刚改的代码/);
  await until("the copy is gone", async () => copies(), value => value.length === 0);
  assert.equal(existsSync(join(tree(one.id), "审的时候写的.txt")), false);
  assert.throws(() => process.kill(said!.pid, 0), "its engine is gone as well");
  const listed: OwnSession[] = await ok("/own-sessions");
  assert.deepEqual([listed.length, listed[0]!.review?.found, listed[0]!.review?.open, listed[0]!.review?.changedSince], [1, 2, 2, 0], "no Session of its own");

  // One needs no change; then the line moves, and then it is another one.
  const skip = (skip: boolean) => ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: review.id, findings: [review.findings[1]!.id], skip });
  assert.equal((await skip(true)).review.open, 1); assert.equal((await skip(false)).review.open, 2); await skip(true);
  const text = readFileSync(join(tree(one.id), "src/money.js"), "utf8");
  writeFileSync(join(tree(one.id), "src/money.js"), `// 钱\n\n${text}`);
  const moved = (await reviews(one.id)).review!;
  assert.deepEqual([moved.changedSince, moved.findings[0]!.line, moved.findings[0]!.changed], [1, 3, false]);
  writeFileSync(join(tree(one.id), "src/money.js"), "export const money = String;\n");
  const gone = (await reviews(one.id)).review!; assert.deepEqual([gone.findings[0]!.line, gone.findings[0]!.changed], [1, true]);

  // Again: only what is new, with what was found before; what needs no change is not asked about, and stays to be taken back.
  writeFileSync(at("switch/review"), '```json\n{"findings":[],"untried":[]}\n```');
  await start(one.id, kimi); const again = await done(one.id); rmSync(at("switch/review"));
  assert.deepEqual([again.by.name, again.found, again.open, again.findings[0]?.skipped, again.changedSince], ["Kimi", 1, 0, true, 0]);
  const second = asked().at(-1)!.text;
  assert.match(second, /git diff [0-9a-f]{40} [0-9a-f]{40}/); assert.match(second, /新毛病也要写：\n1\. src\/money\.js:1：金额是负数/); assert.match(second, /别再写：\n- src\/new\.js：没有填东西/);
  assert.equal((await mine(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: review.id, findings: [review.findings[0]!.id], skip: true })).status, 409, "that was the one before");

  // One that comes to nothing takes nothing back: what was found stands, and is there to be set aside.
  writeFileSync(at("switch/review"), "没看出来"); await start(one.id); await done(one.id, "failed"); rmSync(at("switch/review"));
  const after = await reviews(one.id); assert.deepEqual([after.review!.state, after.review!.found, after.before?.id, after.before?.findings.length], ["failed", 0, again.id, 1]);
  assert.deepEqual(after.past?.map(one => [one.id, one.by.name, one.found, one.round, one.endedAt]), [review, again].map(one => [one.id, one.by.name, one === review ? review.findings.length : 0, 1, one.endedAt]), "all that were done, oldest first; what needs no change was found once");
  const back: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: again.id, findings: [again.findings[0]!.id], skip: false });
  const { review: brief }: OwnSession = await ok(`/own-sessions/${one.id}`); assert.deepEqual([back.before!.open, brief?.state, brief?.open], [1, "failed", 1]);
});

test("no answer as asked for is no clean bill; a service killed in the middle begins again, twice at most; stopped and ended, it is over", async () => {
  withKimi(); const one = await opened();
  writeFileSync(at("switch/review"), "看过了，没有问题。"); await start(one.id);
  const failed = await done(one.id, "failed"); rmSync(at("switch/review"));
  assert.deepEqual([failed.problem, failed.found, failed.changedSince === null || failed.changedSince === 0], ["gpt-6-sol 没有照样子回，看不出它审得怎样。", 0, true]);
  const looks = async () => { const count = asked().length; await start(one.id); await until("its engine looks", async () => asked().length, value => value === count + 1); };
  later(); await looks(); const count = asked().length;
  await crash(); await until("it was asked again", async () => asked().length, value => value === count + 1);
  assert.equal(copies().length, 1, "the copy of the first try is gone");
  await restart(); assert.match((await done(one.id, "failed")).problem!, /重启了两次/);
  await looks();
  const stopped: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review/stop`, { operationId: randomUUID() });
  assert.deepEqual([stopped.review!.state, stopped.review!.problem], ["stopped", null]);
  await until("the copy is gone", async () => copies(), value => value.length === 0);
  await looks();
  const { version } = await ok(`/own-sessions/${one.id}`), { tree: seen } = await ok(`/own-sessions/${one.id}/ending`);
  await ok(`/own-sessions/${one.id}/end`, { operationId: randomUUID(), expectedVersion: version, expectedTree: seen, how: "discard" });
  assert.match((await done(one.id, "stopped")).problem!, /会话结束了/); now();
  assert.match((await reviews(one.id)).blocked!, /结束/);
  assert.doesNotMatch(execFileSync("git", ["-C", at("app"), "worktree", "list"], { encoding: "utf8" }), /reviews/, "nothing of a copy is known to the repository");
});

test("what whoever looks does is there as it goes, step by step, for the owner alone; one that is stopped or begun again keeps what there was, and one from before has nothing", async () => {
  const one = await opened(); later(); await start(one.id);
  const id = (await reviews(one.id)).review!.id, first = await until("its first steps are there", () => steps(one.id, id), value => value.steps.length === 2);
  assert.deepEqual([first.state, first.kept, first.more, told(first)], ["looking", true, true, [[1, "先看改了什么，再自己跑一遍。"], [2, "running cd . && node 试.mjs -5"]]]);
  assert.deepEqual([(await steps(one.id, id, first.cursor)).steps, (await as(tokens.other)(`/own-sessions/${one.id}/review/${id}/steps`)).status, (await mine(`/own-sessions/${one.id}/review/${id}/steps?after=x`)).status, (await mine(`/own-sessions/${one.id}/review/${randomUUID()}/steps`)).status], [[], 404, 409, 404]);
  // Killed in the middle: what ran has no result, and from there it begins again.
  await crash(); const second = await until("it began again", () => steps(one.id, id, first.cursor), value => value.steps.some(step => step.n === 5));
  assert.deepEqual(told(second), [[2, "unknown cd . && node 试.mjs -5"], [3, "again"], [4, "先看改了什么，再自己跑一遍。"], [5, "running cd . && node 试.mjs -5"]]);
  now(); const review = await done(one.id), last = await until("nothing more comes", () => steps(one.id, id, second.cursor), value => !value.more);
  assert.deepEqual(told(last), [[5, "completed cd . && node 试.mjs -5"], [6, "completed cat src/money.js"], [7, "completed cat src/new.js"], [8, "completed npm test"]]); assert.deepEqual(review.findings.map(place => place.step), [5, 7]);
  const whole = await ok(`/own-sessions/${one.id}/review/${id}/steps/5`); assert.deepEqual([whole.n, whole.entry.detail], [5, { input: "cd . && node 试.mjs -5", output: "¥-5\n", error: null, resources: [] }]); assert.equal((await mine(`/own-sessions/${one.id}/review/${id}/steps/3`)).status, 404);
  assert.equal("detail" in (await steps(one.id, id)).steps[1]!, false);
  // What needs no change is taken along, but not to a step of another review.
  await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: id, findings: [review.findings[1]!.id], skip: true });
  later(); await start(one.id); const other = (await reviews(one.id)).review!.id; await until("it is at work", () => steps(one.id, other), value => value.steps.length === 2);
  await ok(`/own-sessions/${one.id}/review/stop`, { operationId: randomUUID() }); now(); const stopped = await steps(one.id, other);
  assert.deepEqual([stopped.state, stopped.more, told(stopped).at(-1)], ["stopped", false, [2, "unknown cd . && node 试.mjs -5"]]);
  await start(one.id); const third = await done(one.id); assert.equal(third.findings.find(place => place.skipped)!.step, null);
  // One of a version that kept none.
  await rows("UPDATE own_session_review SET steps_kept=false WHERE review_id=$1", [other]); await rows("DELETE FROM own_session_review_step WHERE review_id=$1", [other]);
  assert.deepEqual((({ kept, steps, more }) => ({ kept, steps, more }))(await steps(one.id, other)), { kept: false, steps: [], more: false });
  assert.deepEqual((await reviews(one.id)).rounds!.map(round => [round.id, round.state, round.found, round.kept, round.round]), [[id, "done", 2, true, 1], [other, "stopped", null, false, 1], [third.id, "done", third.found - 1, true, 1]]);
  const old = await ok(`/own-sessions/${one.id}/review/${id}`); assert.deepEqual([old.id, old.findings.length, old.commands], [id, 2, 4]);
});

/** The Session's own words since, as the button sends them. */
const back = (id: string) => rows<{ content: string }>(`SELECT m.content FROM agent_seat_message m JOIN own_session o USING(project_id,seat_id) WHERE o.own_session_id=$1 AND m.content LIKE '另一个 AI 审了%' ORDER BY m.created_at`, [id]).then(all => all.map(one => one.content));
const fix = (id: string, reviewId: string, findings?: string[], operationId = randomUUID()) => mine(`/own-sessions/${id}/review/fix`, { operationId, reviewId, ...findings ? { findings } : {} });
const rested = (id: string, round: number) => until(`round ${round} is over and nothing more comes`, () => reviews(id), value => value.review?.round === round && value.review.state === "done" && !value.review.fixing).then(value => value.review!);

test("all of it goes back to the Session, which changes it, and it is looked at again by itself, three times at most; nobody needs to be there, and the service may be killed", async () => {
  withKimi(); const one = await opened(); await start(one.id); const first = await done(one.id);
  // One alone goes back, and nothing comes after it by itself.
  const operationId = randomUUID(), alone = await fix(one.id, first.id, [first.findings[1]!.id], operationId);
  assert.deepEqual([alone.status, alone.body.review.fixing, alone.body.review.findings.map((place: { sent: boolean }) => place.sent)], [200, false, [false, true]]);
  assert.equal((await fix(one.id, first.id, [first.findings[1]!.id], operationId)).status, 200); await over(one.id);
  const said = await back(one.id); assert.equal(said.length, 1, "pressed twice it is said once"); assert.match(said[0]!, /\n1\. `src\/new\.js` 没有填东西/); assert.doesNotMatch(said[0]!, /自动再审/);
  assert.equal((await reviews(one.id)).review!.id, first.id);
  // All of them, but one that needs no change: again and again, while the one who looks finds something every time.
  await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: first.id, findings: [first.findings[1]!.id], skip: true });
  const found = (says: string) => writeFileSync(at("switch/review"), `\`\`\`json\n${JSON.stringify({ findings: [{ says, how: "跑了", file: "src/money.js", line: 1 }], untried: [] })}\n\`\`\``);
  found("还是反的。"); later(); const count = asked().length, all = await fix(one.id, first.id);
  assert.deepEqual([all.status, all.body.review.fixing], [200, true]);
  assert.deepEqual([(await fix(one.id, first.id)).status, (await fix(one.id, first.id, [first.findings[0]!.id])).status], [409, 409], "it went back already");
  await until("it is looked at again", () => reviews(one.id), value => value.review?.round === 2 && value.review.state === "looking");
  await until("its engine looks", async () => asked().length, value => value === count + 1); assert.equal((await reviews(one.id)).review!.fixing, true, "it is not over yet"); await crash(); now();
  const last = await rested(one.id, 3);
  assert.deepEqual([last.rest, last.open, last.found, last.findings.map(place => [place.says, place.sent, place.skipped])], ["limit", 1, 2, [["还是反的。", false, false], ["没有填东西的时候会显示 undefined。", true, true]]]);
  const words = (await back(one.id)).slice(1); assert.deepEqual(words.map(text => /第 (\d) 遍/.exec(text)?.[1]), ["2", "3"]); assert.doesNotMatch(words.join(), /没有填东西/, "what needs no change does not go back");
  assert.equal(asked().length, count + 3, "twice, and once more for the kill"); assert.doesNotMatch(asked().at(-1)!.text, /另一个 AI 审了/, "nor is that what the owner said");
  await wait(5_000); assert.equal((await back(one.id)).length, 3); assert.equal((await reviews(one.id)).review!.id, last.id); rmSync(at("switch/review"));
  // Pressed after that, it begins to count anew; and there is an end when nothing is found.
  assert.equal((await fix(one.id, last.id)).status, 200); const clean = await rested(one.id, 2); assert.deepEqual([clean.open, clean.rest], [0, null]);
});

test("why the Session left a place stands with it, also when the next review finds it again; what it said nothing of has nothing", async () => {
  withKimi(); const one = await opened(); await start(one.id); const first = await done(one.id); assert.equal(first.findings.length, 2);
  const answer = (...findings: object[]) => writeFileSync(at("switch/review"), `\`\`\`json\n${JSON.stringify({ findings, untried: [] })}\n\`\`\``), left = (review: { findings: Array<{ left?: string }> }) => review.findings.map(place => place.left);
  writeFileSync(at("switch/review-fix"), "没改 2：老数据就是这样，password=abcdefgh12345678");
  answer({ says: "还是空的。", how: "跑了", file: "src/new.js", line: 1, before: 2 }, { says: "新的一处。", how: null, file: null, line: null, before: null });
  assert.equal((await fix(one.id, first.id)).status, 200); const last = await rested(one.id, 3);
  // The second time the numbers are those of the second list: its 2 is the new place, and what was said of the other one the first time is over.
  assert.deepEqual([last.rest, left(last), "number" in last.findings[0]!], ["limit", ["老数据就是这样，[redacted]", undefined], false]);
  assert.match(asked().at(-1)!.text, /\n1\. src\/new\.js:1：还是空的。\n2\. 新的一处。\n/);
  const kept = await rows<{ round: number; left: string | null }>("SELECT round,f->>'left' AS left FROM own_session_review,jsonb_array_elements(findings) WITH ORDINALITY AS x(f,n) WHERE own_session_id=$1 ORDER BY round,n", [one.id]);
  assert.deepEqual(kept.map(row => [row.round, row.left]), [[1, null], [1, "老数据就是这样，[redacted]"], [2, null], [2, "老数据就是这样，[redacted]"], [3, "老数据就是这样，[redacted]"], [3, null]]);
  // Asked once more it says nothing of it: then nothing is known, whatever it said before.
  answer({ says: "还是空的。", how: "跑了", file: "src/new.js", line: 1, before: 1 }); rmSync(at("switch/review-fix"));
  assert.equal((await fix(one.id, last.id)).status, 200); const again = await rested(one.id, 3); assert.deepEqual([again.rest, left(again)], ["limit", [undefined]]);
  // With one before it set aside it is number 1 of those sent; and asked for by itself after that, what it said before is over at once.
  await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: again.id, findings: [again.findings[0]!.id], skip: true });
  answer({ says: "再一处。", how: null, file: null, line: null }); assert.equal((await fix(one.id, again.id)).status, 409, "nothing is left to change"); await start(one.id); const other = await until("looked at", () => reviews(one.id), value => value.review?.id !== again.id && value.review?.state === "done").then(value => value.review!);
  await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: other.id, findings: [other.findings[0]!.id], skip: true });
  await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: other.id, findings: [other.findings[1]!.id], skip: false });
  writeFileSync(at("switch/review-fix"), "不动\n没改 1：有意的"); assert.equal((await fix(one.id, other.id)).status, 200); const same = await until("it changed nothing", () => reviews(one.id), value => value.review?.rest === "unchanged");
  assert.deepEqual(left(same.review!), [undefined, "有意的"]);
  assert.deepEqual(left((await fix(one.id, other.id, [other.findings[1]!.id])).body.review), [undefined, undefined]); await over(one.id); rmSync(at("switch/review-fix"));
  rmSync(at("switch/review"));
});

/** Let go on by its owner, after it stopped by itself. */
const release = async (sessionId: string) => {
  const [gate] = await rows<{ version: number; cause_id: string; resume_message_id: string | null }>("SELECT version,cause_id,resume_message_id FROM session_recovery_gate WHERE session_id=$1", [sessionId]);
  const reply = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` }, body: JSON.stringify({ type: "runtime.session.recovery.resume", operationId: randomUUID(), projectId, sessionId,
    expectedVersion: gate!.version, expectedCauseId: gate!.cause_id, resumeMessageId: gate!.resume_message_id, evidenceRef: "fixture://grant", reason: "接着做" }) });
  assert.equal((await reply.json() as { status: string }).status, "applied");
};

test("it goes no further when the Session changed nothing, was stopped, or the owner wants no more of it", async () => {
  withKimi(); const one = await opened(); await start(one.id); const first = await done(one.id), rest = (reason: string | null) => until(`it rests: ${reason}`, () => reviews(one.id), value => !!value.review && !value.review.fixing && value.review.rest === reason);
  writeFileSync(at("switch/review-fix"), "不动\n没改 1：没有这回事"); assert.equal((await fix(one.id, first.id)).status, 200); const same = (await rest("unchanged")).review!;
  assert.deepEqual([same.id, same.findings.map(place => place.left)], [first.id, ["没有这回事", undefined]], "why it changed nothing is there");
  assert.equal((await fix(one.id, first.id)).status, 200); const stopped: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review/stop`, { operationId: randomUUID() }); assert.deepEqual([stopped.review!.fixing, stopped.review!.rest], [false, "stopped"]);
  await over(one.id); writeFileSync(at("switch/review-fix"), "没做成"); assert.equal((await fix(one.id, first.id)).status, 200); await rest("failed");
  // It stopped by itself: words would only wait. Let go on, it takes them.
  const kept = await fix(one.id, first.id); assert.deepEqual([kept.status, /先放行/.test(kept.body.message ?? kept.body.error?.message)], [409, true]); await release(one.sessionId);
  writeFileSync(at("switch/review-fix"), "一直改");
  // Its Turn is stopped: whatever it had changed by then, nobody asked for more.
  assert.equal((await fix(one.id, first.id)).status, 200); await until("it changed something", () => reviews(one.id), value => value.review!.changedSince! > 0); await press(one); await rest("stopped");
  await wait(3_000); assert.equal((await reviews(one.id)).review!.id, first.id, "it is not looked at again");
  // They stopped it themselves: to have it change them after all is enough.
  rmSync(at("switch/review-fix")); later(); assert.equal((await fix(one.id, first.id)).status, 200); await until("it is looked at again", () => reviews(one.id), value => value.review?.round === 2);
  const halted: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review/stop`, { operationId: randomUUID() }); now(); assert.deepEqual([halted.review!.state, halted.before!.fixing], ["stopped", false]);
});

test("words the service said, taken back before they were read, are the end of it; and it lets go of no stop its owner pressed meanwhile", async () => {
  withKimi(); const one = await opened(); await start(one.id); const first = await done(one.id);
  writeFileSync(at("switch/review"), `\`\`\`json\n${JSON.stringify({ findings: [{ says: "还是反的。", how: null, file: "src/money.js", line: 1 }], untried: [] })}\n\`\`\``);
  /** All of it goes back, and while it is looked at again its owner has it do something long. */
  const again = async (id: string) => {
    later(); assert.equal((await fix(one.id, id)).status, 200); await until("it is looked at again", () => reviews(one.id), value => value.review?.round === 2 && value.review.state === "looking");
    await say(one, "慢慢说"); await until("it works", () => ok(`/own-sessions/${one.id}`), view => view.activity === "working");
  };
  const last = () => rows<{ id: string; state: string; version: number }>("SELECT m.message_id AS id,m.state,m.version FROM session_message m WHERE m.session_id=$1 AND m.content LIKE '另一个 AI 审了%第 3 遍%' ORDER BY m.created_at DESC LIMIT 1", [one.sessionId]).then(all => all[0]);
  const over = (rest: string) => until(`it rests: ${rest}`, () => reviews(one.id), value => value.review?.round === 2 && value.review.rest === rest && !value.review.fixing);
  await again(first.id); now(); const words = await until("they wait behind it", last, value => value?.state === "queued");
  const taken = await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tokens.owner}` },
    body: JSON.stringify({ type: "session.message.cancel", operationId: randomUUID(), projectId, messageId: words!.id, expectedVersion: words!.version, reason: "使用者撤回" }) }).then(reply => reply.json()) as { status: string };
  assert.equal(taken.status, "applied", JSON.stringify(taken)); const second = (await over("stopped")).review!; await press(one);
  await again(second.id); await press(one); now(); const third = (await over("stopped")).review!; assert.notEqual(third.id, second.id);
  assert.equal((await last())!.id, words!.id, "it was not told"); assert.equal(third.findings[0]!.sent, false); assert.equal((await ok(`/own-sessions/${one.id}`)).activity, "blocked"); rmSync(at("switch/review"));
});
