import { createHash } from "node:crypto";
import type { ConnectorBlockage, ConnectorMessageLink, ConnectorRouteRecord, ConnectorSource,
  ConnectorTrustedAdmission, ConnectorUnhandledEvent } from "@evoloop/contracts/message-connectors";
import { deliveryStatus, matchesWechatRequest, type WechatGatewayClient } from "@evoloop/connector-wechat";

import {driveObserved,replyPin,requiresReview,responseFor,sha,verifyBinding,verifyClaim,
  type Pin,type Claim,type Origin,type Transition} from "./observed-reply.js";
import type {ObservedPolicy} from "./observed-config.js";
import { ConnectorIngressError } from "./blockage.js";
import { readInbox } from "./inbox-status.js";

type Gateway = Pick<WechatGatewayClient, "call">;
type Row = Record<string, unknown>;
export type DeliveryMessage = {eventCursor:number;messageId:string;messageState:string;processingState:string|null;
  nativeTurnId:string|null;response:string|null;responseKind:'native'|'bounded_unread'|null};
export type DeliveryDecision = {observed?:Origin;projectId:string;bindingId:string;deliveryId:number;routeVersion:number;
  routeOwner:string;routeEpoch:number;routeSessionRef:string;conversationId:string;
  cursorStart:number;cursorEnd:number;
  decision:'reply'|'draft'|'skip'|'defer';requestId:string|null;content:string|null;
  state:'prepared'|'attempted'|'observed'|'complete_attempted'|'complete_unknown'|'completed'};
const object = (value: unknown): Row | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const key = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/.test(value);
const waitingForSend = (status: unknown) => status === "pending" || status === "managed_queued";
const incomingMessage = (event: Row) => event.direction === 'incoming' &&
  (event.kind === 'message_observed' || event.kind === 'message_updated');

