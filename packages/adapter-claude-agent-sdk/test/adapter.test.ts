import test from "node:test";
import assert from "node:assert/strict";
import { ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuntimeLocalBusyError, RuntimeNotSentError, RuntimeProtocolError, type RuntimeBinding, type RuntimeSessionSpec, type RuntimeSkillPlan,
  type RuntimeTurn } from "@evoloop/contracts/runtime";
import { CLAUDE_BUILTIN_PLUGIN_SKILLS, ClaudeAgentSdkAdapter, TurnLedger, skillPlanHash, skillPluginManifest,
  type ClaudeAgentSdkAdapterOptions } from "../src/index.js";

const fake = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));
const marker = (operationId: string) => `[evoloop-run-operation:${operationId}]`;

async function setup(mode = "ok", extra: Partial<ClaudeAgentSdkAdapterOptions> = {}) {
  const root = await mkdtemp(join(tmpdir(), "evoloop-claude-"));
  const configDir = join(root, "config"), cwd = join(root, "work"), log = join(root, "fake.log");
  await mkdir(cwd);
  const environment = { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_CLAUDE_MODE: mode, FAKE_CLAUDE_LOG: log,
    SECRET_TOKEN: "do-not-pass", DATABASE_URL: "postgres://user:password@localhost/db", NODE_OPTIONS: "--inspect",
    CLAUDE_CODE_MAX_RETRIES: "2" };
  const options: ClaudeAgentSdkAdapterOptions = { configDir, executable: fake, environment,
    envPassthrough: ["FAKE_CLAUDE_MODE", "FAKE_CLAUDE_LOG"], verifyBinding: async () => true, startTimeoutMs: 15_000, ...extra };
  const adapter = new ClaudeAgentSdkAdapter(options);
  await adapter.open();
  const spec: RuntimeSessionSpec = { actorId: "maintainer", sessionId: randomUUID(), roleId: "builder", projectId: randomUUID(), cwd,
    authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" };
  const launches = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as { pid: number; argv: string[]; envKeys: string[]; configDir: string; disableMemory: string | null; evoloopSessionId: string | null;
      clientApp: string | null; claudeAiConnectors: string | null; dateOffset?: string });
  return { root, configDir, cwd, options, adapter, spec, launches,
    cleanup: async () => { await adapter.close(); await rm(root, { recursive: true, force: true }); } };
}

async function settled(adapter: ClaudeAgentSdkAdapter, binding: RuntimeBinding, turnId: string): Promise<RuntimeTurn> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const turn = (await adapter.listTurns(binding)).data.find(candidate => candidate.id === turnId);
    if (turn && ["completed", "failed", "interrupted"].includes(turn.status) && turn.completedAtUtc) return turn;
    if (Date.now() > deadline) throw new Error(`Turn ${turnId} did not settle: ${JSON.stringify(turn)}`);
    await new Promise(resolveWait => setTimeout(resolveWait, 25));
  }
}

const running = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

const deadPid = (): Promise<number> => new Promise((resolvePid, reject) => {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  child.on("error", reject);
  child.on("exit", () => resolvePid(child.pid!));
});

test("a Turn runs in its own process under the fixed session and settles from the result", async () => {
  const h = await setup();
  try {
    const binding = await h.adapter.create(h.spec);
    assert.equal(binding.owner, "evoloop-claude-agent-sdk");
    assert.equal(binding.nativeThreadId, binding.nativeSessionId);
    assert.equal(binding.observedModel, null);
    const first = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(first)}\nDo the task`, first);
    assert.equal(started.status, "inProgress");
    const turn = await settled(h.adapter, binding, started.id);
    assert.equal(turn.status, "completed");
    assert.deepEqual(turn.usage, { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 2, cacheCreationInputTokens: 0 });
    assert.equal(turn.costUsd, 0.01);
    const items = (await h.adapter.listItems(binding, started.id)).data as Array<Record<string, unknown>>;
    assert.equal(items[0]!.type, "userMessage");
    assert.match(JSON.stringify(items[0]), new RegExp(first));
    assert.ok(items.some(item => item.type === "agentMessage" && item.phase === "commentary"));
    const tool = items.find(item => item.type === "toolCall");
    assert.equal(tool?.name, "Read");
    assert.doesNotMatch(JSON.stringify(items), /secret\.txt/, "tool input is never recorded");
    assert.equal(items.at(-1)!.phase, "final_answer");

    const second = randomUUID();
    const next = await h.adapter.startTurn(binding, `${marker(second)}\nContinue`, second);
    const nextTurn = await settled(h.adapter, binding, next.id);
    assert.equal(nextTurn.status, "completed");
    assert.equal(nextTurn.costUsd, 0.01, "cumulative session total is differenced per Turn");
    assert.deepEqual((await h.adapter.listTurns(binding)).data.map(entry => entry.id), [next.id, started.id], "newest first");

    const [launchA, launchB] = await h.launches();
    assert.ok(launchA && launchB);
    assert.match(launchA.argv.join(" "), new RegExp(`--session-id[= ]${binding.nativeSessionId}`));
    assert.match(launchB.argv.join(" "), new RegExp(`--resume[= ]${binding.nativeSessionId}`));
    for (const launch of [launchA, launchB]) {
      const argv = launch.argv.join(" ");
      assert.match(argv, /--setting-sources[= ]project/);
      assert.match(argv, /bypassPermissions/);
      assert.match(argv, /--allow-dangerously-skip-permissions/);
      assert.match(argv, /AskUserQuestion/);
      assert.match(argv, /SendMessage/, "the native peer-message tool is disallowed");
      assert.match(argv, /--settings[= ]\{"crossSessionInbound":"refuse","disableClaudeAiConnectors":true\}/,
        "native peer messages are refused and account connectors stay off");
      assert.equal(launch.configDir, h.configDir);
      assert.equal(launch.claudeAiConnectors, "false", "the environment repeats the connector switch");
      assert.equal(launch.disableMemory, "1");
      assert.equal(launch.clientApp, "evoloop/0.1.0");
      for (const name of ["SECRET_TOKEN", "DATABASE_URL", "NODE_OPTIONS"]) assert.ok(!launch.envKeys.includes(name), `${name} must not reach Claude`);
      assert.ok(launch.envKeys.includes("CLAUDE_CODE_MAX_RETRIES"), "the operator retry bound reaches Claude");
      assert.equal(launch.evoloopSessionId, h.spec.sessionId, "the commands of a Turn know their evoLoop Session (the CLI tells the server)");
    }
    await assert.rejects(h.adapter.startTurn(binding, `${marker(first)}\nAgain`, first), (error: Error) =>
      error instanceof RuntimeProtocolError && !(error instanceof RuntimeNotSentError) && /already attempted/.test(error.message));
  } finally { await h.cleanup(); }
});

test("failures are classified from the result without copying native text", async () => {
  for (const [mode, category, providerCode, httpStatus] of [
    ["budget", "budget_exceeded", "error_max_budget_usd", null],
    ["context", "context_window_exceeded", "prompt_too_long", null],
    ["auth", "authentication_failed", "authentication_failed", 401],
  ] as const) {
    const h = await setup(mode);
    try {
      const binding = await h.adapter.create(h.spec);
      const operationId = randomUUID();
      const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId);
      const turn = await settled(h.adapter, binding, started.id);
      assert.equal(turn.status, "failed", mode);
      assert.equal(turn.error?.category, category, mode);
      assert.equal(turn.error?.providerCode, providerCode, mode);
      assert.equal(turn.error?.httpStatus, httpStatus, mode);
      const recorded = JSON.stringify([turn, (await h.adapter.listItems(binding, started.id)).data]);
      assert.doesNotMatch(recorded, /\/private\//, `${mode}: native error text is never recorded`);
      if (mode === "budget") assert.equal(turn.costUsd, 0.5);
    } finally { await h.cleanup(); }
  }
});

test("an interrupt reaches the running Turn and the result settles it as interrupted", async () => {
  const h = await setup("hang");
  try {
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nLong task`, operationId);
    assert.equal((await h.adapter.listTurns(binding)).data[0]!.status, "inProgress");
    assert.equal(((await h.adapter.inspect(binding)) as { thread: { status: { type: string } } }).thread.status.type, "active");
    const other = randomUUID();
    await assert.rejects(h.adapter.startTurn(binding, `${marker(other)}\nSecond`, other), RuntimeNotSentError);
    await assert.rejects(h.adapter.archiveThread(binding), /running Turn/);
    await h.adapter.interruptTurn(binding, started.id);
    const turn = await settled(h.adapter, binding, started.id);
    assert.equal(turn.status, "interrupted");
    assert.equal(turn.error, undefined);
    // The ledger settles the Turn before the adapter releases the exited process. While it is still
    // held, interrupting a settled Turn is a deliberate no-op, so wait (bounded) for the release.
    const released = Date.now() + 5_000;
    for (;;) {
      const outcome = await h.adapter.interruptTurn(binding, started.id).then(() => "accepted", error => error);
      if (outcome !== "accepted") { assert.match(String((outcome as Error).message), /not running/); break; }
      assert.ok(Date.now() < released, "the settled Turn was never released by the adapter");
      await new Promise(resolveWait => setTimeout(resolveWait, 25));
    }
  } finally { await h.cleanup(); }
});

