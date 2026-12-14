import type { Pool } from 'pg';
import { claimObservedRoute, pendingClaims, prepareObserved, advanceObserved,
  type ReplyPin, type ReplyOrigin, type ReplyAction } from './connector-observed-replies.js';
import { DomainError } from '@evoloop/contracts/ports';
import type { ConnectorRouteRecord } from '@evoloop/contracts/message-connectors';
import { claimRoutePolicy, noPriorSource, retryClaimUpdate } from './connector-claim-policy.js';

export type DeliveryMessage = {
  eventCursor:number; messageId:string; messageState:string; processingState:string|null;
  nativeTurnId:string|null; response:string|null; responseKind:'native'|'bounded_unread'|null;
};
export type DeliveryDecision = {
  observed?:ReplyOrigin;
  projectId:string; bindingId:string; deliveryId:number; routeVersion:number;
  routeOwner:string; routeEpoch:number; routeSessionRef:string; conversationId:string;
  cursorStart:number; cursorEnd:number;
  decision:'reply'|'draft'|'skip'|'defer'; requestId:string|null; content:string|null;
  state:'prepared'|'attempted'|'observed'|'complete_attempted'|'complete_unknown'|'completed';
};
export type TransportAttempt={routeVersion:number;recordTurnId:string|null;
  finishStatus:'completed'|'interrupted'|'failed'|null};
export type ClaimAttempt={pin?:ReplyPin;tokenHash?:string;routeVersion:number;observed:boolean;owner:string|null;epoch:number|null;
  cursorStart:number|null;cursorEnd:number|null;retryAllowed:boolean};
export type TerminalDeliveryObservation={owner:string;epoch:number;sessionRef:string;
  conversationId:string;cursorStart:number;cursorEnd:number;
  status:'replied'|'skipped'|'deferred'|'draft';requestId:string|null;
  authorization?:{route:ConnectorRouteRecord;turnStatus:string|null;turnId:string|null}};
export type UnhandledDeliveryEvent={eventCursor:number;eventKind:string;direction:string;
  reason:'unsupported_content'|'empty_text'|'text_too_large'|'sender_not_allowed';contentLength:number;
  routeVersion:number;createdAt:string};
const of=(row:Record<string,unknown>):DeliveryDecision=>({
  projectId:String(row.project_id),bindingId:String(row.binding_id),deliveryId:Number(row.delivery_id),
  routeVersion:Number(row.route_version),routeOwner:String(row.route_owner),
  routeEpoch:Number(row.route_epoch),routeSessionRef:String(row.route_session_ref),
  conversationId:String(row.conversation_id),cursorStart:Number(row.cursor_start),
  cursorEnd:Number(row.cursor_end),decision:row.decision as DeliveryDecision['decision'],
  requestId:row.request_id as string|null,content:row.content as string|null,
  state:row.state as DeliveryDecision['state'],
  ...(row.observed_reply ? {observed:row.observed_reply as ReplyOrigin}:{}),
});

// A pre-141 ordinary claim has no policy or token snapshot. Archived versions can authorize
// recording a host's existing defer receipt. They are never used to authorize a host write.
const legacyPausedDeferEvidence=`c.claim_route_policy IS NULL AND c.observed_pin IS NULL
  AND c.claim_token_hash IS NULL AND c.standard_claim_token_hash IS NULL AND c.retry_route_version IS NULL
  AND d.decision='defer' AND $14='deferred'
  AND EXISTS (
    SELECT 1 FROM connector_transport_attempt t
    WHERE t.project_id=d.project_id AND t.binding_id=d.binding_id AND t.delivery_id=d.delivery_id
      AND t.route_version=$11 AND t.finish_status=$20 AND t.record_turn_id IS NOT DISTINCT FROM $21)
  AND (
    SELECT count(*)=2 AND count(DISTINCT o.result->'version')=2 AND bool_and(
      o.kind='update' AND (o.result-ARRAY['state','version','conversationLabel','createdAt','updatedAt'])=$19::jsonb
      AND o.result->>'state'=CASE WHEN o.result->'version'=to_jsonb($11::integer) THEN 'active' ELSE 'paused' END)
    FROM connector_route_operation o
    WHERE o.project_id=d.project_id AND o.binding_id=d.binding_id
      AND o.result->'version' IN (to_jsonb($11::integer),to_jsonb($17::integer)))`;

