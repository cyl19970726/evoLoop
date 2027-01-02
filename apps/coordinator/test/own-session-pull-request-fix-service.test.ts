// A pull request of an own Session is put right on the whole built service: what is wrong goes back to the Session with a press, and again by itself. GitHub is a
// stand-in that says what a test writes. The words, and when one time is enough: own-session-pull-request-fix.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import test from "node:test";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { press } from "./own-session-commands.js";
import { as, at, crash, mine, ok, over, projectId, rows, tokens, until, wait } from "./own-session-harness.js";

const address = (number: number) => `https://github.com/example/app/pull/${number}`, head = (digit: string) => digit.repeat(40);
/** What GitHub answers of it from now on. */
const says = (number: number, commit: string, status: "FAILURE" | "SUCCESS" | "" | null, mergeable = "MERGEABLE") => writeFileSync(at(`gh/${number}.json`), JSON.stringify({ state: "OPEN", headRefOid: head(commit), mergedAt: null, isDraft: false, mergeable,
  statusCheckRollup: status === null ? [] : ["unit", "docs"].map((name, n) => ({ __typename: "CheckRun", name, status: status ? "COMPLETED" : "IN_PROGRESS", conclusion: n ? status && "SUCCESS" : status, detailsUrl: `https://github.com/example/app/actions/runs/${number}/job/${n + 1}` })) }));
const view = (id: string): Promise<OwnSession> => ok(`/own-sessions/${id}`);
/** Asked for at once: by itself it is asked once a minute. */
const seen = (id: string): Promise<OwnSession> => ok(`/own-sessions/${id}/checks`, { operationId: randomUUID() });
async function opened(number: number) {
  mkdirSync(at("gh"), { recursive: true }); writeFileSync(at("bin/gh"), `#!/bin/sh\n[ "$1" = api ] && { : > '${at("gh/reading")}'; while [ -e '${at("gh/slow")}' ]; do /bin/sleep 0.1; done; exec /bin/cat '${at("gh/logs.json")}'; }\nexec /bin/cat '${at("gh")}'/"\${3##*/}".json\n`, { mode: 0o755 });
  writeFileSync(at("gh/logs.json"), "2026-01-01T00:00:00.0Z ✖ 减号在后面\n2026-01-01T00:00:01.0Z ##[error]Process completed with exit code 1.\n收尾\n");
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "改一下导出", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" }); await over(id);
  await rows("UPDATE own_session SET pull_request_number=$3,pull_request_url=$4,pull_request_state='open',version=version+1 WHERE project_id=$1 AND own_session_id=$2", [projectId, id, number, address(number)]);
  return view(id);
}
const fix = (id: string, what: string, operationId = randomUUID()) => mine(`/own-sessions/${id}/checks/fix`, { operationId, what });
const told = (id: string) => rows<{ content: string }>("SELECT m.content FROM agent_seat_message m JOIN own_session o USING(project_id,seat_id) WHERE o.own_session_id=$1 AND m.content LIKE '这个 PR %' ORDER BY m.created_at", [id]).then(all => all.map(one => one.content));
const now = (id: string, state: string, round: number, look = view) => until(`${state} in round ${round}`, async () => { await wait(300); return look(id); }, value => value.pullRequestFix?.state === state && value.pullRequestFix.round === round).then(value => value.pullRequestFix!);

