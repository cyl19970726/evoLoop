import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { CodexAppServerAdapter } from "../src/index.js";

const fixture = resolve(import.meta.dirname, "fixture.mjs");
async function open(mode: string, expectedVersion = "codex-cli 0.166.0-alpha.6"): Promise<CodexAppServerAdapter> {
  const adapter = new CodexAppServerAdapter({ executable: process.execPath, spawnArgs: [fixture, mode],
    expectedVersion, initializationTimeoutMs: 5000, requestTimeoutMs: 500 });
  await adapter.open();
  return adapter;
}

test("capability lists keep valid skills, installed plugins and MCP servers for one cwd", async t => {
  const adapter = await open("capability-lists"); t.after(() => adapter.close());
  const listed = await adapter.listCapabilities("/tmp/evoloop-fixture");
  assert.deepEqual(listed.skills.map(skill => [skill.name, skill.scope, skill.pluginId]),
    [["alpha", "repo", null], ["mine", "user", "tools@local"], ["skill-installer", "system", null]]);
  assert.equal(listed.skills[1]!.description!.length, 500, "descriptions are bounded");
  assert.deepEqual(listed.plugins, [{ name: "tools", enabled: true }, { name: "off", enabled: false }]);
  assert.deepEqual(listed.mcpServers, [{ name: "docs", auth: "oAuth" }]);
  assert.deepEqual(listed.errors, []);
  const skillsOnly = await adapter.listCapabilities("/tmp/evoloop-fixture", { skillsOnly: true });
  assert.equal(skillsOnly.skills.length, 3);
  assert.equal(skillsOnly.plugins, null);
  assert.equal(skillsOnly.mcpServers, null);
});

test("plugin and MCP lists are best effort; a failed list is named without its message", async t => {
  const adapter = await open("capability-lists-partial"); t.after(() => adapter.close());
  const listed = await adapter.listCapabilities("/tmp/evoloop-fixture");
  assert.equal(listed.skills.length, 3);
  assert.equal(listed.plugins, null);
  assert.equal(listed.mcpServers, null);
  assert.deepEqual(listed.errors, ["plugin/list", "mcpServerStatus/list"]);
  assert.ok(!JSON.stringify(listed).includes("private"));
  assert.equal(adapter.isReady(), true, "a timed-out list does not disconnect the App Server");
});

test("capability lists need a protocol that has them and an absolute normalized cwd", async t => {
  const old = await open("capability-lists", "codex-cli 0.164.0-alpha.11.1"); t.after(() => old.close());
  await assert.rejects(old.listCapabilities("/tmp/evoloop-fixture"), /newer Codex protocol/);
  const adapter = await open("capability-lists"); t.after(() => adapter.close());
  await assert.rejects(adapter.listCapabilities("relative/dir"), /invalid cwd/);
  await assert.rejects(adapter.listCapabilities("/tmp/../tmp/evoloop-fixture"), /invalid cwd/);
});

for (const fault of ['malformed', 'overlong', 'exit']) {
  test(`catalog ${fault} leaves two original Turns readable on their owner connection`, { timeout: 8000 }, async t => {
    type Detail = import("../src/index.js").NativeChildExitDetail;
    const failedProbe = Promise.withResolvers<Detail>();
    const stoppedProbe = Promise.withResolvers<Detail>();
    const details: Detail[] = [];
    const adapter = new CodexAppServerAdapter({ executable: process.execPath, spawnArgs: [fixture, 'capability-lists-fault-' + fault],
      expectedVersion: 'codex-cli 0.170.0', maxLineBytes: 4096, initializationTimeoutMs: 5000, requestTimeoutMs: 1000,
      onChildDetail: detail => {
        if (detail.purpose !== 'capability_probe') return;
        details.push(detail);
        if (detail.firstLossReason === 'adapter_closed') stoppedProbe.resolve(detail);
        else failedProbe.resolve(detail);
      } });
    t.after(() => adapter.close());
    await adapter.open();
    const spec = { actorId: 'fixture', projectId: 'project', roleId: 'role', cwd: '/tmp/evoloop-fixture',
      authorizationScope: 'task:fixture', model: 'gpt-6-sol', sandbox: 'danger-full-access' as const, approvalPolicy: 'never' as const };
    const a = await adapter.create({ ...spec, sessionId: 'a' });
    const b = await adapter.create({ ...spec, sessionId: 'b' });
    const aTurn = await adapter.startTurn(a, 'original A', 'op-a');
    const bTurn = await adapter.startTurn(b, 'original B', 'op-b');
    const owner = adapter.nativeInputConnectionId();
    let disconnects = 0;
    adapter.onDisconnect(() => { disconnects++; });
    const result = await adapter.listCapabilities(spec.cwd);
    assert.equal(result.skills.length, 3);
    assert.deepEqual(result.errors, ['plugin/list', 'mcpServerStatus/list']);
    assert.equal(adapter.isReady(), true, 'a catalog fault cannot take the execution connection down');
    assert.equal(adapter.nativeInputConnectionId(), owner);
    assert.equal(disconnects, 0);
    assert.deepEqual(adapter.listChildDiagnostics(), []);
    for (const [binding, turn] of [[a, aTurn], [b, bTurn]] as const) {
      const turns = await adapter.listTurns(binding);
      assert.deepEqual(turns.data.map(item => [item.id, item.status]), [[turn.id, 'inProgress']]);
    }
    await assert.rejects(() => adapter.startTurn(a, 'must not replay', 'op-a'), /already attempted/);
    const recovered = await Promise.all([
      adapter.listCapabilities(spec.cwd, { skillsOnly: true }),
      adapter.listCapabilities(spec.cwd, { skillsOnly: true }),
    ]);
    assert.deepEqual(recovered.map(list => list.skills.length), [3, 3], 'concurrent queries share one replacement probe');
    await adapter.close();
    const failed = await failedProbe.promise;
    assert.equal(failed.exitCode, 0);
    assert.ok(failed.recentProtocol.some(entry => entry.method === 'plugin/list' && entry.direction === 'out'));
    if (fault !== 'exit') {
      assert.equal(failed.firstLossReason, fault === 'malformed' ? 'protocol_error' : 'line_limit');
      assert.equal(failed.firstLossDetail, fault === 'malformed' ? 'malformed JSON' : 'stdout line exceeded limit');
      assert.match(failed.stderrTail, /failed to record rollout items/);
    }
    await stoppedProbe.promise;
    assert.equal(details.length, 2, 'closing the owner reaps the single live replacement probe');
    assert.ok(details.every(detail =>
      detail.recentProtocol.every(entry => entry.method !== 'thread/start' && entry.method !== 'turn/start')));
  });
}