function routeReceiptPolicy(route:ConnectorRouteRecord):string{
  const {state:_state,version:_version,conversationLabel:_label,createdAt:_created,updatedAt:_updated,...policy}=route;
  return JSON.stringify(policy);
}

/** Durable original intent, separate from the immutable event to message links. */
export class PgConnectorDeliveryDecisions {
  constructor(private readonly db:Pool){}
  pendingObservedClaims(projectId:string,bindingId:string){return pendingClaims(this.db,projectId,bindingId);}
  prepareObserved(input:Omit<DeliveryDecision,'state'>){return prepareObserved(this.db,input);}
  advanceObserved(input:DeliveryDecision,action:ReplyAction){return advanceObserved(this.db,input,action);}
  async claim(projectId:string,bindingId:string,deliveryId:number):Promise<ClaimAttempt|null>{
    const result=await this.db.query(`SELECT COALESCE(retry_route_version,route_version) AS route_version,
      observed_at,owner,epoch,cursor_start,cursor_end,observed_pin,
      COALESCE(claim_token_hash,standard_claim_token_hash) AS token_hash,retry_allowed
      FROM connector_claim_attempt WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,
      [projectId,bindingId,deliveryId]);
    const row=result.rows[0];return row?{routeVersion:Number(row.route_version),observed:!!row.observed_at,
      retryAllowed:row.retry_allowed,
      ...(row.observed_pin?{pin:row.observed_pin}:{}),
      ...(row.token_hash?{tokenHash:row.token_hash}:{}),
      owner:row.owner??null,epoch:row.epoch===null?null:Number(row.epoch),
      cursorStart:row.cursor_start===null?null:Number(row.cursor_start),
      cursorEnd:row.cursor_end===null?null:Number(row.cursor_end)}:null;
  }
  async markClaimAttempted(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,pin?:ReplyPin):Promise<boolean>{
    if(pin)return claimObservedRoute(this.db,projectId,bindingId,deliveryId,routeVersion,pin);
    const result=await this.db.query(`INSERT INTO connector_claim_attempt
      (project_id,binding_id,delivery_id,route_version,claim_route_policy)
      SELECT r.project_id,r.binding_id,$3,r.version,${claimRoutePolicy} FROM connector_route r
      WHERE r.project_id=$1 AND r.binding_id=$2 AND r.version=$4 AND r.state='active' AND r.mode='standard'
        AND ${noPriorSource}
      FOR SHARE OF r
      ON CONFLICT (project_id,binding_id,delivery_id) ${retryClaimUpdate}
      RETURNING delivery_id`,[projectId,bindingId,deliveryId,routeVersion]);
    return result.rowCount===1;
  }
  async markClaimNotAcquired(projectId:string,bindingId:string,deliveryId:number,routeVersion:number):Promise<boolean>{
    const result=await this.db.query(`UPDATE connector_claim_attempt SET retry_allowed=true
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND COALESCE(retry_route_version,route_version)=$4
        AND observed_at IS NULL AND NOT retry_allowed RETURNING delivery_id`,[projectId,bindingId,deliveryId,routeVersion]);
    return result.rowCount===1;
  }
  async markClaimObserved(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,
    value:{owner:string;epoch:number;cursorStart:number;cursorEnd:number;tokenHash?:string}):Promise<boolean>{
    const result=await this.db.query(`UPDATE connector_claim_attempt SET observed_at=now(),
      owner=$5,epoch=$6,cursor_start=$7,cursor_end=$8,
      claim_token_hash=CASE WHEN observed_pin IS NOT NULL THEN $9::text END,
      standard_claim_token_hash=CASE WHEN observed_pin IS NULL THEN $9::text END
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND COALESCE(retry_route_version,route_version)=$4
        AND observed_at IS NULL AND NOT retry_allowed RETURNING delivery_id`,
      [projectId,bindingId,deliveryId,routeVersion,value.owner,value.epoch,value.cursorStart,value.cursorEnd,value.tokenHash??null]);
    return result.rowCount===1;
  }
  async matchesClaimPolicy(projectId:string,bindingId:string,deliveryId:number,routeVersion:number):Promise<boolean>{
    const result=await this.db.query(`SELECT 1 FROM connector_route r JOIN connector_claim_attempt c
      ON c.project_id=r.project_id AND c.binding_id=r.binding_id
      WHERE r.project_id=$1 AND r.binding_id=$2 AND c.delivery_id=$3 AND r.version=$4
        AND c.observed_at IS NOT NULL AND NOT c.retry_allowed AND c.claim_route_policy=${claimRoutePolicy}`,
      [projectId,bindingId,deliveryId,routeVersion]);
    return result.rowCount===1;
  }
  async transport(projectId:string,bindingId:string,deliveryId:number):Promise<TransportAttempt|null>{
    const result=await this.db.query(`SELECT route_version,record_turn_id,finish_status
      FROM connector_transport_attempt WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,
      [projectId,bindingId,deliveryId]);
    const row=result.rows[0];return row?{routeVersion:row.route_version,
      recordTurnId:row.record_turn_id,finishStatus:row.finish_status}:null;
  }
  async markReserve(projectId:string,bindingId:string,deliveryId:number,routeVersion:number):Promise<boolean>{
    const result=await this.db.query(`INSERT INTO connector_transport_attempt
      (project_id,binding_id,delivery_id,route_version) VALUES($1,$2,$3,$4)
      ON CONFLICT DO NOTHING RETURNING delivery_id`,[projectId,bindingId,deliveryId,routeVersion]);
    return result.rowCount===1;
  }
  async markRecord(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,turnId:string):Promise<boolean>{
    const result=await this.db.query(`UPDATE connector_transport_attempt
      SET record_turn_id=$5,record_attempted_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND route_version=$4
        AND record_attempted_at IS NULL RETURNING delivery_id`,
      [projectId,bindingId,deliveryId,routeVersion,turnId]);
    return result.rowCount===1;
  }
  async markFinish(projectId:string,bindingId:string,deliveryId:number,routeVersion:number,
    status:'completed'|'interrupted'|'failed'):Promise<boolean>{
    const result=await this.db.query(`UPDATE connector_transport_attempt
      SET finish_status=$5,finish_attempted_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND route_version=$4
        AND finish_attempted_at IS NULL AND NOT EXISTS (SELECT 1 FROM connector_delivery_decision d
          WHERE d.project_id=$1 AND d.binding_id=$2 AND d.delivery_id=$3 AND d.observed_reply IS NOT NULL)
        RETURNING delivery_id`,
      [projectId,bindingId,deliveryId,routeVersion,status]);
    return result.rowCount===1;
  }
  async listRecent(projectId:string,bindingId:string,limit:number):Promise<Array<{
    deliveryId:number;eventCount:number;unhandledCount:number;latestMessageState:string;
    decision:DeliveryDecision|null}>>{
    if(!Number.isSafeInteger(limit)||limit<1||limit>50)throw new RangeError('delivery page limit must be 1..50');
    const result=await this.db.query(`WITH event_rows AS (
      SELECT l.delivery_id,l.event_cursor,'message'::text AS source_kind,m.state AS outcome,NULL::text AS reason
      FROM connector_message_link l JOIN session_message m
        ON m.project_id=l.project_id AND m.message_id=l.message_id
      WHERE l.project_id=$1 AND l.binding_id=$2
      UNION ALL
      SELECT u.delivery_id,u.event_cursor,'unhandled'::text,NULL::text,u.reason
      FROM connector_unhandled_event u
      WHERE u.project_id=$1 AND u.binding_id=$2
      UNION ALL
      SELECT t.delivery_id,-1,'transport'::text,t.finish_status,NULL::text
      FROM connector_transport_attempt t
      WHERE t.project_id=$1 AND t.binding_id=$2
      UNION ALL
      SELECT c.delivery_id,-2,'claim'::text,
        CASE WHEN c.observed_at IS NULL THEN 'attempted' ELSE 'observed' END,NULL::text
      FROM connector_claim_attempt c
      WHERE c.project_id=$1 AND c.binding_id=$2
    )
    SELECT e.delivery_id,
      count(DISTINCT CASE WHEN e.source_kind IN ('message','unhandled')
        THEN concat_ws(':',e.source_kind,e.event_cursor) END)::integer AS event_count,
      count(DISTINCT CASE WHEN e.source_kind='unhandled' THEN e.event_cursor END)::integer AS unhandled_count,
      (array_agg(COALESCE(e.outcome,'unhandled:'||e.reason,'transport:'||e.source_kind)
        ORDER BY e.event_cursor DESC))[1] AS latest_message_state,
      to_jsonb(d) AS saved_decision
      FROM event_rows e
      LEFT JOIN connector_delivery_decision d
        ON d.project_id=$1 AND d.binding_id=$2 AND d.delivery_id=e.delivery_id
      GROUP BY e.delivery_id,d.project_id,d.binding_id,d.delivery_id ORDER BY e.delivery_id DESC LIMIT $3`,
      [projectId,bindingId,limit]);
    return result.rows.map(row=>({deliveryId:Number(row.delivery_id),eventCount:row.event_count,
      unhandledCount:row.unhandled_count,
      latestMessageState:row.latest_message_state,
      decision:row.saved_decision?of(row.saved_decision):null}));
  }
  async unhandled(projectId:string,bindingId:string,deliveryId:number):Promise<UnhandledDeliveryEvent[]>{
    const result=await this.db.query(`SELECT event_cursor,event_kind,direction,reason,content_length,
      route_version,created_at FROM connector_unhandled_event
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 ORDER BY event_cursor`,
      [projectId,bindingId,deliveryId]);
    return result.rows.map(row=>({eventCursor:Number(row.event_cursor),eventKind:String(row.event_kind),
      direction:String(row.direction),reason:row.reason as UnhandledDeliveryEvent['reason'],
      contentLength:Number(row.content_length),routeVersion:Number(row.route_version),
      createdAt:new Date(row.created_at).toISOString()}));
  }
  async messages(projectId:string,bindingId:string,deliveryId:number):Promise<DeliveryMessage[]>{
    const result=await this.db.query(`SELECT l.event_cursor,l.message_id,m.state AS message_state,
      p.state AS processing_state,p.native_turn_id,p.response,p.response_kind
      FROM connector_message_link l JOIN session_message m
        ON m.project_id=l.project_id AND m.message_id=l.message_id
      LEFT JOIN session_message_processing p
        ON p.project_id=l.project_id AND p.message_id=l.message_id
      WHERE l.project_id=$1 AND l.binding_id=$2 AND l.delivery_id=$3
      ORDER BY l.event_cursor`,[projectId,bindingId,deliveryId]);
    return result.rows.map(row=>({eventCursor:Number(row.event_cursor),messageId:row.message_id,
      messageState:row.message_state,processingState:row.processing_state,
      nativeTurnId:row.native_turn_id,response:row.response,responseKind:row.response_kind??null}));
  }
  async get(projectId:string,bindingId:string,deliveryId:number):Promise<DeliveryDecision|null>{
    const result=await this.db.query(`SELECT * FROM connector_delivery_decision
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3`,[projectId,bindingId,deliveryId]);
    return result.rows[0]?of(result.rows[0]):null;
  }
  /** Read independently of the bounded remote inbox. Two rows already prove ambiguity. */
  async unresolved(projectId:string,bindingId:string):Promise<DeliveryDecision[]>{
    const result=await this.db.query(`SELECT * FROM connector_delivery_decision
      WHERE project_id=$1 AND binding_id=$2 AND state<>'completed'
      ORDER BY delivery_id LIMIT 2`,[projectId,bindingId]);
    return result.rows.map(of);
  }
  /** A confirmed claim may predate its decision; do not depend on the pump's memory or the remote inbox page. */
  async pendingClaimedDeliveries(projectId:string,bindingId:string):Promise<number[]>{
    const result=await this.db.query(`SELECT c.delivery_id FROM connector_claim_attempt c
      LEFT JOIN connector_delivery_decision d USING (project_id,binding_id,delivery_id)
      WHERE c.project_id=$1 AND c.binding_id=$2 AND c.observed_at IS NOT NULL
        AND NOT c.retry_allowed AND d.state IS DISTINCT FROM 'completed'
      ORDER BY c.delivery_id LIMIT 2`,[projectId,bindingId]);
    return result.rows.map(row=>Number(row.delivery_id));
  }
  async prepare(input:Omit<DeliveryDecision,'state'>):Promise<DeliveryDecision>{
    if(input.observed)throw new Error("Observed replies require exclusive preparation");
    const result=await this.db.query(`INSERT INTO connector_delivery_decision
      (project_id,binding_id,delivery_id,route_version,route_owner,route_epoch,route_session_ref,
       conversation_id,cursor_start,cursor_end,decision,request_id,content)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
      WHERE $11<>'reply' OR NOT EXISTS (SELECT 1 FROM connector_claim_attempt
        WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND observed_pin IS NOT NULL)
      ON CONFLICT DO NOTHING RETURNING *`,
      [input.projectId,input.bindingId,input.deliveryId,input.routeVersion,input.routeOwner,
        input.routeEpoch,input.routeSessionRef,input.conversationId,input.cursorStart,input.cursorEnd,
        input.decision,input.requestId,input.content]);
    const saved=result.rows[0]?of(result.rows[0]):await this.get(input.projectId,input.bindingId,input.deliveryId);
    if(!saved||saved.observed||saved.routeVersion!==input.routeVersion||saved.decision!==input.decision||
      saved.requestId!==input.requestId||saved.content!==input.content||
      saved.routeOwner!==input.routeOwner||saved.routeEpoch!==input.routeEpoch||
      saved.routeSessionRef!==input.routeSessionRef||saved.conversationId!==input.conversationId||
      saved.cursorStart!==input.cursorStart||saved.cursorEnd!==input.cursorEnd)
      throw new DomainError('CONNECTOR_DECISION_CONFLICT','Original delivery already has a different decision');
    return saved;
  }
  /** Persist an irreversible external attempt before invoking the gateway. */
  async markAttempted(input:DeliveryDecision):Promise<boolean>{
    const result=await this.db.query(`UPDATE connector_delivery_decision SET state='attempted',updated_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND observed_reply IS NULL AND state='prepared' AND decision='reply'
      RETURNING delivery_id`,[input.projectId,input.bindingId,input.deliveryId]);
    return result.rowCount===1;
  }
  async markObserved(input:DeliveryDecision):Promise<void>{
    await this.db.query(`UPDATE connector_delivery_decision SET state='observed',updated_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND observed_reply IS NULL AND state IN ('attempted','observed')`,
      [input.projectId,input.bindingId,input.deliveryId]);
  }
  async markCompleteUnknown(input:DeliveryDecision):Promise<void>{
    await this.db.query(`UPDATE connector_delivery_decision SET state='complete_unknown',updated_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND observed_reply IS NULL AND state<>'completed'`,
      [input.projectId,input.bindingId,input.deliveryId]);
  }
  /** Persist the irreversible inbox completion attempt before invoking the gateway. */
  async markCompleteAttempted(input:DeliveryDecision,claim?:{routeVersion:number;tokenHash:string}):Promise<boolean>{
    const result=await this.db.query(`UPDATE connector_delivery_decision SET state='complete_attempted',updated_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND observed_reply IS NULL
        AND (state='observed' OR (decision<>'reply' AND state='prepared'))
        AND state=$4 AND route_version=$5 AND route_owner=$6 AND route_epoch=$7 AND route_session_ref=$8
        AND conversation_id=$9 AND cursor_start=$10 AND cursor_end=$11
        AND decision=$12 AND request_id IS NOT DISTINCT FROM $13 AND content IS NOT DISTINCT FROM $14
        AND (decision='reply' OR EXISTS (
          SELECT 1 FROM connector_route r JOIN connector_claim_attempt c USING (project_id,binding_id)
          WHERE r.project_id=$1 AND r.binding_id=$2 AND c.delivery_id=$3 AND r.version=$15
            AND c.observed_at IS NOT NULL AND NOT c.retry_allowed AND c.claim_route_policy=${claimRoutePolicy}
            AND COALESCE(c.retry_route_version,c.route_version)=$5 AND c.owner=$6 AND c.epoch=$7
            AND c.cursor_start=$10 AND c.cursor_end=$11
            AND COALESCE(c.claim_token_hash,c.standard_claim_token_hash)=$16
          FOR SHARE OF r,c))
      RETURNING delivery_id`,[input.projectId,input.bindingId,input.deliveryId,input.state,input.routeVersion,
        input.routeOwner,input.routeEpoch,input.routeSessionRef,input.conversationId,input.cursorStart,input.cursorEnd,
        input.decision,input.requestId,input.content,claim?.routeVersion??null,claim?.tokenHash??null]);
    return result.rowCount===1;
  }
  async markCompleted(input:DeliveryDecision,terminal:TerminalDeliveryObservation):Promise<boolean>{
    if(input.routeOwner!==terminal.owner || input.routeEpoch!==terminal.epoch ||
      input.routeSessionRef!==terminal.sessionRef || input.conversationId!==terminal.conversationId ||
      input.cursorStart!==terminal.cursorStart || input.cursorEnd!==terminal.cursorEnd) return false;
    const authority=terminal.authorization;
    const route=authority?.route;
    if(route&&(route.projectId!==input.projectId||route.bindingId!==input.bindingId))return false;
    const result=await this.db.query(`UPDATE connector_delivery_decision d SET state='completed',updated_at=now()
      WHERE project_id=$1 AND binding_id=$2 AND delivery_id=$3 AND observed_reply IS NULL
        AND state IN ('complete_attempted','complete_unknown') AND state=$4
        AND route_owner=$5 AND route_epoch=$6 AND route_session_ref=$7 AND conversation_id=$8
        AND cursor_start=$9 AND cursor_end=$10 AND route_version=$11
        AND decision=$12 AND request_id IS NOT DISTINCT FROM $13 AND content IS NOT DISTINCT FROM $16
        AND CASE decision WHEN 'reply' THEN 'replied' WHEN 'draft' THEN 'draft'
          WHEN 'defer' THEN 'deferred' WHEN 'skip' THEN 'skipped' END=$14
        AND (CASE WHEN decision='reply' THEN
          split_part($15::text,'.',1) ~ '^[A-Za-z][A-Za-z0-9_-]{0,39}$'
          AND $15=split_part($15,'.',1)||'.'||request_id
          ELSE request_id IS NULL AND $15 IS NULL END)
        AND (decision='defer' OR NOT EXISTS (
          SELECT 1 FROM connector_unhandled_event u WHERE u.project_id=d.project_id
            AND u.binding_id=d.binding_id AND u.delivery_id=d.delivery_id
            AND (u.event_kind<>'message_updated' OR NOT EXISTS (
              SELECT 1 FROM connector_message_link l WHERE l.project_id=d.project_id
                AND l.binding_id=d.binding_id AND l.delivery_id=d.delivery_id))))
        AND ($17::integer IS NULL OR EXISTS (
          SELECT 1 FROM connector_route r
          WHERE r.project_id=d.project_id AND r.binding_id=d.binding_id AND r.version=$17 AND r.state=$18
            AND (r.state<>'paused' OR EXISTS (
              SELECT 1 FROM connector_claim_attempt c
              WHERE c.project_id=d.project_id AND c.binding_id=d.binding_id AND c.delivery_id=d.delivery_id
                AND c.observed_at IS NOT NULL AND NOT c.retry_allowed
                AND COALESCE(c.retry_route_version,c.route_version)=$11 AND c.owner=$5 AND c.epoch=$6
                AND c.cursor_start=$9 AND c.cursor_end=$10
                AND (c.claim_route_policy=${claimRoutePolicy} OR (${legacyPausedDeferEvidence}))
              FOR SHARE OF c))
          FOR SHARE OF r))`,
      [input.projectId,input.bindingId,input.deliveryId,input.state,terminal.owner,terminal.epoch,
        terminal.sessionRef,terminal.conversationId,terminal.cursorStart,terminal.cursorEnd,
        input.routeVersion,input.decision,input.requestId,terminal.status,terminal.requestId,input.content,
        route?.version??null,route?.state??null,route?routeReceiptPolicy(route):null,authority?.turnStatus??null,authority?.turnId??null]);
    return result.rowCount===1;
  }
}
