import assert from "node:assert/strict";
import test from "node:test";
import type { AuthConfig } from "@evoloop/contracts";
import type { Reader } from "@evoloop/contracts/ports";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import { ConfigurationSectionClosed } from "../src/configuration-sections.js";
import { createCommunicationAuthority } from "../src/session-messages/communication.js";
import type { loadIntegrations } from "../src/configuration.js";

const projectId = "project";
const members = ["lead", "requirements", "owner", "other-human", "daily", "clock", "notice", "worker", "reviewer"];
const credentials: AuthConfig = members.map(actorId => ({
  token: "unused", actorId, projectIds:[projectId], permissions:["task","session","management"],
  decisions: true, identityKind: ["owner","other-human"].includes(actorId) ? "human" : "agent",
  ...(actorId === "lead" ? {senderClass:"leader"} : actorId === "requirements" ? {senderClass:"requirements"} : {}),
}));
const target = (actor: string) => ({projectId, id:`session-${actor}`, roleId:"shared-role", actorId:"booking",
  cwd:"/example", authorizationScope:"project"} as RuntimeSessionRecord);

function fixture() {
  const config = {
    projectOwners:[{projectId,actorId:"owner"}],
    scheduling:{enabled:true,grants:[{projectId,actorId:"clock"}],taskTimingGrants:[{projectId,actorId:"daily"}]},
    leaderResultNotices:{enabled:true,targets:[{projectId,receiverActorId:"lead",senderActorId:"notice"}]},
    runtime:{enabled:true,materialCli:members.map(actorId=>({
      projectId,sessionId:target(actorId).id,cliActorId:actorId,sessionActorId:"booking",
    }))},
    sessionMessages:{enabled:true,grants:[]},
  } as unknown as Awaited<ReturnType<typeof loadIntegrations>>;
  const reader = {openTaskCommunicationParticipants: async (id:string) => id==="open" ? [{actorId:"worker",sessionId:target("worker").id},{actorId:"reviewer",sessionId:null}] : []} as unknown as Reader;
  const authority = createCommunicationAuthority(async()=>config,async()=>credentials);
  return {config, authority, reader, dispatch:(sender:string,receiver:string,taskId?:string) =>
    authority.check({...reader,getRuntimeSession:async()=>target(receiver)}, {projectId,sender,sessionId:target(receiver).id,action:"dispatch",taskId}),
    send:(sender:string,receiver:string,taskId?:string,origin?:"hub")=>
    authority.ordinaryGrant(reader,{projectId,sender,origin,taskId,action:"message"},target(receiver))};
}

test("central identities are bidirectional, configured scheduler and result identities are outbound only",async()=>{
  const {send,dispatch} = fixture();
  for(const central of ["lead","requirements","owner"]){
    assert.equal((await send(central,"worker")).receiverActorId,"worker");
    assert.equal((await send("worker",central)).receiverActorId,central);
  }
  for(const sender of ["daily","clock","notice"]){
    assert.equal((await send(sender,"worker")).senderActorId,sender);
    await dispatch(sender,"worker");
    await assert.rejects(send("worker",sender),/规则三/);
  }
  await assert.rejects(send("other-human","worker"),/规则三/);
  await assert.rejects(dispatch("worker","reviewer","open"),/规则三/);
});

test("while the section that names the scheduler is wrong nobody who may be it is refused as a member; what a member may do goes on", async () => {
  const {send,dispatch,config,reader} = fixture();
  const closed = (error: unknown) => error instanceof ConfigurationSectionClosed && error.section === "scheduling";
  Object.defineProperty(config, "scheduling", { get() { throw new ConfigurationSectionClosed("scheduling"); } });
  for (const refused of [() => dispatch("clock","worker"), () => send("daily","worker")]) await assert.rejects(refused(), closed);
  assert.equal((await send("worker","reviewer","open")).receiverActorId,"reviewer");
  assert.equal((await send("lead","worker")).receiverActorId,"worker"); await dispatch("notice","worker");
  // It could not be the scheduler whatever stands there, or it is refused for something else: refused as ever.
  const authority = createCommunicationAuthority(async()=>config, async()=>credentials.map(entry => entry.actorId === "worker" ? {...entry,decisions:false} : entry));
  await assert.rejects(authority.ordinaryGrant(reader,{projectId,sender:"worker",action:"message"},target("clock")), {code:"COMMUNICATION_TASK_REQUIRED"});
  await assert.rejects(authority.check({getTaskRevision:async()=>null} as unknown as Reader, {projectId,sender:"clock",taskId:"open",taskRevisionId:"other",action:"dispatch"}), {code:"TASK_REVISION_MISMATCH"});
});

