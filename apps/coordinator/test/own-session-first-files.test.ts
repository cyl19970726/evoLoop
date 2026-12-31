// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The first words of an own Session with pictures and files, on the whole built service: they wait with the words while it is made, go out with them once, are
// still there when it could not be made, and through a restart. Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { at, crash, mine, ok, over, projectId, restart, rows, theirs, until } from "./own-session-harness.js";

const png = Buffer.alloc(33);
Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
png.writeUInt32BE(13, 8); png.write("IHDR", 12); png.writeUInt32BE(800, 16); png.writeUInt32BE(600, 20);
const upload = async (name: string, bytes: Buffer) => { const reply = await mine("/own-sessions/attachments", { name, dataBase64: bytes.toString("base64") }); assert.equal(reply.status, 201, JSON.stringify(reply.body)); return reply.body; };
const open = (id: string, attachmentIds: string[], more: Record<string, unknown> = {}) => mine("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "照这两样改", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol", attachmentIds, ...more });
/** What has to be there before a new worktree is ready: the test makes it wait, and fail. */
const gate = () => at("switch/ready");
/** Each is written as it begins and as it is over. */
const heard = () => [...new Map<string, any>(readFileSync(at("codex/threads.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.kind === "item" && line.row.item.type === "userMessage" && JSON.stringify(line).includes("照这两样改")).map(line => [line.row.item.id, line.row.item])).values()];
const waitingIn = () => readdirSync(at(`blobs/media/waiting/${projectId}`));

test("pictures and files wait with the first words, through a failure and a restart, and go out with them once", async () => {
  await restart(async () => {
    writeFileSync(at("switch/pictures"), "on");
    const file = at("integrations.json"), now = JSON.parse(readFileSync(file, "utf8"));
    now.ownSessions.projects[0].repositories[0].prepare = ["/bin/sh", "-c", `while [ ! -e '${gate()}' ]; do sleep 0.1; done; [ "$(cat '${gate()}')" != fail ]`];
    writeFileSync(file, JSON.stringify(now));
  });
  await until("the engine", () => ok("/own-sessions/options"), value => value.models[0]?.takesImages === true);
  assert.equal((await ok("/own-sessions/options")).takesAttachments, true);
  const file = await upload("说明.txt", Buffer.from("金额要两位小数")), picture = await upload("页面.png", png), id = randomUUID();
  assert.equal((await theirs(`/own-sessions/attachments/${file.id}`)).status >= 400, true);
  writeFileSync(gate(), "fail");
  const made = await open(id, [file.id, picture.id]);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const names = (view: any) => view.firstMessage?.attachments?.map((value: any) => [value.mediaId, value.name, value.sessionId]), both = [[file.id, "说明.txt", null], [picture.id, "页面.png", null]];
  assert.deepEqual(names(made.body), both);
  const failed = await until("failed", () => ok(`/own-sessions/${id}`), view => view.state === "failed");
  assert.deepEqual([names(failed), failed.firstMessage.text], [both, "照这两样改"]);

  // Asked for again, and the service is killed while it waits.
  rmSync(gate());
  await ok(`/own-sessions/${id}/retry`, { operationId: randomUUID() });
  await crash();
  assert.deepEqual(names(await ok(`/own-sessions/${id}`)), both);
  assert.equal((await mine(`/own-sessions/attachments/${file.id}`)).body, "金额要两位小数");
  writeFileSync(gate(), "ok");
  const { sessionId } = await over(id);

  const said = heard();
  assert.equal(said.length, 1, JSON.stringify(said));
  const [words, shown] = [said[0].content.find((part: any) => part.type === "text").text, said[0].content.find((part: any) => part.type === "localImage")];
  assert.deepEqual(readFileSync(shown.path), png);
  assert.equal(readFileSync(/\[附件 说明\.txt 已放在 (.+)\]/.exec(words)![1]!, "utf8"), "金额要两位小数");
  const timeline = await ok(`/session-work/owned%3A${sessionId}/timeline?limit=50`);
  const mineSaid = timeline.entries.find((entry: any) => entry.media?.length);
  assert.deepEqual(mineSaid?.media.map((value: any) => value.mediaId), [file.id, picture.id]);
  assert.equal((await mine(`/sessions/${sessionId}/media/${file.id}`)).body, "金额要两位小数");
  assert.equal((await ok(`/own-sessions/${id}`)).firstMessage, null);
  await until("nothing of them is kept twice", async () => waitingIn(), names => names.length === 0);
  assert.equal((await mine(`/own-sessions/attachments/${file.id}`)).body, "金额要两位小数", "the address it was given first still has it");
  assert.equal((await theirs(`/own-sessions/attachments/${file.id}`)).status >= 400, true);
});

test("one that cannot go along opens nothing, and the others can be sent again", async () => {
  const file = await upload("a.txt", Buffer.from("一")), id = randomUUID(), before = (await ok("/own-sessions")).length;
  const refused = await open(id, [file.id, randomUUID()]);
  assert.equal(refused.body.code, "NOT_FOUND", JSON.stringify(refused.body));
  assert.equal((await open(id, Array.from({ length: 9 }, () => randomUUID()))).body.code, "INVALID_REQUEST");
  // The words are refused after the files were taken for them: these are free again.
  const taken = (await rows("SELECT message_id FROM agent_seat_message WHERE project_id=$1 LIMIT 1", [projectId]))[0]!.message_id;
  assert.equal((await open(id, [file.id], { messageId: taken })).status >= 400, true);
  assert.equal((await ok("/own-sessions")).length, before);
  assert.deepEqual(waitingIn().filter(name => name.endsWith(".held")), []);
  assert.equal((await open(id, [file.id])).status, 200);
  const { sessionId } = await over(id);
  assert.equal((await rows("SELECT 1 FROM session_media WHERE session_id=$1", [sessionId])).length, 1);
});

test("a file that is gone by then: the Session is not made and says which, and ended it leaves nothing", async () => {
  rmSync(gate(), { force: true });
  const file = await upload("要紧的.txt", Buffer.from("一")), id = randomUUID();
  assert.equal((await open(id, [file.id])).status, 200);
  rmSync(at(`blobs/media/waiting/${projectId}/${file.id}`));
  writeFileSync(gate(), "ok");
  const failed = await until("failed", () => ok(`/own-sessions/${id}`), view => view.state === "failed");
  assert.match(failed.problem, /要紧的\.txt/);
  assert.equal((await rows("SELECT 1 FROM runtime_session WHERE session_id=$1", [failed.sessionId])).length, 0, "no Session is left that nobody speaks in");
  const { tree } = await ok(`/own-sessions/${id}/ending`);
  await ok(`/own-sessions/${id}/end`, { operationId: randomUUID(), expectedVersion: failed.version, expectedTree: tree, how: "discard", dropUnsent: [failed.firstMessage.messageId] });
  await until("ended", () => ok(`/own-sessions/${id}`), view => view.state === "ended");
  assert.equal(existsSync(at(`blobs/media/waiting/${projectId}/${id}.held`)), false);
});

test("the first words taken back while it is made: the Session is made all the same, and what went with them can be sent in it", async () => {
  rmSync(gate(), { force: true });
  const file = await upload("b.txt", Buffer.from("二")), id = randomUUID(), { body } = await open(id, [file.id]);
  await ok(`/seats/${body.seatId}/messages/${body.firstMessage.messageId}/cancel`, { operationId: randomUUID(), reason: "先不说", expectedVersion: body.firstMessage.version });
  assert.equal((await ok(`/own-sessions/${id}`)).firstMessage, null);
  writeFileSync(gate(), "ok");
  await until("open", () => ok(`/own-sessions/${id}`), view => view.state === "open");
  await ok(`/seats/${body.seatId}/messages`, { operationId: randomUUID(), messageId: randomUUID(), content: "照这两样改，另说一句", attachmentIds: [file.id] });
  await over(id);
  assert.match(heard().at(-1).content[0].text, /\[附件 b\.txt 已放在/);
});
