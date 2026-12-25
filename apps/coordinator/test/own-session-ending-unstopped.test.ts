// An own Session is not put aside or ended while its agent may still be at work: not when the engine answers the interrupt with
// an error, and not when words are on their way as the press arrives.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import test from "node:test";
import { mine, ok, rows, until, wait } from "./own-session-harness.js";

const count = (path: string) => existsSync(path) ? readdirSync(path).length : 0;
async function started(text: string) {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text, mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const view = await until("at work", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "working");
  const [record] = await rows<{ cwd: string }>("SELECT cwd FROM own_session WHERE own_session_id=$1", [id]);
  return { id, cwd: record!.cwd, sessionId: view.sessionId as string };
}
/** Whether an engine Turn was ever started for these words, and the gate of the Session. */
const turns = async (sessionId: string, content: string) => (await rows(`SELECT p.state FROM session_message m JOIN session_message_processing p
  ON p.project_id=m.project_id AND p.message_id=m.message_id WHERE m.session_id=$1 AND m.content=$2`, [sessionId, content])).length;
const end = async (id: string, how: "keep" | "discard" | "pull_request", expectedTree: string | null) => {
  const view = await ok(`/own-sessions/${id}`);
  return mine(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: view.version, expectedTree, how });
};

for (const how of ["keep", "discard", "pull_request"] as const) test(`${how}: an interrupt the engine answers with an error ends nothing`, async () => {
  const session = await started("停不下"), folder = `${session.cwd}/停不下`;
  await until("writing", async () => count(folder), found => found >= 1);
  const tree = how === "keep" ? null : (await ok(`/own-sessions/${session.id}/ending`)).tree;
  for (let press = 0; press < 2; press++) {
    const reply = await end(session.id, how, tree);
    assert.equal(reply.body.code, "STILL_RUNNING", JSON.stringify(reply.body));
    assert.match(reply.body.message, /不知道它停没停，这次什么都没办/);
    assert.equal((await ok(`/own-sessions/${session.id}`)).state, "open");
  }
  // Once the Turn is known to be over, it can be put aside.
  await until("all written", async () => count(folder), found => found === 6);
  await until("put aside", async () => (await end(session.id, "keep", null)).status, status => status === 200);
  assert.equal(count(folder), 6);
});

for (const after of [0, 5, 30]) test(`words sent ${after} ms before putting it aside do not run while it is aside, and go when it goes on`, async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "读几个文件", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  // The first words' Turn is short: waited for until it is over, not while it is at work.
  const view = await until("idle after its first Turn", () => ok(`/own-sessions/${id}`), value => value.state === "open" && value.activity === "idle");
  await until("first Turn begun", () => turns(view.sessionId, "读几个文件"), found => found === 1);
  await until("and over", () => ok(`/own-sessions/${id}`), value => value.activity === "idle");
  const session = { id, sessionId: view.sessionId as string };
  const say = (content: string) => ok(`/seats/${view.seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content, whenBusy: "queue" });
  // A long one: if it begins after the Session was put aside, it is still at work a moment later.
  // Read beforehand, so that nothing comes between the words and the press.
  const { version } = await ok(`/own-sessions/${session.id}`);
  const sending = say("慢慢改");
  await wait(after);
  const reply = await mine(`/own-sessions/${session.id}/end`, { operationId: randomUUID(), expectedVersion: version, expectedTree: null, how: "keep" });
  const begun = await turns(session.sessionId, "慢慢改");
  await sending;
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  await wait(3_000);
  // Had the words come in after it was put aside, they would have taken it up again.
  if ((await ok(`/own-sessions/${session.id}`)).state !== "kept") return;
  const unfinished = () => rows("SELECT state FROM session_message_processing WHERE session_id=$1 AND state IN ('dispatching','running','unknown')", [session.sessionId]);
  assert.deepEqual(await unfinished(), [], "a Turn is at work in a Session put aside");
  assert.equal(await turns(session.sessionId, "慢慢改"), begun, "a Turn began after it was put aside");
  await ok(`/own-sessions/${session.id}/resume`, { operationId: randomUUID() });
  await until("the words have had their Turn", () => turns(session.sessionId, "慢慢改"), found => found === 1);
});

test("new words to a Session put aside take it up again, behind the ones still waiting", async () => {
  const session = await started("慢慢说");
  const view = await ok(`/own-sessions/${session.id}`);
  const say = (content: string) => ok(`/seats/${view.seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content, whenBusy: "queue" });
  await say("改三个文件");
  assert.equal((await end(session.id, "keep", null)).status, 200);
  await wait(2_000);
  assert.equal(await turns(session.sessionId, "改三个文件"), 0);
  await say("读几个文件");
  assert.equal((await ok(`/own-sessions/${session.id}`)).state, "open");
  await until("both have had their Turn", async () => await turns(session.sessionId, "改三个文件") + await turns(session.sessionId, "读几个文件"), found => found === 2);
  const order = await rows<{ content: string }>(`SELECT m.content FROM session_message m JOIN session_message_processing p
    ON p.project_id=m.project_id AND p.message_id=m.message_id WHERE m.session_id=$1 ORDER BY p.started_at`, [session.sessionId]);
  assert.deepEqual(order.slice(-2).map(row => row.content), ["改三个文件", "读几个文件"]);
});
