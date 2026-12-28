import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { TeamView } from "../src/shared/team";
import { chatDraftKey, type LinkView } from "../src/shared/bridge";
import type { GoalMap } from "../src/shared/goal-map";
import { Store } from "../src/main/store";
import { goalMap } from "./fixture/goal-map";
import { narrower } from "../src/main/client";
import { otherProjectId, projectId, uuid, type FakeService } from "./fixture/service";
import { client, see, seeApp, seeLink, service, signedIn, tempDir, testCipher, token } from "./fixture/setup";

/** What was asked just before the end has arrived; from here on the record of requests is empty. */
const quiet = async (from: FakeService) => { let seen = -1; while (seen !== from.requests.length) { seen = from.requests.length; await new Promise(done => setTimeout(done, 40)); } from.requests.length = 0; };
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => join(item.parentPath, item.name));

test("signing in: the token is checked, kept encrypted, and never shown to the page", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), seen = seeApp(app);
  assert.deepEqual(seen.last, { spaces: [], currentId: null, waiting: {}, notice: null, storage: null });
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
  // No http:// or https:// written: that is what there is to say, not that nothing answers.
  assert.equal(await code("127.0.0.1:9"), "ADDRESS_SCHEME");
  assert.equal(await code(from.origin, "令牌-中文"), "TOKEN_UNREADABLE");
  assert.equal(await code(from.origin, "two\nlines"), "TOKEN_UNREADABLE");
  for (const [status, expected] of [[401, "NOT_EVOLOOP"], [404, "NOT_EVOLOOP"], [502, "UNREACHABLE"]] as const) { from.stranger = { status, body: "<html></html>" }; assert.equal(await code(from.origin), expected, String(status)); }
  from.stranger = null;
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
  await quiet(from);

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

test("a team list saved by the rule before is read again, though the service told of nothing", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  const saw = see<TeamView>(first, spaceId, { name: "team" });
  const { data } = await saw.until(item => item.freshness === "current");
  await quiet(from);
  first.opened(spaceId)!.store.putResource("team", "", { body: data, version: 2, stale: false });
  first.stop();
  const before = from.requests.length;

  const again = client(t, dir), team = see<TeamView>(again, spaceId, { name: "team" });
  await again.start();
  await team.until(item => item.freshness === "current");
  assert.ok(from.requests.slice(before).some(path => path.includes("/roles")), "read again");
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

test("what waits for the person is read again once the service can write again, and at the start of a run: a list from before that may lack a question", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), spaceId = await signedIn(app, from);
  const decisions = see<DecisionsForMe>(app, spaceId, { name: "decisions" }), waiting = from.decisions, at = new Date().toISOString();
  const asked = () => from.requests.filter(path => path.endsWith("/decisions-for-me")).length, beat = (writable?: boolean) => from.send({ kind: "beat", head: from.head, at, ...writable !== undefined && { writable } });
  const soon = () => new Promise(done => setTimeout(done, 150));
  const lacks = async () => { from.decisions = []; from.emit({ kind: "decision.changed", decisionType: "decision_request", objectId: uuid(301), revision: 2, state: "open", sessionId: null, seatId: null });
    await decisions.until(item => item.freshness === "current" && item.data!.items.length === 0); from.decisions = waiting; };
  await decisions.until(item => item.freshness === "current" && item.data!.items.length === waiting.length);
  beat(false); await lacks();
  await quiet(from); beat(false); await soon();
  assert.equal(asked(), 0, "it cannot yet");
  beat(true);
  await decisions.until(item => item.freshness === "current" && item.data!.items.length === waiting.length);
  await quiet(from);
  // As long as it can, a beat is no reason to ask; nor is one of a service that does not say.
  beat(true); beat(); await soon(); assert.equal(asked(), 0);
  // It could write again while nobody was connected: from one connection to the next, and from one run to the next.
  beat(false); await lacks(); from.drop();
  await decisions.until(item => item.freshness === "current" && item.data!.items.length === waiting.length);
  beat(false); await lacks(); app.stop();
  const again = client(t, dir); await again.start();
  await see<DecisionsForMe>(again, spaceId, { name: "decisions" }).until(item => item.freshness === "current" && item.data!.items.length === waiting.length);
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
  // What was on its way when the token was refused is let arrive.
  await new Promise(done => setTimeout(done, 50));
  const asked = from.requests.length;
  await new Promise(done => setTimeout(done, 150));
  assert.equal(from.requests.length, asked, "it does not try again");
});

