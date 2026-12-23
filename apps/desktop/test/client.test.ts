import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { TeamView } from "../src/shared/team";
import { narrower } from "../src/main/client";
import { projectId, uuid } from "./fixture/service";
import { client, see, seeApp, seeLink, service, signedIn, tempDir, testCipher, token } from "./fixture/setup";

const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => join(item.parentPath, item.name));

test("signing in: the token is checked, kept encrypted, and never shown to the page", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), seen = seeApp(app);
  assert.deepEqual(seen.last, { spaces: [], currentId: null, notice: null });
  const wrong = await app.login(from.origin, "not-the-token");
  assert.equal(!wrong.ok && wrong.error.code, "UNAUTHENTICATED");
  assert.equal(seen.last!.currentId, null);
  assert.deepEqual(files(dir), [], "a refused sign-in leaves nothing behind");

  const spaceId = await signedIn(app, from);
  assert.equal(seen.last!.currentId, spaceId);
  assert.deepEqual(seen.last!.spaces, [{ id: spaceId, origin: from.origin, projectId, projectTitle: "示例项目", actorId: "项目所有者" }]);
  for (const file of files(dir)) {
    assert.ok(!readFileSync(file).includes(token), `${file} holds the token as typed`);
    if (!file.includes(".sqlite")) assert.equal(statSync(file).mode & 0o077, 0, `${file} can be read by others`);
  }
  assert.ok(!JSON.stringify(seen.all).includes(token));
});

test("why a sign-in fails is told apart: address, encryption, network, not evoLoop, no project", async t => {
  const from = await service(t), app = client(t, tempDir(t)), code = async (address: string, key = token) => { const reply = await app.login(address, key); return reply.ok ? "ok" : reply.error.code; };
  assert.equal(await code("not an address"), "ADDRESS_INVALID");
  assert.equal(await code("ftp://example.com"), "ADDRESS_INVALID");
  assert.equal(await code("http://service.example.com"), "ADDRESS_INSECURE");
  assert.equal(await code("http://127.0.0.1:9"), "UNREACHABLE");
  from.tokens.set("nobody", { actorId: "nobody", permissions: [], projectIds: [] });
  assert.equal(await code(from.origin, "nobody"), "NO_PROJECT");
  const locked = client(t, tempDir(t), { ...testCipher, available: async () => false });
  const reply = await locked.login(from.origin, token);
  assert.equal(!reply.ok && reply.error.code, "KEYCHAIN_UNAVAILABLE");
});

test("opened again: signed in, the saved content is there before any answer, and only what was missed is asked for", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  await see<DecisionsForMe>(first, spaceId, { name: "decisions" }).until(item => item.freshness === "current");
  first.stop();
  from.decisions.pop();
  from.emit({ kind: "decision.changed", decisionType: "decision_request", objectId: uuid(302), revision: 2, state: "answered", sessionId: null, seatId: null });
  from.requests.length = 0;

  const again = client(t, dir);
  const decisions = see<DecisionsForMe>(again, spaceId, { name: "decisions" }), team = see<TeamView>(again, spaceId, { name: "team" });
  await again.start();
  assert.equal(decisions.all[0]!.data!.items.length, 2, "yesterday's content first");
  assert.equal(decisions.all[0]!.freshness, "checking");
  await decisions.until(item => item.freshness === "current" && item.data!.items.length === 1);
  await team.until(item => item.freshness === "current");
  assert.ok(from.requests[0]!.endsWith("/events/stream?after=40"), from.requests[0]);
  assert.ok(!from.requests.some(path => path.includes("/roles")), "the team did not change and is not read again");
});

test("opened without a network: the content is shown as saved, and catches up when the service is back", async t => {
  const dir = tempDir(t), from = await service(t), port = Number(new URL(from.origin).port);
  const first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  const heard = first.opened(spaceId)!.store.heardAt();
  first.stop(); await from.close();

  const again = client(t, dir); await again.start();
  const team = see<TeamView>(again, spaceId, { name: "team" }), saved = await team.until(item => item.freshness === "saved");
  assert.equal(saved.data!.members.length, 5);
  assert.ok(saved.readAt);
  const link = seeLink(again, spaceId).last!;
  assert.equal(link.state === "offline" && link.heardAt, heard, "how old it is, from the run before, not when this one found no network");
  await service(t, port);
  await team.until(item => item.freshness === "current");
});

test("a lost connection: nothing is cleared, events of the gap arrive once, and the position is the last one handled", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  const link = seeLink(app, spaceId), team = see<TeamView>(app, spaceId, { name: "team" });
  await team.until(item => item.freshness === "current");
  from.drop();
  from.emit({ kind: "session.state", sessionId: uuid(202), sessionKey: `owned:${uuid(202)}`, seatId: null, state: "working" });
  await link.until(item => item.state === "offline");
  await team.until(item => item.data!.members[2]!.state === "working", "the state that changed meanwhile");
  await link.until(item => item.state === "online");
  assert.ok(team.all.slice(1).filter(item => item.readAt).every(item => item.data!.members.length === 5), "the list never went empty");
  assert.equal(app.opened(spaceId)!.store.position(), 41);
});

