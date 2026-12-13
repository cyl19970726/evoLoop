import type { Pool } from "pg";
import type { DeliveryDecision } from "./connector-delivery-decisions.js";

export type ReplyPin={applicationId:string;connectionId:string;conversationId:string;threadId:string;policyHash:string;
  routePolicy:{targetSessionId:string;senderActorId:string;targetActorId:string;sendTargets:string[];
    senderIds:string[];internalTargets:string[];sendText:boolean;subscribe:boolean}};
export type ReplyOrigin={applicationId:string;creationId:string;turnId:string;threadId:string;policyHash:string;
  claimTokenHash:string;transportTokenHash:string;sourcesHash:string};
export type ReplyAction="attempted"|"observed"|"complete_attempted"|"finish"|"completed";
type Intent=Omit<DeliveryDecision,"state">;
const json=(value:ReplyPin|ReplyOrigin)=>JSON.stringify({...value,protocol:"observed-v1"});

// Version may advance on pause/resume. Never reconstruct former authority from
// the current route: compare it with the immutable snapshot taken before the claim.
const routePolicy=`jsonb_build_object('targetSessionId',r.target_session_id,'senderActorId',r.sender_actor_id,
  'targetActorId',r.target_actor_id,'sendTargets',r.send_targets,'senderIds',r.sender_ids,
  'internalTargets',r.internal_targets,'sendText',r.capabilities->'sendText','subscribe',r.capabilities->'subscribe')`;

/** Do not acquire the same original source via a replacement or disabled binding. */
const noPriorSource=`NOT EXISTS (
  SELECT 1 FROM connector_route old
  WHERE old.provider=r.provider AND old.connection_id=r.connection_id AND old.conversation_id=r.conversation_id
    AND (EXISTS (SELECT 1 FROM connector_claim_attempt c WHERE c.project_id=old.project_id AND c.binding_id=old.binding_id AND c.delivery_id=$3
        AND NOT (c.project_id=r.project_id AND c.binding_id=r.binding_id AND c.retry_allowed))
      OR EXISTS (SELECT 1 FROM connector_transport_attempt t WHERE t.project_id=old.project_id AND t.binding_id=old.binding_id AND t.delivery_id=$3)
      OR EXISTS (SELECT 1 FROM connector_delivery_decision d WHERE d.project_id=old.project_id AND d.binding_id=old.binding_id AND d.delivery_id=$3)
      OR EXISTS (SELECT 1 FROM connector_message_link l WHERE l.project_id=old.project_id AND l.binding_id=old.binding_id AND l.delivery_id=$3)
      OR EXISTS (SELECT 1 FROM connector_unhandled_event u WHERE u.project_id=old.project_id AND u.binding_id=old.binding_id AND u.delivery_id=$3)))`;

export async function claimObservedRoute(db:Pool,project:string,binding:string,delivery:number,version:number,pin:ReplyPin){
  const result=await db.query(`INSERT INTO connector_claim_attempt
    (project_id,binding_id,delivery_id,route_version,observed_pin)
    SELECT r.project_id,r.binding_id,$3,r.version,$5::jsonb FROM connector_route r
    WHERE r.project_id=$1 AND r.binding_id=$2 AND r.version=$4 AND r.state='active'
      AND r.mode='standard' AND r.provider='wechat' AND r.conversation_kind='group'
      AND r.connection_id=$5::jsonb->>'connectionId' AND r.conversation_id=$5::jsonb->>'conversationId'
      AND r.target_thread_id=$5::jsonb->>'threadId' AND r.policy_hash=$5::jsonb->>'policyHash'
      AND $5::jsonb->'routePolicy'=${routePolicy}
      AND ${noPriorSource}
    ON CONFLICT (project_id,binding_id,delivery_id) DO UPDATE SET retry_allowed=false
    WHERE connector_claim_attempt.retry_allowed AND connector_claim_attempt.route_version=excluded.route_version
      AND connector_claim_attempt.observed_pin=excluded.observed_pin`,[project,binding,delivery,version,json(pin)]);
  return result.rowCount===1;
}

export async function pendingClaims(db:Pool,project:string,binding:string):Promise<number[]>{
  const result=await db.query(`SELECT c.project_id,c.binding_id,c.delivery_id FROM connector_route r
    JOIN connector_claim_attempt c ON c.observed_pin IS NOT NULL
      AND c.observed_pin->>'connectionId'=r.connection_id AND c.observed_pin->>'conversationId'=r.conversation_id
    LEFT JOIN connector_delivery_decision d ON d.project_id=c.project_id AND d.binding_id=c.binding_id AND d.delivery_id=c.delivery_id
    WHERE r.project_id=$1 AND r.binding_id=$2 AND NOT c.retry_allowed AND d.state IS DISTINCT FROM 'completed' LIMIT 2`,[project,binding]);
  if(result.rows.some(row=>row.project_id!==project||row.binding_id!==binding))
    throw new Error("Another binding has an unresolved observed claim");
  return result.rows.map(row=>Number(row.delivery_id));
}