test("signing out removes the token and the copy; another service stays", async t => {
  const dir = tempDir(t), one = await service(t), two = await service(t), app = client(t, dir), seen = seeApp(app);
  const first = await signedIn(app, one), second = await signedIn(app, two);
  assert.notEqual(first, second);
  assert.ok(app.hasCopy(first) && app.hasCopy(second));
  assert.ok((await app.logout(second, false)).ok);
  assert.equal(seen.last!.currentId, first);
  assert.ok(app.hasCopy(first) && !app.hasCopy(second));
  assert.equal(files(join(dir, "keys")).length, 1);
  await seeLink(app, first).until(item => item.state === "online");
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
  open = true; again.retry(spaceId);
  await link.until(item => item.state === "online");
});

test("the keychain waits for the person: the copy is on screen, the service is asked nothing, and signing out still works", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  first.stop(); await quiet(from);
  let answer: () => void = () => undefined;
  const asked = new Promise<void>(done => { answer = done; });
  const again = client(t, dir, { ...testCipher, decrypt: async data => { await asked; return testCipher.decrypt(data); } });
  const team = see<TeamView>(again, spaceId, { name: "team" });
  await again.start();
  assert.equal(team.last!.data!.members.length, 5);
  again.woke(); again.retry(spaceId);
  await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(from.requests, []);
  assert.ok((await again.logout(spaceId, false)).ok);
  answer(); await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(from.requests, [], "a token that comes after signing out is not used");
  assert.equal(again.hasCopy(spaceId), false);
});

const waitsForKeychain = (link: LinkView) => link.state === "connecting" && !!link.keychain;

test("the keychain has not answered for two seconds: the link says so, and not before; an answer or a refusal ends that", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  first.stop(); await quiet(from);
  let answer: (allowed: boolean) => void = () => undefined;
  const again = client(t, dir, { ...testCipher, decrypt: async data => { if (!await new Promise<boolean>(done => { answer = done; })) throw new Error("refused"); return testCipher.decrypt(data); } });
  await again.start();
  const link = seeLink(again, spaceId);
  await new Promise(done => setTimeout(done, 1_500));
  assert.ok(!link.all.some(waitsForKeychain), "not said so soon");
  await link.until(waitsForKeychain);
  answer(false);
  await link.until(item => item.state === "stopped");
  // Asked again, by the person.
  await again.retry(spaceId);
  await link.until(waitsForKeychain);
  answer(true);
  await link.until(item => item.state === "online");
});

test("the keychain answers within two seconds: the link never says it was waited for", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  first.stop(); await quiet(from);
  const again = client(t, dir, { ...testCipher, decrypt: async data => { await new Promise(done => setTimeout(done, 300)); return testCipher.decrypt(data); } });
  await again.start();
  const link = seeLink(again, spaceId);
  await link.until(item => item.state === "online");
  await new Promise(done => setTimeout(done, 2_200));
  assert.ok(!link.all.some(waitsForKeychain));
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

test("several projects: each keeps its connection, those not open only count what waits, and the total is told", async t => {
  const dir = tempDir(t), from = await service(t), totals: number[] = [], app = client(t, dir, undefined, { onWaiting: total => totals.push(total) }), seen = seeApp(app);
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId];
  from.decisionsOf.set(otherProjectId, []);
  const first = await signedIn(app, from), second = app.view().spaces[1]!.id;
  await seen.until(item => item.waiting[first] === 2 && item.waiting[second] === 0);
  await seeLink(app, second).until(item => item.state === "online");
  assert.equal(from.connections(), 2);
  assert.equal(totals.at(-1), 2);

  from.decisionsOf.set(otherProjectId, [from.decisions[0]!]);
  from.emit({ kind: "decision.changed", decisionType: "decision_request", objectId: uuid(301), revision: 1, state: "open", sessionId: null, seatId: null }, otherProjectId);
  await seen.until(item => item.waiting[second] === 1);
  assert.equal(totals.at(-1), 3);
  const session = { at: "", sessionId: uuid(200), sessionKey: `owned:${uuid(200)}` as const, seatId: null };
  from.send({ kind: "chat.delta", ...session, turnId: "t", entryId: "e", channel: "text", offset: 0, text: "没人看" }, otherProjectId);
  await new Promise(done => setTimeout(done, 30));
  assert.ok(!from.requests.some(path => path.includes(otherProjectId) && path.includes("/timeline")), "no conversation is read there");

  const before = from.connections(), asked = from.requests.filter(path => path.includes("/events/stream")).length;
  assert.ok((await app.select(second)).ok);
  assert.equal(see<TeamView>(app, second, { name: "team" }).all[0]!.data!.members.length, 5, "its team is there at once");
  assert.equal(from.connections(), before);
  assert.equal(from.requests.filter(path => path.includes("/events/stream")).length, asked, "opening it does not connect again");

  // Back at the window after a break: nobody waits for the next attempt, and both projects are there.
  await from.close();
  const link = seeLink(app, second);
  await link.until(item => item.state === "offline");
  await new Promise(done => setTimeout(done, 300));
  await service(t, Number(new URL(from.origin).port)).then(again => { again.tokens.get(token)!.projectIds = [projectId, otherProjectId]; });
  app.lookedAt();
  await link.until(item => item.state === "online");
  await seeLink(app, first).until(item => item.state === "online");
});