test("checks that failed go back with their logs, and again after each push, until it was three times; the service may be killed in between", async () => {
  const one = await opened(21); says(21, "1", "FAILURE"); assert.equal(one.pullRequestFix, null, "it can be asked for, and was not yet");
  await until("it is known", () => seen(one.id), value => value.checks?.items[0]?.status === "failure");
  assert.equal((await fix(one.id, "conflict")).status, 409, "there is none"); assert.equal((await as(tokens.other)(`/own-sessions/${one.id}/checks/fix`, { operationId: randomUUID(), what: "checks" })).status, 404);
  // Somebody looked at what was changed: that one looks again once more is.
  const [review] = await rows<{ id: string }>(`INSERT INTO own_session_review(project_id,review_id,own_session_id,state,runtime_provider,model,model_name,tree,created_at,ended_at)
    VALUES($1,$2,$3,'done','codex','gpt-6-sol','gpt-6-sol',$4,now(),now()) RETURNING review_id AS id`, [projectId, randomUUID(), one.id, "0".repeat(40)]);
  const operationId = randomUUID(), begun = await fix(one.id, "checks", operationId);
  assert.deepEqual([begun.status, begun.body.pullRequestFix], [200, { what: "checks", state: "changing", round: 2, head: null, rest: null }], JSON.stringify(begun.body));
  assert.equal((await fix(one.id, "checks", operationId)).status, 200); assert.equal((await fix(one.id, "checks")).status, 409);
  const [first] = await told(one.id); assert.match(first!, /1\. unit（没过）\n\n.*\nunit 的最后几行：\n> ✖ 减号在后面\n> error: Process completed/s);
  await over(one.id); says(21, "2", ""); assert.equal((await now(one.id, "checking", 2)).head, head("2"));
  assert.notEqual((await until("it is looked at again", () => ok(`/own-sessions/${one.id}/review`), value => value.review.id !== review!.id)).review.id, review!.id);
  await crash(); says(21, "2", "FAILURE"); await now(one.id, "changing", 3, seen); await over(one.id);
  says(21, "3", "FAILURE"); const last = await now(one.id, "over", 3, seen); assert.deepEqual([last.rest, last.head], ["limit", head("3")]);
  const all = await told(one.id); assert.equal(all.length, 2, "told twice"); assert.match(all[1]!, /第 3 遍/);
  // Its owner has it go on after all, and puts it aside while the service reads the logs for the next words: they do not take it up again.
  assert.equal((await fix(one.id, "checks")).status, 200); await over(one.id); says(21, "4", ""); await now(one.id, "checking", 2);
  writeFileSync(at("gh/slow"), ""); rmSync(at("gh/reading"), { force: true }); says(21, "4", "FAILURE"); await until("the logs are read", async () => { await wait(300); await seen(one.id); return existsSync(at("gh/reading")); }, value => value);
  const { version } = await view(one.id); await ok(`/own-sessions/${one.id}/end`, { operationId: randomUUID(), expectedVersion: version, expectedTree: null, how: "keep" }); rmSync(at("gh/slow"));
  assert.equal((await now(one.id, "over", 2)).rest, "gone"); assert.deepEqual([(await view(one.id)).state, (await told(one.id)).length], ["kept", 3]);
});

test("a conflict goes back as well; nothing pushed, or a stop, and it goes no further", async () => {
  const one = await opened(22); says(22, "1", null, "CONFLICTING"); await until("it is known", () => seen(one.id), value => value.checks?.conflict === "conflict");
  assert.equal((await fix(one.id, "conflict")).status, 200); assert.match((await told(one.id))[0]!, /把 `main` 最新的代码并进来/);
  await over(one.id); says(22, "2", null, "UNKNOWN"); await now(one.id, "checking", 2); says(22, "2", ""); assert.equal((await now(one.id, "over", 2, seen)).rest, null, "whether the checks pass is not what it was asked");
  says(22, "2", "FAILURE"); await until("it is known", () => seen(one.id), value => value.checks?.items[0]?.status === "failure"); writeFileSync(at("switch/pr-fix"), "");
  assert.equal((await fix(one.id, "checks")).status, 200); assert.equal((await now(one.id, "over", 2)).rest, "unchanged"); rmSync(at("switch/pr-fix"));
  assert.equal((await fix(one.id, "checks")).status, 200); const stopped = await ok(`/own-sessions/${one.id}/checks/fix/stop`, { operationId: randomUUID() }); assert.deepEqual([stopped.pullRequestFix.state, stopped.pullRequestFix.rest], ["over", "stopped"]); await over(one.id);
  assert.equal((await fix(one.id, "checks")).status, 200); await over(one.id); says(22, "3", ""); await now(one.id, "checking", 2);
  // While GitHub looks, its owner stops what the Session does: what fails then does not set it going again.
  const count = (await told(one.id)).length; await ok(`/seats/${one.seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "慢慢说", whenBusy: "queue" }); await press(one as OwnSession & { sessionId: string });
  says(22, "3", "FAILURE"); assert.equal((await now(one.id, "over", 2, seen)).rest, "stopped"); assert.equal((await told(one.id)).length, count); assert.equal((await view(one.id)).activity, "blocked");
});

test("still in conflict after that, it is told once more by itself, and which time it is stands in the words", async () => {
  const one = await opened(23); says(23, "1", null, "CONFLICTING"); await until("it is known", () => seen(one.id), value => value.checks?.conflict === "conflict");
  assert.equal((await fix(one.id, "conflict")).status, 200); await over(one.id); says(23, "2", null, "CONFLICTING"); await now(one.id, "changing", 3, seen); await over(one.id);
  says(23, "3", null, "CONFLICTING"); assert.equal((await now(one.id, "over", 3, seen)).rest, "limit");
  assert.deepEqual((await told(one.id)).map(text => /（第 (\d) 遍，最多三遍）。$/.exec(text)?.[1]), ["2", "3"]);
});