test("task context requires both current participants; closure, an unrelated Task and a missing context refuse",async()=>{
  const {send, authority, reader} = fixture();
  await assert.rejects(authority.ordinaryGrant(reader, {projectId, sender:"reviewer", sessionId:"different-session", taskId:"open", action:"message"}, target("worker")), /消息目标与项目或会话不匹配/);
  assert.equal((await send("worker","reviewer","open")).receiverActorId,"reviewer");
  for (const task of [undefined,"other","closed"]) await assert.rejects(send("worker","reviewer",task),/规则三/);
  await assert.rejects(send("other-human","reviewer","open"),/规则三/);
});

test("explicit grants retain their bound quota and Hub authority matches the precise target and origin",async()=>{
  const {send,config} = fixture();
  const session=target("worker");
  const grant = {enabled:true,projectId,sessionId:session.id,receiverRoleId:session.roleId,cwd:session.cwd,
    senderActorId:"lead",receiverActorId:"worker",senderKind:"local" as const,maxTurns:3};
  config.sessionMessages!.grants.push(grant, {...grant,senderKind:"hub",senderActorId:"remote"});
  assert.equal((await send("lead","worker")).maxTurns,3);
  assert.equal((await send("remote","worker",undefined,"hub")).maxTurns,3);
  await assert.rejects(send("remote","lead",undefined,"hub"));
  await assert.rejects(send("lead","worker",undefined,"hub"));
  await assert.rejects(send("remote","worker"));
  config.sessionMessages!.grants.push({...grant,senderActorId:"reviewer"});
  assert.equal((await send("reviewer","worker")).maxTurns,3);
});

test("an active direct Run identifies its exact business signer independently of the reservation actor", async () => {
  const {authority, reader} = fixture();
  const scopedReader = {...reader,
    getRuntimeSession:async (id:string) => id === target("worker").id ? target("worker") : null,
    getTaskRevision: async (id:string, rev:string) => id==="open" && rev==="fixed" ? {} : null,
    openTaskCommunicationParticipants: async () => [{actorId:null, sessionId:target("worker").id},{actorId:"reviewer",sessionId:null}],
  } as Reader;
  const send = (from:string, to:string, revision="fixed") => authority.ordinaryGrant(scopedReader,
    {projectId,sender:from,action:"message",taskId:"open",taskRevisionId:revision},target(to));
  assert.equal((await send("worker","reviewer")).receiverActorId,"reviewer");
  assert.equal((await send("reviewer","worker")).receiverActorId,"worker");
  await assert.rejects(send("reviewer","other-human"),/规则三/);
  await assert.rejects(send("worker","reviewer","unrelated"),{code:"TASK_REVISION_MISMATCH"});
});

test("an explicitly declared business identity takes precedence over the notice recipient", async () => {
  const {config, reader} = fixture();
  const auth = credentials.map(e => e.actorId === "lead" ? {...e,senderClass:"session" as const} : e);
  const authority = createCommunicationAuthority(async()=>config,async()=>auth);
  await assert.rejects(authority.ordinaryGrant(reader,{projectId,sender:"lead",action:"message"},target("worker")), /业务会话.*冲突/);
  await assert.rejects(authority.ordinaryGrant(reader,{projectId,sender:"worker",action:"message"},target("lead")), /业务会话.*冲突/);
});

test("team.yml task channels narrow which participants of a shared Task may message each other", async () => {
  const {config, authority, reader} = fixture();
  const send = (from:string, to:string) => authority.ordinaryGrant(reader,{projectId,sender:from,action:"message",taskId:"open"},target(to));
  (config as {teamTaskChannels?: Map<string, Set<string>>}).teamTaskChannels = new Map([[projectId, new Set(["worker\nreviewer"])]]);
  assert.equal((await send("worker","reviewer")).receiverActorId,"reviewer");
  await assert.rejects(send("reviewer","worker"),/规则三/);
  assert.equal((await send("lead","worker")).receiverActorId,"worker");
  (config as {teamTaskChannels?: Map<string, Set<string>>}).teamTaskChannels = new Map([["another-project", new Set<string>()]]);
  assert.equal((await send("reviewer","worker")).receiverActorId,"worker");
});
