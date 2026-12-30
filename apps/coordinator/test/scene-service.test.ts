import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { RuntimeNotSentError, RuntimeUnknownError } from "@evoloop/contracts/runtime";
import type { SceneChanges, SceneProcesses, SceneTree } from "@evoloop/contracts/scene";
import { CodexAppServerAdapter } from "@evoloop/adapter-codex-app-server";
import { followRuntimes } from "../src/scene/compose.js";
import { Doings } from "../src/scene/doings.js";
import { withTurnCopies } from "../src/scene/runtime.js";
import type { SceneChanged } from "../src/scene/service.js";
import type { UndoRecord } from "../src/scene/undo.js";
import { lines } from "./scene-fixture.js";
import { own, owner, projectId, team, who, world } from "./scene-world.js";

test("a Session that is not the owner's own passes through untouched and nothing waits", async t => {
  const w = await world(t), promise = Promise.resolve({ id: "x" }), seen: unknown[] = [];
  // `before` and the rest must not even be reached.
  const never = () => { throw new Error("must not be called"); };
  for (const method of ["startTurn", "startConversationTurn", "startConnectorTurn"] as const) {
    const engine = { [method](this: unknown, ...args: unknown[]) { seen.push(this, args); return promise; } }, plain = engine[method];
    const wrapped = withTurnCopies(engine as never, { own: () => false, mine: () => false, held: never, before: never, after: never, notStarted: never }) as unknown as typeof engine;
    const binding = w.binding(team), extra = { any: 1 }, answer = wrapped[method]!(binding, "words", "op", extra, undefined);
    assert.equal(answer, promise, "the engine's own promise, not one made from it");
    assert.equal(seen[0], engine); assert.deepEqual(seen[1], [binding, "words", "op", extra, undefined]); assert.equal((seen[1] as unknown[])[0], binding);
    assert.notEqual(wrapped[method], plain); seen.length = 0;
  }
  const failed = new Error("refused"); w.state.engine.fail = failed;
  await assert.rejects(w.engine().startTurn(w.binding(team), "words", "op"), error => error === failed);
  w.state.engine.fail = null; await w.engine().startConnectorTurn(w.binding(team), "words", "op");
  w.state.scene.onTurn(projectId, team, "turn-1", false); w.state.scene.onCommand(projectId, team, "npm test", 0);
  assert.equal(existsSync(w.root), false, "no copy of a team Session's working tree was made");
});
test("while a Turn is held the engine is not even asked whether the Thread is free; a Session that is not the owner's own gets the engine's own promise", async t => {
  const w = await world(t), answer = Promise.resolve({ available: true, reason: null, fingerprint: "f" }), asked: unknown[] = [];
  const engine = { qualifyConversationThread(this: unknown, binding: unknown) { asked.push(this, binding); return answer; } };
  let held: string | null = "COMMANDS_STILL_RUNNING: 上一条命令还没停下来：sleep";
  const mine = (_project: string, session: string) => session === own; w.state.scene.holdStarts({ mine, tree: mine, held: async () => held });
  const wrapped = withTurnCopies(engine as never, w.state.scene) as unknown as typeof engine;
  assert.deepEqual(await wrapped.qualifyConversationThread(w.binding()), { available: false, reason: held, fingerprint: null });
  assert.equal(asked.length, 0);
  held = null;
  assert.deepEqual(await wrapped.qualifyConversationThread(w.binding()), await answer);
  assert.equal(asked[0], engine);
  assert.equal(wrapped.qualifyConversationThread(w.binding(team)), answer);
  // Once it is let through, the engine asks itself again on the way to its start: nothing may come between, not even a look at the database.
  let looks = 0; w.state.scene.holdStarts({ mine, tree: mine, held: async () => { looks += 1; throw new Error("the database is away"); } });
  type Binding = ReturnType<typeof w.binding>;
  const starting = { qualifyConversationThread: async (_binding: Binding) => ({ available: true }), async startConversationTurn(binding: Binding, _words: string, _operation: string) { return { id: (await this.qualifyConversationThread(binding)).available ? "turn-1" : "refused" }; } };
  assert.deepEqual(await (withTurnCopies(starting as never, w.state.scene) as unknown as typeof starting).startConversationTurn(w.binding(), "words", "op"), { id: "turn-1" });
  assert.equal(looks, 0);
});
test("every way a Turn starts is copied before the engine works, once", async t => {
  const w = await world(t);
  for (const method of ["startTurn", "startConversationTurn", "startConnectorTurn"] as const) {
    const turnId = await w.turn(() => w.put(`${method}.txt`, "new\n"), method);
    const { body } = await w.get<SceneChanges>("changes");
    assert.deepEqual(body.files.map(f => [f.path, f.change, f.added]), [[`${method}.txt`, "add", 1]]);
    assert.ok(body.undo.available && body.undo.turnId === turnId, method);
  }
  // Words for the running Turn belong to it: the start stays where it was.
  w.state.engine.work = () => w.put("one.txt", "1\n"); const { id } = await w.engine().startConversationTurn(w.binding(), "words", randomUUID());
  await w.engine().steerTurn(w.binding(), "more words", id); w.put("two.txt", "2\n");
  const running = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual(running.files.map(f => f.path), ["one.txt", "two.txt"]); assert.deepEqual(running.undo, { available: false, reason: "这一轮还在跑，停下来以后才能撤销", restore: null });
});
test("a start that did not happen leaves the Turn before it the latest; one whose answer was lost gets its number later", async t => {
  const w = await world(t), first = await w.turn(() => w.put("a.txt", "one\n"));
  w.state.engine.fail = new RuntimeNotSentError("turn/start", "busy");
  await assert.rejects(w.engine().startTurn(w.binding(), "words", randomUUID()));
  const after = (await w.get<SceneChanges>("changes")).body; assert.ok(after.undo.available && after.undo.turnId === first);
  w.state.engine.fail = new RuntimeUnknownError("turn/start", 1, "no answer");
  await assert.rejects(w.engine().startTurn(w.binding(), "words", randomUUID()));
  w.put("b.txt", "two\n"); w.state.scene.onTurn(projectId, own, "turn-9", true); w.state.scene.onTurn(projectId, own, "turn-9", false);
  const late = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual([late.files.map(f => f.path), late.undo.available && late.undo.turnId], [["b.txt"], "turn-9"]);
});
test("what is said of the latest Turn names that Turn, also one the engine has not begun to run for anyone to see", async t => {
  const w = await world(t), first = await w.turn(() => w.put("a.txt", "one\n"));
  assert.equal((await w.get<SceneChanges>("changes?range=turn")).body.turnId, first);
  const second = await w.turn(() => {});
  const said = (await w.get<SceneChanges>("changes?range=turn")).body; assert.deepEqual([said.turnId, said.files], [second, []]);
  assert.equal((await w.get<SceneChanges>("changes?range=uncommitted")).body.turnId, undefined, "of no other span");
});
test("a start refused because a Turn runs leaves that Turn's record as it is, also when it ends in between", async t => {
  for (const between of [false, true]) {
    const w = await world(t); w.state.engine.work = () => w.put("a.txt", "agent\n"); const { id } = await w.engine().startConversationTurn(w.binding(), "words", randomUUID());
    w.state.engine.fail = new RuntimeNotSentError("turn/start", "busy");
    const refused = w.engine().startTurn(w.binding(), "words", randomUUID()); if (between) w.state.scene.onTurn(projectId, own, id, false);
    await assert.rejects(refused); if (!between) w.state.scene.onTurn(projectId, own, id, false); await w.state.scene.uncommitted(w.wt);
    const { body } = await w.get<SceneChanges>("changes"); assert.deepEqual([body.files.map(f => f.path), body.undo.available && body.undo.turnId], [["a.txt"], id]);
  }
});
test("the real Codex adapter behind the wrapper, against a stand-in for its program", async t => {
  const w = await world(t), fixture = join(import.meta.dirname, "../../../packages/adapter-codex-app-server/test/fixture.mjs");
  const adapter = withTurnCopies(new CodexAppServerAdapter({ executable: process.execPath, spawnArgs: [fixture, "full-sequence"], expectedVersion: "codex-cli 0.170.0", initializationTimeoutMs: 5_000 }), w.state.scene);
  t.after(() => adapter.close()); await adapter.open();
  const stop = followRuntimes(w.state.scene, { onWorkspaceUpdate: l => adapter.onWorkspaceUpdate(l), onRuntimeEvent: l => adapter.onEvent(l), onWorkspaceDisconnect: l => adapter.onDisconnect(l) }); t.after(stop);
  const binding = await adapter.create({ actorId: "agent", sessionId: own, roleId: "role", projectId, cwd: "/tmp/evoloop-fixture", authorizationScope: "task:fixture", model: "gpt-6-sol", sandbox: "danger-full-access", approvalPolicy: "never" });
  for (const n of [1, 2]) {
    assert.equal((await adapter.qualifyConversationThread(binding)).available, true);
    assert.equal((await adapter.startConversationTurn(binding, "words", randomUUID())).id, `turn-${n}`);
    let reason = ""; for (let i = 0; i < 50 && reason !== "这一轮没有改文件"; i++) { await new Promise(done => setTimeout(done, 50)); reason = ((await w.get<SceneChanges>("changes")).body.undo as { reason: string }).reason; }
    assert.equal(reason, "这一轮没有改文件", "its start, its number and its end were all seen");
  }
  assert.deepEqual(w.notes, []);
});
test("what the owner changes while the agent still writes a long file is the owner's: the time of a change begins when it is made", async t => {
  const w = await world(t), before = w.read("a.txt"), pause = () => new Promise(done => setTimeout(done, 400));
  const writing = (turnId: string, id: string, state: "running" | "completed", more: object = {}) => w.report(turnId, id, "tool", state, null, "fileChange", more);
  const turnId = await w.turn(async turn => {
    for (const id of ["given-up", "patch"]) writing(turn, id, "running", { onlyWritten: true });
    await pause(); w.put("mine.txt", "the owner's\n"); await pause();
    writing(turn, "given-up", "running", { onlyWritten: true, state: "interrupted" }); await pause();
    writing(turn, "patch", "running"); w.put("a.txt", `${before}agent\n`); w.patched(turn, ["a.txt"]); writing(turn, "patch", "completed");
  }, "startConversationTurn", undefined, true);
  const seen = (await w.get<SceneChanges>("changes?range=turn")).body;
  assert.deepEqual(seen.undo.available && seen.undo.paths, ["a.txt"]);
  await w.post("undo", { operationId: randomUUID(), turnId, expectedTree: seen.tree }); assert.deepEqual([w.read("a.txt"), w.read("mine.txt")], [before, "the owner's\n"]);
});
test("undo and take it back over HTTP; asked twice it happens once; the next Turn takes the place of the offer", async t => {
  const w = await world(t), before = w.read("a.txt"), theirs = w.theirs();
  w.put("mine.txt", "the owner's, uncommitted\n");
  const turnId = await w.turn(() => { w.put("a.txt", `${before}agent\n`); w.put("new.txt", "agent\n"); rmSync(join(w.wt, "b.txt")); });
  const seen = (await w.get<SceneChanges>("changes?range=turn")).body, operationId = randomUUID(), request = { operationId, turnId, expectedTree: seen.tree };
  assert.deepEqual(seen.files.map(f => [f.path, f.change]), [["a.txt", "update"], ["b.txt", "delete"], ["new.txt", "add"]]);
  assert.deepEqual((await w.get<SceneChanges>("changes?range=uncommitted")).body.files.map(f => f.path), ["a.txt", "b.txt", "mine.txt", "new.txt"]);
  const done = await w.post<{ undoId: string; undone: string[]; tree: string }>("undo", request);
  assert.deepEqual([done.status, done.body.undone], [200, ["a.txt", "b.txt", "new.txt"]]); assert.equal(w.read("a.txt"), before); assert.ok(!existsSync(join(w.wt, "new.txt"))); assert.equal(w.read("mine.txt"), "the owner's, uncommitted\n");
  w.put("a.txt", "written after the undo\n");
  assert.deepEqual((await w.post("undo", request)).body, done.body, "the answer it gave the first time"); assert.equal(w.read("a.txt"), "written after the undo\n");
  w.put("a.txt", before);
  const undone = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual([undone.files, undone.undo], [[], { available: false, reason: "这一轮已经撤销了", restore: { undoId: done.body.undoId, at: (undone.undo as { restore: { at: string } }).restore.at, files: 3 } }]);
  // From another service process: what it needs is on disk.
  w.restart(); assert.deepEqual((await w.get<SceneChanges>("changes")).body.undo, undone.undo, "still offered");
  const back = await w.post<{ restored: string[] }>(`undo/${done.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: undone.tree });
  assert.deepEqual([back.status, back.body.restored], [200, ["a.txt", "b.txt", "new.txt"]]); assert.equal(w.read("a.txt"), `${before}agent\n`); assert.ok(!existsSync(join(w.wt, "b.txt")));
  const again = (await w.get<SceneChanges>("changes")).body; assert.equal(again.undo.available, true, "it can be undone again");
  const second = await w.post<{ undoId: string; tree: string }>("undo", { operationId: randomUUID(), turnId, expectedTree: again.tree }); assert.equal(second.status, 200);
  await w.turn(() => w.put("c.txt", "next\n"));
  const next = (await w.get<SceneChanges>("changes")).body; assert.deepEqual(next.undo.available && next.undo.paths, ["c.txt"], "the place is the next Turn's");
  // What was taken away is still there for a week.
  const later = await w.post<{ restored: string[] }>(`undo/${second.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: next.tree });
  assert.deepEqual([later.status, later.body.restored, w.read("a.txt"), w.read("c.txt")], [200, ["a.txt", "b.txt", "new.txt"], `${before}agent\n`, "next\n"]);
  const refused = await w.post(`undo/${second.body.undoId}/restore`, { operationId: randomUUID(), expectedTree: (await w.get<SceneChanges>("changes")).body.tree });
  assert.deepEqual([refused.status, refused.body.code], [409, "UNDO_UNAVAILABLE"]);
  assert.equal(w.theirs(), theirs, "their repository is as it was"); assert.deepEqual(w.notes, []);
});
test("an undo can still be taken back after Turns that changed no file, until a file is another one", async t => {
  const w = await world(t), turnId = await w.turn(() => { w.put("a.txt", "agent\n"); w.put("new.txt", "agent\n"); }), look = async () => (await w.get<SceneChanges>("changes")).body;
  const { body: done } = await w.post<{ undoId: string }>("undo", { operationId: randomUUID(), turnId, expectedTree: (await look()).tree }), first = (await look()).undo;
  assert.ok(!first.available && first.restore?.undoId === done.undoId && first.restore.files === 2);
  const offer = first.restore;
  for (const cut of [false, false, true]) {
    await w.turn(() => {}); if (cut) w.restart();
    const { undo, files } = await look(); assert.deepEqual([undo.available, !undo.available && undo.restore, files], [false, offer, []]);
  }
  // Nor does committing alone change a file.
  await w.turn(() => { w.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "kept", "--allow-empty"); });
  const kept = (await look()).undo; assert.deepEqual([!kept.available && kept.reason, !kept.available && kept.restore], ["这一轮已经提交过，或者换了分支，不能再撤销", offer]);
  const week = t.mock.method(Date, "now", () => Date.parse(offer.at) + 7 * 24 * 60 * 60_000 + 1), late = (await look()).undo; week.mock.restore();
  assert.equal(!late.available && late.restore, null, "not kept any longer");
  // While one runs it is not said: it could not be done then.
  w.busy.now = "working"; const during = (await look()).undo; assert.equal(!during.available && during.restore, null); w.busy.now = null;
  // The owner's own change as well: what is offered puts back exactly what the undo took away, and nothing else has come in between.
  w.put("mine.txt", "the owner's\n"); const changed = (await look()).undo; assert.equal(!changed.available && changed.restore, null);
  rmSync(join(w.wt, "mine.txt"));
  const now = await look(); assert.deepEqual(!now.undo.available && now.undo.restore, offer);
  assert.equal((await w.post(`undo/${done.undoId}/restore`, { operationId: randomUUID(), expectedTree: now.tree })).status, 200);
  assert.deepEqual([w.read("a.txt"), w.read("new.txt")], ["agent\n", "agent\n"]);
  const back = (await look()).undo; assert.equal(!back.available && back.restore, null, "it was taken back: that is over");
});
test("every undo of the last 7 days is told: when, of which Turn, how many files, and what of it was taken back", async t => {
  const w = await world(t), look = async (range = "turn") => (await w.get<SceneChanges>(`changes?range=${range}`)).body;
  const undo = async (turnId: string) => { const { body, status } = await w.post<{ undoId: string }>("undo", { operationId: randomUUID(), turnId, expectedTree: (await look()).tree }); assert.equal(status, 200); return body.undoId; };
  assert.equal("undos" in await look(), false, "none yet");
  const one = await w.turn(() => { w.put("a.txt", "one\n"); w.put("new.txt", "one\n"); }), first = await undo(one), [told] = (await look()).undos!;
  assert.deepEqual(told, { undoId: first, turnId: one, at: told!.at, files: 2, restored: null }); assert.ok(Math.abs(Date.now() - Date.parse(told!.at)) < 60_000);
  // Later Turns come and change files, and one runs: it is told all the same.
  const two = await w.turn(() => w.put("c.txt", "two\n")); assert.deepEqual((await look()).undos, [told]);
  w.busy.now = "working"; assert.deepEqual((await look()).undos, [told]); w.busy.now = null;
  const second = await undo(two); w.put("a.txt", "the owner's since\n");
  // Taken back but for the file that is another one by now.
  const back = await w.post<{ restored: string[] }>(`undo/${first}/restore`, { operationId: randomUUID(), expectedTree: (await look()).tree }); assert.deepEqual([back.status, back.body.restored], [200, ["new.txt"]]);
  const all = (await look()).undos!; assert.deepEqual(all.map(({ undoId, turnId, files, restored }) => [undoId, turnId, files, restored?.files ?? null]), [[first, one, 2, 1], [second, two, 1, null]]); assert.ok(Date.parse(all[0]!.restored!.at) >= Date.parse(all[1]!.at));
  w.restart(); for (const range of ["turn", "uncommitted", "branch"]) assert.deepEqual((await look(range)).undos, all, range);
  const week = t.mock.method(Date, "now", () => Date.parse(all[0]!.at) + 7 * 24 * 60 * 60_000 + 1), late = (await look()).undos; week.mock.restore();
  assert.deepEqual(late, [all[1]], "what cannot be taken back any longer is not told"); assert.equal("undos" in (await w.get<SceneChanges>("changes", team)).body, false); assert.deepEqual(w.notes, []);
});
test("an undo is told once it has come to its end, and one that cannot be read does not take the changes away", async t => {
  const w = await world(t), look = async (range = "turn") => (await w.get<SceneChanges>(`changes?range=${range}`));
  const turnId = await w.turn(() => w.put("a.txt", "agent\n")), done = await w.post("undo", { operationId: randomUUID(), turnId, expectedTree: (await look()).body.tree }); assert.equal(done.status, 200);
  type Journal = { list(): Promise<Array<UndoRecord & { ref: string }>>; save(ref: string, record: UndoRecord): Promise<void> };
  const place = () => (w.state.scene as unknown as { place(worktree: string): { dir: string; journal: Journal; shadow: { refs(prefix: string): Promise<Array<{ commit: string }>> } } }).place(w.wt);
  const { ref, ...record } = (await place().journal.list())[0]!, told = (await look()).body.undos; assert.equal(told!.length, 1);
  // Cut off, looked at, and then finished under the same name.
  await place().journal.save(ref, { ...record, done: false }); assert.equal("undos" in (await look()).body, false); await place().journal.save(ref, record); assert.deepEqual((await look()).body.undos, told);
  // The machine lost its power as it was written.
  const { commit } = (await place().shadow.refs("refs/undo/"))[0]!, object = execFileSync("find", [place().dir, "-path", `*/${commit.slice(0, 2)}/${commit.slice(2)}`], { encoding: "utf8" }).trim(); rmSync(object); writeFileSync(object, "");
  w.busy.now = "working"; assert.deepEqual((await look()).body.undos, told, "it has been read before"); w.busy.now = null; w.restart(); w.put("c.txt", "later\n");
  for (const range of ["turn", "uncommitted", "branch"]) { const { status, body } = await look(range); assert.deepEqual([range, status, "undos" in body, body.undo.available], [range, 200, false, false]); if (range === "uncommitted") assert.deepEqual(body.files.map(file => file.path), ["c.txt"]); }
  const notes = w.notes.splice(0).filter(words => words.startsWith("the undos were not read: ")); assert.equal(notes.length, 1, "said once, not at every look");
});
test("an undo holds the admission for a Turn's start from the first look to the last file", async t => {
  const w = await world(t); let during: unknown = "not asked", checked = false;
  const turnId = await w.turn(() => w.put("a.txt", "agent\n")), { tree } = (await w.get<SceneChanges>("changes")).body, request = { operationId: randomUUID(), turnId, expectedTree: tree };
  const release = w.lock.tryAcquire(projectId, own)!;
  assert.deepEqual((await w.post("undo", request)).body.code, "SESSION_INPUT_BUSY"); release();
  w.state.scene.subscribe(() => { checked = true; assert.ok(!w.lock.isBusy(projectId, own), "given back afterwards"); });
  const watch = setInterval(() => { if (w.lock.isBusy(projectId, own)) during = w.lock.tryAcquire(projectId, own); }, 0);
  assert.equal((await w.post("undo", request)).status, 200); clearInterval(watch); assert.equal(during, null); assert.ok(checked);
});
test("a command of an earlier Turn that ends in this one takes nothing from what this one did", async t => {
  const w = await world(t, { "a.txt": "base\n", "b.txt": "base\n", "c.txt": "base\n" }), look = async () => (await w.get<SceneChanges>("changes")).body, pause = () => new Promise(done => setTimeout(done, 350));
  const first = await w.turn(async id => { w.report(id, "server", "tool", "running"); await pause(); }, "startConversationTurn", randomUUID(), true);
  // It changes two files, one by itself and one in a command, and starts the server anew: the old one ends now, under the number of its own Turn.
  const second = await w.turn(async id => {
    w.put("a.txt", "agent\n"); w.patched(id, ["a.txt"]); await w.command(id, () => w.put("b.txt", "agent\n")); await pause(); w.put("c.txt", "whose\n"); await pause();
    w.report(first, "server", "tool", "completed", 60_000); w.report(first, "late", "message", "completed"); w.patched(first, ["c.txt"]); w.report(id, "server-2", "tool", "running"); await pause();
  }, "startConversationTurn", randomUUID(), true);
  await new Promise(done => setTimeout(done, 2_100));
  const { undo, tree } = await look(); assert.deepEqual(undo.available && [undo.turnId, undo.paths, undo.kept], [second, ["a.txt", "b.txt"], [{ path: "c.txt", why: "mixed" }]], "while the old one alone ran, nothing is this Turn's");
  const { status } = await w.post("undo", { operationId: randomUUID(), turnId: second, expectedTree: tree }); assert.deepEqual([status, w.read("a.txt"), w.read("b.txt"), w.read("c.txt")], [200, "base\n", "base\n", "whose\n"]);
});
test("whether the Session itself may have begun something is known of every step told here, and of what came before them it may always have", () => {
  const one = new Doings("/nowhere"), now = Date.now(), at = (n: number) => now + 60_000 + n * 1_000;
  const step = (id: string, from: number, helpers = false) => { for (const running of [true, false]) one.step({ id, turnId: "turn", kind: "tool", running, durationMs: null, at: running ? from : from + 100, helpers }); };
  assert.ok(one.itself(now - 5_000, now - 4_000), "before anything was told"); assert.ok(!one.itself(at(0), at(1)));
  step("command", at(0)); step("wait", at(3), true); assert.deepEqual([one.itself(at(0), at(1)), one.itself(at(3), at(4))], [true, false]); assert.ok(one.within(at(3), at(4)), "it is a step all the same");
  // Read back from the records, which do not say which of them only waited.
  one.recall([[at(3), at(3) + 100]]); assert.ok(!one.itself(at(3), at(4)));
  // Long after, when the first ones are not kept any more: neither for what they left running, nor for this.
  for (let n = 0; n < 600; n += 1) step(`more ${n}`, at(10) + n); one.close(at(20)); one.looked(at(30)); assert.ok(one.itself(at(0), at(1))); assert.ok(!one.itself(at(3), at(4)));
  for (let n = 0; n < 10_000; n += 1) step(`many ${n}`, at(40) + n); assert.ok(one.itself(at(0), at(1))); assert.ok(one.itself(at(3), at(4)), "what is not known any more counts as its own"); assert.ok(!one.itself(at(70), at(71)));
});
test("each Turn is told by itself: what comes late from an earlier one is over at once, and what it did stays its own", async t => {
  const dir = mkdtempSync(join(tmpdir(), "evoloop-doings-")); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const one = new Doings(dir), say = (turnId: string, id: string, running: boolean, at: number, durationMs: number | null = null) => one.step({ id, turnId, kind: "tool", running, durationMs, at }), now = Date.now();
  writeFileSync(join(dir, "a.txt"), "a\n"); one.files("first", ["a.txt"], now + 1_000);
  say("first", "server", true, now); say("second", "edit", true, now + 100); say("first", "late", true, now + 60_000);
  assert.ok(one.within(now + 60_000, now + 60_000) && !one.within(now + 70_000, now + 70_000 + 1), "a late one is not at work for good");
  assert.deepEqual([one.settling(now + 61_000), one.settling(now + 63_000)], [true, false]);
  say("second", "edit", false, now + 80_000); assert.ok(one.within(now + 79_000, now + 79_500), "the one of this Turn went on until its own end");
  assert.deepEqual(await one.unsure("first", ["a.txt"], now - 1_000, now + 80_000), [], "the Turn before is still known");
  assert.deepEqual(await one.unsure("none", ["a.txt"], now - 1_000, now + 80_000), ["a.txt"]);
  // What the Turn before says while a command of this one is at it does not end that one: the file it writes after it is still its own.
  const other = new Doings(dir); for (const [turnId, id, kind, running, at] of [["first", "server", "tool", true, now - 90_000], ["second", "long", "tool", true, now - 9_000], ["first", "server", "tool", false, now - 8_000], ["first", "said", "words", false, now - 7_000], ["second", "long", "tool", false, now + 5_000]] as const)
    other.step({ id, turnId, kind, running, durationMs: null, at });
  assert.deepEqual(await other.unsure("second", ["a.txt"], now - 1_000, now + 80_000), []);
  // The Turn is over: neither what comes late of it nor of the one before stays open.
  one.endOf("second", now + 81_000);
  for (const [turnId, at] of [["second", now + 100_000], ["first", now + 200_000]] as const) {
    say(turnId, `${turnId} after`, true, at); assert.ok(one.within(at, at) && !one.within(at + 10_000, at + 10_001), turnId); assert.deepEqual([one.settling(at + 1_000), one.settling(at + 3_000)], [true, false], turnId);
  }
  say("third", "edit", true, now + 300_000); assert.deepEqual(await one.unsure("first", ["a.txt"], now - 1_000, now + 300_000), ["a.txt"], "two Turns later its files are let go");
});
test("undo is refused with a reason", async t => {
  const w = await world(t), turnId = await w.turn(() => w.put("a.txt", "agent\n")), look = async () => (await w.get<SceneChanges>("changes")).body, seen = await look();
  const ask = (over: object = {}) => w.post("undo", { operationId: randomUUID(), turnId, expectedTree: seen.tree, ...over });
  w.as(who("someone")); assert.equal((await ask()).status, 403); w.as(owner);
  assert.equal((await w.post("undo", { operationId: randomUUID(), turnId, expectedTree: seen.tree }, team)).status, 403, "never in a team Session");
  assert.equal((await ask({ include: ["a.txt"] })).status, 409, "only what cannot be told apart may be named");
  assert.equal((await ask({ include: ["../outside"] })).status, 409);
  w.busy.now = "working"; assert.match((await ask()).body.message!, /还在跑/); w.busy.now = "unknown"; assert.match((await ask()).body.message!, /没核清/); w.busy.now = null;
  w.put("later.txt", "x\n"); assert.equal((await ask()).body.code, "SCENE_CHANGED"); rmSync(join(w.wt, "later.txt"));
  assert.equal((await ask({ turnId: "turn-0" })).body.code, "SCENE_CHANGED");
  w.git("add", "-A"); w.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "kept");
  assert.match((await ask({ expectedTree: (await look()).tree })).body.message!, /已经提交过/); assert.equal(w.read("a.txt"), "agent\n");
});
test("the service stops in the middle of a Turn: it says so instead of taking later work for the Turn's", async t => {
  const w = await world(t); await w.turn(() => w.put("a.txt", "one\n"));
  w.state.engine.work = () => w.put("b.txt", "half\n"); await w.engine().startConversationTurn(w.binding(), "words", randomUUID()); await w.state.scene.uncommitted(w.wt);
  w.restart(); w.put("c.txt", "the owner's\n");
  const { body } = await w.get<SceneChanges>("changes"); assert.deepEqual(body.files, []); assert.match(body.unavailable!, /中途断过/); assert.equal(body.undo.available, false);
  const next = await w.turn(() => w.put("d.txt", "next\n")), after = (await w.get<SceneChanges>("changes")).body;
  assert.deepEqual([after.files.map(f => f.path), after.undo.available && after.undo.turnId], [["d.txt"], next]);
});
test("an engine that went away does not leave the Turn running for ever", async t => {
  const w = await world(t); w.state.engine.work = () => w.put("a.txt", "half\n"); const { id } = await w.engine().startConversationTurn(w.binding(), "words", randomUUID());
  await w.state.scene.uncommitted(w.wt); w.state.scene.runtimeLost();
  assert.match(((await w.get<SceneChanges>("changes")).body.undo as { reason: string }).reason, /中途断过/);
  w.state.scene.onTurn(projectId, own, id, false); assert.equal((await w.get<SceneChanges>("changes")).body.undo.available, true, "it said how it ended after all");
});
test("what is compared with the branch it came from, renames, binaries and names in any script, 200 files and more in under a second", async t => {
  const files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`src/目录 ${i % 9}/文件 "${i}".txt`, lines(20 + i)])), w = await world(t, { ...files, "pic.bin": "\0\x01old", "旧名.txt": lines(40) });
  await w.turn(() => { for (const [path, text] of Object.entries(files)) w.put(path, `${text}多一行\n`); w.put("pic.bin", Buffer.from([0, 1, 2, 3])); renameSync(join(w.wt, "旧名.txt"), join(w.wt, "新名.txt")); w.put("big.txt", "x".repeat(100_000)); });
  await w.get("changes"); const from = performance.now(), { body } = await w.get<SceneChanges>("changes"), took = performance.now() - from;
  assert.ok(took < 1_000, `${took} ms`); assert.equal(body.files.length, 200); assert.equal(body.truncated, true); t.diagnostic(`203 files: ${Math.round(took)} ms`);
  const by = new Map(body.files.map(f => [f.path, f]));
  assert.deepEqual([by.get("big.txt")!.patch, by.get("big.txt")!.patchTruncated, by.get("big.txt")!.added], [null, true, 1]); assert.match(by.get("pic.bin")!.patch!, /Binary files/);
  assert.match(body.files.find(f => f.path.startsWith("src/目录 1/"))!.patch!, /目录 1/, "a name is not written as \\345…");
  const some = by.get('src/目录 0/文件 "0".txt')!; assert.deepEqual([some.added, some.removed], [1, 0]); assert.match(some.patch!, /\+多一行/);
  for (const path of Object.keys(files)) rmSync(join(w.wt, path)); w.git("checkout", "-q", "--", "src");
  const few = (await w.get<SceneChanges>("changes?range=uncommitted")).body, moved = few.files.find(f => f.path === "新名.txt")!;
  assert.deepEqual([few.files.length, moved.change, moved.added, moved.removed], [3, "rename", 0, 0]); assert.match(moved.patch!, /rename from/);
  w.git("add", "-A"); w.git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "on the branch"); w.put("extra.txt", "x\n");
  const branch = (await w.get<SceneChanges>("changes?range=branch")).body; assert.deepEqual([branch.base, branch.branch, branch.files.length], ["main", "work", 4]);
  assert.deepEqual((await w.get<SceneChanges>("changes?range=uncommitted")).body.files.map(f => f.path), ["extra.txt"]);
});
test("names in any script in the tree, in what is undone and in a worktree whose own path has them", async t => {
  const w = await world(t, { "说明/读我.md": "旧\n", "说明/别动.md": "旧\n" });
  const turnId = await w.turn(() => { w.put("说明/读我.md", "新\n"); w.put("说明/多的 文件.md", "新\n"); });
  assert.deepEqual((await w.get<SceneTree>(`tree?path=${encodeURIComponent("说明")}`)).body.items.map(i => [i.name, i.change]).sort(), [["别动.md", null], ["多的 文件.md", "added"], ["读我.md", "modified"]].sort());
  const { tree } = (await w.get<SceneChanges>("changes")).body, done = await w.post<{ undone: string[] }>("undo", { operationId: randomUUID(), turnId, expectedTree: tree });
  assert.deepEqual(done.body.undone.sort(), ["说明/多的 文件.md", "说明/读我.md"].sort()); assert.equal(w.read("说明/读我.md"), "旧\n");
  const elsewhere = join(w.root, "..", "中文 目录"); w.git("worktree", "add", "-q", "-b", "other", elsewhere); await w.state.scene.warm(elsewhere);
  writeFileSync(join(elsewhere, "说明/别动.md"), "改了\n"); assert.equal((await w.state.scene.uncommitted(elsewhere)).files, 1); assert.deepEqual(w.notes, []);
});
test("one level of the tree; nothing outside the working directory, by .. or by a link", async t => {
  const w = await world(t, { "src/a.ts": "a\n", "src/deep/b.ts": "b\n", "gone/c.ts": "c\n", ".gitignore": "built/\n*.log\n", "readme.md": "r\n" });
  mkdirSync(join(w.root, "..", "secret")); symlinkSync(join(w.root, "..", "secret"), join(w.wt, "out")); symlinkSync(join(w.wt, "src"), join(w.wt, "in"));
  w.put("built/x.js", "x"); w.put("a.log", "x"); w.put("src/new.ts", "n"); w.put("readme.md", "changed\n"); rmSync(join(w.wt, "gone"), { recursive: true });
  const top = (await w.get<SceneTree>("tree")).body;
  assert.deepEqual(top.items.map(i => [i.name, i.kind, i.change]), [["gone", "directory", "deleted"], ["src", "directory", null], [".gitignore", "file", null], ["in", "file", "added"], ["out", "file", "added"], ["readme.md", "file", "modified"]]);
  assert.deepEqual((await w.get<SceneTree>("tree?path=src")).body.items.map(i => [i.name, i.kind, i.change]), [["deep", "directory", null], ["a.ts", "file", null], ["new.ts", "file", "added"]]);
  assert.deepEqual((await w.get<SceneTree>("tree?path=gone")).body.items.map(i => [i.name, i.change]), [["c.ts", "deleted"]]);
  for (const path of ["..", "../secret", "src/../..", "/etc", "out", "in", "in/deep", ".git", "src/%00"]) assert.ok([403, 404].includes((await w.get(`tree?path=${path}`)).status), path);
});
test("where an authorized Session works is told with the top of its tree, to tell a reply's full paths by", async t => {
  let teamDirectory: string | undefined;
  const w = await world(t, { "src/a.ts": "a\n" }, { session: async (_project, id): Promise<{ cwd: string }> => ({ cwd: id === team && teamDirectory ? teamDirectory : w.wt }) });
  assert.equal((await w.get<SceneTree>("tree")).body.root, w.wt);
  assert.equal("root" in (await w.get<SceneTree>("tree?path=src")).body, false, "with the top only");
  w.as(who("reader", { sessionIds: [team] }));
  assert.equal((await w.get<SceneTree>("tree", team)).body.root, w.wt);
  assert.equal("root" in (await w.get<SceneTree>("tree?path=src", team)).body, false);
  teamDirectory = join(w.wt, "..", "lead");
  mkdirSync(teamDirectory);
  writeFileSync(join(teamDirectory, "说明.md"), "统筹工作区里的说明正文\n");
  const plain = (await w.get<SceneTree>("tree", team)).body;
  assert.equal(plain.root, teamDirectory);
  assert.deepEqual(plain.items.map(item => item.name), ["说明.md"]);
  w.as(who("reader", { sessionIds: [own] }));
  assert.equal((await w.get("tree", team)).status, 403);
});
test("who may look: the Session's own permission, and only the Sessions it names", async t => {
  const w = await world(t);
  for (const [principal, status] of [[who("agent", { permissions: ["task"] } as never), 403], [who("agent", { sessionIds: [team] } as never), 403], [who("agent", { sessionIds: [own] } as never), 200], [who("agent", { projectIds: [] }), 403]] as const) {
    w.as(principal); for (const path of ["changes", "tree", "processes"]) assert.equal((await w.get(path)).status, status, path);
  }
  w.as(null); assert.equal((await w.get("changes")).status, 403); w.as(owner); assert.equal((await w.get("changes", randomUUID())).status, 404);
});
test("the latest check: its own command, whether it passed, and whether something changed since; also after a restart", async t => {
  const w = await world(t), check = async () => (await w.get<SceneProcesses>("processes")).body.check; assert.equal(await check(), null);
  const ran = async (command: string, exit: number | null) => { w.state.scene.onCommand(projectId, own, command, exit); await w.state.scene.uncommitted(w.wt); };
  await ran("/bin/zsh -lc 'TOKEN=abc npm test -- TOKEN=abc'", 1); assert.deepEqual(await check(), { command: "npm test -- [redacted]", passed: false, staleSinceChange: false });
  await ran("git status", 0); assert.equal((await check())!.passed, false, "no check");
  w.put("a.txt", "fixed\n"); assert.equal((await check())!.staleSinceChange, true);
  await ran("npm test | tail -3", 0); assert.deepEqual(await check(), { command: "npm test", passed: null, staleSinceChange: false });
  w.restart(); assert.deepEqual(await w.state.scene.latestCheck(projectId, own), { command: "npm test", passed: null, staleSinceChange: false });
});
test("a check nobody knows the end of is the latest one all the same: what an earlier one said is not said for it", async t => {
  const w = await world(t), passed = async () => (await w.get<SceneProcesses>("processes")).body.check?.passed, id = "turn-1", settled = () => w.state.scene.uncommitted(w.wt);
  const run = (item: string, command: string, end?: { status: string; exitCode: number | null }, turnId = id) => { const it = { id: item, type: "commandExecution", command, cwd: w.wt };
    w.said("item/started", turnId, it, own); if (end) w.said("item/completed", turnId, { ...it, ...end }, own); };
  const good = async (item: string) => { run(item, "npm test", { status: "completed", exitCode: 0 }); await settled(); assert.equal(await passed(), true); };
  await good("a"); run("b", "npm test", { status: "interrupted", exitCode: null }); await settled(); assert.equal(await passed(), null, "ended from outside");
  await good("c"); run("d", "npm test", { status: "declined", exitCode: null }); await settled(); assert.equal(await passed(), true, "it did not run");
  // Codex does not tell the end of what was running as its Turn was stopped.
  run("e", "ls"); run("f", "npm test"); await settled(); assert.equal(await passed(), true, "it runs: how it ends will be told");
  w.state.scene.onTurn(projectId, own, "turn-0", false); await settled(); assert.equal(await passed(), true, "another Turn's end is not its end");
  w.state.scene.onTurn(projectId, own, id, false); await settled(); assert.equal(await passed(), null, "the Turn is over, and its end was not told");
  w.said("item/completed", id, { id: "f", type: "commandExecution", command: "npm test", cwd: w.wt, status: "failed", exitCode: 1 }, own); await settled(); assert.equal(await passed(), false, "told late");
  await good("g"); w.state.scene.onTurn(projectId, own, id, false); await settled(); assert.equal(await passed(), true, "nothing was left open");
});
test("one left running from before the latest check says nothing over it", async t => {
  // The code is another one after each look: on the same one a check that did not pass is still said (`check-record.test.ts`).
  let looks = 0; const w = await world(t), check = async () => { await w.state.scene.uncommitted(w.wt); const { command, passed } = (await w.get<SceneProcesses>("processes")).body.check!; w.put("a.txt", `${++looks}\n`); return [command, passed]; };
  const run = (turnId: string, item: string, command: string, end?: { status: string; exitCode: number | null }, begun = true) => { const it = { id: item, type: "commandExecution", command, cwd: w.wt };
    if (begun) w.said("item/started", turnId, it, own); if (end) w.said("item/completed", turnId, { ...it, ...end }, own); };
  const over = (turnId: string) => w.state.scene.onTurn(projectId, own, turnId, false), stopped = { status: "interrupted", exitCode: null };
  run("t1", "serve", "npm run build && npm run preview"); run("t1", "test", "npm test", { status: "failed", exitCode: 4 }); over("t1"); assert.deepEqual(await check(), ["npm test", false], "its Turn is over");
  run("t2", "serve2", "npm run build && npm run preview"); run("t2", "test2", "npm test", { status: "completed", exitCode: 0 }); run("t2", "serve2", "npm run build && npm run preview", stopped, false); assert.deepEqual(await check(), ["npm test", true], "it was stopped");
  run("t3", "serve3", "npm run build && npm run preview"); over("t3"); assert.deepEqual(await check(), ["npm run build", null], "it is the latest");
  run("t4", "test4", "npm test", { status: "failed", exitCode: 1 }); run("t3", "serve3", "npm run build && npm run preview", stopped, false); assert.deepEqual(await check(), ["npm test", false], "it is told of a Turn later");
  run("t5", "test5", "npm test", { status: "completed", exitCode: 0 }); run("t5", "lint5", "npm run lint"); over("t5"); assert.deepEqual(await check(), ["npm run lint", null], "one that began after it is the latest");
  run("t6", "serve6", "npm run build && npm run preview"); run("t6", "ls6", "ls", { status: "completed", exitCode: 0 }); over("t6"); assert.deepEqual(await check(), ["npm run build", null], "what is no check does not come after it");
  run("t7", "test7", "npm test"); run("t7", "lint7", "npm run lint"); run("t7", "test7", "npm test", { status: "completed", exitCode: 0 }, false); assert.deepEqual(await check(), ["npm test", true]);
  over("t7"); assert.deepEqual(await check(), ["npm run lint", null], "it began later, though the other ended meanwhile");
  run("t8", "serve8", "npm run build && npm run preview"); run("t8", "test8", "npm test", { status: "failed", exitCode: 1 }); run("t8", "serve8", "npm run build && npm run preview", { status: "failed", exitCode: 143 }, false);
  assert.deepEqual(await check(), ["npm test", false], "it was killed: its code does not say which of the two failed");
  run("t9", "long9", "npm run build"); run("t9", "test9", "npm test", { status: "completed", exitCode: 0 }); run("t9", "long9", "npm run build", { status: "failed", exitCode: 2 }, false); assert.deepEqual(await check(), ["npm run build", false], "how it came out is known, and it ended last");
  run("t10", "tail", "npm test 2>&1 | tail -20"); run("t10", "lint10", "npm run lint", { status: "completed", exitCode: 0 }); run("t10", "tail", "npm test 2>&1 | tail -20", { status: "completed", exitCode: 0 }, false);
  assert.deepEqual(await check(), ["npm test", null], "it ran to its end, after the other: that its code tells nothing is said");
  run("t11", "pull", "git pull && npm test"); run("t11", "lint11", "npm run lint", { status: "completed", exitCode: 0 }); run("t11", "pull", "git pull && npm test", { status: "failed", exitCode: 1 }, false); assert.deepEqual(await check(), ["npm test", null]);
  run("t12", "test12", "npm test"); run("t12", "lint12", "npm run lint", { status: "completed", exitCode: 0 }); run("t12", "test12", "npm test", { status: "failed", exitCode: 134 }, false); assert.deepEqual(await check(), ["npm test", false], "it ran out of memory: a check by itself, so that is no pass");
  assert.equal((w.state.scene as unknown as { checksOpen: Map<string, unknown> }).checksOpen.size, 0, "nothing is kept of a Turn that is over");
});
test("a check of one Session says nothing over the one another Session runs", async t => {
  const other = randomUUID(), trees = new Map<string, string>(), tree = (id: string) => trees.get(id) ?? null;
  const w = await world(t, undefined, { session: async (_project, id) => tree(id) ? { cwd: tree(id)! } : null, own: (_project, id) => tree(id) ? { worktree: tree(id)!, base: "main" } : null });
  trees.set(own, w.wt); trees.set(other, `${w.wt}-other`); w.git("worktree", "add", "-q", "-b", "other", trees.get(other)!);
  const build = { id: "build", type: "commandExecution", command: "npm run build", cwd: trees.get(other) }, test = { id: "test", type: "commandExecution", command: "npm test", cwd: w.wt };
  w.said("item/started", "t1", build, other); w.said("item/started", "t2", test, own); w.said("item/completed", "t2", { ...test, status: "completed", exitCode: 0 }, own); w.state.scene.onTurn(projectId, other, "t1", false);
  for (const [id, expected] of [[own, ["npm test", true]], [other, ["npm run build", null]]] as const) { await w.state.scene.uncommitted(trees.get(id)!); const { check } = (await w.get<SceneProcesses>("processes", id)).body; assert.deepEqual([check?.command, check?.passed], expected); }
});
test("a team Session: its runtime's own record of the Turn, or the reason there is none; a shared directory is said", async t => {
  const file = { path: "a.txt", change: "update" as const, added: 1, removed: 0, patch: "p", patchTruncated: false };
  const recorded = await world(t, undefined, { turnDiff: async () => ({ files: [file], truncated: false }), others: async (project, _session, dirs) => [{ projectId: project, sessionId: randomUUID(), cwd: dirs[0]! }] }), { body } = await recorded.get<SceneChanges>("changes", team);
  assert.deepEqual([body.files, body.unavailable, body.undo.available], [[file], null, false]);
  assert.match((await recorded.get<SceneProcesses>("processes", team)).body.unavailable!, /共用这个目录/);
  const none = await world(t); assert.equal((await none.get<SceneChanges>("changes", team)).body.unavailable, "没有记录到改动");
  assert.deepEqual(readdirSync(none.root).length, 1); const { scene } = none.state; none.put("a.txt", "x\n");
  assert.equal((await none.get<SceneChanges>("changes?range=uncommitted", team)).body.files.length, 1); await scene.sweep(); assert.equal(readdirSync(none.root).length, 1, "looked at just now");
  rmSync(none.wt, { recursive: true }); await scene.sweep(); assert.deepEqual(readdirSync(none.root), [], "the working tree is gone, and its copies with it");
});
test("clients hear of a change only while somebody looks, and only of a real one", async t => {
  const w = await world(t, { "a.txt": "a\n", ".gitignore": "built/\n" }), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event));
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms)), changes = () => heard.filter(e => e.what.includes("changes")).length;
  w.put("a.txt", "nobody looks\n"); await pause(700); assert.equal(heard.length, 0);
  await w.get("changes"); await pause(400); heard.length = 0; w.put("built/out.js", "x"); w.put("a.txt", "nobody looks\n"); await pause(1_500); assert.equal(changes(), 0, "ignored, and written with what it had");
  w.put("a.txt", "a change\n"); for (let i = 0; i < 40 && !changes(); i++) await pause(100); assert.deepEqual(heard[0], { projectId, sessionId: own, what: ["changes", "files"] });
});
test("what is written while a comparison is under way is not lost", async t => {
  const w = await world(t), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event)); await w.get("changes");
  type View = { snapshot(): Promise<{ tree: string }> }; type Look = (work: (view: View) => Promise<unknown>) => Promise<unknown>;
  const { shadow } = (w.state.scene as unknown as { places: Map<string, { shadow: { look: Look } }> }).places.get(w.wt)!, look = shadow.look.bind(shadow) as Look;
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms)); let slow = true, first = "";
  // The copy is taken, then the file is written again, and the system has told of it before the comparison is done.
  shadow.look = work => look(async view => { const read = view.snapshot.bind(view); view.snapshot = async () => { const now = await read(); if (slow) { slow = false; first = now.tree; w.put("a.txt", "second\n"); await pause(1_000); } return now; }; return work(view); });
  w.put("a.txt", "first\n");
  for (let i = 0; i < 90 && heard.filter(e => e.what.includes("changes")).length < 2; i++) await pause(100);
  assert.equal(heard.filter(e => e.what.includes("changes")).length, 2, "told of both"); assert.notEqual((await w.get<SceneChanges>("changes")).body.tree, first);
});

