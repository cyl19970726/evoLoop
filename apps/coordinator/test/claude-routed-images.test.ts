// Pictures sent to a Claude Session, directly or through the provider router, are refused as not sent before anything starts;
// the same operation without them runs. Real Claude adapter against the fake claude executable.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ClaudeAgentSdkAdapter } from "@evoloop/adapter-claude-agent-sdk";
import { RuntimeNotSentError, type RuntimeBinding, type RuntimePort, type RuntimeProvider } from "@evoloop/contracts/runtime";
import { ProviderRoutedRuntime } from "../src/runtime/routed.js";
import type { ManagedRuntime } from "../src/runtime/runner.js";

const fake = fileURLToPath(new URL("../../../packages/adapter-claude-agent-sdk/test/fake-claude.mjs", import.meta.url));

async function settle(port: RuntimePort, binding: RuntimeBinding, turnId: string) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const turn = (await port.listTurns(binding)).data.find(candidate => candidate.id === turnId);
    if (turn?.completedAtUtc) return turn;
    if (Date.now() > deadline) throw new Error("Turn did not settle");
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

test("pictures for a Claude Session are refused before any process, Turn or attempt, directly and through the router; without them the same operation runs", async () => {
  for (const routed of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), "evoloop-claude-images-"));
    const cwd = join(root, "work"), log = join(root, "fake.log"); await mkdir(cwd);
    const adapter = new ClaudeAgentSdkAdapter({ configDir: join(root, "config"), executable: fake, startTimeoutMs: 15_000,
      environment: { PATH: process.env.PATH, HOME: process.env.HOME, FAKE_CLAUDE_MODE: "ok", FAKE_CLAUDE_LOG: log },
      envPassthrough: ["FAKE_CLAUDE_MODE", "FAKE_CLAUDE_LOG"], verifyBinding: async () => true });
    const port: RuntimePort = routed
      ? new ProviderRoutedRuntime(new Map<RuntimeProvider, ManagedRuntime>([["claude", adapter as unknown as ManagedRuntime]]), "claude") as unknown as RuntimePort
      : adapter;
    await port.open();
    try {
      const binding = await port.create({ actorId: "agent", sessionId: randomUUID(), roleId: "role", projectId: randomUUID(), cwd, provider: "claude",
        authorizationScope: "project", sandbox: "danger-full-access", approvalPolicy: "never" });
      const operationId = randomUUID(), picture = join(root, "shot.png");
      await writeFile(picture, Buffer.from("89504e470d0a1a0a", "hex"));
      const input = `[evoloop-run-operation:${operationId}]\nLook at the picture`;
      await assert.rejects(port.startTurn(binding, input, operationId, undefined, { images: [picture] }),
        (error: Error) => error instanceof RuntimeNotSentError, `${routed ? "routed" : "direct"}: refused as not sent`);
      const launches = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).length;
      assert.equal(await launches(), 0, "no process was started");
      assert.deepEqual((await port.listTurns(binding)).data, [], "no Turn was recorded");
      const started = await port.startTurn(binding, input, operationId);
      assert.equal((await settle(port, binding, started.id)).status, "completed");
      assert.equal(await launches(), 1);
      assert.equal((await port.listTurns(binding)).data.length, 1, "one Turn for the operation");
    } finally { await port.close(); await rm(root, { recursive: true, force: true }); }
  }
});
