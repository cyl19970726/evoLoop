import { createHash } from "node:crypto";
import { hasDecisionAuthority, isProjectMember, type Principal, type ResidentQueue, type ResidentQueueEntry }
  from "@evoloop/contracts";
import type { WorkflowService } from "@evoloop/core";
import { DomainError } from "@evoloop/contracts/ports";

const terminal=new Set(["completed","failed","interrupted"]);
export function queueIntentId(...parts:string[]):string {
  const h=createHash("sha256").update(parts.join("\0")).digest("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-8${h.slice(17,20)}-${h.slice(20,32)}`;
}
export class ResidentQueuePump {
  private timer:ReturnType<typeof setInterval>|null=null;
  private busy:Promise<void>|null=null;
  constructor(private readonly deps:{workflow:WorkflowService;credentials():Promise<Principal[]>;
    enabled():Promise<boolean>;canWrite():boolean;pollIntervalMs:number;onError(error:unknown,projectId?:string):void;
    messageBusy?(projectId:string,sessionId:string):Promise<boolean>}){}
  start():void {
    if(this.timer)return;
    this.timer=setInterval(()=>{void this.tick();},this.deps.pollIntervalMs);
    this.timer.unref();void this.tick();
  }
  stop():void {if(this.timer)clearInterval(this.timer);this.timer=null;}
  tick():Promise<void> {
    if(this.busy)return this.busy;
    this.busy=this.scan().catch(error=>this.deps.onError(error)).finally(()=>{this.busy=null;});
    return this.busy;
  }
  private async scan():Promise<void> {
    if(!this.deps.canWrite()||!await this.deps.enabled())return;
    const credentials=await this.deps.credentials();
    const projects=new Set(credentials.flatMap(p=>p.projectIds));
    for(const projectId of projects){
      if(!this.deps.canWrite())return;
      const reader=credentials.find(p=>isProjectMember(p,projectId));
      if(!reader)continue;
      // A project that cannot be read, or one queue that fails, does not stop the others.
      try{
        for(const queue of await this.deps.workflow.listResidentQueues(reader,projectId))if(queue.adoptedVersion===queue.version){
          const lead=credentials.find(p=>p.actorId===queue.actorId&&hasDecisionAuthority(p,projectId,"management"));
          if(lead)try{await this.advance(queue,lead);}catch(error){this.deps.onError(error,projectId);}
        }
      }catch(error){this.deps.onError(error,projectId);}
    }
  }
  private async advance(queue:ResidentQueue,lead:Principal):Promise<void> {
    const entries=[...queue.entries].sort((a,b)=>a.position-b.position);
    for(const entry of entries){
      if(entry.state==="claimed"&&entry.claimId&&!entry.holdCode)await this.releaseIfAccepted(queue,entry,lead);
      const waitsForHandover=entry.state==="held"&&entry.holdCode==="handover_withdrawn";
      if(entry.state!=="queued"&&!waitsForHandover)continue;
      if(await this.deps.messageBusy?.(queue.projectId,entry.sessionId))continue;
      if(entry.dependsOn.some(id=>entries.find(x=>x.id===id)?.state!=="released"))continue;
      if(entries.some(prior=>prior.position<entry.position&&prior.sessionId===entry.sessionId&&prior.state!=="released"))continue;
      // A Lead unhold increments the entry version, making one fresh intent possible
      // without retrying a previously journalled held result or churning while idle.
      const generation=[queue.projectId,queue.id,entry.id,String(queue.adoptedVersion),String(entry.version)];
      const claimId=queueIntentId("claim",...generation);
      const runId=queueIntentId("run",...generation,"1");
      const claim=(operationId:string)=>this.deps.workflow.execute(lead,{type:"queue.claim",projectId:queue.projectId,
        queueId:queue.id,entryId:entry.id,expectedVersion:queue.version,claimId,runId,
        runOperationId:operationId,operationId});
      let result;
      try{
        result=await claim(queueIntentId("run.reserve",...generation,"1"));
        // Only a result saved by an older build can say this: it journalled a busy gate. Ask again under one more ID.
        if(result.status==="rejected"&&result.code==="SESSION_RECOVERY_REQUIRED")
          result=await claim(queueIntentId("run.reserve",...generation,"1","after-gate"));
      }
      catch(error){
        if(error instanceof Error&&error.message==='SESSION_MESSAGE_BUSY')return;
        // A held provider starts nothing: the entry stays queued with no saved result and is claimed afresh after the release.
        if(error instanceof DomainError&&error.code==='PROVIDER_HELD')return;
        // The entry still waits for its prerequisite's next handover, or its Session's recovery gate is busy; others may go on.
        if(error instanceof DomainError&&(error.code==='QUEUE_DEPENDENCY_NOT_YET'||error.code==='QUEUE_CLAIM_NOT_YET'||error.code==='CAPABILITY_UNTRIED'))continue;
        // Its Session lacks what the Task needs: the entry stays, and goes on by itself once a new trial finds it.
        if(error instanceof DomainError&&error.code==='CAPABILITY_LACKING'){this.deps.onError(error,queue.projectId);continue;}
        throw error;
      }
      if(result.status==="rejected"&&!["QUEUE_NOT_ADOPTED","VERSION_CONFLICT","ENTRY_UNAVAILABLE"].includes(result.code))
        this.deps.onError(new DomainError(result.code,`queue claim ${result.code}`),queue.projectId);
      // The next item must observe the committed claim on a fresh queue read.
      return;
    }
  }
  private async releaseIfAccepted(queue:ResidentQueue,entry:ResidentQueueEntry,lead:Principal):Promise<void> {
    const attempts=await this.deps.workflow.listResidentQueueAttempts(lead,queue.projectId,entry.claimId!);
    const last=attempts.at(-1);if(!last)return;
    const run=await this.deps.workflow.getRuntimeRun(lead,queue.projectId,last.runId);
    if(!terminal.has(run.state))return;
    const detail=await this.deps.workflow.getTask(lead,queue.projectId,entry.taskId);
    const task=detail.task;
    const latest=[...(detail.deliveries??[])].sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)).at(-1);
    if(!latest||latest.runId!==last.runId||latest.technicalResult!=="passed")return;
    // A `used` Task that is handed over leaves the queue: it waits for its use, the next item does not wait for that (DEC-073).
    if(task.state!=="done"){
      if(detail.completion?.handedOver?.deliveryId!==latest.id)return;
      await this.release(queue,entry,lead,last.runId,latest.id);
      return;
    }
    const closure=[...(detail.closures??[])].filter(x=>x.taskRevisionId===task.currentRevisionId&&
      x.acceptanceResult==="met"&&x.deliveryId===latest.id)
      .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)).at(-1);
    if(!closure)return;
    if(entry.useRequired){
      const observation=[...(detail.observations??[])].filter(x=>x.deliveryId===latest.id&&x.observer===entry.consumerId)
        .sort((a,b)=>a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id)).at(-1);
      if(observation?.result!=="used")return;
    }
    await this.release(queue,entry,lead,last.runId,closure.id);
  }
  private async release(queue:ResidentQueue,entry:ResidentQueueEntry,lead:Principal,runId:string,evidenceId:string):Promise<void> {
    // A hold and its lifting change the entry version: the next release is then a new intent, not the refused one replayed.
    const operationId=queueIntentId("release",queue.projectId,queue.id,entry.id,String(entry.version),runId,evidenceId);
    try{
      const result=await this.deps.workflow.execute(lead,{type:"queue.release",projectId:queue.projectId,
        queueId:queue.id,entryId:entry.id,claimId:entry.claimId!,operationId});
      if(result.status==="rejected")this.deps.onError(new DomainError(result.code,`queue release ${result.code}`),queue.projectId);
    }catch(error){
      // Nothing was saved: the next round asks again.
      if(!(error instanceof DomainError&&error.code==='QUEUE_RELEASE_NOT_YET'))throw error;
    }
  }
}
