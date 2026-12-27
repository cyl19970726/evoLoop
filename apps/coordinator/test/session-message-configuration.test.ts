import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadIntegrations, selectMaterialCli, useRoleCompositions, useTeamCompositions } from "../src/configuration.ts";
import { createCommunicationAuthority } from "../src/session-messages/communication.ts";
import { closes, keepsRuntime, refused } from "./configuration-sections-fixture.js";

test("native input is a default-off capability of the fixed 0.164 child", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-input-config-")), path = join(dir, "integrations.json");
  try {
    await writeFile(path, JSON.stringify({ runtime: { enabled: true, grants: [] } }));
    assert.equal((await loadIntegrations(path)).runtime?.nativeUserInput, false);
    await writeFile(path, JSON.stringify({ runtime: { enabled: true, nativeUserInput: true, grants: [] } }));
    const right = (await loadIntegrations(path)).runtime;
    assert.equal(right?.nativeUserInput, true);
    await writeFile(path, JSON.stringify({ runtime: { enabled: true, nativeUserInput: true, protocolVersion: "0.154.0", grants: [] } }));
    await keepsRuntime(path, right);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("private Codex reasoning summary setting defaults to auto and accepts the four wire values", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-reasoning-config-"));
  const path = join(dir, "integrations.json");
  const write = (reasoningSummary?: string) => writeFile(path, JSON.stringify({ runtime: { enabled: true, grants: [], reasoningSummary } }));
  try {
    await write();
    assert.equal((await loadIntegrations(path)).runtime?.reasoningSummary, "auto");
    for (const setting of ["auto", "concise", "detailed", "none"]) {
      await write(setting);
      assert.equal((await loadIntegrations(path)).runtime?.reasoningSummary, setting);
    }
    const right = (await loadIntegrations(path)).runtime;
    await write("verbose");
    await keepsRuntime(path, right);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("material CLI entry follows exact Session and recipient across Tasks, with optional Task override", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-material-cli-config-")), path = join(dir, "integrations.json");
  const entry = { projectId: "00000000-0000-4000-8000-000000000001",
    sessionId: "00000000-0000-4000-8000-000000000002",
    sessionActorId: "requesting-owner", cliActorId: "actual-recipient", command: "/usr/local/bin/python3 /private/approved-cli.py" };
  try {
    await writeFile(path, JSON.stringify({runtime:{enabled:true,grants:[],materialCli:[entry]}}));
    assert.deepEqual((await loadIntegrations(path)).runtime?.materialCli[0], entry);
    const firstTask = "00000000-0000-4000-8000-000000000003", secondTask = "00000000-0000-4000-8000-000000000004";
    assert.deepEqual(selectMaterialCli([entry], entry.projectId, entry.sessionId, entry.sessionActorId, firstTask), entry);
    assert.deepEqual(selectMaterialCli([entry], entry.projectId, entry.sessionId, entry.sessionActorId, secondTask), entry,
      "one recipient CLI serves the next Task on the same Session");
    assert.equal(selectMaterialCli([entry], entry.projectId, entry.sessionId, "other-actor", secondTask), null);
    const override = {...entry,taskId:secondTask,command:"/private/other-cli"};
    assert.deepEqual(selectMaterialCli([entry,override],entry.projectId,entry.sessionId,entry.sessionActorId,secondTask),override);
    await writeFile(path, JSON.stringify({runtime:{enabled:true,grants:[],materialCli:[entry,entry]}}));
    await assert.rejects(loadIntegrations(path), refused("runtime.materialCli"));
    await writeFile(path, JSON.stringify({runtime:{enabled:true,grants:[],materialCli:[{...entry,command:"/usr/local/bin/python3 /private/x.py;cat /secret"}]}}));
    await assert.rejects(loadIntegrations(path), refused("runtime.materialCli"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("role-scoped CLI serves another authorized Session while exact bindings retain precedence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-role-cli-config-")), path = join(dir, "integrations.json");
  const projectId="00000000-0000-4000-8000-000000000001", roleId="00000000-0000-4000-8000-000000000002";
  const sessionId="00000000-0000-4000-8000-000000000003", taskId="00000000-0000-4000-8000-000000000004";
  const role={projectId,roleId,sessionActorId:"lead",cliActorId:"recipient",command:"/private/role-cli"};
  const exact={projectId,sessionId,sessionActorId:"lead",cliActorId:"recipient",command:"/private/session-cli"};
  try {
    await writeFile(path,JSON.stringify({runtime:{enabled:true,grants:[],materialCli:[role,exact]}}));
    const entries=(await loadIntegrations(path)).runtime!.materialCli;
    assert.deepEqual(selectMaterialCli(entries,projectId,sessionId,"lead",taskId,roleId),exact);
    assert.deepEqual(selectMaterialCli(entries,projectId,"00000000-0000-4000-8000-000000000005","lead",taskId,roleId),role);
    assert.equal(selectMaterialCli(entries,projectId,sessionId,"other",taskId,roleId),null);
    assert.deepEqual(selectMaterialCli(entries,projectId,sessionId,"lead",taskId,"00000000-0000-4000-8000-000000000006"),exact);
    await writeFile(path,JSON.stringify({runtime:{enabled:true,grants:[],materialCli:[{...role,sessionId}]}}));
    await assert.rejects(loadIntegrations(path),refused("runtime.materialCli"));
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test("ordinary message grants have independent bounds, actual receiver identity without an obsolete readonly switch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-message-config-"));
  const path = join(dir, "integrations.json");
  const grant = { projectId: "00000000-0000-4000-8000-000000000001", sessionId: "00000000-0000-4000-8000-000000000002",
    senderActorId: "lead", receiverActorId: "actual-worker", receiverRoleId: "role", cwd: dir, maxTurns: 2, enabled: true };
  try {
    await writeFile(path, JSON.stringify({ sessionMessages: { enabled: true, grants: [grant] } }));
    const config = await loadIntegrations(path);
    assert.equal(config.sessionMessages?.readOnlyProtocolVerified, undefined);
    assert.equal(config.sessionMessages?.grants[0]?.maxTurns, 2);
    const {maxTurns: _limit, ...unlimited} = grant;
    await writeFile(path, JSON.stringify({ sessionMessages: { enabled: true, grants: [unlimited] } }));
    assert.equal((await loadIntegrations(path)).sessionMessages?.grants[0]?.maxTurns, undefined);
    assert.equal(config.residentQueue, undefined);
    for (const maxTurns of [100, 200, 1000, 1001]) {
      await writeFile(path, JSON.stringify({ sessionMessages: { enabled: true, grants: [{ ...grant, maxTurns }] } }));
      assert.equal((await loadIntegrations(path)).sessionMessages?.grants[0]?.maxTurns, maxTurns);
    }
    for (const maxTurns of [0, 1.5, -1]) {
      await writeFile(path, JSON.stringify({ sessionMessages: { enabled: true, grants: [{ ...grant, maxTurns }] } }));
      await closes(loadIntegrations(path), "sessionMessages");
    }
    await writeFile(path, JSON.stringify({ sessionMessages: { enabled: true, grants: [grant, grant] } }));
    await closes(loadIntegrations(path), "sessionMessages");
    const { receiverActorId: _receiver, ...missingReceiver } = grant;
    await writeFile(path, JSON.stringify({ sessionMessages: { enabled: true, grants: [missingReceiver] } }));
    await closes(loadIntegrations(path), "sessionMessages");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("Leader result notices require one explicit managed target per project and distinct actors", async () => {
  const dir=await mkdtemp(join(tmpdir(),"evoloop-leader-result-config-"));
  const path=join(dir,"integrations.json");
  const target={projectId:"00000000-0000-4000-8000-000000000001",
    sessionId:"00000000-0000-4000-8000-000000000002",
    receiverRoleId:"00000000-0000-4000-8000-000000000003",
    receiverActorId:"actual-leader",senderActorId:"system:leader-result-notifier"};
  try {
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,targets:[target]}}));
    const loaded=await loadIntegrations(path);
    assert.equal(loaded.leaderResultNotices?.pollIntervalMs,2000);
    assert.equal(loaded.leaderResultNotices?.packets,false,"the packet switch is off unless the private configuration turns it on");
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,packets:true,targets:[target]}}));
    assert.equal((await loadIntegrations(path)).leaderResultNotices?.packets,true);
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,targets:[target]}}));
    assert.deepEqual(loaded.leaderResultNotices?.targets,[target]);
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,targets:[target,{...target,sessionId:"00000000-0000-4000-8000-000000000004"}]}}));
    await closes(loadIntegrations(path),"leaderResultNotices");
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,targets:[]}}));
    assert.deepEqual((await loadIntegrations(path)).leaderResultNotices?.targets,[],
      "a project with only an external Lead can leave notices pending for diagnosis");
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,targets:[{...target,senderActorId:target.receiverActorId}]}}));
    await closes(loadIntegrations(path),"leaderResultNotices");
    await writeFile(path,JSON.stringify({leaderResultNotices:{enabled:true,targets:[{...target,receiverRoleId:"external-link"}]}}));
    await closes(loadIntegrations(path),"leaderResultNotices");
  }finally{await rm(dir,{recursive:true,force:true});}
});