test("two looking: a server that one reader finds first is still told to the other", async t => {
  const { spawn } = await import("node:child_process");
  const { createServer } = await import("node:net");
  const w = await world(t), heard: SceneChanged[] = []; w.state.scene.subscribe(event => heard.push(event));
  const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
  assert.deepEqual((await w.get<SceneProcesses>("processes")).body.services, [], "the first reader: nothing yet");
  const port = await new Promise<number>(done => { const s = createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => done(p)); }); });
  // A server in the working tree, not a child of this process (the service leaves its own children out).
  spawn("sh", ["-c", `${JSON.stringify(process.execPath)} -e "require('net').createServer().listen(${port},'127.0.0.1');setTimeout(()=>{},60000)" >/dev/null 2>&1 &`], { cwd: w.wt, stdio: "ignore" });
  t.after(() => { spawn("pkill", ["-f", `listen\\(${port},`]); });
  let found: SceneProcesses["services"] = [];
  for (let i = 0; i < 50 && !found.length; i++) { await pause(100); found = (await w.get<SceneProcesses>("processes")).body.services; }   // the second reader
  assert.equal(found[0]?.port, port, "the second reader finds it");
  assert.ok(heard.some(e => e.what.includes("processes")), "and the first is told to read again");
});

test("closed: no look at services is set again, not even by one under way when it closed", async t => {
  const w = await world(t), scene = w.state.scene as unknown as { looks: Map<string, { soon: number[]; soonTimer: NodeJS.Timeout | null }>; closed: boolean };
  w.state.scene.subscribe(() => {});
  await w.get("processes");
  const look = [...scene.looks.values()][0]!;
  await w.state.scene.terminalActive(projectId, own, "t", true);
  assert.ok(look.soonTimer, "looks are coming");
  w.state.scene.close();
  assert.equal(look.soonTimer, null);
  assert.deepEqual(look.soon, [], "nothing left to look at");
  (w.state.scene as unknown as { soonNext(l: unknown): void }).soonNext(look);          // a look that was under way finishes
  assert.equal(look.soonTimer, null, "and sets nothing");
});

test("a working tree that is gone has nothing running in it, also after a restart", async t => {
  const w = await world(t);
  await w.turn(() => w.put("a.txt", "changed\n"));
  w.restart(); rmSync(w.wt, { recursive: true, force: true });
  assert.deepEqual(await w.state.scene.leftRunning(projectId, own), []);
});
