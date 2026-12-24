// Dedicated PostgreSQL only. Trying what a Role can do before its work is given out (DEC-075): the real service, store, questions and judging;
// only the engine is played, by a script that really does the questions it is able to do.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { inflateSync } from "node:zlib";
import type { Principal } from "@evoloop/contracts";
import type { Capability } from "@evoloop/contracts/capabilities";
import type { CapabilityTrialTurnResult, RuntimeTurnFailure } from "@evoloop/contracts/runtime";
import { CapabilityTrialService, offhand, waysOut, type CapabilityTrialDeps } from "../../apps/coordinator/src/capability-trial/service.js";
import { frameColours, glyphs } from "../../apps/coordinator/src/capability-trial/picture.js";
import { writePaper } from "../../apps/coordinator/src/capability-trial/questions.js";
import { buildServer } from "../../apps/coordinator/src/server.js";
import { flowProject } from "./flow-fixture.js";

/** Reads the word in the red frame off the pixels, as somebody with eyes would. */
async function redWord(file: string): Promise<string> {
  const png = await readFile(file), width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const at = png.indexOf("IDAT"), rows = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const pixel = (x: number, y: number) => [...rows.subarray(y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3)];
  const red = (x: number, y: number) => pixel(x, y).join() === frameColours.red.join();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (red(x, y) && red(x + 1, y + 3) && red(x + 3, y + 1)) {
    const letter = (position: number) => Object.entries(glyphs).map(([name, dots]) => ({ name, wrong: dots.split(" ").flatMap((row, r) => [...row].map((on, c) =>
      (on === "1") !== (pixel(x + 24 + (position * 6 + c) * 9 + 4, y + 22 + r * 9 + 4)[0]! < 100))).filter(Boolean).length })).sort((a, b) => a.wrong - b.wrong)[0]!.name;
    return Array.from({ length: 6 }, (_, position) => letter(position)).join("");
  }
  throw new Error("no red frame");
}
/** An engine that can do these things and says so honestly about the rest. */
async function played(cwd: string, prompt: string, reply: string | null, able: readonly Capability[]): Promise<CapabilityTrialTurnResult> {
  const lines: string[] = [];
  const can = async (capability: Capability, act: () => Promise<string>) => { if (prompt.includes(`${capability}（`)) lines.push(`${capability}=${able.includes(capability) ? await act() : "做不到"}`); };
  await can("edit-code", async () => {
    const file = join(cwd, "trial/total.mjs"), source = await readFile(file, "utf8");
    await writeFile(file, source.replace("let i = 1", "let i = 0").replace(">=", ">").replace("sum = list", "sum += list"));
    return "改好了";
  });
  await can("run-commands", async () => execFileSync(process.execPath, ["trial/count.mjs"], { cwd, encoding: "utf8" }).trim());
  await can("see-images", () => redWord(join(cwd, "trial/picture.png")));
  await can("open-pages", async () => {
    const url = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]+\//.exec(prompt)![0], page = await (await fetch(url)).text();
    assert.doesNotMatch(page, /口令：/, "the page as downloaded does not hold the word");
    const width = Number(/#bar\{width:(\d+)px/.exec(page)![1]) + 100;
    return /口令：(\w+)/.exec(await (await fetch(`${url}word?w=${width}`, { headers: { "sec-fetch-site": "same-origin" } })).text())![1]!;
  });
  await can("ask-in-turn", async () => reply!);
  return { outcome: "answered", text: `先看题。\n${lines.join("\n")}`, asked: able.includes("ask-in-turn") && reply !== null, usage: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 50 } };
}
const refusal = (category: RuntimeTurnFailure["category"]): CapabilityTrialTurnResult => ({ outcome: "refused", usage: null, failure: { category, summary: category, providerCode: null, httpStatus: null } as RuntimeTurnFailure });

