/** What 谁收到什么 is made of, as the client reads it of the service: what is written of the team, which no event tells of, and the first line of one message. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamFile } from "../src/shared/heard";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

/** So that nothing is read again by the silence of the stand-in, which is taken for a broken connection. */
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs: 3_600_000, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
const role = "00000000-0000-4000-8000-000000000101", session = "00000000-0000-4000-8000-000000000201", message = "00000000-0000-4000-8000-000000000301";
const written = (...squads: string[]) => ({ projectId: role, version: 1, actorId: "a", at: "2026-01-01T00:00:00.000Z", reason: "r", spec: { members: [{ name: "dev-a", roleId: role, actorId: "as-1", sessionId: session }, { name: "dev-b", roleId: role, actorId: "as-2" }], routes: [], notices: { to: "dev-a", sender: "as-service" }, ...squads.length && { squads: squads.map(name => ({ name, members: ["dev-b"] })) } } });

test("who signs with what and who belongs together; read again when looked at, when the window is seen again, and when the connection was gone", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let now: unknown = written();
  from.routes = (method, path) => method === "GET" && path === "/team" ? { status: 200, body: now } : null;
  const spaceId = await signedIn(app, from), ref = { name: "teamFile" } as const, first = see<TeamFile>(app, spaceId, ref), squads = (count: number) => (item: { data?: TeamFile | null; freshness: string }) => item.data?.squads.length === count && item.freshness === "current";
  assert.deepEqual((await first.until(squads(0))).data, { members: [{ name: "dev-a", roleId: role, actorId: "as-1", sessionId: session }, { name: "dev-b", roleId: role, actorId: "as-2", sessionId: null }], sender: "as-service", squads: [], lines: null, leadersHear: null });
  first.leave(); now = written("dev"); const read = see<TeamFile>(app, spaceId, ref);
  assert.deepEqual((await read.until(squads(1))).data!.squads, [{ name: "dev", title: "dev", lead: null, members: ["dev-b"], decides: [], up: null }]);
  now = written("dev", "reception"); app.setVisible(false); app.setVisible(true); await read.until(squads(2));
  now = null; from.drop(); assert.deepEqual((await read.until(squads(0))).data, { members: [], sender: null, squads: [], lines: null, leadersHear: null }, "nothing was ever written of the team");
});

test("whether the leaders hear of anything first is asked only where a squad has one; not read is neither yes nor no", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient), plain = written("dev"), led = { ...plain, spec: { ...plain.spec, channels: [], squads: [{ name: "dev", lead: "dev-b", members: ["dev-b"] }] } }; let now: object = plain, answer: object | null = { items: [], packets: true }, asked = 0;
  from.routes = (method, path) => method !== "GET" ? null : path === "/team" ? { status: 200, body: now } : path.startsWith("/work-management/notices") ? (asked += 1, answer ? { status: 200, body: answer } : { status: 500, body: {} }) : null;
  const spaceId = await signedIn(app, from), ref = { name: "teamFile" } as const, look = async () => { const read = see<TeamFile>(app, spaceId, ref), { data } = await read.until(item => item.freshness === "current" && item.data?.squads[0]?.lead === ("channels" in (now as typeof led).spec ? "dev-b" : null) && item.data.leadersHear === expected); read.leave(); return data!; };
  let expected: boolean | null = null; await look(); assert.equal(asked, 0);
  now = led; expected = true; await look(); assert.equal(asked > 0, true); answer = { items: [], packets: false }; expected = false; await look(); answer = null; expected = null; assert.equal((await look()).squads.length, 1, "the rest is there without it");
});

test("the first line of a message, and none of the rest of it; one that is gone says so", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient);
  from.routes = (method, path) => method === "GET" && path === `/session-messages/${message}` ? { status: 200, body: { message: { id: message, content: "## `API` 改好了\n字段多一个备注。" } } } : null;
  const spaceId = await signedIn(app, from), ref = { name: "messageWords", id: message } as const, read = see<{ words: string }>(app, spaceId, ref);
  assert.deepEqual((await read.until(item => item.freshness === "current")).data, { words: "API 改好了" }); read.leave(); from.routes = null;
  assert.equal((await see<{ words: string }>(app, spaceId, { name: "messageWords", id: session }).until(item => item.error?.code === "HTTP_404")).data, null);
});