test("a start past the concurrent Turn limit is refused as locally busy and the same operation starts once a slot frees", async () => {
  const h = await setup("hang", { maxConcurrentTurns: 1 });
  try {
    const first = await h.adapter.create(h.spec);
    const second = await h.adapter.create({ ...h.spec, sessionId: randomUUID() });
    const firstOperation = randomUUID(), waiting = randomUUID();
    const started = await h.adapter.startTurn(first, `${marker(firstOperation)}\nLong task`, firstOperation);
    // Another Session's Turn: nothing is written and no attempt is recorded, so the caller may retry the same operation.
    for (let attempt = 0; attempt < 2; attempt += 1)
      await assert.rejects(h.adapter.startTurn(second, `${marker(waiting)}\nWaiting task`, waiting),
        (error: Error) => error instanceof RuntimeLocalBusyError && error instanceof RuntimeNotSentError && /concurrent Turn limit/.test(error.message));
    assert.equal((await h.adapter.listTurns(second)).data.length, 0);
    // The busy Session's own second Turn is the same kind of refusal.
    const other = randomUUID();
    await assert.rejects(h.adapter.startTurn(first, `${marker(other)}\nSecond`, other), RuntimeLocalBusyError);
    await h.adapter.interruptTurn(first, started.id);
    await settled(h.adapter, first, started.id);
    const deadline = Date.now() + 10_000;
    let retried: RuntimeTurn | null = null;
    while (!retried) {
      try { retried = await h.adapter.startTurn(second, `${marker(waiting)}\nWaiting task`, waiting); }
      catch (error) {
        assert.ok(error instanceof RuntimeLocalBusyError, `only a busy refusal may precede the retry: ${String(error)}`);
        assert.ok(Date.now() < deadline, "the slot was never released");
        await new Promise(resolveWait => setTimeout(resolveWait, 25));
      }
    }
    assert.equal((await h.adapter.listTurns(second)).data[0]!.id, retried.id);
    await h.adapter.interruptTurn(second, retried.id);
    await settled(h.adapter, second, retried.id);
  } finally { await h.cleanup(); }
});

test("a start right after a settled Turn waits for that process to exit instead of refusing", async () => {
  const h = await setup("ok");
  h.options.environment!.FAKE_CLAUDE_LINGER_MS = "1500";
  h.options.envPassthrough = [...(h.options.envPassthrough ?? []), "FAKE_CLAUDE_LINGER_MS"];
  const adapter = new ClaudeAgentSdkAdapter(h.options);
  await adapter.open();
  try {
    const binding = await adapter.create(h.spec);
    const first = randomUUID();
    const started = await adapter.startTurn(binding, `${marker(first)}\nFirst`, first);
    assert.equal((await settled(adapter, binding, started.id)).status, "completed");
    const second = randomUUID(), before = Date.now();
    const next = await adapter.startTurn(binding, `${marker(second)}\nSecond`, second);
    assert.ok(Date.now() - before >= 500, "the start waited for the lingering process");
    assert.equal((await settled(adapter, binding, next.id)).status, "completed");
  } finally { await adapter.close(); await h.cleanup(); }
});

test("a process still running after its result does not hold the Session and is stopped after the exit grace", async () => {
  // SIGTERM is enough for a CLI that honours it; one that ignores it is killed after the same grace again.
  for (const ignoreTerm of [false, true]) {
    const h = await setup("ok", { exitGraceMs: 200 });
    h.options.environment = { ...h.options.environment, FAKE_CLAUDE_LINGER_MS: "60000", FAKE_CLAUDE_IGNORE_SIGTERM: ignoreTerm ? "1" : "0" };
    h.options.envPassthrough = [...(h.options.envPassthrough ?? []), "FAKE_CLAUDE_LINGER_MS", "FAKE_CLAUDE_IGNORE_SIGTERM"];
    const adapter = new ClaudeAgentSdkAdapter(h.options);
    await adapter.open();
    try {
      const binding = await adapter.create(h.spec);
      const first = randomUUID();
      const started = await adapter.startTurn(binding, `${marker(first)}\nFirst`, first);
      assert.equal((await settled(adapter, binding, started.id)).status, "completed");
      const [launch] = await h.launches();
      assert.ok(launch && running(launch.pid), "the process is still running after its result");
      assert.equal((await adapter.qualifyConversationThread(binding)).available, true,
        "a settled Turn whose process is only exiting is not a running Turn");
      const deadline = Date.now() + 5_000;
      while (running(launch.pid)) {
        assert.ok(Date.now() < deadline, `the lingering process was not stopped (ignoreTerm=${ignoreTerm})`);
        await new Promise(resolveWait => setTimeout(resolveWait, 25));
      }
      assert.equal((await adapter.listTurns(binding)).data[0]!.status, "completed", "stopping the exiting process keeps the settled outcome");
      const second = randomUUID();
      const next = await adapter.startConversationTurn(binding, `${marker(second)}\nSecond`, second);
      assert.equal((await settled(adapter, binding, next.id)).status, "completed");
    } finally { await adapter.close(); await h.cleanup(); }
  }
});

test("a result for a background-task notification queued before the prompt does not settle the Turn", async () => {
  // Seen with the real CLI 2.1.319 on a resumed Session: a zero-usage result with origin task-notification and no
  // echo came first, then the prompt ran. Covered with and without the prompt uuid echo of the current CLI.
  for (const echoed of [true, false]) {
    const h = await setup();
    h.options.environment = { ...h.options.environment, FAKE_CLAUDE_QUEUED_NOTIFICATION: "1", FAKE_CLAUDE_NO_ECHO: echoed ? "0" : "1" };
    h.options.envPassthrough = [...(h.options.envPassthrough ?? []), "FAKE_CLAUDE_QUEUED_NOTIFICATION", "FAKE_CLAUDE_NO_ECHO"];
    const adapter = new ClaudeAgentSdkAdapter(h.options);
    await adapter.open();
    try {
      const binding = await adapter.create(h.spec);
      const operationId = randomUUID();
      const started = await adapter.startTurn(binding, `${marker(operationId)}\nDo the task`, operationId);
      const turn = await settled(adapter, binding, started.id);
      assert.equal(turn.status, "completed");
      assert.deepEqual(turn.usage, { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 2, cacheCreationInputTokens: 0 },
        `the Turn settles from the prompt's own result (echoed=${echoed})`);
      const items = (await adapter.listItems(binding, started.id)).data as Array<Record<string, unknown>>;
      assert.equal(items.at(-1)!.phase, "final_answer");
      assert.match(String(items.at(-1)!.text), /^done: /);
    } finally { await adapter.close(); await h.cleanup(); }
  }
});

test("a process that dies after the prompt was written settles as process_lost", async () => {
  const h = await setup("crash");
  try {
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId);
    const turn = await settled(h.adapter, binding, started.id);
    assert.equal(turn.status, "failed");
    assert.equal(turn.error?.category, "native_failure");
    assert.equal(turn.error?.providerCode, "process_lost");
    assert.equal(turn.costUsd, null);
  } finally { await h.cleanup(); }
});

test("after a first Turn lost before any answer, the next Turn resumes the transcript Claude already wrote", async () => {
  const h = await setup("crash");
  const recovered = new ClaudeAgentSdkAdapter({ ...h.options, environment: { ...h.options.environment, FAKE_CLAUDE_MODE: "ok" } });
  try {
    const binding = await h.adapter.create(h.spec);
    const lost = randomUUID();
    const first = await h.adapter.startTurn(binding, `${marker(lost)}\nTask`, lost);
    assert.equal((await settled(h.adapter, binding, first.id)).status, "failed");
    await h.adapter.close();
    await recovered.open();
    await recovered.registerBinding(binding);
    const next = randomUUID();
    const started = await recovered.startTurn(binding, `${marker(next)}\nContinue`, next);
    assert.equal((await settled(recovered, binding, started.id)).status, "completed", "the Session is not stuck on an ID already in use");
    const launches = await h.launches();
    assert.match(launches[0]!.argv.join(" "), new RegExp(`--session-id[= ]${binding.nativeSessionId}`));
    assert.match(launches.at(-1)!.argv.join(" "), new RegExp(`--resume[= ]${binding.nativeSessionId}`));
  } finally { await recovered.close(); await h.cleanup(); }
});

test("an admission older than five seconds still starts the ordinary Turn after an exact readback", async t => {
  // On a loaded host the caller's steps between admission and start can take longer than five seconds.
  const h = await setup("ok");
  try {
    const binding = await h.adapter.create(h.spec);
    assert.equal((await h.adapter.qualifyConversationThread(binding)).available, true);
    const realNow = Date.now.bind(Date);
    t.mock.method(Date, "now", () => realNow() + 6_000);
    const operationId = randomUUID();
    const started = await h.adapter.startConversationTurn(binding, `${marker(operationId)}\nHello`, operationId);
    assert.equal((await settled(h.adapter, binding, started.id)).status, "completed");
    assert.equal((await h.adapter.qualifyConversationThread(binding)).available, true);
    await assert.rejects(h.adapter.startConversationTurn(binding, `${marker(operationId)}\nReplay`, operationId), RuntimeProtocolError,
      "one operation gets one native start");
    assert.equal((await h.launches()).length, 1);
  } finally { await h.cleanup(); }
});