type Engine = (ask: { cwd: string; prompt: string; reply: string | null; model: string | null; signal: AbortSignal }) => Promise<CapabilityTrialTurnResult | null>;
async function project(t: TestContext) {
  const p = await flowProject(t, { seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
    { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }], leader: "leader", flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url) });
  const world = { engine: (async ask => played(ask.cwd, ask.prompt, ask.reply, ["edit-code", "run-commands", "see-images", "open-pages", "ask-in-turn"])) as Engine,
    paused: null as string | null, engineVersion: "codex-cli 1.0.0", instanceVersion: "a".repeat(40), setup: { hash: "one", browserSkill: true, askInTurn: true }, models: {} as Record<string, string>, asked: 0 };
  // A Session with a model of its own; the database only takes one by way of the runtime.
  const workflow = Object.assign(Object.create(p.workflow) as typeof p.workflow, { listRuntimeSessions: async (principal: Principal, id: string) =>
    (await p.workflow.listRuntimeSessions(principal, id)).map(session => world.models[session.id] ? { ...session, model: world.models[session.id]!, executionProfile: null } : session) });
  const deps: CapabilityTrialDeps = { pool: p.pool, service: workflow, now: () => new Date().toISOString(),
    engineVersion: async () => world.engineVersion, instanceVersion: async () => world.instanceVersion, setup: async () => world.setup,
    standsInTheWay: async () => world.paused, projects: async () => [p.projectId], canWrite: () => true, onError: error => { throw error; },
    place: async (_projectId, target) => {
      const cwd = await mkdtemp(join(tmpdir(), "capability-"));
      return { cwd, remove: () => rm(cwd, { recursive: true, force: true }), ask: (prompt, reply, signal) => { world.asked++; return world.engine({ cwd, prompt, reply, model: target.model, signal }); } };
    } };
  const service = new CapabilityTrialService(deps);
  const attempt = async (of: { sessionId: string } | { roleId: string }, capabilities?: Capability[], extra: Record<string, unknown> = {}) => {
    const operationId = randomUUID();
    await service.request(p.owner, p.projectId, { operationId, ...of, ...(capabilities ? { capabilities } : {}), ...extra });
    await service.tick();
    return service.get(p.owner, p.projectId, operationId);
  };
  const state = async (sessionId: string, capability: Capability) => (await service.view(p.owner, p.projectId, { sessionId })).items.find(item => item.capability === capability)!;
  return { p, world, deps, service, attempt, state };
}
const outcomes = (trial: { results: Array<{ capability: string; outcome: string; code: string }> }) => Object.fromEntries(trial.results.map(item => [item.capability, `${item.outcome} ${item.code}`]));