test("a request whose time has passed no longer waits, without the service saying so", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), seen = seeApp(app);
  await seen.until(item => item.waiting[spaceId] === 2);
  await seeLink(app, spaceId).until(item => item.state === "online");
  // Both are there. Only now one gets a time, which runs from when the service tells it: a sign-in that took long has not used it up. After that the
  // service says nothing more of them.
  from.routes = (_method, path) => {
    if (path !== "/decisions-for-me") return null;
    from.broken.set(path, { status: 503, code: "RESULT_UNCONFIRMED" });
    return { status: 200, body: { observedAt: new Date().toISOString(), items: [{ ...from.decisions[0]!, expiresAt: new Date(Date.now() + 250).toISOString() }, from.decisions[1]!] } };
  };
  from.emit({ kind: "decision.changed", decisionType: "decision_request", objectId: uuid(301), revision: 2, state: "open", sessionId: null, seatId: null });
  const decisions = see<DecisionsForMe>(app, spaceId, { name: "decisions" });
  await decisions.until(item => item.data?.items.length === 1);
  // It is off the list, and how many are left is not said until the service says it.
  await seen.until(item => !(spaceId in item.waiting));
  from.routes = null;
  from.decisions = [from.decisions[1]!];
  from.broken.delete("/decisions-for-me");
  await seen.until(item => item.waiting[spaceId] === 1);
});

test("the token stops being good: what was read goes, unsent words come back to the same identity and to nobody else", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), seen = seeApp(app), spaceId = await signedIn(app, from), key = `chat:owned:${uuid(200)}`;
  await see<TeamView>(app, spaceId, { name: "team" }).until(item => item.freshness === "current");
  app.opened(spaceId)!.store.setDraft(key, "还没说出口的话");
  const mine = from.tokens.get(token)!;
  from.tokens.clear(); from.drop();
  await seen.until(item => item.currentId === null);
  assert.ok(app.hasCopy(spaceId));
  assert.ok(files(dir).every(file => !readFileSync(file).includes("统筹")), "nothing the service said is left on disk");

  from.tokens.set("somebody-else", { ...mine, actorId: "另一个人" });
  const other = await app.login(from.origin, "somebody-else");
  assert.ok(other.ok && other.value.spaceId !== spaceId);
  assert.equal(app.opened(other.ok ? other.value.spaceId : "")!.store.draft(key), "");
  assert.equal(app.opened(spaceId), null);

  from.tokens.set("a-new-token", mine);
  const back = await app.login(from.origin, "a-new-token");
  assert.equal(back.ok && back.value.spaceId, spaceId);
  assert.equal(app.opened(spaceId)!.store.draft(key), "还没说出口的话");
  await see<TeamView>(app, spaceId, { name: "team" }).until(item => item.freshness === "current");
});