test("an ordinary Session message starts only after a fresh admission and consumes it", async () => {
  // The Turn hangs until interrupted, so the busy check below never races its result.
  const h = await setup("hang");
  try {
    const binding = await h.adapter.create(h.spec);
    const early = randomUUID();
    await assert.rejects(h.adapter.startConversationTurn(binding, `${marker(early)}\nHello`, early), RuntimeProtocolError,
      "no admission, no start");
    const admitted = await h.adapter.qualifyConversationThread(binding);
    assert.equal(admitted.available, true);
    assert.match(admitted.fingerprint ?? "", /^[0-9a-f]{64}$/);
    assert.deepEqual(await h.adapter.qualifyConversationThread(binding), admitted, "an unchanged Session keeps its fingerprint");
    const operationId = randomUUID();
    const started = await h.adapter.startConversationTurn(binding, `${marker(operationId)}\nHello`, operationId);
    assert.equal(started.status, "inProgress");
    const busy = await h.adapter.qualifyConversationThread(binding);
    assert.deepEqual([busy.available, busy.busy], [false, true], "a running Turn is not admitted, and it is over by itself");
    await h.adapter.interruptTurn(binding, started.id);
    assert.equal((await settled(h.adapter, binding, started.id)).status, "interrupted");
    const again = randomUUID();
    await assert.rejects(h.adapter.startConversationTurn(binding, `${marker(again)}\nAgain`, again), RuntimeProtocolError,
      "the admission was consumed by the start");
    const next = await h.adapter.qualifyConversationThread(binding);
    assert.equal(next.available, true);
    assert.notEqual(next.fingerprint, admitted.fingerprint, "the newest Turn is part of the admission");
    await assert.rejects(h.adapter.startConversationTurn(binding, `${marker(operationId)}\nReplay`, operationId), RuntimeProtocolError,
      "one operation gets one native start");
    const [first] = await h.launches();
    assert.match(first!.argv.join(" "), /bypassPermissions/);
  } finally { await h.cleanup(); }
});

test("an ordinary Session message needs a full profile and an unarchived Session", async () => {
  const h = await setup();
  try {
    const { actorId: _actorId, ...withoutActor } = h.spec;
    const noProfile = await h.adapter.create(withoutActor);
    assert.equal((await h.adapter.qualifyConversationThread(noProfile)).available, false);
    const archived = await h.adapter.create({ ...h.spec, sessionId: randomUUID() });
    await h.adapter.archiveThread(archived);
    assert.deepEqual(await h.adapter.qualifyConversationThread(archived),
      { available: false, reason: "Claude Session is archived", fingerprint: null });
  } finally { await h.cleanup(); }
});

test("a spawn failure before the prompt write is not sent, withdrawn and retryable", async () => {
  // A NUL byte in the working directory makes the spawn call throw synchronously, before any byte reaches a child.
  const h = await setup("ok");
  try {
    const binding = await h.adapter.create({ ...h.spec, cwd: `${h.cwd}\u0000` });
    const operationId = randomUUID();
    for (let attempt = 0; attempt < 2; attempt++)
      await assert.rejects(h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId), RuntimeNotSentError);
    assert.deepEqual((await h.adapter.listTurns(binding)).data, []);
    const view = await new TurnLedger(join(h.configDir, "evoloop-ledger")).read(binding.projectId, binding.nativeSessionId);
    assert.equal(view.turns.length, 2);
    assert.ok(view.turns.every(turn => turn.withdrawn && !turn.sent));
  } finally { await h.cleanup(); }
});

test("starts are not sent while the adapter is closed", async () => {
  const h = await setup();
  try {
    const binding = await h.adapter.create(h.spec);
    await h.adapter.close();
    const operationId = randomUUID();
    await assert.rejects(h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId), RuntimeNotSentError);
  } finally { await h.cleanup(); }
});

test("orphaned Turns from an earlier adapter are settled from process liveness, never as completed", async () => {
  const h = await setup();
  try {
    const binding = await h.adapter.create(h.spec);
    const ledger = new TurnLedger(join(h.configDir, "evoloop-ledger"));
    const dead = randomUUID(), running = randomUUID();
    await ledger.append(binding.projectId, binding.nativeSessionId, { kind: "turn.started", at: new Date().toISOString(), turnId: dead, operationId: randomUUID(), input: "x", resume: false });
    await ledger.append(binding.projectId, binding.nativeSessionId, { kind: "turn.process", at: new Date().toISOString(), turnId: dead, pid: await deadPid() });
    await ledger.append(binding.projectId, binding.nativeSessionId, { kind: "turn.sent", at: new Date().toISOString(), turnId: dead });

    const restarted = new ClaudeAgentSdkAdapter(h.options);
    await restarted.open();
    try {
      await restarted.registerBinding(binding);
      const first = (await restarted.listTurns(binding)).data[0]!;
      assert.equal(first.status, "failed");
      assert.equal(first.error?.providerCode, "process_lost");
      assert.deepEqual((await restarted.listTurns(binding)).data[0], first, "the orphan settlement is durable");

      await ledger.append(binding.projectId, binding.nativeSessionId, { kind: "turn.started", at: new Date().toISOString(), turnId: running, operationId: randomUUID(), input: "y", resume: false });
      await ledger.append(binding.projectId, binding.nativeSessionId, { kind: "turn.process", at: new Date().toISOString(), turnId: running, pid: process.pid });
      assert.equal((await restarted.listTurns(binding)).data[0]!.status, "unknown", "a live process outside this adapter is not proven running or done");
      const operationId = randomUUID();
      await assert.rejects(restarted.startTurn(binding, `${marker(operationId)}\nTask`, operationId),
        (error: Error) => error instanceof RuntimeNotSentError && /still running/.test(error.message));
    } finally { await restarted.close(); }
  } finally { await h.cleanup(); }
});

test("archive is recorded by the adapter and refuses further Turns", async () => {
  const h = await setup();
  try {
    const binding = await h.adapter.create(h.spec);
    assert.equal(await h.adapter.isThreadArchived(binding), false);
    await h.adapter.archiveThread(binding);
    assert.equal(await h.adapter.isThreadArchived(binding), true);
    const operationId = randomUUID();
    await assert.rejects(h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId), /archived/);
    assert.equal((await h.launches()).length, 0);
  } finally { await h.cleanup(); }
});

test("bindings and execution profiles are checked before any process starts", async () => {
  const h = await setup();
  try {
    await assert.rejects(h.adapter.create({ ...h.spec, sandbox: "workspace-write" }), /danger-full-access/);
    await assert.rejects(h.adapter.create({ ...h.spec, reasoningEffort: "high" }), /reasoning effort/);
    const binding = await h.adapter.create({ ...h.spec, executionProfileRevisionId: randomUUID() });
    const operationId = randomUUID();
    await assert.rejects(h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId, null), /exact immutable execution profile/);
    const unverified = new ClaudeAgentSdkAdapter({ ...h.options, verifyBinding: undefined });
    await unverified.open();
    await assert.rejects(unverified.registerBinding(binding), /provenance not verified/);
    await assert.rejects(h.adapter.registerBinding({ ...binding, owner: "evoloop-codex-app-server" }), /invalid runtime binding/);
    await assert.rejects(h.adapter.listTurns({ ...binding, cwd: "/elsewhere" }), /not registered/);
    assert.throws(() => new ClaudeAgentSdkAdapter({ ...h.options, envPassthrough: ["CLAUDE_CONFIG_DIR"] }), /cannot be passed/);
    assert.throws(() => new ClaudeAgentSdkAdapter({ ...h.options, envPassthrough: ["ENABLE_CLAUDEAI_MCP_SERVERS"] }), /cannot be passed/,
      "the connector switch cannot be turned back on through passthrough");
    assert.equal((await h.launches()).length, 0);
    await unverified.close();
  } finally { await h.cleanup(); }
});

for(const entry of ["message","run"] as const)test("the first Claude "+entry+" uses the reserved effort and native Session",async()=>{
  const h=await setup();
  try{
    const revisionId=randomUUID();
    const binding=await h.adapter.create({...h.spec,reasoningEffort:"high",executionProfileRevisionId:revisionId});
    assert.equal(binding.resumeProfile?.reasoningEffort,"high");
    const operationId=randomUUID(),input=marker(operationId)+"\nHello";
    let turn:RuntimeTurn;
    if(entry==="message"){
      assert.equal((await h.adapter.qualifyConversationThread(binding)).available,true);
      turn=await h.adapter.startConversationTurn(binding,input,operationId);
    }else{
      turn=await h.adapter.startTurn(binding,input,operationId,{revisionId,version:1,provenance:"reserved",
        model:binding.resumeProfile!.model,reasoningEffort:"high",sandbox:h.spec.sandbox,
        approvalPolicy:h.spec.approvalPolicy,cwd:binding.cwd,authorizationScope:binding.authorizationScope});
    }
    assert.equal((await settled(h.adapter,binding,turn.id)).status,"completed");
    const [launch]=await h.launches();
    assert.deepEqual(flagValues(launch!.argv,"effort"),["high"]);
    assert.deepEqual(flagValues(launch!.argv,"session-id"),[binding.nativeSessionId]);
  }finally{await h.cleanup();}
});