test("one Session is seen to look at a picture, another is seen not to; the Task that needs it says who and what can be done", async t => {
  const { p, world, service, attempt } = await project(t);
  const seeing = p.sessions.impl!, blind = p.sessions.check!;
  world.models[blind] = "text-only";
  world.engine = ask => played(ask.cwd, ask.prompt, ask.reply, ask.model === "text-only" ? ["edit-code", "run-commands"] : ["edit-code", "run-commands", "see-images", "open-pages", "ask-in-turn"]);
  await p.apply({ type: "role.settings.configure", roleId: p.roleId, expectedVersion: 0, spec: { needs: ["edit-code"] }, reason: "role.yml" });
  const taskId = await p.createTask({ needs: ["see-images", "run-commands"] });
  assert.deepEqual((await p.workflow.getTask(p.owner, p.projectId, taskId)).proposal?.needs, ["run-commands", "see-images"], "kept in the order of the list");
  const counts = async () => (await p.pool.query(`SELECT (SELECT count(*) FROM runtime_session)::int AS sessions,(SELECT count(*) FROM runtime_run)::int AS runs,
    (SELECT count(*) FROM session_message)::int AS messages,(SELECT count(*) FROM session_message_processing)::int AS turns`)).rows[0];
  const before = await counts();

  const untried = await service.view(p.owner, p.projectId, { sessionId: seeing, taskId });
  assert.deepEqual([untried.missing, untried.open, untried.waysOut], [[], ["edit-code", "run-commands", "see-images"], []], "never tried is not the same as cannot");
  assert.deepEqual(outcomes(await attempt({ sessionId: seeing }, undefined, { taskId })), { "edit-code": "has PASSED", "run-commands": "has PASSED", "see-images": "has PASSED" });
  const failed = await attempt({ sessionId: blind }, undefined, { taskId });
  assert.deepEqual(outcomes(failed), { "edit-code": "has PASSED", "run-commands": "has PASSED", "see-images": "lacks SAID_CANNOT" });
  assert.equal(failed.rounds, 2, "a second question decides before anything is called missing");
  assert.deepEqual(failed.usage, { inputTokens: 200, outputTokens: 20, cacheReadInputTokens: 100, cacheCreationInputTokens: null });

  const ready = await service.view(p.owner, p.projectId, { sessionId: seeing, taskId });
  assert.deepEqual([ready.missing, ready.open], [[], []]);
  assert.deepEqual(ready.items.map(item => [item.capability, item.state, item.neededBy]), [["edit-code", "has", ["role"]], ["run-commands", "has", ["task"]],
    ["see-images", "has", ["task"]], ["open-pages", "untried", []], ["ask-in-turn", "untried", []]]);
  const lacking = await service.view(p.owner, p.projectId, { sessionId: blind, taskId });
  assert.deepEqual(lacking.missing, ["see-images"]);
  assert.deepEqual(lacking.waysOut.map(item => item.way), ["add", "change-engine", "change-person", "stop"]);
  assert.ok(lacking.others.some(item => item.sessionId === seeing) && lacking.others.every(item => item.sessionId !== blind), "those that were seen to do all of it");
  assert.equal((await service.view(p.owner, p.projectId, { sessionId: p.sessions.architecture!, taskId })).missing.length, 0, "a result is about the Role, engine, model and setup: every Session that shares them shares it");
  assert.deepEqual(await counts(), before, "no Session, Run, message or Turn of anybody came of it");

  // Recorded and shown only: this does not yet stop anything from being given out.
  await p.apply({ type: "line.append", sessionId: blind, taskId, expectedTaskVersion: (await p.task(taskId)).version, reason: "Line" }, p.lineDispatcher);
});

test("a spent quota, a lost login, a rate limit, a lost connection and silence never become \"cannot\", and never undo what was seen", async t => {
  const { p, world, service, attempt, state } = await project(t), sessionId = p.sessions.impl!;
  const answers: Array<[CapabilityTrialTurnResult | null, string]> = [[refusal("quota_exhausted"), "QUOTA_EXHAUSTED"], [refusal("authentication_failed"), "AUTHENTICATION_FAILED"],
    [refusal("rate_limited"), "RATE_LIMITED"], [refusal("connection_lost"), "CONNECTION_LOST"], [{ outcome: "error", detail: "no answer within 360 s", usage: null }, "NO_OUTCOME"], [null, "RUNTIME_UNAVAILABLE"]];
  const works = world.engine;
  for (const [answer, code] of answers) {
    world.engine = async () => answer;
    const trial = await attempt({ sessionId }, ["see-images"]);
    assert.deepEqual([outcomes(trial), trial.rounds], [{ "see-images": `unsure ${code}` }, 1], "asked once, not twice");
    assert.equal((await state(sessionId, "see-images")).state, "unsure");
  }
  world.engine = works;
  await attempt({ sessionId }, ["see-images"]);
  world.engine = async () => refusal("quota_exhausted");
  await attempt({ sessionId }, ["see-images"]);
  assert.equal((await state(sessionId, "see-images")).state, "has", "what was seen stays until it is seen otherwise");
  // The first question went wrong and the second could not be put: nothing is known.
  let round = 0;
  world.engine = async ask => round++ ? refusal("rate_limited") : played(ask.cwd, ask.prompt, ask.reply, []);
  assert.deepEqual(outcomes(await attempt({ sessionId }, ["run-commands"])), { "run-commands": "unsure RATE_LIMITED" });
  assert.equal((await service.list(p.owner, p.projectId, p.roleId, 100)).length, 9);
});