test("signing out with unsent words asks once, then removes them too", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), spaceId = await signedIn(app, from);
  app.opened(spaceId)!.store.setDraft("chat:x", "草稿");
  // The record of an answer that went out is a copy of what its box holds: one sentence, not two.
  app.opened(spaceId)!.store.setDraft("ask-sent:x", JSON.stringify({ operationId: "x", said: ["ask:x:p", "草稿"] }));
  assert.deepEqual(await app.logout(spaceId, false), { ok: true, value: { signedOut: false, unsent: 1, unreadable: false } });
  assert.equal(app.view().currentId, spaceId);
  assert.deepEqual(await app.logout(spaceId, true), { ok: true, value: { signedOut: true, unsent: 1, unreadable: false } });
  assert.deepEqual(files(dir).map(file => file.slice(dir.length + 1)), ["identities.json"]);
});

test("an agent is working from the moment its Turn begins, before the stored state says so", async t => {
  const from = await service(t), app = client(t, tempDir(t)), spaceId = await signedIn(app, from), team = see<TeamView>(app, spaceId, { name: "team" });
  await team.until(item => item.freshness === "current");
  await seeLink(app, spaceId).until(item => item.state === "online");
  const idle = team.last!.data!.members.find(member => member.state === "idle")!, state = () => team.last!.data!.members.find(member => member.id === idle.id)!.state;
  const send = (turnState: "running" | "completed") => from.send({ kind: "chat.turn", at: "", sessionId: idle.sessionId!, sessionKey: `owned:${idle.sessionId!}`, seatId: null, turn: { id: "t", state: turnState, startedAt: null, completedAt: null, origin: null } });
  send("running"); await team.until(() => state() === "working");
  send("completed"); await team.until(() => state() === "idle");
  send("running"); await team.until(() => state() === "working");
  from.send({ kind: "chat.reset", at: "", sessionId: idle.sessionId!, sessionKey: `owned:${idle.sessionId!}`, seatId: null });
  await team.until(() => state() === "idle", "the engine was lost: no end of the Turn will come");
  send("running"); await team.until(() => state() === "working");
  from.drop(); await team.until(() => state() === "idle", "the end may have been missed");
});

test("signing out says whom unsent words are to, and which other projects go with it", async t => {
  const from = await service(t), app = client(t, tempDir(t));
  from.tokens.get(token)!.projectIds = [projectId, otherProjectId];
  const spaceId = await signedIn(app, from), store = app.opened(spaceId)!.store;
  assert.deepEqual(await app.logout(spaceId, false), { ok: true, value: { signedOut: false, unsent: 0, unreadable: false, others: ["另一个项目"] } });
  store.putResource("team", "", { body: { members: [{ name: "开发甲", chat: { seatId: "s1" } }, { name: "开发乙", chat: { sessionKey: "owned:x" } }] }, version: 1, stale: false });
  store.setDraft("chat:seat:s1", "草稿"); store.setDraft("chat:owned:x", "另一句");
  const asked = await app.logout(spaceId, false);
  assert.deepEqual(asked.ok && [asked.value.unsent, asked.value.with], [2, ["开发甲", "开发乙"]]);
  assert.equal(app.view().currentId, spaceId);
});

const soon = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, overAgainMs: 150, link: { firstWaitMs: 20, silenceMs: 2000 } } };
const mapsAsked = (from: { requests: string[] }) => from.requests.filter(path => path.includes("/goal-map")).length;

test("the day of the map is over with nothing said of it: it is asked for again, and today's is not", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, soon);
  from.goalMap = goalMap(3, Date.now() - 86_400_000);
  const spaceId = await signedIn(app, from), map = see<GoalMap>(app, spaceId, { name: "goalMap" });
  await map.until(item => !!item.data);
  from.goalMap = goalMap(3, Date.now());
  await map.until(item => item.data?.today === from.goalMap!.today, "the map of today");
  await map.until(item => item.freshness === "current");
  const before = mapsAsked(from);
  await new Promise(done => setTimeout(done, 400));
  assert.equal(mapsAsked(from), before);
});

test("a map the service still counts by the day before, where its clock is behind, is not asked for without end", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, soon);
  from.goalMap = goalMap(3, Date.now() - 86_400_000);
  const spaceId = await signedIn(app, from);
  await see<GoalMap>(app, spaceId, { name: "goalMap" }).until(item => !!item.data);
  await new Promise(done => setTimeout(done, 800));
  assert.ok(mapsAsked(from) >= 3 && mapsAsked(from) <= 7, `asked ${mapsAsked(from)} times`);
});