test("another effort or another model applies from the next Turn: the adapter says so, re-registers the verified binding and sends it", async () => {
  const h = await setup();
  try {
    const revision1 = randomUUID(), revision2 = randomUUID();
    const base = await h.adapter.create({ ...h.spec, executionProfileRevisionId: revision1 });
    assert.equal(h.adapter.appliesEffortWithNextTurn(base), true, "effort travels with each query, there is nothing to activate");
    assert.deepEqual([...h.adapter.allowedReasoningEfforts(base)].sort(), ["high", "low", "max", "medium", "xhigh"], "Claude's own set: no none, no minimal");
    const withEffort = (effort: string, revisionId: string): RuntimeBinding => ({ ...base, resumeProfile: { ...base.resumeProfile!, reasoningEffort: effort, executionProfileRevisionId: revisionId } });
    const first = withEffort("high", revision1), second = withEffort("low", revision2);
    await h.adapter.registerBinding(first);
    await h.adapter.registerBinding(second);             // the revision became active in the store: no "conflicting runtime binding"
    const profile = { revisionId: revision2, version: 2, model: second.resumeProfile!.model ?? null, reasoningEffort: "low", sandbox: "danger-full-access", approvalPolicy: "never",
      cwd: second.cwd, authorizationScope: second.authorizationScope, provenance: "revised" } as Parameters<typeof h.adapter.startTurn>[3];
    const operationId = randomUUID();
    const started = await h.adapter.startTurn(second, `${marker(operationId)}\nTask`, operationId, profile);
    assert.ok(started.id);
    await settled(h.adapter, second, started.id);
    const revision3 = randomUUID(), third: RuntimeBinding = { ...second, resumeProfile: { ...second.resumeProfile!, model: "another-model", reasoningEffort: "high", executionProfileRevisionId: revision3, earlierModels: [second.resumeProfile!.model!] } };
    await h.adapter.registerBinding(third);
    const next = randomUUID();
    await settled(h.adapter, third, (await h.adapter.startTurn(third, `${marker(next)}\nTask`, next, { ...profile, revisionId: revision3, version: 3, model: "another-model", reasoningEffort: "high" } as typeof profile)).id);
    const launch = (await h.launches()).at(-1)!;
    assert.deepEqual([flagValues(launch.argv, "model"), flagValues(launch.argv, "effort"), flagValues(launch.argv, "resume")], [["another-model"], ["high"], [base.nativeSessionId]]);
    await assert.rejects(h.adapter.registerBinding({ ...third, cwd: "/tmp/elsewhere" }), /conflicting runtime binding/);
    await assert.rejects(h.adapter.registerBinding({ ...third, resumeProfile: { ...third.resumeProfile!, actorId: "somebody" } }), /conflicting runtime binding/);
  } finally { await h.cleanup(); }
});

test("model list comes from the CLI initialize response without sending a prompt", async () => {
  const h = await setup();
  try {
    const listed = await h.adapter.listModels();
    assert.equal(listed.status, "available");
    assert.deepEqual(listed.models, ["claude-fake-1", "fake-alias"]);
    assert.deepEqual(listed.options.map(option => option.resolvedModel), [undefined, "claude-fake-2"], "a short name says which model it stands for");
    assert.deepEqual(listed.options[0]!.supportedReasoningEfforts, ["low", "high"]);
    const [launch] = await h.launches();
    assert.doesNotMatch(launch!.argv.join(" "), /--session-id|--resume/);
    assert.match(launch!.argv.join(" "), /crossSessionInbound/);
  } finally { await h.cleanup(); }
});

test("close settles a running Turn as failed by adapter close", async () => {
  const h = await setup("hang");
  try {
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId);
    await h.adapter.close();
    const view = await new TurnLedger(join(h.configDir, "evoloop-ledger")).read(binding.projectId, binding.nativeSessionId);
    const turn = view.turns.find(candidate => candidate.turnId === started.id);
    assert.equal(turn?.settled?.status, "failed");
    assert.equal(turn?.settled?.error?.providerCode, "adapter_closed");
  } finally { await h.cleanup(); }
});

test("capabilities declare per-turn process, caller session IDs and ledger archive", () => {
  const adapter = new ClaudeAgentSdkAdapter({ configDir: "/tmp/evoloop-claude-capabilities" });
  const declared = adapter.capabilities();
  assert.equal(declared.provider, "claude");
  assert.equal(declared.process, "per_turn");
  assert.equal(declared.delivery.callerAssignedSessionId, true);
  assert.equal(declared.errors.notSent, true);
  assert.equal(declared.compaction.mode, "unavailable");
  assert.equal(declared.archive, "adapter_ledger");
  assert.equal(declared.usage, "per_turn");
  assert.equal(declared.cost, true);
  assert.throws(() => new ClaudeAgentSdkAdapter({ configDir: "relative" }), /absolute/);
  for (const exitGraceMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => new ClaudeAgentSdkAdapter({ configDir: "/tmp/evoloop-claude-capabilities", exitGraceMs }), /exit grace/);
});

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const flagValues = (argv: string[], name: string) => argv.flatMap((arg, index) => arg === `--${name}` ? [argv[index + 1] ?? ""] :
  arg.startsWith(`--${name}=`) ? [arg.slice(name.length + 3)] : []);
const initRequests = async (log: string) => (await readFile(`${log}.init`, "utf8").catch(() => "")).split("\n").filter(Boolean)
  .map(line => JSON.parse(line) as { skills: string[] | null; appendSystemPrompt: string | null; systemPromptSnapshot: boolean | null;
    systemPrompt: string | string[] | null });

async function writePlan(root: string, options: { off?: string[]; builtin?: boolean } = {}): Promise<RuntimeSkillPlan> {
  const source = join(root, "skill-source", "demo");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "SKILL.md"), "---\nname: demo\ndescription: demo skill\n---\n\nDemo.\n");
  const target = await realpath(source);
  const content = { plugins: [{ name: "evoloop" as const, skills: [{ name: "demo", target }] }], off: options.off ?? [],
    builtin: options.builtin ?? true };
  const planHash = skillPlanHash(content);
  const pluginRoot = join(root, "plans", planHash, "evoloop");
  await mkdir(join(pluginRoot, ".claude-plugin"), { recursive: true });
  await mkdir(join(pluginRoot, "skills"));
  await writeFile(join(pluginRoot, ".claude-plugin", "plugin.json"), skillPluginManifest("evoloop", planHash));
  await symlink(target, join(pluginRoot, "skills", "demo"));
  return { ...content, planHash, plugins: [{ ...content.plugins[0]!, root: pluginRoot }] };
}
const settingsOf = (argv: string[]) => Object.assign({}, ...flagValues(argv, "settings").map(value => JSON.parse(value) as object)) as
  { skillOverrides?: Record<string, string>; disableBundledSkills?: boolean; disableClaudeAiConnectors?: boolean };

test("a Role skill plan is loaded as plugins, turns off what it does not select, and its init report is recorded", async () => {
  let plan!: RuntimeSkillPlan;
  const h = await setup("ok", { skillPlan: async () => plan });
  try {
    for (const name of ["kept", "local-only"]) {
      await mkdir(join(h.cwd, ".claude", "skills", name), { recursive: true });
      await writeFile(join(h.cwd, ".claude", "skills", name, "SKILL.md"), `---\nname: ${name}\n---\n`);
    }
    plan = await writePlan(h.root, { off: ["code-review", "local-only"] });
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId);
    const turn = await settled(h.adapter, binding, started.id);
    assert.equal(turn.status, "completed");
    const [launch] = await h.launches();
    assert.deepEqual(flagValues(launch!.argv, "plugin-dir-no-mcp"), [plan.plugins[0]!.root], "plan plugins load without MCP discovery");
    assert.deepEqual(flagValues(launch!.argv, "plugin-dir"), []);
    assert.deepEqual(flagValues(launch!.argv, "setting-sources"), ["project"], "project mode is the default");
    const settings = settingsOf(launch!.argv);
    assert.deepEqual(settings.skillOverrides, { "code-review": "off", "local-only": "off" });
    assert.equal(settings.disableBundledSkills, false);
    assert.equal(settings.disableClaudeAiConnectors, true, "the plan keeps the fixed child settings");
    const [init] = await initRequests(join(h.root, "fake.log"));
    assert.equal(init!.skills, null, "no allowlist: the plan decides by plugins and overrides");
    assert.equal(init!.appendSystemPrompt, null);
    assert.deepEqual(turn.observedCapabilities, {
      source: "claude.init", observedAtUtc: turn.observedCapabilities!.observedAtUtc, planHash: plan.planHash,
      discoveredSkills: ["update-config", "simplify", "doctor", "kept", "evoloop:demo"],
      allowedSkills: ["evoloop:demo"], missingSkills: [],
      plugins: ["evoloop"], pluginErrors: [], mcpServers: [], contextMode: "project", instructions: null,
    });
    assert.ok(!JSON.stringify(turn).includes(h.root), "no local path is recorded");
  } finally { await h.cleanup(); }
});