test("a team that cannot be read closes what it narrowed: task messages between members and the grants of whose Role is unknown", async t => {
  const dir = await mkdtemp(join(tmpdir(), "evoloop-unreadable-team-")), path = join(dir, "integrations.json");
  t.after(async () => { useTeamCompositions(() => [], () => []); useRoleCompositions(() => []); await rm(dir, { recursive: true, force: true }); });
  const projectId = "00000000-0000-4000-8000-000000000001", roleId = "00000000-0000-4000-8000-000000000002";
  const grant = (actorId: string) => ({ projectId, actorId, actionType: "pr.create", repository: "example", worktree: "/example",
    inputHash: "a".repeat(64), expiresAt: "2030-01-01T00:00:00Z", paths: ["src"] });
  await writeFile(path, JSON.stringify({ projectOwners: [{ projectId, actorId: "owner" }], sessionMessages: { enabled: true, grants: [] },
    scheduling: { enabled: true, grants: [], taskTimingGrants: [{ projectId, actorId: "clock", roleId }] },
    leaderResultNotices: { enabled: true, targets: [{ projectId, sessionId: roleId, receiverRoleId: roleId, receiverActorId: "lead", senderActorId: "notice" }] },
    residentQueue: { enabled: true, roleActors: [{ projectId, roleId, actorId: "known" }], actionGrants: [grant("known"), grant("unknown")] } }));
  useRoleCompositions(() => [{ projectId, roleId, settings: { can: ["pr.create"] } }]);
  const actors = ["owner", "lead", "clock", "maker", "checker", "other"];
  const flow = { maker: "author", checker: "checker" } as Record<string, string>;
  const reader = { openTaskCommunicationParticipants: async () => actors.map(actorId => ({ actorId, sessionId: null, flowRole: flow[actorId] })) } as never;
  const authority = createCommunicationAuthority(() => loadIntegrations(path), async () => actors.map(actorId => ({ token: "unused", actorId, projectIds: [projectId],
    permissions: ["task", "session", "management"], decisions: true, identityKind: actorId === "owner" ? "human" : "agent" })) as never);
  const says = async (sender: string, receiver: string) => {
    try { await authority.check(reader, { projectId, sender, receiver, taskId: "open", action: "message" }); return true; }
    catch (error) { assert.match(String(error), /规则三/); return false; }
  };
  const now = async () => ({ others: await says("maker", "other"), pair: [await says("maker", "checker"), await says("checker", "maker")],
    central: [await says("owner", "other"), await says("other", "owner"), await says("lead", "other"), await says("other", "lead"), await says("clock", "other")],
    can: (await loadIntegrations(path)).residentQueue!.actionGrants.map(g => g.actorId) });
  const before = { others: true, pair: [true, true], central: [true, true, true, true, true], can: ["known", "unknown"] };
  assert.deepEqual(await now(), before, "without a team file");
  let unreadable: { projectId: string }[] = [{ projectId }];
  useTeamCompositions(() => [], () => unreadable);
  assert.deepEqual(await now(), { ...before, others: false, can: ["known"] }, "a team this version cannot read");
  unreadable = [];
  assert.deepEqual(await now(), before, "readable again");
});