test("a position that cannot be continued: everything is read again, nothing is cleared, no error", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  const team = see<TeamView>(app, spaceId, { name: "team" });
  await team.until(item => item.freshness === "current");
  const reads = () => from.requests.filter(path => path.includes("/work-board")).length, before = reads();
  from.floor = from.head = 500;
  from.drop();
  await team.until(() => reads() > before && team.last!.freshness === "current");
  assert.ok(team.all.slice(1).every(item => item.error === null && (!item.readAt || item.data !== null)));
  assert.equal(app.opened(spaceId)!.store.position(), 500);
});

test("a change that arrives while the same thing is being read is not lost", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from);
  const decisions = see<DecisionsForMe>(app, spaceId, { name: "decisions" });
  await decisions.until(item => item.freshness === "current");
  let release = () => undefined as void;
  from.hold.set("/decisions-for-me", new Promise(done => { release = done; }));
  const changed = () => from.emit({ kind: "decision.changed", decisionType: "decision_request", objectId: uuid(301), revision: 2, state: "answered", sessionId: null, seatId: null });
  const asked = () => from.requests.filter(path => path.endsWith("/decisions-for-me")).length;
  changed();
  while (asked() < 2) await new Promise(done => setTimeout(done, 5));
  changed();
  await new Promise(done => setTimeout(done, 30));
  from.hold.clear(); release();
  await decisions.until(() => asked() === 3 && decisions.last!.freshness === "current");
});

test("the token stops being good: back to sign-in with the reason, and nothing of this identity is left", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), seen = seeApp(app), spaceId = await signedIn(app, from);
  await see<TeamView>(app, spaceId, { name: "team" }).until(item => item.freshness === "current");
  from.tokens.clear();
  from.drop();
  const view = await seen.until(item => item.currentId === null);
  assert.equal(view.notice?.code, "UNAUTHENTICATED");
  assert.equal(view.notice?.origin, from.origin);
  assert.deepEqual(files(dir).map(file => file.slice(dir.length + 1)), ["identities.json"]);
  const asked = from.requests.length;
  await new Promise(done => setTimeout(done, 150));
  assert.equal(from.requests.length, asked, "it does not try again");
});

test("signing out removes the token and the copy; another service stays", async t => {
  const dir = tempDir(t), one = await service(t), two = await service(t), app = client(t, dir), seen = seeApp(app);
  const first = await signedIn(app, one), second = await signedIn(app, two);
  assert.notEqual(first, second);
  assert.ok(app.hasCopy(first) && app.hasCopy(second));
  assert.ok((await app.logout(second)).ok);
  assert.equal(seen.last!.currentId, first);
  assert.ok(app.hasCopy(first) && !app.hasCopy(second));
  assert.equal(files(join(dir, "keys")).length, 1);
  assert.equal(two.connections(), 0);
});

test("the keychain refuses for now: the copy is shown, nothing is deleted, and trying again asks it again", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  first.stop();
  let open = false;
  const again = client(t, dir, { ...testCipher, decrypt: async data => { if (!open) throw new Error("refused"); return testCipher.decrypt(data); } });
  await again.start();
  const link = seeLink(again, spaceId), team = see<TeamView>(again, spaceId, { name: "team" });
  await link.until(item => item.state === "stopped");
  assert.equal(team.last!.freshness, "saved");
  assert.equal(team.last!.data!.members.length, 5);
  open = true; again.retry();
  await link.until(item => item.state === "online");
});

test("the keychain waits for the person: the copy is on screen, the service is asked nothing, and signing out still works", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  first.stop(); from.requests.length = 0;
  let answer: () => void = () => undefined;
  const asked = new Promise<void>(done => { answer = done; });
  const again = client(t, dir, { ...testCipher, decrypt: async data => { await asked; return testCipher.decrypt(data); } });
  const team = see<TeamView>(again, spaceId, { name: "team" });
  await again.start();
  assert.equal(team.last!.data!.members.length, 5);
  again.woke(); again.retry();
  await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(from.requests, []);
  assert.ok((await again.logout(spaceId)).ok);
  answer(); await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(from.requests, [], "a token that comes after signing out is not used");
  assert.equal(again.hasCopy(spaceId), false);
});

test("an identity that may see less loses what is stored; its drafts stay", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), spaceId = await signedIn(app, from);
  const team = see<TeamView>(app, spaceId, { name: "team" });
  await team.until(item => item.freshness === "current");
  app.opened(spaceId)!.store.setDraft("chat:x", "没发出去的话");
  from.tokens.get(token)!.permissions = ["task"];
  from.broken.set("/work-board", { status: 503, code: "RESULT_UNCONFIRMED" });
  from.send({ kind: "closed", code: "PERMISSIONS_CHANGED", retry: true, at: new Date().toISOString() });
  await team.until(item => item.data === null && item.freshness === "failed");
  assert.equal(app.opened(spaceId)!.store.draft("chat:x"), "没发出去的话");
});

test("narrower", () => {
  const all = { permissions: ["session", "task"], decisions: true, sessionIds: null };
  assert.equal(narrower(all, all), false);
  assert.equal(narrower({ ...all, decisions: false }, all), false);
  assert.equal(narrower(all, { ...all, permissions: ["task"] }), true);
  assert.equal(narrower(all, { ...all, sessionIds: ["a"] }), true);
  assert.equal(narrower({ ...all, sessionIds: ["a"] }, { ...all, sessionIds: ["a", "b"] }), false);
});