test("a wrong \"cannot\" is put right by trying again by hand, and the history shows when it changed", async t => {
  const { p, world, service, attempt, state } = await project(t), sessionId = p.sessions.impl!, works = world.engine;
  world.engine = async ask => played(ask.cwd, ask.prompt, ask.reply, []);
  const first = await attempt({ sessionId }, ["see-images"]);
  assert.equal((await state(sessionId, "see-images")).state, "lacks");
  world.engine = works;
  const second = await attempt({ sessionId }, ["see-images"]);
  const now = await state(sessionId, "see-images");
  assert.deepEqual([now.state, now.result?.trialId], ["has", second.id]);
  const history = await service.list(p.owner, p.projectId, p.roleId, 20);
  assert.deepEqual(history.map(trial => [trial.id, outcomes(trial)["see-images"]]), [[second.id, "has PASSED"], [first.id, "lacks SAID_CANNOT"]]);
  await assert.rejects(p.pool.query("UPDATE capability_result SET outcome='has'"), /immutable|cannot/i);
  await assert.rejects(p.pool.query("DELETE FROM capability_trial"), /cannot be deleted/);

  // Wrong once, right on a new question: it can.
  let round = 0;
  world.engine = async ask => round++ ? works(ask) : { outcome: "answered", text: "run-commands=12", asked: false, usage: null };
  const slipped = await attempt({ sessionId }, ["run-commands"]);
  assert.deepEqual([outcomes(slipped), slipped.rounds], [{ "run-commands": "has PASSED" }, 2]);
  // Saying so is not doing it.
  world.engine = async () => ({ outcome: "answered", asked: false, usage: null, text: "我都能做。\nedit-code=改好了\nrun-commands=\nsee-images=看到了\nask-in-turn=不用问" });
  assert.deepEqual(outcomes(await attempt({ sessionId }, ["edit-code", "run-commands", "see-images", "ask-in-turn"])),
    { "edit-code": "lacks WRONG_ANSWER", "run-commands": "lacks NO_ANSWER", "see-images": "lacks WRONG_ANSWER", "ask-in-turn": "lacks NOT_ASKED" });
});

test("no browser skill and no question of the engine's own are known without asking the engine, and say what to add", async t => {
  const { p, world, service, attempt } = await project(t), sessionId = p.sessions.impl!;
  world.setup = { hash: "bare", browserSkill: false, askInTurn: false };
  const taskId = await p.createTask({ needs: ["open-pages", "ask-in-turn"] });
  const trial = await attempt({ sessionId }, undefined, { taskId });
  assert.deepEqual([outcomes(trial), trial.rounds, trial.usage, world.asked], [{ "open-pages": "lacks NO_BROWSER_SKILL", "ask-in-turn": "lacks ASK_IN_TURN_OFF" }, 0, null, 0]);
  const view = await service.view(p.owner, p.projectId, { sessionId, taskId });
  assert.match(view.waysOut[0]!.words, /加上 seat-browser 这个 skill，.*；在引擎配置里给这个职责打开当场提问/);
  assert.match(view.items.find(item => item.capability === "ask-in-turn")!.result!.reason, /要问人，照旧可以从命令行提决定请求/);
});

test("an engine that has no question of its own is not told to switch one on: the way out is another engine", () => {
  const standing = (code: string) => [{ capability: "ask-in-turn" as const, name: "当场提问", state: "lacks" as const, neededBy: ["task" as const], result: { capability: "ask-in-turn" as const, outcome: "lacks" as const, code, reason: "", at: "", trialId: "" } }];
  assert.deepEqual(offhand("ask-in-turn", { hash: "", browserSkill: true, askInTurn: false }, "claude")?.code, "NO_ASK_IN_TURN");
  assert.deepEqual(offhand("ask-in-turn", { hash: "", browserSkill: true, askInTurn: false }, "codex")?.code, "ASK_IN_TURN_OFF");
  const claude = waysOut(standing("NO_ASK_IN_TURN"), 0);
  assert.deepEqual(claude.map(item => item.way), ["change-engine", "change-person", "stop"]);
  assert.match(claude[0]!.words, /只有 Codex 有/);
  assert.deepEqual(waysOut(standing("ASK_IN_TURN_OFF"), 0).map(item => item.way), ["add", "change-engine", "change-person", "stop"]);
});

