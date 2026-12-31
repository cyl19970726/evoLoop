// Another AI looks at what an own Session changed, on the whole built service with the stand's engine (docs/architecture/own-sessions.md, 请另一个 AI 审).
// The parts are tested by themselves in own-session-review.test.ts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { OwnSessionReviews } from "@evoloop/contracts/own-session-review";
import { as, at, crash, mine, ok, over, projectId, restart, rows, tokens, until } from "./own-session-harness.js";

const kimi = "kimi-code/kimi-for-coding", later = () => writeFileSync(at("switch/review-later"), ""), now = () => rmSync(at("switch/review-later"), { force: true });
const tree = (id: string) => join(at("own-worktrees"), id), copies = () => existsSync(at("reviews")) ? readdirSync(at("reviews")) : [];
const asked = () => !existsSync(at("codex/reviews.jsonl")) ? [] : readFileSync(at("codex/reviews.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as { cwd: string; model: string; sandbox: string; developerInstructions: string; text: string; pid: number });
const reviews = (id: string): Promise<OwnSessionReviews> => ok(`/own-sessions/${id}/review`);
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

test("it looks at a copy, by the model of another maker; what it writes there never reaches the Session, and what it found is there for its owner alone", async () => {
  const one = await opened();
  assert.deepEqual((await reviews(one.id)).reviewers, [{ model: "gpt-6-sol", name: "gpt-6-sol", runtime: "codex", maker: "gpt", same: true, default: true }], "nobody else there: the same one, and it says so");
  assert.equal("review" in one, false);
  withKimi();
  const before = await reviews(one.id);
  assert.deepEqual([before.review, before.blocked, before.reviewers.map(value => [value.name, value.same, value.default])], [null, null, [["gpt-6-sol", true, false], ["Kimi", false, true]]]);
  later();
  const operationId = randomUUID(), begun: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review`, { operationId });
  assert.deepEqual([begun.review!.id, begun.review!.state, begun.review!.by], [operationId, "waiting", { model: kimi, name: "Kimi" }]);
  assert.equal((await ok(`/own-sessions/${one.id}/review`, { operationId })).review.id, operationId, "pressed twice it is one");
  assert.equal((await mine(`/own-sessions/${one.id}/review`, { operationId: randomUUID() })).body.error?.code ?? (await mine(`/own-sessions/${one.id}/review`, { operationId: randomUUID() })).body.code, "INVALID_STATE");
  assert.equal((await as(tokens.other)(`/own-sessions/${one.id}/review`)).status, 404);
  assert.equal((await mine(`/own-sessions/${one.id}/review`, { operationId, model: "gpt-6-sol" })).body.code, "OPERATION_REUSED");
  await done(one.id, "looking"); await until("its engine looks", async () => asked().length, value => value === 1); assert.equal(copies().length, 1);
  // The git directory of the copy is its own to write: git told there to fetch what it misses with a program of its choice is not started by the service.
  const own = join(at("reviews"), operationId, ".git"), ran = at("ran-outside"); writeFileSync(at("fetch.sh"), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
  rmSync(join(own, "objects/info/alternates")); writeFileSync(join(own, "config"), `[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\turl = ${at("app")}\n\tuploadpack = ${at("fetch.sh")}\n\tpromisor = true\n`);
  now();
  const review = await done(one.id);
  assert.deepEqual([review.files, review.commands, review.untried, review.problem, review.changedSince], [2, 3, ["没有在真的手机上看过。"], null, 0]);
  assert.equal(existsSync(ran), false);
  assert.deepEqual(review.findings.map(({ id: _, ...value }) => value), [
    { says: "金额是负数的时候，减号跑到了钱的符号后面，看的人会当成写错了。", how: "写了一个小脚本，传 -5 进去，出来的是“¥-5”。", file: "src/money.js", line: 1, changed: false, skipped: false },
    { says: "没有填东西的时候会显示 undefined。", how: null, file: "src/new.js", line: null, changed: false, skipped: false }]);
  const [said] = asked();
  assert.deepEqual([said!.sandbox, said!.model, said!.cwd], ["danger-full-access", kimi, join(realpathSync(at("reviews")), operationId)]);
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
  await start(one.id, "gpt-6-sol"); const again = await done(one.id); rmSync(at("switch/review"));
  assert.deepEqual([again.by.name, again.found, again.open, again.findings[0]?.skipped, again.changedSince], ["gpt-6-sol", 1, 0, true, 0]);
  const second = asked().at(-1)!.text;
  assert.match(second, /git diff [0-9a-f]{40} [0-9a-f]{40}/); assert.match(second, /照样再写一遍：\n- src\/money\.js:1：金额是负数/); assert.match(second, /别再写：\n- src\/new\.js：没有填东西/);
  assert.equal((await mine(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: review.id, findings: [review.findings[0]!.id], skip: true })).status, 409, "that was the one before");

  // One that comes to nothing takes nothing back: what was found stands, and is there to be set aside.
  writeFileSync(at("switch/review"), "没看出来"); await start(one.id); await done(one.id, "failed"); rmSync(at("switch/review"));
  const after = await reviews(one.id); assert.deepEqual([after.review!.state, after.review!.found, after.before?.id, after.before?.findings.length], ["failed", 0, again.id, 1]);
  const back: OwnSessionReviews = await ok(`/own-sessions/${one.id}/review/skip`, { operationId: randomUUID(), reviewId: again.id, findings: [again.findings[0]!.id], skip: false });
  const { review: brief }: OwnSession = await ok(`/own-sessions/${one.id}`); assert.deepEqual([back.before!.open, brief?.state, brief?.open], [1, "failed", 1]);
});

test("no answer as asked for is no clean bill; a service killed in the middle begins again, twice at most; stopped and ended, it is over", async () => {
  withKimi(); const one = await opened();
  writeFileSync(at("switch/review"), "看过了，没有问题。"); await start(one.id);
  const failed = await done(one.id, "failed"); rmSync(at("switch/review"));
  assert.deepEqual([failed.problem, failed.found, failed.changedSince === null || failed.changedSince === 0], ["Kimi 没有照样子回，看不出它审得怎样。", 0, true]);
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