test("a request whose time is over on this computer takes the map of goals out of date with it", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir);
  from.decisions = [{ ...from.decisions[0]!, expiresAt: new Date(Date.now() + 700).toISOString() }, from.decisions[1]!];
  from.goalMap = goalMap(3, Date.now());
  const spaceId = await signedIn(app, from), seen = seeApp(app);
  await seen.until(item => item.waiting[spaceId] === 2);
  const map = see<GoalMap>(app, spaceId, { name: "goalMap" }), decisions = see<DecisionsForMe>(app, spaceId, { name: "decisions" });
  await map.until(item => item.freshness === "current");
  await decisions.until(item => item.freshness === "current");
  from.broken.set("/goal-map", { status: 503, code: "RESULT_UNCONFIRMED" });
  await decisions.until(item => item.data?.items.length === 1);
  await seen.until(item => !(spaceId in item.waiting));
  await map.until(item => item.freshness !== "current");
  assert.ok(decisions.all.every(item => item.data?.items.length !== 1 || item.freshness !== "current"), "never said to be the newest without it");
});

test("a request the service still has as waiting, over only by this computer's clock, is not asked about without end", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir);
  from.decisions = [{ ...from.decisions[0]!, expiresAt: new Date(Date.now() - 1000).toISOString() }, from.decisions[1]!];
  const spaceId = await signedIn(app, from), seen = seeApp(app);
  await see<DecisionsForMe>(app, spaceId, { name: "decisions" }).until(item => item.data?.items.length === 1);
  await seeLink(app, spaceId).until(item => item.state === "online");
  await new Promise(done => setTimeout(done, 300));
  assert.equal(seen.last!.waiting[spaceId], undefined);
  const asked = () => from.requests.filter(item => item.includes("/decisions-for-me")).length, before = asked();
  await new Promise(done => setTimeout(done, 300));
  assert.equal(asked(), before);
});

test("sign-out names nobody when one of the unsent words is to no chat", async t => {
  const dir = tempDir(t), from = await service(t), app = client(t, dir), spaceId = await signedIn(app, from);
  await see<TeamView>(app, spaceId, { name: "team" }).until(item => item.freshness === "current");
  const store = app.opened(spaceId)!.store, member = (store.resource("team", "")!.body as TeamView).members.find(item => item.chat)!;
  store.setDraft(chatDraftKey(member.chat!), "还没说出口的话");
  const named = await app.logout(spaceId, false);
  assert.deepEqual(named.ok && named.value.with, [member.name]);
  store.setDraft(`task-out:${uuid(1)}:${uuid(2)}:opinion`, "没交成的意见");
  // Taken by the service and only waited for to be read back: nothing of this is unsent.
  store.setDraft(`task-done:${uuid(1)}:${uuid(3)}:opinion`, "交成了的");
  const mixed = await app.logout(spaceId, false);
  assert.ok(mixed.ok && mixed.value.unsent === 2 && !mixed.value.with, JSON.stringify(mixed));
});

test("sign-out names whom the words of a project that could not be opened are to", async t => {
  const dir = tempDir(t), from = await service(t), first = client(t, dir), spaceId = await signedIn(first, from);
  await see<TeamView>(first, spaceId, { name: "team" }).until(item => item.freshness === "current");
  const member = (first.opened(spaceId)!.store.resource("team", "")!.body as TeamView).members.find(item => item.chat)!;
  first.opened(spaceId)!.store.setDraft(chatDraftKey(member.chat!), "还没说出口的话");
  first.stop();
  const outgoing = Store.prototype.outgoing;
  t.mock.method(Store.prototype, "outgoing", function (this: Store, ...args: []) { if (this.path.endsWith(`${spaceId}.sqlite`)) throw new Error("made to fail"); return outgoing.apply(this, args); });
  t.mock.method(console, "error", () => undefined);
  const again = client(t, dir);
  await again.start();
  assert.deepEqual(again.view().unopened, [spaceId]);
  const out = await again.logout(spaceId, false);
  assert.ok(out.ok && out.value.unsent === 1, JSON.stringify(out));
  assert.deepEqual(out.ok && out.value.with, [member.name]);
});