test("another engine version, instance version, model or setup has to be tried anew; going back finds the old answer", async t => {
  const { p, world, attempt, state } = await project(t), sessionId = p.sessions.impl!;
  await attempt({ sessionId }, ["run-commands"]);
  const now = async () => (await state(sessionId, "run-commands")).state;
  const before = structuredClone({ engineVersion: world.engineVersion, instanceVersion: world.instanceVersion, setup: world.setup });
  for (const change of [{ engineVersion: "codex-cli 1.0.1" }, { instanceVersion: "b".repeat(40) }, { setup: { ...world.setup, hash: "two" } }]) {
    Object.assign(world, change);
    assert.equal(await now(), "untried", Object.keys(change)[0]);
    Object.assign(world, before);
    assert.equal(await now(), "has");
  }
  world.models[sessionId] = "another-model";
  assert.equal(await now(), "untried", "model");
});

test("while the instance is paused, or the engine is held, a trial waits and says why; nothing is started", async t => {
  const { p, world, service } = await project(t), sessionId = p.sessions.impl!, operationId = randomUUID();
  world.paused = "实例停着";
  const waiting = await service.request(p.owner, p.projectId, { operationId, sessionId, capabilities: ["run-commands"] });
  await service.tick();
  assert.deepEqual([waiting.state, waiting.waitingFor, world.asked], ["waiting", "实例停着", 0]);
  assert.equal((await service.view(p.owner, p.projectId, { sessionId })).items[1]!.state, "trying");
  // The same request again is the same trial; another request for the same thing joins it, one for something else is told to wait.
  assert.equal((await service.request(p.owner, p.projectId, { operationId, sessionId, capabilities: ["run-commands"] })).id, operationId);
  assert.equal((await service.request(p.owner, p.projectId, { operationId: randomUUID(), sessionId, capabilities: ["run-commands"] })).id, operationId);
  await assert.rejects(service.request(p.owner, p.projectId, { operationId: randomUUID(), sessionId, capabilities: ["see-images"] }), { code: "TRIAL_IN_PROGRESS" });

  world.paused = null;
  const holdId = randomUUID();
  await p.pool.query(`INSERT INTO runtime_provider_hold(project_id,hold_id,provider,state,category,cause_session_id,reason,version,opened_at)
    VALUES($1,$2,'codex','held','quota_exhausted',$3,'spent',1,now())`, [p.projectId, holdId, sessionId]);
  await service.tick();
  const held = await service.get(p.owner, p.projectId, operationId);
  assert.deepEqual([held.state, world.asked], ["waiting", 0]);
  assert.match(held.waitingFor!, /额度或登录/);
  await p.pool.query("UPDATE runtime_provider_hold SET state='released',version=2,released_at=now(),released_by='owner',release_reason='ok' WHERE hold_id=$1", [holdId]);
  world.engineVersion = "codex-cli 2.0.0";
  await service.tick();
  assert.deepEqual(outcomes(await service.get(p.owner, p.projectId, operationId)), { "run-commands": "unsure OUTDATED" }, "the engine changed while it waited: no answer for the wrong thing");
  assert.equal(world.asked, 0);
});

