import test from "node:test";
import assert from "node:assert/strict";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";
import { authConfigSchema } from "../src/auth.js";
import { buildServer } from "../src/server.js";

test("single Role read uses authenticated project scope without listing roles", async t => {
  const projectId="20000001-0000-4000-8000-000000000001";
  const foreignProject="20000002-0000-4000-8000-000000000002";
  const roleId="20000003-0000-4000-8000-000000000003";
  const token="r".repeat(40);
  const credentials=authConfigSchema.parse([{token,actorId:"reader",projectIds:[projectId],permissions:[]}]);
  const seen: Array<{actorId:string;projectId:string;roleId:string}>=[];
  let listReads=0;
  const service={
    getRole: async (principal:{actorId:string;projectIds:string[]},pid:string,id:string) => {
      if (!principal.projectIds.includes(pid)) throw new DomainError("FORBIDDEN","foreign project");
      seen.push({actorId:principal.actorId,projectId:pid,roleId:id});
      return {projectId:pid,id,proposal:{title:"实际职责"}};
    },
    listRoles: async () => {listReads++;return {items:[],nextCursor:null};},
    listRoleRevisions: async () => [], listRoleReviews: async () => [],
    listRoleHandoffs: async () => [], listRoleSessionBindings: async () => [],
  } as unknown as WorkflowService;
  const app=await buildServer({credentials,service}); t.after(()=>app.close());
  const url=`/api/projects/${projectId}/roles/${roleId}`;
  assert.equal((await app.inject({url})).statusCode,401);
  const allowed=await app.inject({url,headers:{authorization:`Bearer ${token}`}});
  assert.equal(allowed.statusCode,200);
  assert.equal(allowed.json().proposal.title,"实际职责");
  assert.deepEqual(seen,[{actorId:"reader",projectId,roleId}]);
  assert.equal(listReads,0);
  assert.equal((await app.inject({url:`/api/projects/${foreignProject}/roles/${roleId}`,headers:{authorization:`Bearer ${token}`}})).statusCode,403);
  assert.equal((await app.inject({url:`/api/projects/${projectId}/roles/not-a-uuid`,headers:{authorization:`Bearer ${token}`}})).statusCode,400);
});

test("a starting template stays established while a revision of its Role is pending, by the text accepted last", async t => {
  const projectId="20000001-0000-4000-8000-000000000001",token="r".repeat(40);
  const credentials=authConfigSchema.parse([{token,actorId:"reader",projectIds:[projectId],permissions:[]}]);
  const lead={templateKey:"lead",roleClass:"system"},plain={templateKey:null,roleClass:"business"};
  let roles: Array<{id:string;state:string;proposal:typeof lead|typeof plain}>=[],accepted: Record<string,{state:string;proposal:typeof lead|typeof plain}>={};
  const service={listRoles:async()=>({items:roles,nextCursor:null}),getLastStandingRoleRevision:async(_who:unknown,_project:string,id:string)=>accepted[id]??null} as unknown as WorkflowService;
  Object.assign(service,Object.fromEntries(["listRoleRevisions","listRoleReviews","listRoleHandoffs","listRoleSessionBindings"].map(name=>[name,async()=>[]])));
  const app=await buildServer({credentials,service}); t.after(()=>app.close());
  const holds=async()=>{
    const response=await app.inject({url:`/api/projects/${projectId}/role-templates`,headers:{authorization:`Bearer ${token}`}});
    assert.equal(response.statusCode,200,response.body);
    const found=(response.json().templates as Array<{key:string;state:string;roleIds:string[]}>).find(item=>item.key==="lead")!;
    return [found.state,...found.roleIds];
  };
  roles=[{id:"a",state:"active",proposal:lead}];assert.deepEqual(await holds(),["established","a"]);
  accepted={a:{state:"active",proposal:lead}};
  roles=[{id:"a",state:"candidate",proposal:plain}];assert.deepEqual(await holds(),["established","a"],"what is only proposed does not take it away");
  roles=[{id:"a",state:"retirement-pending",proposal:lead}];assert.deepEqual(await holds(),["not-established"]);
  accepted={};
  roles=[{id:"a",state:"candidate",proposal:lead}];assert.deepEqual(await holds(),["not-established"],"nobody has accepted it yet");
});