test("a Role without built-ins turns off bundled skills and the built-in plugin's skills", async () => {
  let plan!: RuntimeSkillPlan;
  const h = await setup("ok", { skillPlan: async () => plan });
  try {
    plan = await writePlan(h.root, { builtin: false });
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId);
    const turn = await settled(h.adapter, binding, started.id);
    const settings = settingsOf((await h.launches())[0]!.argv);
    assert.equal(settings.disableBundledSkills, true);
    assert.deepEqual(settings.skillOverrides, Object.fromEntries(CLAUDE_BUILTIN_PLUGIN_SKILLS.map(name => [name, "off"])));
    assert.deepEqual(turn.observedCapabilities?.discoveredSkills, ["evoloop:demo"]);
  } finally { await h.cleanup(); }
});

test("explicit mode reads no project settings and passes the cwd's AGENTS.md, else CLAUDE.md, itself", async () => {
  const h = await setup("ok", { contextMode: "explicit" });
  try {
    const agents = "# Agents\nAGENTS-MARKER\n", claude = "# Claude\nCLAUDE-MARKER\n";
    await writeFile(join(h.cwd, "AGENTS.md"), agents);
    await writeFile(join(h.cwd, "CLAUDE.md"), claude);
    const binding = await h.adapter.create(h.spec);
    const run = async () => {
      const operationId = randomUUID();
      const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId);
      return settled(h.adapter, binding, started.id);
    };
    const first = await run();
    await rm(join(h.cwd, "AGENTS.md"));
    const second = await run();
    const long = `${"a".repeat(70 * 1024)}\nTAIL-MARKER\n`;
    await writeFile(join(h.cwd, "AGENTS.md"), long);
    const third = await run();
    for (const launch of await h.launches()) assert.deepEqual(flagValues(launch.argv, "setting-sources"), [""], "no setting source is read");
    const inits = await initRequests(join(h.root, "fake.log"));
    assert.equal(inits.length, 3);
    assert.match(inits[0]!.appendSystemPrompt ?? "", /AGENTS-MARKER/);
    assert.doesNotMatch(inits[0]!.appendSystemPrompt ?? "", /CLAUDE-MARKER/, "AGENTS.md wins when both exist");
    assert.match(inits[1]!.appendSystemPrompt ?? "", /CLAUDE-MARKER/);
    assert.doesNotMatch(inits[2]!.appendSystemPrompt ?? "", /TAIL-MARKER/, "an oversized file is cut");
    for (const init of inits) { assert.equal(init.systemPromptSnapshot, false); assert.equal(init.skills, null); }
    assert.deepEqual(first.observedCapabilities?.instructions, { file: "AGENTS.md", contentHash: sha(agents), truncated: false });
    assert.deepEqual(second.observedCapabilities?.instructions, { file: "CLAUDE.md", contentHash: sha(claude), truncated: false });
    assert.deepEqual(third.observedCapabilities?.instructions, { file: "AGENTS.md", contentHash: sha(long), truncated: true });
    assert.equal(first.observedCapabilities?.contextMode, "explicit");
    assert.equal(first.observedCapabilities?.allowedSkills, null);
    assert.equal(first.observedCapabilities?.planHash, null);
  } finally { await h.cleanup(); }
});

test("a Session's own instructions reach the model with every Turn as system prompt, never inside what was said", async () => {
  const rule = "SESSION-RULE: look only";
  for (const contextMode of ["project", "explicit"] as const) {
    const told: string[] = [];
    const h = await setup("ok", { contextMode, sessionInstructions: binding => { told.push(binding.sessionId); return rule; } });
    try {
      await writeFile(join(h.cwd, "AGENTS.md"), "# Agents\nAGENTS-MARKER\n");
      const binding = await h.adapter.create(h.spec);
      for (const text of ["first words", "later words"]) {
        const operationId = randomUUID();
        const started = await h.adapter.startTurn(binding, `${marker(operationId)}\n${text}`, operationId);
        assert.equal((await settled(h.adapter, binding, started.id)).status, "completed");
        const said = JSON.stringify((await h.adapter.listItems(binding, started.id)).data[0]);
        assert.match(said, new RegExp(text));
        assert.doesNotMatch(said, /SESSION-RULE/, `${contextMode}: the rule is not part of what was said`);
      }
      assert.deepEqual(told, [h.spec.sessionId, h.spec.sessionId], `${contextMode}: asked before each Turn`);
      const inits = await initRequests(join(h.root, "fake.log"));
      assert.equal(inits.length, 2);
      for (const init of inits) {
        assert.equal(init.systemPromptSnapshot, false, `${contextMode}: never recorded once for the conversation`);
        if (contextMode === "explicit") {
          assert.match(init.appendSystemPrompt ?? "", /AGENTS-MARKER[\s\S]*SESSION-RULE: look only$/, "after the project instructions");
        } else {
          // Project mode keeps the SDK's own (empty) custom prompt; only the rule is in it.
          assert.deepEqual(init.systemPrompt, [rule]);
          assert.equal(init.appendSystemPrompt, null);
        }
      }
    } finally { await h.cleanup(); }
  }
  // Without instructions nothing changes.
  const h = await setup("ok", { sessionInstructions: () => null });
  try {
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    await settled(h.adapter, binding, (await h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId)).id);
    const [init] = await initRequests(join(h.root, "fake.log"));
    assert.deepEqual([init!.systemPrompt, init!.appendSystemPrompt, init!.systemPromptSnapshot], [[""], null, null]);
  } finally { await h.cleanup(); }
});

test("Claude gives the model and shell the project's time zone on each Turn", async () => {
  const h = await setup("project-time", { sessionInstructions: () => "Session rule", projectTime: async projectId =>
    projectId === h.spec.projectId ? projectTime : null });
  let projectTime = { timeZone: "Asia/Shanghai", instructions: "Project date: 2026-12-31" };
  try {
    const configured = await h.adapter.create(h.spec);
    const unconfigured = await h.adapter.create({ ...h.spec, projectId: randomUUID(), sessionId: randomUUID() });
    const run = async (binding: RuntimeBinding) => {
      const turn = await h.adapter.startTurn(binding, "Write the date", randomUUID());
      assert.equal((await settled(h.adapter, binding, turn.id)).status, "completed");
    };
    await run(configured);
    projectTime = { timeZone: "Pacific/Honolulu", instructions: "Project date: 2026-12-30" };
    await run(configured);
    await run(unconfigured);
    const hostOffset = execFileSync("date", ["+%z"], { env: { PATH: process.env.PATH }, encoding: "utf8" }).trim();
    assert.deepEqual((await h.launches()).map(launch => launch.dateOffset), ["+0800", "-1000", hostOffset]);
    assert.deepEqual((await initRequests(join(h.root, "fake.log"))).map(init => init.systemPrompt), [
      ["Session rule\n\nProject date: 2026-12-31"], ["Session rule\n\nProject date: 2026-12-30"], ["Session rule"],
    ]);
  } finally { await h.cleanup(); }
});

test("a plan that cannot be prepared or whose plugins no longer match it stops the Turn before it is sent", async () => {
  let provide: () => Promise<RuntimeSkillPlan | null> = async () => null;
  const h = await setup("ok", { skillPlan: () => provide() });
  try {
    const plan = await writePlan(h.root);
    const root = plan.plugins[0]!.root;
    const binding = await h.adapter.create(h.spec);
    const attempt = async (reason: RegExp) => {
      const operationId = randomUUID();
      await assert.rejects(h.adapter.startTurn(binding, `${marker(operationId)}\nTask`, operationId),
        (error: Error) => error instanceof RuntimeNotSentError && reason.test(error.message));
    };
    provide = async () => { throw new Error("skills unreadable"); };
    await attempt(/could not be prepared/);
    provide = async () => ({ ...plan, plugins: [{ ...plan.plugins[0]!, root: "relative/plan" }] });
    await attempt(/do not match/);
    provide = async () => ({ ...plan, off: ["simplify"] });
    await attempt(/do not match/);
    provide = async () => plan;
    await symlink(dirname(plan.plugins[0]!.skills[0]!.target), join(root, "skills", "extra"));
    await attempt(/do not match/);
    await rm(join(root, "skills", "extra"));
    await rm(join(root, "skills", "demo"));
    await symlink(dirname(plan.plugins[0]!.skills[0]!.target), join(root, "skills", "demo"));
    await attempt(/do not match/);
    await rm(join(root, "skills", "demo"));
    await symlink(plan.plugins[0]!.skills[0]!.target, join(root, "skills", "demo"));
    await writeFile(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "evoloop", mcpServers: {} }));
    await attempt(/do not match/);
    assert.deepEqual(await h.launches(), [], "no Claude process was started");
    assert.deepEqual((await h.adapter.listTurns(binding)).data, [], "nothing reached history");
  } finally { await h.cleanup(); }
});

