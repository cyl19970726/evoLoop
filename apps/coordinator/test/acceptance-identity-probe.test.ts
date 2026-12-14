import { WorkflowService } from "@evoloop/core";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AcceptanceIdentityProbe } from "../src/acceptance-relay/identity-probe.js";
import { buildServer } from "../src/server.js";

test("only the exact configured CLI authenticated to this coordinator as the project's independent agent qualifies",async t=>{
  const projectId=randomUUID(), otherProject=randomUUID(), probe=new AcceptanceIdentityProbe();
  const scratch=await mkdtemp(join(tmpdir(),"acceptance-cli-"));
  t.after(()=>rm(scratch,{recursive:true,force:true}));
  for(const sample of [
    {name:"project-agent",permission:"task",human:false,foreign:false,other:false,expected:true},
    {name:"document-only",permission:"document",human:false,foreign:false,other:false,expected:false},
    {name:"human",permission:"task",human:true,foreign:false,other:false,expected:false},
    {name:"other-project",permission:"task",human:false,foreign:false,other:true,expected:false},
    {name:"rotated-token",permission:"task",human:false,foreign:false,other:false,expected:false},
    {name:"other-service",permission:"task",human:false,foreign:true,other:false,expected:false},
  ] as const){
    const token=randomUUID();
    const app=await buildServer({service:new WorkflowService({} as never),observeAcceptanceIdentity:sample.foreign?new AcceptanceIdentityProbe().observe:probe.observe,
      ...(sample.name==="rotated-token" ? {acceptanceRelayCredentials:async()=>[]} : {}),
      credentials:[{token,actorId:"qa",identityKind:sample.human?"human":"agent",permissions:[sample.permission],projectIds:[sample.other?otherProject:projectId]}]});
    try{
      const origin=await app.listen({host:"127.0.0.1",port:0});
      const cli=fileURLToPath(new URL("../../cli/dist/main.js",import.meta.url));
      const wrapper=join(scratch,sample.name+".mjs");
      await writeFile(wrapper,`#!${process.execPath}
process.env.EVOLOOP_API_URL=${JSON.stringify(origin)};
        process.env.EVOLOOP_TOKEN=${JSON.stringify(token)};
        await import(${JSON.stringify(cli)});`,{mode:0o700});
      assert.equal(await probe.verify(wrapper,projectId,"qa"),sample.expected,sample.name);
    }finally{await app.close();}
  }
});