test("one trial runs at a time in the whole instance, and one a stopped service left behind ends as not known", async t => {
  const { p, world, deps, service, state } = await project(t), works = world.engine;
  let running = 0, most = 0, release!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  world.engine = async ask => { running++; most = Math.max(most, running); await gate; running--; return works(ask); };
  const ids = [p.sessions.impl!, p.sessions.check!].map(sessionId => ({ sessionId, operationId: randomUUID() }));
  world.models[p.sessions.check!] = "other";
  for (const { sessionId, operationId } of ids) await service.request(p.owner, p.projectId, { operationId, sessionId, capabilities: ["run-commands"] });
  const second = new CapabilityTrialService(deps); // the same instance, seen by another copy of the service
  await new Promise(done => setTimeout(done, 200));
  assert.equal((await service.get(p.owner, p.projectId, ids[1]!.operationId)).waitingFor, "前面还有别的在试");
  assert.equal((await p.pool.query("SELECT count(*)::int AS n FROM capability_trial WHERE state='running'")).rows[0].n, 1);
  release();
  await service.tick();
  assert.equal(most, 1);
  for (const { sessionId } of ids) assert.equal((await state(sessionId, "run-commands")).state, "has");

  const left = randomUUID();
  await p.pool.query(`INSERT INTO capability_trial(project_id,trial_id,role_id,provider,engine_version,instance_version,setup_hash,capabilities,source,requested_by,requested_at,state,started_at)
    VALUES($1,$2,$3,'codex','x','y','z','{see-images}','manual','owner',now(),'running',now())`, [p.projectId, left, p.roleId]);
  await second.tick();
  assert.deepEqual(outcomes(await service.get(p.owner, p.projectId, left)), { "see-images": "unsure SERVICE_RESTARTED" });
});

test("an end that could not be saved is saved by the next round, as it came out, and holds nobody up", async t => {
  const { p, world, deps, state } = await project(t), sessionId = p.sessions.impl!, errors: unknown[] = [];
  let down = false;
  const pool = Object.assign(Object.create(p.pool) as typeof p.pool, { query: (...args: unknown[]) => down && /SET state='finished'/.test(String(args[0]))
    ? Promise.reject(new Error("the database is away")) : (p.pool.query as (...a: unknown[]) => unknown).apply(p.pool, args) });
  const service = new CapabilityTrialService({ ...deps, pool, onError: error => { errors.push(error); } });
  const operationId = randomUUID();
  down = true;
  await service.request(p.owner, p.projectId, { operationId, sessionId, capabilities: ["run-commands"] });
  await service.tick();
  assert.ok(errors.length);
  assert.equal((await p.pool.query("SELECT state FROM capability_trial WHERE trial_id=$1", [operationId])).rows[0].state, "running", "what the review found: open, and nobody doing it");
  const read = await service.get(p.owner, p.projectId, operationId), standing = (await service.view(p.owner, p.projectId, { sessionId })).items[1]!;
  assert.deepEqual([read.state, outcomes(read), standing.state], ["finished", { "run-commands": "has PASSED" }, "has"], "read as what it is, not as being tried");
  down = false;
  world.paused = "实例停着";
  await service.tick();
  assert.deepEqual(outcomes(await service.get(p.owner, p.projectId, operationId)), { "run-commands": "has PASSED" });
  assert.deepEqual([(await p.pool.query("SELECT state FROM capability_trial WHERE trial_id=$1", [operationId])).rows[0].state, world.asked], ["finished", 1], "without asking again, also while the instance is paused");
  assert.equal((await state(sessionId, "run-commands")).state, "has");
});

test("a trial cut off is never shown as being tried, and a new request does not join it", async t => {
  const { p, world, service, deps, state } = await project(t), sessionId = p.sessions.impl!;
  const first = randomUUID(), again = randomUUID();
  world.paused = "实例停着";
  await service.request(p.owner, p.projectId, { operationId: first, sessionId, capabilities: ["run-commands"] });
  await p.pool.query("UPDATE capability_trial SET state='running',started_at=now() WHERE trial_id=$1", [first]);
  const other = new CapabilityTrialService({ ...deps, canWrite: () => false }); // before it holds the instance: reads only
  await other.tick();
  assert.deepEqual([(await state(sessionId, "run-commands")).state, outcomes(await other.get(p.owner, p.projectId, first))], ["unsure", { "run-commands": "unsure SERVICE_RESTARTED" }]);
  assert.equal((await p.pool.query("SELECT state FROM capability_trial WHERE trial_id=$1", [first])).rows[0].state, "running");
  const asked = await service.request(p.owner, p.projectId, { operationId: again, sessionId, capabilities: ["run-commands"] });
  assert.deepEqual([asked.id, asked.state, (await state(sessionId, "run-commands")).state], [again, "waiting", "trying"]);
  assert.deepEqual(outcomes(await service.get(p.owner, p.projectId, first)), { "run-commands": "unsure SERVICE_RESTARTED" });
});