test("a Turn records the exact model the native messages carried, and a subagent's model apart; a Turn with no answer records none", async () => {
  const h = await setup("ok", { environment: { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_SUBAGENT: "1" } as never,
    envPassthrough: ["FAKE_CLAUDE_MODE", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_SUBAGENT"] });
  try {
    const binding = await h.adapter.create({ ...h.spec, model: "opus" } as never);
    const operation = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operation)}\nDo the task`, operation);
    const turn = await settled(h.adapter, binding, started.id);
    assert.equal(turn.observedModel, "claude-fake-1", "the native record's model ID, not the configured alias");
    assert.deepEqual(turn.subagentModels, ["claude-haiku-fake-1"]);
    assert.notEqual(turn.observedModel, "opus");
  } finally { await h.cleanup(); }
  // Nothing answered (the process was lost before any assistant message): no model is claimed.
  const lost = await setup("crash");
  try {
    const binding = await lost.adapter.create(lost.spec);
    const operation = randomUUID();
    const started = await lost.adapter.startTurn(binding, `${marker(operation)}\nDo the task`, operation);
    const turn = await settled(lost.adapter, binding, started.id);
    assert.equal(turn.status, "failed"); assert.equal(turn.observedModel ?? null, null);
  } finally { await lost.cleanup(); }
});
test("thinking blocks reach the timeline in native order, unreadable ones are marked, and Turn thinking tokens are per Turn", async () => {
  const h = await setup("thinking");
  try {
    const binding = await h.adapter.create(h.spec);
    const turnIds: string[] = [];
    for (const label of ["first", "second"]) {
      const operation = randomUUID();
      const started = await h.adapter.startTurn(binding, `${marker(operation)}\nDo the ${label} task`, operation);
      await settled(h.adapter, binding, started.id);
      turnIds.push(started.id);
    }
    const [launch] = await h.launches();
    const display = launch!.argv.indexOf("--thinking-display");
    assert.ok(display >= 0 && launch!.argv[display + 1] === "summarized", "readable thinking display is requested");
    assert.ok(!launch!.argv.some(arg => arg.startsWith("--thinking=") || arg === "--max-thinking-tokens"), "thinking mode and budget are unchanged");

    const page = await h.adapter.readWorkspaceHistory!(binding, { limit: 50 });
    const second = page.entries.filter(entry => entry.turnId === turnIds[1]);
    assert.deepEqual(second.map(entry => entry.kind), ["message", "reasoning", "message", "reasoning", "reasoning", "tool", "message"]);
    const reasoning = second.filter(entry => entry.kind === "reasoning");
    assert.deepEqual(reasoning.map(entry => [entry.readable, entry.source, entry.body]),
      [[true, "thinking", "Plan: read the task first."], [false, "none", ""], [false, "none", ""]]);
    assert.match(reasoning[2]!.unavailableReason ?? "", /redacted_thinking/);
    assert.doesNotMatch(JSON.stringify(page), /sig-private|sig-omitted|encrypted-private|secret\.txt/);
    const input = second[0]!;
    assert.ok(input.kind === "message" && input.role === "input" && input.inputReference?.kind === "operation-marker");
    assert.equal(second.at(-1)!.kind === "message" && second.at(-1)!.phase, "final_answer");

    const turns = new Map(page.turns.map(turn => [turn.id, turn]));
    for (const id of turnIds) assert.deepEqual(turns.get(id)!.usage, { outputTokens: 5, reasoningOutputTokens: 40, source: "claude-result" });

    // Reasoning items never become the Turn's answer, the only text a result notice carries.
    const items = (await h.adapter.listItems(binding, turnIds[1]!)).data as Array<Record<string, unknown>>;
    const answers = items.filter(item => item.type === "agentMessage" && item.phase === "final_answer");
    assert.equal(answers.length, 1);
    assert.match(String(answers[0]!.text), /^done: /);
    assert.ok(items.filter(item => item.type === "agentMessage").every(item => !String(item.text).includes("Plan: read")));

    const paged = await h.adapter.readWorkspaceHistory!(binding, { limit: 3 });
    assert.equal(paged.entries.length, 3);
    assert.equal(paged.entries.at(-1)!.id, page.entries.at(-1)!.id, "the first page is the newest");
    const older = await h.adapter.readWorkspaceHistory!(binding, { limit: 50, cursor: paged.nextCursor! });
    assert.deepEqual([...older.entries, ...paged.entries].map(entry => entry.id), page.entries.map(entry => entry.id));
    const selected = await h.adapter.readWorkspaceHistory!(binding, { turnId: turnIds[1]!, itemId: reasoning[0]!.nativeItemId! });
    assert.equal(selected.entries[0]!.kind === "reasoning" && selected.entries[0]!.body, "Plan: read the task first.");
  } finally { await h.cleanup(); }
});

test("defect 3d30f7ac: the adapter asks the SDK to forward a subagent's messages, because only those carry its model (by default a subagent that answers in plain text is invisible)", async () => {
  // Evidence: sdk.d.ts forwardSubagentText — "By default, only tool_use/tool_result blocks from subagents are emitted"; a real subagent transcript entry
  // (type assistant, isSidechain, message.model "claude-sonnet-5-5") carries the model. The adapter keeps only that model from them, never their content.
  const h = await setup("ok");
  try {
    const binding = await h.adapter.create(h.spec);
    const operation = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operation)}\nDo the task`, operation);
    await settled(h.adapter, binding, started.id);
    const init = (await readFile(`${join(h.root, "fake.log")}.init`, "utf8").catch(() => "")).split("\n").filter(Boolean).map(line => JSON.parse(line) as { forwardSubagentText: boolean | null });
    assert.ok(init.length > 0 && init.every(request => request.forwardSubagentText === true), `forwardSubagentText in the initialize request: ${JSON.stringify(init)}`);
  } finally { await h.cleanup(); }
});