/** Stable across process restarts and independent of the gateway's private claim token. */
function sourceId(source: ConnectorSource, purpose: string): string {
  const bytes = createHash("sha256").update(JSON.stringify([purpose, source.source.provider,
    source.source.connectionId, source.source.conversationId, source.deliveryId, source.eventCursor])).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface ConnectorIngressPumpDeps {
  gateway: Gateway;
  observedReply?(route:ConnectorRouteRecord):Promise<ObservedPolicy|null>;
  projects(): Promise<string[]>;
  routes: { list(projectId: string, limit: number, cursor?: string): Promise<{items: ConnectorRouteRecord[]; nextCursor: string | null}>;
    get(projectId: string, bindingId: string): Promise<ConnectorRouteRecord | null> };
  links: { admitTrusted(input: ConnectorTrustedAdmission): Promise<ConnectorMessageLink>;
    getBySource(projectId: string, source: ConnectorSource, expectedContent?:string): Promise<ConnectorMessageLink | null>;
    recordUnhandled?(input:ConnectorUnhandledEvent):Promise<void>;
    getUnhandledBySource?(projectId:string,source:ConnectorSource):Promise<boolean> };
  decisions?: {messages(projectId:string,bindingId:string,deliveryId:number):Promise<DeliveryMessage[]>;
    claim?(projectId:string,bindingId:string,deliveryId:number):Promise<Claim|null>;
    markClaimAttempted?(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,pin?:Pin):Promise<boolean>;
    markClaimNotAcquired?(projectId:string,bindingId:string,deliveryId:number,routeVersion:number):Promise<boolean>;
    pendingObservedClaims?(projectId:string,bindingId:string):Promise<number[]>;
    pendingClaimedDeliveries?(projectId:string,bindingId:string):Promise<number[]>;
    prepareObserved?(input:Omit<DeliveryDecision,'state'>):Promise<boolean>;
    advanceObserved?(input:DeliveryDecision,action:Transition):Promise<boolean>;
    markClaimObserved?(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,
      value:{owner:string;epoch:number;cursorStart:number;cursorEnd:number;tokenHash?:string}):Promise<boolean>;
    matchesClaimPolicy?(projectId:string,bindingId:string,deliveryId:number,routeVersion:number):Promise<boolean>;
    unhandled(projectId:string,bindingId:string,deliveryId:number):Promise<Array<{
      eventKind?:string;
      reason:'unsupported_content'|'empty_text'|'text_too_large'|'sender_not_allowed'}>>;
    transport(projectId:string,bindingId:string,deliveryId:number):Promise<{routeVersion:number;
      recordTurnId:string|null;finishStatus:'completed'|'interrupted'|'failed'|null}|null>;
    markReserve(projectId:string,bindingId:string,deliveryId:number,routeVersion:number):Promise<boolean>;
    markRecord(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,turnId:string):Promise<boolean>;
    markFinish(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,
      status:'completed'|'interrupted'|'failed'):Promise<boolean>;
    get(projectId:string,bindingId:string,deliveryId:number):Promise<DeliveryDecision|null>;
    unresolved(projectId:string,bindingId:string):Promise<DeliveryDecision[]>;
    prepare(input:Omit<DeliveryDecision,'state'>):Promise<DeliveryDecision>;
    markAttempted(input:DeliveryDecision):Promise<boolean>;markObserved(input:DeliveryDecision):Promise<void>;
    markCompleteAttempted(input:DeliveryDecision,claim?:{routeVersion:number;tokenHash:string}):Promise<boolean>;
    markCompleteUnknown(input:DeliveryDecision):Promise<void>;
    markCompleted(input:DeliveryDecision,terminal:{owner:string;epoch:number;sessionRef:string;
      conversationId:string;cursorStart:number;cursorEnd:number;
      status:typeof deliveryStatus[DeliveryDecision['decision']];requestId:string|null;
      authorization:{route:ConnectorRouteRecord;turnStatus:string|null;turnId:string|null}}):Promise<boolean>};
  /** Both the coordinator lease and the explicit connector activation switch. */
  canWrite(): boolean;
  enabled(): Promise<boolean>;
  /** Must prove the exact restricted native receiver is isolated and qualified. Alpha.6 returns false. */
  qualifyReceiver(route: ConnectorRouteRecord): Promise<boolean>;
  pollIntervalMs: number;
  onError(error: unknown, incident?: ConnectorBlockage & { projectId: string; bindingId: string }): void;
}

type Delivery = { id: number; start: number; end: number; cursor: number; routeVersion: number; finished: boolean;
  restoredDecision?: boolean;
  observedSources?: Map<number,string>;
  recoveredTerminal?: {turnId:string|null;sourceIds:Map<number,string>};
  recoveredReply?: {requestId:string;turnId:string;sourceIds:Map<number,string>} };
type IngressAttempt = { deliveryId: number | null; unresolvedDecision: boolean };
const completionInFlight = (decision: DeliveryDecision) =>
  decision.state === "complete_attempted" || decision.state === "complete_unknown";
const replyKey = (bindingId:string, deliveryId:number, routeVersion:number) =>
  `ev${createHash('sha256').update(JSON.stringify([bindingId,deliveryId,routeVersion])).digest('hex').slice(0,48)}`;
const decidedFor = (rows: Array<Row | null>, delivery: Delivery, route: ConnectorRouteRecord): boolean => {
  const matches = rows.filter(row => row?.delivery_id === delivery.id);
  if (matches.length !== 1) return false;
  const row = matches[0]!;
  return row.owner === route.owner && row.epoch === route.epoch &&
    row.cursor_start === delivery.start && row.cursor_end === delivery.end &&
    (row.conversation_id === undefined || row.conversation_id === route.source.conversationId) &&
    ["replied", "skipped", "deferred", "draft"].includes(String(row.status));
};

/** Reads bounded wx pages into the original SessionMessage queue. It never starts a native Turn. */
export class ConnectorIngressPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private stopped = false;
  private readonly uncertain = new Set<string>();
  private readonly deliveries = new Map<string, Delivery>();
  private readonly recovery = new Map<string, Delivery>();
  private readonly sourceChecks = new Map<string, Delivery>();
  private readonly blockages = new Map<string, { version: number; value: ConnectorBlockage }>();
  private readonly routeOffsets = new Map<string, string | undefined>();
  private nextProjectIndex = 0;
  constructor(private readonly deps: ConnectorIngressPumpDeps) {}

  blockage(projectId: string, bindingId: string, version: number): ConnectorBlockage | undefined {
    const entry = this.blockages.get(`${projectId}:${bindingId}`);
    return entry?.version === version ? entry.value : undefined;
  }

  start(): void {
    if (this.timer || this.stopped) return;
    this.timer = setInterval(() => { void this.tick(); }, this.deps.pollIntervalMs);
    this.timer.unref();
    void this.tick();
  }
  stop(): void { this.stopped = true; if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.stopped) return this.busy ?? Promise.resolve();
    if (this.busy) return this.busy;
    this.busy = this.cycle().catch(this.deps.onError).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async live(): Promise<boolean> {
    return !this.stopped && this.deps.canWrite() && await this.deps.enabled()
      && !this.stopped && this.deps.canWrite();
  }
  private sameDeliveryPolicy(route: ConnectorRouteRecord, current: ConnectorRouteRecord): boolean {
    return current.source.provider === "wechat" && current.source.connectionId === route.source.connectionId
      && current.source.conversationId === route.source.conversationId
      && current.conversationKind === route.conversationKind && current.owner === route.owner
      && current.epoch === route.epoch && current.sessionRef === route.sessionRef
      && current.targetSessionId === route.targetSessionId && current.targetThreadId === route.targetThreadId
      && current.senderActorId === route.senderActorId && current.targetActorId === route.targetActorId
      && current.capabilities.sendText === route.capabilities.sendText && current.capabilities.subscribe === route.capabilities.subscribe
      && current.mode === route.mode && current.readScope === "project" && current.policyHash === route.policyHash
      && JSON.stringify(current.sendTargets) === JSON.stringify(route.sendTargets)
      && JSON.stringify(current.senderIds) === JSON.stringify(route.senderIds)
      && JSON.stringify(current.internalTargets) === JSON.stringify(route.internalTargets);
  }
  private async exact(route: ConnectorRouteRecord): Promise<boolean> {
    if (!await this.live()) return false;
    const current = await this.deps.routes.get(route.projectId, route.bindingId);
    return await this.live() && !!current && current.state === "active" && current.version === route.version
      && this.sameDeliveryPolicy(route,current);
  }
  /** A claimed delivery may finish after pause/resume, but only under the frozen reviewed policy. */
  private async continuing(route: ConnectorRouteRecord): Promise<boolean> {
    if (!await this.live()) return false;
    const current = await this.deps.routes.get(route.projectId, route.bindingId);
    return await this.live() && !!current &&
      ["active","paused","disabled"].includes(current.state) && this.sameDeliveryPolicy(route,current);
  }
  private routeForDelivery(route: ConnectorRouteRecord, delivery: Delivery): ConnectorRouteRecord {
    return {...route,version:delivery.routeVersion,state:"active"};
  }
  private async cycle(): Promise<void> {
    if (!await this.live()) return;
    const projects = await this.deps.projects();
    if (!projects.length) return;
    const start = this.nextProjectIndex % projects.length;
    this.nextProjectIndex = (start + 1) % projects.length;
    let visited = 0;
    for (const projectId of [...projects.slice(start), ...projects.slice(0, start)]) {
      if (!await this.live() || visited >= 20) return;
      const cursor = this.routeOffsets.get(projectId);
      const page = await this.deps.routes.list(projectId, 20 - visited, cursor);
      this.routeOffsets.set(projectId, page.nextCursor ?? undefined);
      for (const route of page.items) {
        if (!await this.live()) return;
        visited++;
        const hasInFlight=this.deliveries.has(route.bindingId)||this.recovery.has(route.bindingId)||
          this.uncertain.has(route.bindingId);
        const durableRecovery=route.mode==="standard"&&route.state!=="disabled";
        if (route.source.provider!=="wechat" || (route.state!=="active"&&!hasInFlight&&!durableRecovery) ||
          (!route.capabilities.subscribe&&!durableRecovery)) continue;
        const incidentKey = `${projectId}:${route.bindingId}`;
        const attempt:IngressAttempt = {
          deliveryId: this.deliveries.get(route.bindingId)?.id ?? this.recovery.get(route.bindingId)?.id
            ?? this.blockage(projectId,route.bindingId,route.version)?.deliveryId ?? null,
          unresolvedDecision: false,
        };
        try {
          await this.ingest(route, attempt, hasInFlight);
          if(!attempt.unresolvedDecision)this.blockages.delete(incidentKey);
        }
        catch (error) {
          // A read failure on an idle route predates any write. Once a claim is
          // attempted, either the durable marker or the in-memory fence prevents replay.
          if(route.mode!=="standard"||this.deliveries.has(route.bindingId)||this.recovery.has(route.bindingId))
            this.uncertain.add(route.bindingId);
          const reason = error instanceof ConnectorIngressError ? error.reason : "reconciliation_required";
          const value = { deliveryId: attempt.deliveryId, reason } as const;
          this.blockages.set(incidentKey, { version: route.version, value });
          this.deps.onError(error, { projectId, bindingId: route.bindingId, ...value });
        }
      }
    }
  }
  private async read(method: "binding" | "inbox_status" | "inbox_claim" | "inbox_show" | "events" | "transport_status",
    params: {conversation_id: string; delivery_id?: number; after?: number; limit?: number}): Promise<Row> {
    const outcome = await this.deps.gateway.call(method, params as never);
    if (outcome.state !== "ok") {
      const reason = method === "binding" ? "binding_unavailable" : method === "inbox_claim" ? "claim_unconfirmed" : "reconciliation_required";
      throw new ConnectorIngressError(reason, `wx ingress ${method} ${outcome.state}`);
    }
    return outcome.result;
  }
  /** A local key alone does not identify the application or the text that was sent. */
  private async observedRequest(saved: DeliveryDecision): Promise<string | null> {
    if (!saved.requestId || !saved.content) throw new Error("wx original send intent is incomplete");
    const outcome = await this.deps.gateway.call("result", {
      conversation_id:saved.conversationId, request_id:saved.requestId
    });
    if (outcome.state !== "ok") return null;
    const result = outcome.result;
    if (result.conversation_id !== saved.conversationId || typeof result.application_id !== "string"
        || typeof result.request_id !== "string"
        || !matchesWechatRequest(result.request_id, saved.requestId, result.application_id))
      throw new Error("wx original result identity changed");
    if (waitingForSend(result.status)) return null;
    if ((result.status !== "ui_observed" && result.status !== "recipient_confirmed")
        || result.attempt_number !== 1
        || result.text_sha256 !== createHash("sha256").update(saved.content, "utf8").digest("hex"))
      throw new Error("wx original reply result is unconfirmed");
    return result.request_id;
  }
  private async activeDelivery(route:ConnectorRouteRecord):Promise<boolean>{
    if(!await this.live())return false;
    const current=await this.deps.routes.get(route.projectId,route.bindingId);
    return await this.live() && !!current && current.state==="active" && current.version>=route.version
      && this.sameDeliveryPolicy(route,current);
  }
  private async authorized(route:ConnectorRouteRecord,policy:ObservedPolicy,create:boolean,claim=false):Promise<boolean>{
    const current=await this.deps.observedReply?.(route);
    if(!current||current.applicationId!==policy.applicationId||(create&&(!current.enabled||!policy.enabled)))return false;
    if(!await this.deps.qualifyReceiver(route)||!await this.live())return false;
    verifyBinding(await this.read("binding",{conversation_id:route.source.conversationId}),route,policy);
    if(claim)return this.exact(route);
    return create?this.activeDelivery(route):this.continuing(route);
  }

  private async observedStep(route:ConnectorRouteRecord,delivery:Delivery,policy:ObservedPolicy,saved:DeliveryDecision|null){
    const check=this.sourceChecks.get(route.bindingId)??{...delivery,cursor:delivery.start-1,
      finished:false,observedSources:new Map<number,string>()};
    if(check.id!==delivery.id||check.routeVersion!==delivery.routeVersion||check.start!==delivery.start||check.end!==delivery.end)
      throw new Error("wx observed source review changed delivery");
    this.sourceChecks.set(route.bindingId,check);
    try {
      await this.verifyDeliverySources(route,check);
    } catch(error) {
      this.sourceChecks.delete(route.bindingId);
      throw error;
    }
    if(!check.finished)return;
    this.sourceChecks.delete(route.bindingId);
    const completed=await driveObserved({deps:this.deps,route,delivery,policy,saved,sourceIds:check.observedSources!,
      canCall:()=>!this.stopped&&this.deps.canWrite(),
      authorized:create=>this.authorized(route,policy,create)});
    if(completed){
      this.deliveries.delete(route.bindingId);
      this.recovery.delete(route.bindingId);
      this.uncertain.delete(route.bindingId);
    }
    return completed;
  }
  /** The inbox can omit the original delivery. Read durable decisions independently. */
  private async observeDecision(route: ConnectorRouteRecord, rows: Array<Row | null>, policy:ObservedPolicy|null,
    prior: Delivery|undefined, context: IngressAttempt, saved:DeliveryDecision|undefined): Promise<boolean> {
    const store = this.deps.decisions;
    if (!store) throw new Error("Durable Connector decisions are unavailable");
    const pending = await store.pendingObservedClaims?.(route.projectId,route.bindingId)??[];
    context.deliveryId = saved?.deliveryId ?? pending[0] ?? context.deliveryId;
    if (policy && (!store.pendingObservedClaims||!store.advanceObserved||!store.prepareObserved||!store.claim))
      throw new Error("wx observed reply storage is unavailable");
    if (pending.length>1||(pending.length===1&&(!policy||(saved&&saved.deliveryId!==pending[0]))))
      throw new Error("wx observed claim is unresolved or no longer configured");
    if (!saved && policy && (pending.length||rows.some(r=>r?.status==="claimed"))) {
      const [id]=pending;
      const matches=rows.filter(r=>r?.delivery_id===id);
      const row=matches[0];
      if (!positive(id)||matches.length!==1||!row||row.status!=="claimed"||row.owner!==route.owner||
          row.epoch!==route.epoch||row.session_ref!==route.sessionRef||!positive(row.cursor_start)||!positive(row.cursor_end))
        throw new ConnectorIngressError("claim_unconfirmed","wx cannot adopt an earlier or ambiguous claim");
      const claim=await store.claim!(route.projectId,route.bindingId,id);
      verifyClaim(claim,route,{id,start:row.cursor_start,end:row.cursor_end,routeVersion:claim?.routeVersion??0},policy);
    }
    if (!saved) {
      if (prior && !rows.some(row => row?.delivery_id === prior.id && row.status === "claimed"))
        throw new Error("wx original delivery has no unresolved decision");
      return false;
    }

    const matches = rows.filter(row => row?.delivery_id === saved.deliveryId);
    const row = matches[0];
    if (matches.length !== 1 || !row || rows.some(r => r?.status === "claimed" && r !== row)
        || saved.projectId !== route.projectId || saved.bindingId !== route.bindingId
        || saved.routeOwner !== route.owner || saved.routeEpoch !== route.epoch
        || saved.routeSessionRef !== route.sessionRef || saved.conversationId !== route.source.conversationId
        || !positive(saved.routeVersion) || saved.routeVersion > route.version
        || (prior && (saved.deliveryId !== prior.id || saved.cursorStart !== prior.start
          || saved.cursorEnd !== prior.end || saved.routeVersion !== prior.routeVersion))
        || row.owner !== saved.routeOwner || row.epoch !== saved.routeEpoch || row.session_ref !== saved.routeSessionRef
        || (row.conversation_id !== undefined && row.conversation_id !== saved.conversationId)
        || (row.thread_id != null && row.thread_id !== route.targetThreadId)
        || row.cursor_start !== saved.cursorStart || row.cursor_end !== saved.cursorEnd)
      throw new Error("wx original decision has no unique matching delivery");

    if(saved.observed){
      if(!policy||pending[0]!==saved.deliveryId)throw new Error("wx observed claim is missing");
      const delivery:Delivery={id:saved.deliveryId,start:saved.cursorStart,end:saved.cursorEnd,
        cursor:saved.cursorStart-1,finished:false,routeVersion:saved.routeVersion};
      if(await this.observedStep(this.routeForDelivery(route,delivery),delivery,policy,saved))
        context.unresolvedDecision=false;
      return true;
    }
    const completing = completionInFlight(saved);
    // A claimed batch can still be waiting on its original completion after a restart.
    if (completing && row.status === "claimed") {
      await this.completeOriginalNonReply(route,saved,policy);
      throw new ConnectorIngressError("completion_unconfirmed","Original wx completion was retried and awaits terminal readback");
    }
    if(saved.decision==="reply"&&policy){
      if(pending.length)throw new Error("wx observed claim cannot inherit a legacy reply");
      if(row.status==="claimed"){
        if(saved.state==="attempted"||saved.state==="observed")await this.observedRequest(saved);
        return true; // A pre-switch key can only be read, never sent, replaced or completed here.
      }
      if(row.turn_state!=="completed"||row.request_id!==policy.applicationId+"."+saved.requestId)
        throw new Error("Original legacy Turn or application remains unresolved");
    }
    if (row.status === "claimed") return false;
    const expected = deliveryStatus[saved.decision];
    if (!completing || row.status !== expected || (row.decision !== undefined && row.decision !== saved.decision))
      throw new Error("wx terminal status conflicts with the original decision");
    const messages = saved.decision !== "defer" ? await store.messages(route.projectId,route.bindingId,saved.deliveryId) : [];
    if (saved.decision !== "defer" && requiresReview(await store.unhandled(route.projectId,route.bindingId,saved.deliveryId),messages))
      throw new Error("saved wx decision conflicts with pending review");

    let requestId: string | null = null;
    if (saved.decision === "reply") {
      if (messages.some(message => message.responseKind === "bounded_unread"))
        throw new Error("saved wx reply conflicts with a bounded-unread native response");
      if (!saved.requestId || !matchesWechatRequest(row.request_id, saved.requestId, row.application_id))
        throw new Error("wx reply has no matching request");
      requestId = await this.observedRequest(saved);
      if (!requestId) throw new ConnectorIngressError("reply_unconfirmed","Original wx reply result could not be confirmed");
      if (requestId !== row.request_id) throw new Error("wx terminal reply belongs to another request");
    } else if (row.request_id != null || saved.requestId !== null) {
      throw new Error("wx non-reply decision has an unexpected request");
    }
    if (row.turn_id!=null&&!key(row.turn_id))
      throw new ConnectorIngressError("completion_unconfirmed","Original wx terminal Turn identity is invalid");
    if (!await this.deps.qualifyReceiver(route))
      throw new ConnectorIngressError("binding_unavailable","Cannot verify the receiver of the original wx terminal delivery");
    const current=await this.deps.routes.get(route.projectId,route.bindingId);
    if (!current||!this.sameDeliveryPolicy(route,current)||!await this.live())
      throw new ConnectorIngressError("binding_unavailable","Cannot verify the route of the original wx terminal delivery");
    const written = await store.markCompleted(saved, {owner:saved.routeOwner, epoch:saved.routeEpoch,
      sessionRef:saved.routeSessionRef, conversationId:saved.conversationId, cursorStart:saved.cursorStart,
      cursorEnd:saved.cursorEnd, status:expected, requestId, authorization:{route:current,
        turnStatus:typeof row.turn_state==="string"?row.turn_state:null,turnId:key(row.turn_id)?row.turn_id:null}});
    if (!written)
      throw new ConnectorIngressError("completion_unconfirmed","Original wx terminal result or route evidence was not persisted");
    context.unresolvedDecision=false;
    this.deliveries.delete(route.bindingId);
    this.recovery.delete(route.bindingId);
    this.uncertain.delete(route.bindingId);
    return true; // Allow a new claim only after reading the inbox again on a later tick.
  }
  private async ingest(route: ConnectorRouteRecord, context: IngressAttempt, hasInFlight:boolean): Promise<void> {
    const store=route.mode==="standard"?this.deps.decisions:undefined;
    const open=await store?.unresolved(route.projectId,route.bindingId)??[];
    const claims=await store?.pendingClaimedDeliveries?.(route.projectId,route.bindingId)??[];
    const saved=open[0];
    const durableIds=new Set([...open.map(decision=>decision.deliveryId),...claims]);
    context.deliveryId=saved?.deliveryId??claims[0]??context.deliveryId;
    context.unresolvedDecision=!!saved;
    if(durableIds.size>1)throw new Error("wx has multiple unresolved deliveries");
    const readOnlyRecovery=route.state!=="active"&&!hasInFlight;
    if(readOnlyRecovery&&!durableIds.size)return;
    const unavailable=()=>{
      if(context.deliveryId!==null)
        throw new ConnectorIngressError("binding_unavailable","Cannot verify the receiver or binding of the original wx delivery");
    };
    if (!route.capabilities.subscribe || (!await this.exact(route)&&!await this.continuing(route))) return unavailable();
    const qualified = await this.deps.qualifyReceiver(route);
    if (!await this.live()) return;
    const policy=await this.deps.observedReply?.(route)??null;
    if(!qualified&&!policy)return unavailable();
    const conversation_id = route.source.conversationId;
    const binding = await this.read("binding", {conversation_id});
    if(policy)verifyBinding(binding,route,policy);
    if (binding.conversation_id !== conversation_id || binding.control !== "active"
        || binding.owner !== route.owner || binding.epoch !== route.epoch
        || binding.owner_session_ref !== route.sessionRef || binding.thread_id !== route.targetThreadId) return unavailable();
    if ((!await this.exact(route)&&!await this.continuing(route)) ||
      !await this.deps.qualifyReceiver(route) || !await this.live()) return unavailable();
    const rows = await readInbox(this.deps.gateway,route,!!policy);
    const claimed = rows.filter(row => row?.status === "claimed");
    if(!saved&&!claims.length&&positive(claimed[0]?.delivery_id))context.deliveryId=claimed[0].delivery_id;
    if (claimed.length>1 || (!saved&&claims.length&&claimed[0]?.delivery_id!==claims[0]))
      throw new ConnectorIngressError("claim_unconfirmed","Original wx claim has no unique matching inbox delivery");
    // A cold paused route only reconciles a terminal receipt; it never advances an unfinished batch at the host.
    const original=saved&&rows.find(row=>row?.delivery_id===saved.deliveryId);
    if(readOnlyRecovery&&(!original||original.status!==deliveryStatus[saved.decision]||
      (saved.observed&&original.turn_state!=="completed")))
      throw new ConnectorIngressError(saved?"completion_unconfirmed":"reconciliation_required",
        "Paused wx delivery is waiting for the original terminal result");
    const prior = this.deliveries.get(route.bindingId);
    if (route.mode === "standard" && await this.observeDecision(route, rows, policy, prior, context, saved)) return;
    const claimedRow = claimed[0];
    if (this.uncertain.has(route.bindingId)) {
      if (claimedRow) {
        await this.reconcile(route, claimedRow);
        if(route.mode==='standard'&&prior?.finished)
          await this.settle(this.routeForDelivery(route,prior),prior);
      }
      else if (prior) {
        if (decidedFor(rows, prior, route)) {
          await this.verifyDeliverySources(this.routeForDelivery(route,prior),prior);
          if (!prior.finished) return; // More frozen pages must be reconciled on the next tick.
          // The original wx decision, rather than a timeout or absent row,
          // releases this in-process uncertainty for a later tick.
          this.deliveries.delete(route.bindingId);
          this.uncertain.delete(route.bindingId);
        }
      } else throw new ConnectorIngressError("claim_unconfirmed","Original wx claim has no confirmed result");
      return;
    }
    if (claimedRow) {
      if (!prior || prior.id !== claimedRow.delivery_id || prior.start !== claimedRow.cursor_start
          || prior.end !== claimedRow.cursor_end) {
        if(route.mode==='standard'&&!prior&&positive(claimedRow.delivery_id)&&
          positive(claimedRow.cursor_start)&&positive(claimedRow.cursor_end)){
          const savedDecision=await this.deps.decisions?.get(route.projectId,route.bindingId,claimedRow.delivery_id);
          const savedTransport=await this.deps.decisions?.transport(route.projectId,route.bindingId,claimedRow.delivery_id);
          const originalVersion=savedDecision?.routeVersion??savedTransport?.routeVersion;
          const originalClaim=originalVersion===undefined
            ? await this.deps.decisions?.claim?.(route.projectId,route.bindingId,claimedRow.delivery_id) : null;
          const restored:Delivery={id:claimedRow.delivery_id,start:claimedRow.cursor_start,
            end:claimedRow.cursor_end,cursor:claimedRow.cursor_start-1,restoredDecision:!!savedDecision,
            routeVersion:originalVersion??originalClaim?.routeVersion??route.version,finished:false};
          this.deliveries.set(route.bindingId,restored);
          await this.processDelivery(route,restored);
          if(restored.finished)await this.settle(this.routeForDelivery(route,restored),restored);
          return;
        }
        this.uncertain.add(route.bindingId);
        await this.reconcile(route, claimedRow);
        return;
      }
      if (prior.finished) {
        if(route.mode==="standard")await this.settle(this.routeForDelivery(route,prior),prior);
        return;
      }
      await this.processDelivery(route, prior);
      if(prior.finished&&route.mode==="standard")
        await this.settle(this.routeForDelivery(route,prior),prior);
      return;
    }
    if (prior) {
      if (!decidedFor(rows, prior, route)) {
        this.uncertain.add(route.bindingId);
        return;
      }
      this.deliveries.delete(route.bindingId);
      return; // Observe the decision before a later tick can consider another claim.
    }
    const pending = rows.find(row => row?.status === "pending");
    if (!pending || (policy&&!policy.enabled) || !await this.exact(route) || !await this.deps.qualifyReceiver(route) || !await this.live()) return;
    if(!positive(pending.delivery_id))throw new ConnectorIngressError("inbox_unavailable","Pending wx delivery ID is invalid");
    const deliveryId=pending.delivery_id;
    context.deliveryId=deliveryId;
    if(policy&&(rows.filter(row=>row?.delivery_id===deliveryId).length!==1||
      pending.owner!==route.owner||pending.epoch!==route.epoch||
      !positive(pending.cursor_start)||!positive(pending.cursor_end)||pending.cursor_end<pending.cursor_start||
      (pending.conversation_id!==undefined&&pending.conversation_id!==conversation_id)))
      throw new Error("wx pending delivery is ambiguous or belongs to another binding");
    if(route.mode==="standard"){
      const store=this.deps.decisions;
      if(!store?.claim||!store.markClaimAttempted||!store.markClaimObserved)
        throw new Error("Durable Connector claim attempts are unavailable");
      const priorClaim=await store.claim(route.projectId,route.bindingId,deliveryId);
      if(priorClaim&&!priorClaim.retryAllowed){
        this.uncertain.add(route.bindingId);
        throw new ConnectorIngressError("claim_unconfirmed","Original wx claim attempt is unresolved");
      }
      // Complete every retryable remote qualification before committing the exclusive attempt.
      if(policy&&!await this.authorized(route,policy,true,true))return;
      if(!await store.markClaimAttempted(route.projectId,route.bindingId,
        deliveryId,route.version,policy?replyPin(route,policy):undefined)){
        throw new ConnectorIngressError("claim_unconfirmed","Original wx claim is unresolved or its route policy changed");
      }
    }
    // A crash or lease loss after the commit cannot be distinguished from a lost RPC response.
    // Do not put another asynchronous check between the marker and inbox_claim.
    this.uncertain.add(route.bindingId);
    if(this.stopped||!this.deps.canWrite())return;
    const claim = await this.read("inbox_claim", {conversation_id});
    if ((claim.status === "session_busy" || claim.status === "empty") && claim.token === undefined
      && claim.delivery_id === undefined && (claim.conversation_id === undefined || claim.conversation_id === conversation_id)) {
      if(route.mode==="standard" && !await this.deps.decisions?.markClaimNotAcquired?.(
        route.projectId,route.bindingId,deliveryId,route.version))
        throw new ConnectorIngressError("claim_unconfirmed","No-claim receipt could not be persisted");
      this.uncertain.delete(route.bindingId);
      return;
    }
    if((route.mode==="standard"&&(typeof claim.token!=="string"||!claim.token))||
      (policy&&!/^[0-9a-f]{48}$/.test(String(claim.token))))
      throw new Error("wx original claim token is invalid");
    if (claim.status !== "claimed" || !positive(claim.delivery_id)
        || claim.delivery_id !== pending.delivery_id || claim.owner !== route.owner || claim.epoch !== route.epoch
        || !positive(claim.cursor_start) || !positive(claim.cursor_end)
        || claim.cursor_start !== pending.cursor_start || claim.cursor_end !== pending.cursor_end
      || claim.cursor_end < claim.cursor_start) throw new ConnectorIngressError("claim_unconfirmed","wx ingress claim identity is unconfirmed");
    if(route.mode==="standard"&&!await this.deps.decisions!.markClaimObserved!(route.projectId,
      route.bindingId,claim.delivery_id,route.version,{owner:String(claim.owner),epoch:Number(claim.epoch),
        cursorStart:Number(claim.cursor_start),cursorEnd:Number(claim.cursor_end),
        tokenHash:sha(String(claim.token))}))
      throw new Error("wx durable claim observation could not be read back");
    this.uncertain.delete(route.bindingId);
    const delivery: Delivery = {id: claim.delivery_id, start: claim.cursor_start, end: claim.cursor_end,
      cursor: claim.cursor_start - 1, routeVersion: route.version, finished: false};
    this.deliveries.set(route.bindingId, delivery);
    await this.processDelivery(route, delivery);
    if(delivery.finished&&route.mode==="standard")
      await this.settle(this.routeForDelivery(route,delivery),delivery);
  }
  private async shown(route: ConnectorRouteRecord, delivery: Delivery): Promise<Row> {
    const result = await this.read("inbox_show", {conversation_id: route.source.conversationId, delivery_id: delivery.id});
    if (result.delivery_id !== delivery.id || result.conversation_id !== route.source.conversationId
        || result.owner !== route.owner || result.epoch !== route.epoch || result.status !== "claimed"
        || result.session_ref !== route.sessionRef
        || result.cursor_start !== delivery.start || result.cursor_end !== delivery.end)
      throw new Error("wx ingress original delivery identity changed");
    return result;
  }
  /** Prepared and attempted requests use the same frozen evidence before any non-reply completion. */
  private async completeOriginalNonReply(route:ConnectorRouteRecord, saved:DeliveryDecision, policy:ObservedPolicy|null):Promise<void>{
    const unconfirmed=()=>new ConnectorIngressError("completion_unconfirmed",
      "Original wx delivery is still claimed and the original completion could not be confirmed");
    if(saved.decision==="reply"||saved.requestId!==null)throw unconfirmed();
    const store=this.deps.decisions!;
    const delivery={id:saved.deliveryId,start:saved.cursorStart,end:saved.cursorEnd,
      cursor:saved.cursorEnd,routeVersion:saved.routeVersion,finished:true};
    const claim=await store.claim?.(route.projectId,route.bindingId,delivery.id);
    if(!claim?.observed||claim.retryAllowed||claim.routeVersion!==delivery.routeVersion
      ||claim.owner!==route.owner||claim.epoch!==route.epoch||claim.cursorStart!==delivery.start
      ||claim.cursorEnd!==delivery.end||!claim.tokenHash||!!claim.pin!==!!policy)
      throw unconfirmed();
    if(policy)verifyClaim(claim,route,delivery,policy);
    const shown=await this.shown(route,delivery);
    const attempt=await store.transport(route.projectId,route.bindingId,delivery.id);
    if(typeof shown.token!=="string"||sha(shown.token)!==claim.tokenHash
      ||attempt?.routeVersion!==delivery.routeVersion||!attempt.finishStatus||shown.turn_state!==attempt.finishStatus
      ||(shown.turn_id!=null&&shown.turn_id!==attempt.recordTurnId)
      ||(shown.thread_id!=null&&shown.thread_id!==route.targetThreadId))
      throw unconfirmed();
    const messages=await store.messages(route.projectId,route.bindingId,delivery.id);
    const unhandled=await store.unhandled(route.projectId,route.bindingId,delivery.id);
    const planned=responseFor(route,messages,requiresReview(unhandled,messages));
    if(messages.some(message=>!["replied","completed_without_reply","failed","cancelled"].includes(message.messageState))
      ||planned.action!==saved.decision||saved.content!==(planned.action==="draft"?planned.response:null))
      throw unconfirmed();
    const authorizedVersion=async()=>{
      if(!await this.deps.qualifyReceiver(route)||(policy&&!await this.authorized(route,policy,false)))return null;
      const current=await this.deps.routes.get(route.projectId,route.bindingId);
      if(!current||!this.sameDeliveryPolicy(route,current)||
        !await store.matchesClaimPolicy?.(route.projectId,route.bindingId,delivery.id,current.version)||
        !await this.live())return null;
      return current.version;
    };
    const routeVersion=await authorizedVersion();
    if(routeVersion===null)throw unconfirmed();
    if(saved.state==="prepared"&&
      (!await store.markCompleteAttempted(saved,{routeVersion,tokenHash:claim.tokenHash})||await authorizedVersion()===null))
      throw unconfirmed();
    await this.completeDelivery(saved,shown.token,messages.some(value=>value.responseKind==="bounded_unread"));
  }
  private async processDelivery(route: ConnectorRouteRecord, delivery: Delivery): Promise<void> {
    const deliveryRoute=this.routeForDelivery(route,delivery);
    const shown = await this.shown(deliveryRoute, delivery);
    if (deliveryRoute.mode === 'standard' && ['failed','completed','interrupted'].includes(String(shown.turn_state))) {
      const attempt = await this.deps.decisions?.transport(route.projectId,route.bindingId,delivery.id);
      if (!attempt || attempt.routeVersion !== delivery.routeVersion || attempt.finishStatus !== shown.turn_state)
        throw new Error('wx terminal Turn has no matching finish attempt');
      if ((shown.turn_id != null && shown.turn_id !== attempt.recordTurnId)
        || (shown.thread_id != null && shown.thread_id !== route.targetThreadId))
        throw new Error("wx terminal Turn changed its recorded identity");
      const saved = await this.deps.decisions?.get(route.projectId,route.bindingId,delivery.id);
      if (!saved || saved.decision !== 'reply') {
        // A matching finish can be durable before preparing or completing its inbox decision.
        delivery.recoveredTerminal ??= {turnId:attempt.recordTurnId,sourceIds:new Map()};
        return this.verifyDeliverySources(deliveryRoute,delivery);
      }
      // A prepared legacy reply is never adopted from a terminal row.
      if (shown.turn_state !== 'completed' || !attempt.recordTurnId
          || (saved.state !== 'attempted' && saved.state !== 'observed')
          || saved.requestId !== replyKey(route.bindingId,delivery.id,delivery.routeVersion))
        throw new Error('wx terminal recovery has no matching reply attempt');
      delivery.recoveredReply ??= {requestId:saved.requestId,turnId:attempt.recordTurnId,sourceIds:new Map()};
      return this.verifyDeliverySources(deliveryRoute,delivery);
    }
    if (delivery.restoredDecision) throw new Error("wx saved decision lost its original terminal Turn");
    if(shown.turn_state==="recorded"&&await this.deps.observedReply?.(deliveryRoute)){
      // A restart may verify a recorded batch but must not re-admit missing messages.
      const saved=await this.deps.decisions?.transport(route.projectId,route.bindingId,delivery.id);
      if(!saved?.recordTurnId||saved.recordTurnId!==shown.turn_id||saved.routeVersion!==delivery.routeVersion)
        throw new Error("wx recorded Turn has no matching original attempt");
      return this.verifyDeliverySources(deliveryRoute,delivery);
    }
    if (deliveryRoute.mode === "standard") await this.reserve(deliveryRoute, delivery, shown);
    for (let pageNumber = 0; pageNumber < 10 && !delivery.finished; pageNumber++) {
      if (!await this.continuing(route) || !await this.deps.qualifyReceiver(route) || !await this.live()) return;
      const page = await this.read("events", {conversation_id: route.source.conversationId,
        delivery_id: delivery.id, after: delivery.cursor, limit: 30});
      if (page.delivery_id !== delivery.id || page.conversation_id !== route.source.conversationId
          || !Array.isArray(page.events) || page.events.length > 30 || typeof page.has_more !== "boolean")
        throw new Error("wx ingress event page is unconfirmed");
      if (page.events.length === 0 && page.has_more) throw new Error("wx ingress delivery cursor made no progress");
      for (const value of page.events) {
        const event = object(value);
        if (!event || !positive(event.cursor) || event.cursor !== delivery.cursor + 1 || event.cursor > delivery.end)
          throw new Error("wx ingress event cursor escaped the frozen delivery");
        if (incomingMessage(event)
            && !await this.admitEvent(deliveryRoute, delivery, event)) return;
        delivery.cursor = event.cursor;
      }
      if (page.next_cursor !== delivery.cursor || page.has_more !== (delivery.cursor < delivery.end))
        throw new Error("wx ingress page end differs from frozen delivery");
      delivery.finished = !page.has_more;
    }
  }
  /** Inspect the original delivery before the one transport reservation. Unknown stays on this delivery. */
  private async reserve(route: ConnectorRouteRecord, delivery: Delivery, shown: Row): Promise<void> {
    const store=this.deps.decisions;
    if(!store)throw new Error("Durable Connector transport attempts are unavailable");
    const conversation_id=route.source.conversationId;
    const status=await this.read("transport_status", {conversation_id});
    if (status.conversation_id!==conversation_id || !Array.isArray(status.deliveries))
      throw new Error("wx transport status is unconfirmed");
    const matches=status.deliveries.map(object).filter(row=>row?.delivery_id===delivery.id);
    if (matches.length>1) throw new Error("wx transport delivery is duplicated");
    const attempt=await store.transport(route.projectId,route.bindingId,delivery.id);
    if(attempt&&attempt.routeVersion!==route.version)throw new Error("wx original transport route changed");
    if (matches.length===1) {
      const row=matches[0]!;
      if(row.owner!==route.owner||row.epoch!==route.epoch||row.session_ref!==route.sessionRef||
        row.conversation_id!==conversation_id||!['reserved','recorded'].includes(String(row.turn_state)))
        throw new Error("wx transport reservation changed identity");
      if(!attempt)await store.markReserve(route.projectId,route.bindingId,delivery.id,route.version);
      return;
    }
    if(attempt)throw new Error("wx original reserve attempt is unresolved; inspect its delivery");
    if(typeof shown.token!=="string"||!shown.token)throw new Error("wx claim token is unavailable");
    if(!await store.markReserve(route.projectId,route.bindingId,delivery.id,route.version))
      throw new Error("wx original reserve was attempted concurrently; read original status");
    const outcome=await this.deps.gateway.call("reserve_turn", {conversation_id,delivery_id:delivery.id,token:shown.token});
    if(outcome.state!=="ok"||outcome.result.delivery_id!==delivery.id)
      throw new Error(`wx transport reserve ${outcome.state}; reconcile original delivery`);
  }
  private async settle(route:ConnectorRouteRecord,delivery:Delivery):Promise<void>{
    const store=this.deps.decisions;
    if(!store||!await this.continuing(route)||!await this.live())return;
    const messages=await store.messages(route.projectId,route.bindingId,delivery.id);
    if(messages.some(message=>!['replied','completed_without_reply','failed','cancelled'].includes(message.messageState)))return;
    const unhandled=await store.unhandled(route.projectId,route.bindingId,delivery.id);
    const shown=await this.shown(route,delivery);
    const conversation_id=route.source.conversationId;
    const transport=await this.read("transport_status",{conversation_id});
    const rows=Array.isArray(transport.deliveries)?transport.deliveries.map(object):[];
    const row=rows.find(value=>value?.delivery_id===delivery.id);
    if(row&&(row.owner!==route.owner||row.epoch!==route.epoch||row.session_ref!==route.sessionRef||
      row.conversation_id!==conversation_id||typeof row.transport_token!=="string"))
      throw new Error("wx transport changed identity before finish");
    const attempt=await store.transport(route.projectId,route.bindingId,delivery.id);
    if(!attempt||attempt.routeVersion!==route.version)
      throw new Error("wx original transport attempt is unavailable");
    const recovered = delivery.recoveredReply;
    if (recovered && (attempt.finishStatus !== 'completed' || attempt.recordTurnId !== recovered.turnId
        || shown.turn_state !== 'completed' || (shown.turn_id != null && shown.turn_id !== recovered.turnId)
        || (shown.thread_id != null && shown.thread_id !== route.targetThreadId) || row))
      throw new Error("wx recovered reply conflicts with its original Turn");
    const terminal = delivery.recoveredTerminal;
    if(terminal && (row || shown.turn_state!==attempt.finishStatus || attempt.recordTurnId!==terminal.turnId
      || (shown.turn_id!=null&&shown.turn_id!==terminal.turnId)
      || (shown.thread_id!=null&&shown.thread_id!==route.targetThreadId)
      || messages.length!==terminal.sourceIds.size
      || messages.some(message=>terminal.sourceIds.get(message.eventCursor)!==message.messageId)
      || (terminal.turnId!==null&&messages.find(message=>message.nativeTurnId)?.nativeTurnId!==terminal.turnId)))
      throw new Error("wx recovered terminal batch conflicts with its original messages or Turn");
    if(shown.turn_state==='reserved'&&row?.turn_state==='reserved'){
      const representative=messages.find(value=>value.nativeTurnId);
      if(representative?.nativeTurnId){
        if(attempt.recordTurnId){
          if(attempt.recordTurnId!==representative.nativeTurnId)throw new Error("wx original recorded Turn changed");
          return; // Unknown record result is read from transport status; never replay it.
        }
        if(!await store.markRecord(route.projectId,route.bindingId,delivery.id,route.version,
          representative.nativeTurnId))return;
        const recorded=await this.deps.gateway.call("record_turn",{conversation_id,delivery_id:delivery.id,
          token:row.transport_token as string,turn_id:representative.nativeTurnId});
        if(recorded.state!=="ok")throw new Error(`wx record original Turn ${recorded.state}`);
        return; // Read back the pinned Turn before finishing it.
      }
      if(attempt.finishStatus&&attempt.finishStatus!=='failed')throw new Error("wx original finish status changed");
      if(!attempt.finishStatus&&!await store.markFinish(route.projectId,route.bindingId,delivery.id,route.version,'failed'))return;
      if(this.stopped||!this.deps.canWrite())return;
      const failed=await this.deps.gateway.call("finish_turn",{conversation_id,delivery_id:delivery.id,
        token:row.transport_token as string,status:'failed'});
      if(failed.state!=="ok")throw new ConnectorIngressError("finish_unconfirmed",`wx finish unstarted delivery ${failed.state}`);
      return;
    }
    const policy=await this.deps.observedReply?.(route)??null;
    const review=requiresReview(unhandled,messages);
    const planned=responseFor(route,messages,review);
    if(shown.turn_state==='recorded'&&row?.turn_state==='recorded'){
      if(policy&&planned.action==="reply"){
        if(!policy.enabled||!await this.activeDelivery(route))return;
        if(await store.get(route.projectId,route.bindingId,delivery.id))
          throw new Error("wx existing reply must be recovered by its original decision");
        await this.observedStep(route,delivery,policy,null);
        return;
      }
      const failed=messages.some(value=>value.messageState==='failed'||value.messageState==='cancelled');
      const status=failed?'failed':'completed';
      if(attempt.finishStatus&&attempt.finishStatus!==status)throw new Error("wx original finish status changed");
      if(!attempt.finishStatus&&!await store.markFinish(route.projectId,route.bindingId,delivery.id,route.version,status))return;
      if(this.stopped||!this.deps.canWrite())return;
      const finished=await this.deps.gateway.call("finish_turn",{conversation_id,delivery_id:delivery.id,
        token:row.transport_token as string,status});
      if(finished.state!=="ok")throw new ConnectorIngressError("finish_unconfirmed",`wx finish original Turn ${finished.state}`);
      return; // The terminal transport state is read from the original inbox row.
    }
    if(!['completed','interrupted','failed'].includes(String(shown.turn_state)))return;
    let decision=await store.get(route.projectId,route.bindingId,delivery.id);
    if (recovered) {
      const response = messages.map(value=>value.response?.trim()).filter(Boolean).join("\n\n");
      if (decision?.decision !== 'reply' || decision.requestId !== recovered.requestId
          || (decision.state !== 'attempted' && decision.state !== 'observed')
          || !response || decision.content !== response || messages.length !== recovered.sourceIds.size
          || messages.some((value,index) => recovered.sourceIds.get(value.eventCursor) !== value.messageId
            || (index > 0 && messages[index-1]!.eventCursor >= value.eventCursor)
            || value.processingState !== 'completed' || value.responseKind !== 'native')
          || messages.find(value=>value.nativeTurnId)?.nativeTurnId !== recovered.turnId
          || messages.some(value => value.messageState === 'failed' || value.messageState === 'cancelled'))
        throw new Error("wx recovered reply does not match the saved messages");
    }
    if (review && decision && decision.decision !== 'defer')
      throw new Error('saved wx decision conflicts with pending review');
    const boundedUnread=messages.some(value=>value.responseKind==='bounded_unread');
    if(boundedUnread&&decision?.decision==='reply')
      throw new Error("saved wx reply conflicts with a bounded-unread native response; inspect original records");
    if(!decision){
      const {action,response}=planned;
      if(policy&&action==="reply")throw new Error("wx reply arrived after its original recorded Turn");
      const requestId=action==='reply'?replyKey(route.bindingId,delivery.id,route.version):null;
      decision=await store.prepare({projectId:route.projectId,bindingId:route.bindingId,
        deliveryId:delivery.id,routeVersion:route.version,routeOwner:route.owner,routeEpoch:route.epoch,
        routeSessionRef:route.sessionRef,conversationId:conversation_id,cursorStart:delivery.start,
        cursorEnd:delivery.end,decision:action,requestId,
        content:action==='reply'||action==='draft'?response:null});
    }
    if(['completed','complete_attempted','complete_unknown'].includes(decision.state))return;
    if(decision.decision!=='reply'){
      await this.completeOriginalNonReply(route,decision,policy);
      return;
    }
    if(policy||decision.observed)throw new Error("Legacy send is unavailable on an observed route");
    if(!decision.requestId||!decision.content)throw new Error("wx original send intent is incomplete");
    if(decision.state==='prepared'&&await store.markAttempted(decision)){
      const sent=await this.deps.gateway.call("send_text",{conversation_id,request_id:decision.requestId,
        text:decision.content});
      if(sent.state==='ok'&&['ui_observed','recipient_confirmed'].includes(String(sent.result.status)))
        await store.markObserved(decision);
      else if(!(sent.state==='ok'&&waitingForSend(sent.result.status)))
        throw new Error(`wx send ${sent.state}; inspect original request ${decision.requestId}`);
      return;
    }
    if (!await this.observedRequest(decision)) return;
    await store.markObserved(decision);
    decision={...decision,state:'observed'};
    if(typeof shown.token!=="string"||!shown.token)throw new Error("wx original claim token is unavailable");
    if(!await store.markCompleteAttempted(decision))
      throw new Error("wx complete attempt was already recorded; inspect original delivery");
    await this.completeDelivery(decision,shown.token,boundedUnread);
  }
  private async completeDelivery(decision:DeliveryDecision,token:string,boundedUnread:boolean):Promise<void>{
    const {conversationId:conversation_id,deliveryId:delivery_id}=decision;
    const params=decision.decision==='reply'
      ? {conversation_id,delivery_id,token,decision:'reply' as const,request_id:decision.requestId!}
      : decision.decision==='draft'
        ? {conversation_id,delivery_id,token,decision:'draft' as const,text:decision.content!,
          reason:'Reply requires review before sending'}
        : decision.decision==='defer'
          ? {conversation_id,delivery_id,token,decision:'defer' as const,
            reason:boundedUnread
              ? 'Native reply exceeded the bounded read and was not sent; inspect saved Connector records'
              : 'Native processing or source content requires review; inspect saved Connector records'}
          : {conversation_id,delivery_id,token,decision:'skip' as const,
            reason:'No reply text was produced by the native Session'};
    const completed=await this.deps.gateway.call("complete",params);
    if(completed.state!=="ok")
      throw new ConnectorIngressError("completion_unconfirmed", `wx complete ${completed.state}; inspect original delivery`);
  }
  private async admitEvent(route: ConnectorRouteRecord, delivery: Delivery, event: Row): Promise<boolean> {
    const message = object(event.message), content = object(message?.content);
    const body = content?.Text;
    const source: ConnectorSource = {source: route.source, deliveryId: delivery.id, cursorStart: delivery.start,
      cursorEnd: delivery.end, eventCursor: event.cursor as number,
      participantId: key(message?.sender) ? message.sender : null, replyToEventCursor: null};
    const senderAllowed=!!source.participantId&&route.senderIds.includes(source.participantId);
    const unsupported = event.kind === "message_updated" || typeof body !== "string";
    if (!senderAllowed || unsupported || !body.trim() || body.length > 16000) {
      const recordUnhandled=this.deps.links.recordUnhandled;
      if(!recordUnhandled)
        throw new Error("wx ingress cannot persist an unsupported incoming event");
      const reason=!senderAllowed?"sender_not_allowed":unsupported?"unsupported_content":
        !body.trim()?"empty_text":"text_too_large";
      if (!await this.continuing(route) || !await this.deps.qualifyReceiver(route) || !await this.live())
        return false;
      await recordUnhandled.call(this.deps.links,{projectId:route.projectId,bindingId:route.bindingId,
        routeVersion:route.version,source,eventKind:String(event.kind),direction:String(event.direction),
        reason,contentLength:typeof body==="string"?body.length:0,
        gateway:{owner:route.owner,epoch:route.epoch,sessionRef:route.sessionRef,
          threadId:route.targetThreadId}});
      return true;
    }
    const input: ConnectorTrustedAdmission = {projectId: route.projectId, bindingId: route.bindingId,
      routeVersion: route.version, source, messageId: sourceId(source, "message"),
      messageOperationId: sourceId(source, "operation"), decisionId: sourceId(source, "decision"),
      content: body, gateway: {owner: route.owner, epoch: route.epoch, sessionRef: route.sessionRef}};
    if (!await this.continuing(route) || !await this.deps.qualifyReceiver(route) || !await this.live()) return false;
    const prior = await this.deps.links.getBySource(route.projectId, source);
    if (prior) {
      if (prior.messageId !== input.messageId || prior.messageOperationId !== input.messageOperationId)
        throw new Error("wx ingress source already belongs to another message");
      return true;
    }
    if (!await this.continuing(route) || !await this.live()) return false;
    await this.deps.links.admitTrusted(input);
    return true;
  }
  /** After a restart or unknown result, read the original wx delivery and PG links only. */
  private async reconcile(route: ConnectorRouteRecord, row: Row): Promise<void> {
    if (!positive(row.delivery_id) || !positive(row.cursor_start) || !positive(row.cursor_end)
        || row.owner !== route.owner || row.epoch !== route.epoch) return;
    const saved = this.recovery.get(route.bindingId);
    const savedDecision=await this.deps.decisions?.get(route.projectId,route.bindingId,row.delivery_id as number);
    const savedTransport=await this.deps.decisions?.transport(route.projectId,route.bindingId,row.delivery_id as number);
    const routeVersion=savedDecision?.routeVersion??savedTransport?.routeVersion??route.version;
    const delivery: Delivery = saved?.id === row.delivery_id && saved.start === row.cursor_start
      && saved.end === row.cursor_end && saved.routeVersion === routeVersion ? saved
      : {id: row.delivery_id, start: row.cursor_start, end: row.cursor_end,
        cursor: row.cursor_start - 1, routeVersion, finished: false};
    this.recovery.set(route.bindingId, delivery);
    const deliveryRoute=this.routeForDelivery(route,delivery);
    await this.shown(deliveryRoute, delivery);
    await this.verifyDeliverySources(deliveryRoute,delivery);
  }
  private async verifyDeliverySources(route:ConnectorRouteRecord,delivery:Delivery):Promise<void>{
    for (let pageNumber = 0; pageNumber < 10 && !delivery.finished; pageNumber++) {
      const page = await this.read("events", {conversation_id: route.source.conversationId,
        delivery_id: delivery.id, after: delivery.cursor, limit: 30});
      if (!Array.isArray(page.events) || !page.events.length || page.events.length > 30 || page.delivery_id !== delivery.id ||
          page.conversation_id !== route.source.conversationId) throw new Error('wx recovery page identity is unconfirmed');
      for (const value of page.events) {
        const event = object(value);
        if (!event || !positive(event.cursor) || event.cursor !== delivery.cursor + 1 || event.cursor > delivery.end)
          throw new Error('wx recovery cursor escaped the frozen delivery');
        if (incomingMessage(event)) {
          const message = object(event.message);
          const content=object(message?.content),body=content?.Text;
          const source: ConnectorSource = {source: route.source, deliveryId: delivery.id,
            cursorStart: delivery.start, cursorEnd: delivery.end, eventCursor: event.cursor,
            participantId: key(message?.sender) ? message.sender : null, replyToEventCursor: null};
          const admitted=await this.deps.links.getBySource(route.projectId, source,
            delivery.observedSources&&typeof body==="string"?body.trim():undefined);
          const unhandled=await this.deps.links.getUnhandledBySource?.(route.projectId,source)??false;
          const expectedText=event.kind==='message_observed'&&!!source.participantId&&route.senderIds.includes(source.participantId)&&
            typeof body==="string"&&body.trim().length>0&&body.length<=16000;
          if(admitted&&unhandled)throw new Error("wx source has conflicting admitted and unhandled outcomes");
          if(expectedText){
            if(!admitted||admitted.messageId!==sourceId(source,"message")||
              admitted.messageOperationId!==sourceId(source,"operation"))
              throw new Error("wx unknown ingress has no matching platform message; keep original claim unresolved");
            if(delivery.observedSources){
              const original=admitted.source;
              if(admitted.projectId!==route.projectId||admitted.bindingId!==route.bindingId||
                admitted.routeVersion!==delivery.routeVersion||admitted.routeOwner!==route.owner||
                admitted.routeEpoch!==route.epoch||admitted.routeSessionRef!==route.sessionRef||
                admitted.routePolicyHash!==route.policyHash||original.deliveryId!==delivery.id||
                original.cursorStart!==delivery.start||original.cursorEnd!==delivery.end||
                original.eventCursor!==source.eventCursor||original.participantId!==source.participantId||
                original.source.provider!==route.source.provider||original.source.connectionId!==route.source.connectionId||
                original.source.conversationId!==route.source.conversationId)
                throw new Error("wx observed message belongs to another source");
              delivery.observedSources.set(source.eventCursor,admitted.messageId);
            }
            delivery.recoveredReply?.sourceIds.set(source.eventCursor,admitted.messageId);
            delivery.recoveredTerminal?.sourceIds.set(source.eventCursor,admitted.messageId);
          }else if(!unhandled)
            throw new Error("wx unsupported ingress has no saved disposition; keep original claim unresolved");
        }
        delivery.cursor = event.cursor;
      }
      if(page.next_cursor!==delivery.cursor||page.has_more!==(delivery.cursor<delivery.end))
        throw new Error("wx ingress recovery page end differs from frozen delivery");
      delivery.finished = page.has_more === false;
    }
  }
}