// All mutations recheck the database pin, original claim, recorded Turn and send
// authority in the same statement. No network call is made inside a transaction.
const evidence=`FROM connector_route r
  JOIN connector_claim_attempt c ON c.project_id=r.project_id AND c.binding_id=r.binding_id
  JOIN connector_transport_attempt t ON t.project_id=c.project_id AND t.binding_id=c.binding_id AND t.delivery_id=c.delivery_id
  WHERE r.project_id=$1 AND r.binding_id=$2 AND c.delivery_id=$3 AND c.route_version=$4 AND t.route_version=$4
    AND r.version >= $4 AND r.mode='standard' AND r.provider='wechat' AND r.conversation_kind='group'
    AND r.owner=$5 AND r.epoch=$6 AND r.session_ref=$7 AND r.conversation_id=$8
    AND r.capabilities->>'sendText'='true' AND r.capabilities->>'subscribe'='true' AND r.conversation_id=ANY(r.send_targets)
    AND c.observed_pin->'routePolicy'=${routePolicy}
    AND c.owner=$5 AND c.epoch=$6 AND c.cursor_start=$9 AND c.cursor_end=$10 AND c.observed_at IS NOT NULL
    AND c.observed_pin->>'applicationId'=$13::jsonb->>'applicationId'
    AND c.observed_pin->>'connectionId'=r.connection_id AND c.observed_pin->>'conversationId'=r.conversation_id
    AND c.observed_pin->>'policyHash'=r.policy_hash AND r.policy_hash=$13::jsonb->>'policyHash'
    AND c.observed_pin->>'threadId'=r.target_thread_id AND r.target_thread_id=$13::jsonb->>'threadId'
    AND c.claim_token_hash=$13::jsonb->>'claimTokenHash' AND t.record_turn_id=$13::jsonb->>'turnId'
    AND NOT EXISTS (SELECT 1 FROM connector_unhandled_event u WHERE u.project_id=$1 AND u.binding_id=$2 AND u.delivery_id=$3
      AND (u.event_kind<>'message_updated'))`;
const args=(d:Intent)=>[d.projectId,d.bindingId,d.deliveryId,d.routeVersion,d.routeOwner,d.routeEpoch,
  d.routeSessionRef,d.conversationId,d.cursorStart,d.cursorEnd,d.requestId,d.content,json(d.observed!)];

export async function prepareObserved(db:Pool,d:Intent):Promise<boolean>{
  if(!d.observed||d.decision!=="reply"||!d.content||d.requestId!==`reply-${d.conversationId}-${d.deliveryId}`)return false;
  const result=await db.query(`INSERT INTO connector_delivery_decision
    (project_id,binding_id,delivery_id,route_version,route_owner,route_epoch,route_session_ref,
      conversation_id,cursor_start,cursor_end,decision,request_id,content,observed_reply)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'reply',$11,$12,$13::jsonb ${evidence}
      AND r.state='active' AND t.finish_status IS NULL
    ON CONFLICT DO NOTHING`,args(d));
  return result.rowCount===1;
}

export async function advanceObserved(db:Pool,d:DeliveryDecision,action:ReplyAction):Promise<boolean>{
  const completing=d.state==="complete_attempted"||d.state==="complete_unknown";
  if(!d.observed||d.decision!=="reply"||!(
    (d.state==="prepared"&&action==="attempted")||(d.state==="attempted"&&action==="observed")||
    (d.state==="observed"&&action==="complete_attempted")||(completing&&(action==="finish"||action==="completed"))
  ))return false;
  const eligible=`SELECT d.project_id,d.binding_id,d.delivery_id FROM connector_delivery_decision d
    WHERE d.project_id=$1 AND d.binding_id=$2 AND d.delivery_id=$3 AND d.route_version=$4
      AND d.route_owner=$5 AND d.route_epoch=$6 AND d.route_session_ref=$7 AND d.conversation_id=$8
      AND d.cursor_start=$9 AND d.cursor_end=$10 AND d.decision='reply' AND d.request_id=$11
      AND d.content=$12 AND d.observed_reply=$13::jsonb AND d.state=$14
      AND EXISTS (SELECT 1 ${evidence}
        ${action==="attempted"?"AND r.state='active'":""}
        AND t.finish_status ${action==="completed"?"='completed'":"IS NULL"})`;
  const finish=action==="finish";
  const target=finish?"connector_transport_attempt":"connector_delivery_decision";
  const set=finish?"finish_status='completed',finish_attempted_at=now()":"state=$15,updated_at=now()";
  const guard=finish?"x.route_version=$4 AND x.record_turn_id=$13::jsonb->>'turnId' AND x.finish_status IS NULL":"x.state=$14";
  const result=await db.query(`UPDATE ${target} x SET ${set} FROM (${eligible}) e
    WHERE x.project_id=e.project_id AND x.binding_id=e.binding_id AND x.delivery_id=e.delivery_id AND ${guard}`,
    [...args(d),d.state,...(finish?[]:[action])]);
  return result.rowCount===1;
}