test("defect 3d30f7ac rework: a subagent that answered under the SAME model as the main Turn is kept in subagentModels (it ran), and a different one still is; no subagent keeps it empty", async () => {
  const run = async (subagent: string | null) => {
    const environment = { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_CLAUDE_MODE: "ok", ...(subagent ? { FAKE_CLAUDE_SUBAGENT: subagent } : {}) } as never;
    const h = await setup("ok", { environment, envPassthrough: ["FAKE_CLAUDE_MODE", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_SUBAGENT"] });
    try {
      const binding = await h.adapter.create({ ...h.spec, model: "opus" } as never);
      const operation = randomUUID();
      const started = await h.adapter.startTurn(binding, `${marker(operation)}\nDo the task`, operation);
      return await settled(h.adapter, binding, started.id);
    } finally { await h.cleanup(); }
  };
  const same = await run("same");
  assert.equal(same.observedModel, "claude-fake-1");
  assert.deepEqual(same.subagentModels, ["claude-fake-1"], "same model as the main Turn: kept, not filtered to empty");
  const different = await run("1");
  assert.deepEqual(different.subagentModels, ["claude-haiku-fake-1"], "a different model is kept as before");
  const none = await run(null);
  assert.ok(!none.subagentModels?.length, "no subagent message: nothing is claimed");
});

test("a running Turn reports its steps live: text, tool calls completed or failed by their results, the Turn's start and end; no tool content", async () => {
  const h = await setup("steps");
  try {
    const binding = await h.adapter.create(h.spec);
    const updates: Array<Record<string, unknown>> = [];
    const off = h.adapter.onWorkspaceUpdate(event => updates.push(event as unknown as Record<string, unknown>));
    const operation = randomUUID();
    const started = await h.adapter.startTurn(binding, `${marker(operation)}\nDo the task`, operation);
    await settled(h.adapter, binding, started.id);
    off();
    const turns = updates.filter(update => update.kind === "turn").map(update => (update.turn as { state: string }).state);
    assert.deepEqual([turns[0], turns.at(-1)], ["running", "completed"]);
    const entries = updates.filter(update => update.kind === "entry").map(update => update.entry as { id: string; kind: string; state: string; freshness: string; name?: string; turnId: string });
    assert.ok(entries.every(entry => entry.freshness === "live" && entry.turnId === started.id));
    const reads = entries.filter(entry => entry.kind === "tool" && entry.name === "Read").map(entry => entry.state);
    assert.deepEqual(reads, ["running", "completed"], "the call shows running, its result completes the same step");
    assert.equal(new Set(entries.filter(entry => entry.name === "Read").map(entry => entry.id)).size, 1, "one step, one identity");
    assert.deepEqual(entries.filter(entry => entry.name === "Bash").map(entry => entry.state), ["running", "failed"]);
    assert.ok(entries.some(entry => entry.kind === "message" && entry.state === "completed"));
    assert.equal(JSON.stringify(updates).includes("SECRET"), false, "nothing of a tool's input or result reaches the stream");
    assert.equal(JSON.stringify(updates).includes("/private/secret.txt"), false);
    // The same steps are what the history read returns afterwards, under the same identities.
    const history = await h.adapter.readWorkspaceHistory(binding);
    const historyIds = new Set(history.entries.map(entry => entry.id));
    for (const entry of entries) assert.ok(historyIds.has(entry.id), `${entry.id} is in the history read`);
  } finally { await h.cleanup(); }
});

type Update = { kind: string; itemId?: string; delta?: string; source?: string; entry?: { id: string; nativeItemId: string; kind: string; state: string; body?: string; phase?: string; name?: string };
  turn?: { state: string } };
/** What a client shows after these updates: one row per entry ID, with the deltas added to it. */
function screenOf(updates: Update[]): Map<string, NonNullable<Update["entry"]>> {
  const rows = new Map<string, NonNullable<Update["entry"]>>();
  for (const update of updates) {
    if (update.entry) rows.set(update.entry.id, { ...update.entry });
    const row = update.itemId && [...rows.values()].find(entry => entry.nativeItemId === update.itemId);
    if (row) row.body += update.delta!;
  }
  return rows;
}
async function streamedTurn(mode: string) {
  const h = await setup(mode);
  try {
    const binding = await h.adapter.create(h.spec), updates: Update[] = [], operation = randomUUID();
    h.adapter.onWorkspaceUpdate(event => updates.push(event as unknown as Update));
    const started = await h.adapter.startTurn(binding, `${marker(operation)}\nDo the task`, operation);
    const turn = await settled(h.adapter, binding, started.id);
    return { turn, updates, history: (await h.adapter.readWorkspaceHistory(binding)).entries.slice(1) as unknown as Array<NonNullable<Update["entry"]>> };
  } finally { await h.cleanup(); }
}

test("text and thinking arrive as they are written, under the identity the finished step and the history keep", async () => {
  const { turn, updates, history } = await streamedTurn("stream");
  assert.equal(turn.status, "completed");
  assert.deepEqual(updates.filter(u => u.itemId?.startsWith("msg_a")).map(u => [u.kind, u.itemId, u.delta, u.source]), [
    ["reasoning-delta", "msg_a:0", "read.", "thinking"], ["text-delta", "msg_a:1", "the ", undefined], ["text-delta", "msg_a:1", "task", undefined]]);
  const first = updates.find(u => u.entry?.nativeItemId === "msg_a:1")!.entry!;
  assert.deepEqual([first.state, first.body], ["running", "Reading "], "a step appears with its first words");
  // The whole screen, in order: nothing twice, nothing left running; the answer that broke off is marked and is not in the history.
  const screen = screenOf(updates);
  assert.deepEqual([...screen.values()].map(e => [e.nativeItemId.replace(/^toolu_.*/, "tool"), e.state, e.body ?? e.name]), [
    ["msg_a:0", "completed", "Plan: read."], ["msg_a:1", "completed", "Reading the task"], ["tool", "completed", "Read"],
    ["msg_b:0", "interrupted", "All is "], ["msg_c:0", "completed", "All is done."]]);
  assert.deepEqual(history.map(e => [e.id, e.body]), [...screen.values()].filter(e => e.state === "completed").map(e => [e.id, e.body]));
  assert.equal(history.at(-1)!.phase, "final_answer", "the final answer is the text that was streamed, not a second one");
  assert.equal(updates.filter(u => u.entry?.nativeItemId === "msg_c:0").length, 2, "its start and its end; a repeat would cut a long answer on the screen back to the 4 KB preview");
  assert.doesNotMatch(JSON.stringify(updates), /SECRET|secret\.txt|file_path|SUBAGENT|sig-private/, "no tool input, tool result, subagent text or signature");
});

test("a process that dies in the middle of a sentence leaves nothing running", async () => {
  const { turn, updates, history } = await streamedTurn("stream-crash");
  assert.equal(turn.status, "failed");
  assert.deepEqual([...screenOf(updates).values()].map(e => [e.nativeItemId, e.state, e.body]), [["msg_a:0", "interrupted", "Half a"]]);
  assert.ok(updates.at(-1)!.turn, "the Turn's end is the last thing reported");
  assert.deepEqual(history, []);
});

test("a model probe is one process of its own: answered, refused with its category, or given up, and never a Session", async () => {
  for (const [mode, expected] of [["ok", "passed"], ["auth", "refused"], ["hang", "error"], ["crash", "error"]] as const) {
    const h = await setup(mode);
    try {
      const result = await h.adapter.probeModel({ model: "claude-fake-1", cwd: h.cwd }, mode === "hang" ? 1_500 : 15_000);
      assert.equal(result.outcome, expected, `${mode}: ${JSON.stringify(result)}`);
      if (result.outcome === "refused") assert.equal(result.failure.category, "authentication_failed");
      const [launch, ...more] = await h.launches();
      assert.equal(more.length, 0, "one process per probe");
      assert.ok(launch!.argv.includes("--no-session-persistence"), "nothing of the probe is kept");
      assert.ok(!launch!.envKeys.includes("SECRET_TOKEN"));
      const deadline = Date.now() + 5_000;
      while (running(launch!.pid) && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 25));
      assert.equal(running(launch!.pid), false, "its process does not outlive it");
    } finally { await h.cleanup(); }
  }
});

test("a trial Turn is one process of its own with a Session's tools and rights, and only a finished answer is an answer", async () => {
  for (const [mode, expected] of [["ok", "answered"], ["auth", "refused"], ["hang", "error"], ["crash", "error"]] as const) {
    const h = await setup(mode);
    try {
      const result = await h.adapter.trialTurn({ model: "claude-fake-1", cwd: h.cwd, prompt: "see-images=?", questionReply: null, skills: {} }, mode === "hang" ? 1_500 : 15_000);
      assert.equal(result.outcome, expected, `${mode}: ${JSON.stringify(result)}`);
      if (result.outcome === "answered") { assert.ok(result.text); assert.equal(result.asked, false); assert.deepEqual([result.usage?.inputTokens, result.usage?.outputTokens, result.usage?.cacheReadInputTokens], [10, 5, 2]); }
      if (result.outcome === "refused") assert.equal(result.failure.category, "authentication_failed");
      const [launch, ...more] = await h.launches();
      assert.equal(more.length, 0);
      assert.ok(launch!.argv.includes("--no-session-persistence"), "nothing of the trial is kept");
      assert.ok(launch!.argv.includes("bypassPermissions") || launch!.argv.includes("--permission-mode=bypassPermissions"), "the rights of a Session");
      assert.ok(launch!.argv.some(arg => arg.includes("AskUserQuestion")), "the tools of a Session: no question of its own");
      assert.ok(!launch!.envKeys.includes("SECRET_TOKEN"));
      const deadline = Date.now() + 5_000;
      while (running(launch!.pid) && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 25));
      assert.equal(running(launch!.pid), false, "its process does not outlive it");
    } finally { await h.cleanup(); }
  }
});

test("a plain question is told one thing only, has no tools, and may change nothing", async () => {
  const h = await setup("ok");
  try {
    const result = await h.adapter.trialTurn({ model: "claude-fake-1", cwd: h.cwd, prompt: "A question", questionReply: null, skills: {}, plain: { instructions: "Only the name." } });
    assert.equal(result.outcome, "answered", JSON.stringify(result));
    const [launch] = await h.launches(), argv = launch!.argv;
    for (const arg of ["--tools=", "--max-turns=1", "--permission-mode=dontAsk", "--no-session-persistence"]) assert.ok(argv.includes(arg), `${arg} in ${argv.join(" ")}`);
    assert.ok(!/bypassPermissions|dangerously/.test(argv.join(" ")), argv.join(" "));
  } finally { await h.cleanup(); }
});

test("what Claude read and ran while it looked at a copy is counted", async () => {
  const h = await setup("ok");
  try {
    const spec = { model: "claude-fake-1", cwd: h.cwd, prompt: "A question", questionReply: null, skills: {} };
    const result = await h.adapter.trialTurn({ ...spec, review: { instructions: "Look at what the other one changed." } });
    assert.ok(result.outcome === "answered" && result.looked, JSON.stringify(result)); assert.equal((await h.launches()).length, 1);
    // How hard it thinks is said when it is started; one Claude does not have starts nothing.
    await h.adapter.trialTurn({ ...spec, effort: "high" }); assert.equal((await h.adapter.trialTurn({ ...spec, effort: "minimal" })).outcome, "error");
    assert.deepEqual((await h.launches()).map(({ argv }) => flagValues(argv, "effort")), [[], ["high"]]);
  } finally { await h.cleanup(); }
});

test("what is handed to Claude is what was written", async () => {
  const h = await setup("ok", { envPassthrough: ["FAKE_CLAUDE_MODE", "FAKE_CLAUDE_LOG", "FAKE_CLAUDE_HEARD"] }), heard = join(h.root, "heard.log");
  const adapter = new ClaudeAgentSdkAdapter({ ...h.options, environment: { ...h.options.environment, FAKE_CLAUDE_HEARD: heard } });
  try {
    await adapter.open();
    const binding = await adapter.create(h.spec), run = randomUUID(), words = `${marker(run)}\nDo the task`;
    await settled(adapter, binding, (await adapter.startTurn(binding, words, run)).id);
    for (const message of ["A message", "/clear and go on"]) {
      assert.equal((await adapter.qualifyConversationThread(binding)).available, true);
      await settled(adapter, binding, (await adapter.startConversationTurn(binding, message, randomUUID())).id);
    }
    assert.equal((await adapter.trialTurn({ model: null, cwd: h.cwd, prompt: "A question", questionReply: null, skills: {} })).outcome, "answered");
    assert.equal((await adapter.probeModel({ model: null, cwd: h.cwd })).outcome, "passed");
    const said = (await readFile(heard, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as { message: { content: string | Array<{ text: string }> }; client_composed?: boolean });
    const text = (content: string | Array<{ text: string }>) => typeof content === "string" ? content : content.map(block => block.text).join("");
    assert.deepEqual(said.map(message => text(message.message.content)), [words, "A message", "/clear and go on", "A question", "Reply with OK and nothing else."], "one message each, word for word");
    assert.ok(said.every(message => message.client_composed === true));
  } finally { await adapter.close(); await h.cleanup(); }
});

test("a Claude Code that is too old, or does not say how old it is, starts nothing", async () => {
  for (const [version, reason] of [["2.1.318", /2\.1\.318 is too old.*2\.1\.319/], ["1.9.999", /too old/], ["unknown", /did not report its version/], ["2.1.319", null], ["2.2.0", null], ["3.0.1", null]] as const) {
    const h = await setup(), environment = { ...h.options.environment, FAKE_CLAUDE_VERSION: version };
    const adapter = new ClaudeAgentSdkAdapter({ ...h.options, environment, envPassthrough: [...h.options.envPassthrough!, "FAKE_CLAUDE_VERSION"] });
    try {
      await adapter.open();
      // A Session made while the CLI was still a newer one.
      const binding = await h.adapter.create(h.spec), operationId = randomUUID();
      await adapter.registerBinding(binding);
      if (!reason) {
        assert.equal(await adapter.unfitEngine(), null, version);
        assert.equal((await settled(adapter, binding, (await adapter.startTurn(binding, "Do the task", operationId)).id)).status, "completed", version);
        continue;
      }
      assert.deepEqual(await adapter.unfitEngine(), { name: "Claude Code", version: version === "unknown" ? null : version, needs: "2.1.319" }, "asked before anything is written down about a start");
      await assert.rejects(adapter.startTurn(binding, "Do the task", operationId), (error: Error) => error instanceof RuntimeNotSentError && reason.test(error.message));
      const admission = await adapter.qualifyConversationThread(binding);
      assert.equal(admission.available, false); assert.match(admission.reason, reason);
      const [probe, trial] = [await adapter.probeModel({ model: null, cwd: h.cwd }), await adapter.trialTurn({ model: null, cwd: h.cwd, prompt: "A question", questionReply: null, skills: {} })];
      assert.ok(probe.outcome === "error" && reason.test(probe.detail)); assert.ok(trial.outcome === "error" && reason.test(trial.detail));
      assert.deepEqual(await h.launches(), [], "no process was started");
      assert.deepEqual((await adapter.listTurns(binding)).data, [], "and nothing is left behind, so the same operation may be tried again");
    } finally { await adapter.close(); await h.cleanup(); }
  }
});

test("closed while the version was being read, neither a trial nor a probe starts a process afterwards", async () => {
  for (const kind of ["trial", "probe"] as const) {
    const h = await setup();
    try {
      await h.adapter.engineVersion();
      const waiting = kind === "trial" ? h.adapter.trialTurn({ model: null, cwd: h.cwd, prompt: "A question", questionReply: null, skills: {} }) : h.adapter.probeModel({ model: null, cwd: h.cwd });
      await h.adapter.close();
      const { outcome } = await waiting;
      assert.deepEqual([outcome, await h.launches().catch(() => [])], ["error", []], kind);
    } finally { await h.adapter.close(); await h.cleanup(); }
  }
});

test("a Claude Code that neither says its version nor goes when told is given up on in time, and nothing of it is left running", { timeout: 10_000 }, async t => {
  const h = await setup(), file = join(h.cwd, "claude.mjs"), started = join(h.cwd, "started");
  await writeFile(file, `import { writeFileSync } from "node:fs"; process.on("SIGTERM", () => {}); writeFileSync(${JSON.stringify(started)}, String(process.pid)); setTimeout(() => {}, 20_000);\n`);
  const adapter = new ClaudeAgentSdkAdapter({ ...h.options, executable: file });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const until = async (seen: () => Promise<boolean>) => { while (!await seen()) await new Promise(done => setImmediate(done)); };
  try {
    const asked = adapter.unfitEngine();
    await until(async () => !!await readFile(started, "utf8").catch(() => ""));
    const pid = Number(await readFile(started, "utf8"));
    t.mock.timers.tick(15_000);
    assert.deepEqual(await asked, { name: "Claude Code", version: null, needs: "2.1.319" });
    await until(async () => !running(pid));
  } finally { t.mock.timers.reset(); await adapter.close(); await h.cleanup(); }
});

test("a version nothing may be started on is asked for again only after a while, or as soon as the file is another one", async t => {
  const h = await setup(), file = join(h.cwd, "claude.mjs"), asked = join(h.cwd, "asked");
  const says = (version: string) => writeFile(file, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(asked)}, "."); console.log(${JSON.stringify(version)});\n`);
  const adapter = new ClaudeAgentSdkAdapter({ ...h.options, executable: file });
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  try {
    await says("no idea");
    for (let turn = 0; turn < 3; turn++) assert.equal((await adapter.unfitEngine())?.version, null);
    assert.equal(await readFile(asked, "utf8"), ".");
    t.mock.timers.tick(61_000); assert.equal((await adapter.unfitEngine())?.version, null);
    assert.equal(await readFile(asked, "utf8"), "..");
    // A file that only hands on to another one stays the same while that one is replaced.
    const behind = join(h.cwd, "behind"); await writeFile(behind, "2.1.318");
    await writeFile(file, `import { appendFileSync, readFileSync } from "node:fs"; appendFileSync(${JSON.stringify(asked)}, "+"); console.log(readFileSync(${JSON.stringify(behind)}, "utf8"));\n`);
    for (let turn = 0; turn < 3; turn++) assert.equal((await adapter.unfitEngine())?.version, "2.1.318");
    await writeFile(behind, "2.1.319"); t.mock.timers.tick(61_000);
    for (let turn = 0; turn < 3; turn++) { assert.equal(await adapter.unfitEngine(), null); t.mock.timers.tick(61_000); }
    assert.equal(await readFile(asked, "utf8"), "..++", "one that will do is not asked again");
    await says("9.8.7 (Claude Code)"); assert.equal(await adapter.unfitEngine(), null);
  } finally { await adapter.close(); await h.cleanup(); }
});

test("a trial under way ends with the service: its process is gone before the stop returns", async () => {
  for (const way of ["signal", "close"] as const) {
    const h = await setup("hang"), halt = new AbortController();
    try {
      const waiting = h.adapter.trialTurn({ model: "claude-fake-1", cwd: h.cwd, prompt: "see-images=?", questionReply: null, skills: {}, signal: halt.signal });
      const deadline = Date.now() + 15_000;
      let launched = await h.launches().catch(() => []);
      while (!launched.length && Date.now() < deadline) { await new Promise(done => setTimeout(done, 25)); launched = await h.launches().catch(() => []); }
      const { pid } = launched[0]!;
      assert.equal(running(pid), true);
      if (way === "close") { await h.adapter.close(); assert.equal(running(pid), false, "close waits for it"); }
      else halt.abort();
      const result = await waiting;
      assert.match(result.outcome === "error" ? result.detail : "", /stopped/);
      assert.equal(running(pid), false, way);
    } finally { await h.cleanup(); }
  }
});

test("a trial whose process would not end is over all the same, and closing says so until the process is gone", async t => {
  const h = await setup("hang"), halt = new AbortController(), kill = process.kill.bind(process);
  let pid = 0;
  try {
    const waiting = h.adapter.trialTurn({ model: "claude-fake-1", cwd: h.cwd, prompt: "see-images=?", questionReply: null, skills: {}, signal: halt.signal });
    while (!pid) { await new Promise(done => setTimeout(done, 25)); pid = (await h.launches().catch(() => []))[0]?.pid ?? 0; }
    kill(pid, "SIGSTOP"); // nor does it end by itself; signals to it are lost from here on
    t.mock.method(process, "kill", (target: number, signal?: NodeJS.Signals | 0) => target < 0 ? true : kill(target, signal));
    t.mock.method(ChildProcess.prototype, "kill", () => true);
    const began = Date.now();
    halt.abort();
    const result = await waiting;
    assert.match(result.outcome === "error" ? result.detail : "", /stopped/);
    assert.ok(Date.now() - began < 10_000, "it is not waited for without end");
    assert.equal(running(pid), true);
    await assert.rejects(h.adapter.close(), /did not exit/);
    t.mock.restoreAll();
    kill(-pid, "SIGKILL");
    while (running(pid)) await new Promise(done => setTimeout(done, 25));
    await h.adapter.close();
  } finally { t.mock.restoreAll(); if (pid && running(pid)) kill(-pid, "SIGKILL"); await h.cleanup(); }
});

test("the engine version is the bundled one's, or what the configured executable says", async () => {
  const h = await setup();
  try {
    assert.equal(await h.adapter.engineVersion(), "claude 9.8.7-fake");
    assert.match(await new ClaudeAgentSdkAdapter({ configDir: h.root }).engineVersion(), /^claude \d+\.\d+\.\d+$/);
  } finally { await h.cleanup(); }
});

test("pictures are refused as not sent before anything starts; the same Turn without them runs", async () => {
  const h = await setup();
  try {
    const binding = await h.adapter.create(h.spec);
    const operationId = randomUUID();
    const picture = join(h.root, "shot.png");
    await writeFile(picture, Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex"));
    await assert.rejects(h.adapter.startTurn(binding, `${marker(operationId)}\nLook at this`, operationId, undefined,
      { images: [picture] }), (error: Error) => error instanceof RuntimeNotSentError && /no image input/.test(error.message));
    assert.deepEqual(await h.launches(), [], "no process was started");
    assert.deepEqual((await h.adapter.listTurns(binding)).data, [], "no Turn was recorded");
    const started = await h.adapter.startTurn(binding, `${marker(operationId)}\nLook at this`, operationId, undefined, { images: [] });
    assert.equal((await settled(h.adapter, binding, started.id)).status, "completed");
    assert.equal((await h.launches()).length, 1);
  } finally { await h.cleanup(); }
});
