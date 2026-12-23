import assert from "node:assert/strict";
import test from "node:test";
import { requestHandler } from "../src/main/requests";
import { turn, minute, uuid } from "./fixture/service";
import { client, seeChat, service, signedIn, tempDir } from "./fixture/setup";

for (const code of ["RECOVERY_BLOCKED", "RECOVERY_IN_PROGRESS"]) test(`said straight in just as the Session stopped (${code}): the words wait in the queue instead`, async t => {
  const from = await service(t), app = client(t, tempDir(t)), sessionId = uuid(200), target = { sessionKey: `owned:${sessionId}` as const };
  from.chats.set(target.sessionKey, { native: [], pending: [], turns: [turn("t", "completed", minute(1))] });
  const spaceId = await signedIn(app, from), chat = seeChat(app, spaceId, target);
  await chat.until(item => item.freshness === "current");
  from.direct = { mode: "start", expectedTurnId: null };
  from.refuse = { status: 409, code };
  await requestHandler(app, async () => undefined)("chat.send", { spaceId, target, content: "停住时说的", whenBusy: "interject" });
  await chat.until(() => from.written.some(item => item.path === "/api/commands" && item.body.content === "停住时说的"), "queued");
  assert.equal(from.written.length, 1);
});