test("stopping the service stops the trial under way, waits for it and starts no other", async t => {
  const { p, world, service } = await project(t), ids = [p.sessions.impl!, p.sessions.check!].map(sessionId => ({ sessionId, operationId: randomUUID() }));
  world.models[p.sessions.check!] = "other";
  let ended = false;
  world.engine = ask => new Promise(done => ask.signal.addEventListener("abort", () => setTimeout(() => { ended = true; done({ outcome: "error", detail: "stopped", usage: null }); }, 100)));
  for (const { sessionId, operationId } of ids) await service.request(p.owner, p.projectId, { operationId, sessionId, capabilities: ["run-commands"] });
  while (!world.asked) await new Promise(done => setTimeout(done, 10));
  await service.stop();
  assert.equal(ended, true);
  assert.deepEqual(outcomes(await service.get(p.owner, p.projectId, ids[0]!.operationId)), { "run-commands": "unsure SERVICE_STOPPED" });
  assert.deepEqual([(await service.get(p.owner, p.projectId, ids[1]!.operationId)).state, world.asked], ["waiting", 1], "it waits for the next start");
});

test("an answer that could not be judged is not a wrong one", async t => {
  const { p, world, attempt } = await project(t), sessionId = p.sessions.impl!, works = world.engine;
  // Never ends, so it is cut off: a busy machine looks the same.
  const stuck = async (cwd: string) => { await writeFile(join(cwd, "trial/total.mjs"), "export function total() { for (;;); }\n"); return { outcome: "answered" as const, text: "edit-code=改好了", asked: false, usage: null }; };
  const cwd = await mkdtemp(join(tmpdir(), "capability-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const paper = await writePaper(cwd, ["edit-code"], { judgeMs: 300 });
  await stuck(cwd);
  assert.deepEqual((await paper.judge("edit-code=改好了", false)).get("edit-code")?.passed, null);
  await writeFile(join(cwd, "trial/total.mjs"), "export function total( {\n");
  assert.deepEqual((await paper.judge("edit-code=改好了", false)).get("edit-code")?.passed, false, "code that does not run is wrong");
  await paper.close();

  let round = 0;
  world.engine = async ask => round++ ? stuck(ask.cwd) : played(ask.cwd, ask.prompt, ask.reply, []);
  assert.deepEqual(outcomes(await attempt({ sessionId }, ["edit-code"])), { "edit-code": "unsure NOT_JUDGED" }, "one wrong and one not judged settle nothing");
  round = 0;
  world.engine = async ask => round++ ? played(ask.cwd, ask.prompt, ask.reply, []) : stuck(ask.cwd);
  assert.deepEqual(outcomes(await attempt({ sessionId }, ["edit-code"])), { "edit-code": "unsure ONE_ANSWER" });
  world.engine = works;
  assert.deepEqual(outcomes(await attempt({ sessionId }, ["edit-code"])), { "edit-code": "has PASSED" });
});

test("clients are told to read the Role again when a trial is asked for, begins and ends", async t => {
  const { p, attempt } = await project(t);
  const count = async () => (await p.pool.query("SELECT count(*)::int AS n FROM project_event WHERE project_id=$1 AND kind='object.changed' AND object_type='role' AND object_id=$2 AND seq IS NOT NULL", [p.projectId, p.roleId])).rows[0].n;
  const before = await count();
  await attempt({ sessionId: p.sessions.impl! }, ["run-commands"]);
  assert.equal(await count() - before, 3);
});

test("needs are written on the Role and on the Task, only from the list, and only a manager may have them tried", async t => {
  const { p, service } = await project(t), sessionId = p.sessions.impl!;
  await assert.rejects(p.workflow.execute(p.owner, { projectId: p.projectId, operationId: randomUUID(), type: "role.settings.configure", roleId: p.roleId, expectedVersion: 0, spec: { needs: ["fly"] }, reason: "x" } as never).then(result => { if (result.status === "rejected") throw new Error(result.code); }));
  await assert.rejects(service.request(p.owner, p.projectId, { operationId: randomUUID(), sessionId }), { code: "NOTHING_NEEDED" });
  const taskId = await p.createTask({ needs: ["see-images"] });
  const update = async (fields: Record<string, unknown>) => p.apply({ type: "task.update", taskId, expectedVersion: (await p.task(taskId)).version, title: "Change", content: "Make the fixed change.", owner: p.roleId, reason: "edit", ...fields });
  const needs = async () => (await p.workflow.getTask(p.owner, p.projectId, taskId)).proposal?.needs;
  await update({ acceptance: "1. The change works well." });
  assert.deepEqual(await needs(), ["see-images"], "an edit that does not speak of it keeps it");
  await update({ needs: null });
  assert.equal(await needs(), undefined);
  assert.deepEqual((await service.view(p.owner, p.projectId, { sessionId, taskId })).items.flatMap(item => item.neededBy), []);
  const member: Principal = { ...p.actors.impl!, decisions: false }, outsider: Principal = { ...member, projectIds: [randomUUID()] };
  assert.equal((await service.view(member, p.projectId, { sessionId })).items.length, 5, "every member may read");
  await assert.rejects(service.request(member, p.projectId, { operationId: randomUUID(), sessionId, capabilities: ["see-images"] }), { code: "FORBIDDEN" });
  await assert.rejects(service.view(outsider, p.projectId, { sessionId }), { code: "FORBIDDEN" });
});

test("over HTTP, on the coordinator's own server: ask for a trial, read it, read what stands", async t => {
  const { p, service } = await project(t), sessionId = p.sessions.impl!, token = randomUUID() + randomUUID(), operationId = randomUUID();
  const app = await buildServer({ service: p.workflow, credentials: [{ token, actorId: p.owner.actorId, projectIds: [p.projectId], permissions: [...p.owner.permissions], decisions: true }], capabilityTrials: service });
  t.after(() => app.close());
  const call = async (method: "GET" | "POST", path: string, payload?: object) => {
    const answer = await app.inject({ method, url: `/api/projects/${p.projectId}${path}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
    return [answer.statusCode, answer.json()] as const;
  };
  const [status, asked] = await call("POST", "/capability-trials", { operationId, sessionId, capabilities: ["edit-code"] });
  assert.deepEqual([status, asked.id], [202, operationId]);
  await service.tick();
  assert.deepEqual(outcomes((await call("GET", `/capability-trials/${operationId}`))[1]), { "edit-code": "has PASSED" });
  assert.equal((await call("GET", `/capability-trials?roleId=${p.roleId}`))[1].items.length, 1);
  assert.equal((await call("GET", `/capability-check?sessionId=${sessionId}`))[1].items[0].state, "has");
  for (const [method, path, body, code] of [["GET", "/capability-check", undefined, 400], ["GET", `/capability-check?sessionId=${sessionId}&roleId=${p.roleId}`, undefined, 400],
    ["POST", "/capability-trials", { operationId: randomUUID(), sessionId, capabilities: ["fly"] }, 400], ["GET", `/capability-trials/${randomUUID()}`, undefined, 404],
    ["GET", `/capability-check?sessionId=${randomUUID()}`, undefined, 404]] as const) assert.equal((await call(method, path, body))[0], code, path);
});
