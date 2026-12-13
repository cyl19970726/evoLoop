import type { Pool, PoolClient } from "pg";

// Owner compaction operations (`session_compaction`): the saved intent, the one-send claim, the native request and
// acknowledgement, and the settled outcome. Callers keep the transaction: the insert runs on the caller's open client.

type Queryable = Pick<Pool | PoolClient, "query">;

/** One `session_compaction` row as stored. */
export interface SessionCompactionRow {
  project_id:string; operation_id:string; session_id:string; thread_id:string;
  request_hash:string; gate_version:number; session_version:number; actor_id:string;
  state:'unknown'|'accepted'|'completed'|'failed'; native_request_id:number|null;
  native_acknowledged_at:Date|null; native_connection_id:string|null;
  baseline_turn_id:string|null; native_turn_id:string|null; compaction_item_id:string|null;
  error_code:string|null; before_input_tokens:string|null; after_input_tokens:string|null;
  created_at:Date; updated_at:Date;
}

/** Saves a new operation in state `unknown` inside the caller's transaction and returns the row. */
export async function insertSessionCompaction(db:Queryable,value:{projectId:string;operationId:string;sessionId:string;
  threadId:string;requestHash:string;gateVersion:number;sessionVersion:number;actorId:string;evidenceRef:string;reason:string;
  baselineTurnId:string|null|undefined;beforeInputTokens:number|null}):Promise<SessionCompactionRow>{
  const created=await db.query<SessionCompactionRow>(`INSERT INTO session_compaction
    (project_id,operation_id,session_id,thread_id,request_hash,gate_version,session_version,
     actor_id,evidence_ref,reason,state,baseline_turn_id,before_input_tokens)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'unknown',$11,$12) RETURNING *`,
    [value.projectId,value.operationId,value.sessionId,value.threadId,value.requestHash,value.gateVersion,
      value.sessionVersion,value.actorId,value.evidenceRef,value.reason,
      value.baselineTurnId,value.beforeInputTokens]);
  return created.rows[0]!;
}

/** Durable CAS that claims the one send of a freshly inserted operation; returns the number of rows claimed. */
export async function claimSessionCompactionSend(db:Queryable,projectId:string,operationId:string):Promise<number>{
  const claim=await db.query(`UPDATE session_compaction SET updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND native_request_id IS NULL AND updated_at=created_at
    RETURNING operation_id`,[projectId,operationId]);
  return claim.rowCount??0;
}

/** Records the native request ID before it is written to the runtime. */
export async function recordSessionCompactionRequest(db:Queryable,projectId:string,operationId:string,requestId:number):Promise<void>{
  await db.query(`UPDATE session_compaction SET native_request_id=$3,updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state='unknown'`,[projectId,operationId,requestId]);
}

/** Records the native acknowledgement and its connection; returns the number of rows changed. */
export async function recordSessionCompactionAcknowledgement(db:Queryable,projectId:string,operationId:string,connectionId:string):Promise<number>{
  const acknowledged=await db.query(`UPDATE session_compaction SET native_acknowledged_at=now(),native_connection_id=$3,updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state='unknown'
      AND native_request_id IS NOT NULL AND native_acknowledged_at IS NULL RETURNING operation_id`,
    [projectId,operationId,connectionId]);
  return acknowledged.rowCount??0;
}

/** Records the native Turn the request started: `accepted` with a Turn, still `unknown` without one. */
export async function recordSessionCompactionTurn(db:Queryable,projectId:string,operationId:string,turnId:string|null|undefined):Promise<void>{
  await db.query(`UPDATE session_compaction SET state=CASE WHEN $3::text IS NULL THEN 'unknown' ELSE 'accepted' END,
    native_turn_id=$3,updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state='unknown'`,[projectId,operationId,turnId]);
}

/** Fails an operation still `unknown` with the given error code. */
export async function failSessionCompaction(db:Queryable,projectId:string,operationId:string,errorCode:string):Promise<void>{
  await db.query(`UPDATE session_compaction SET state='failed',error_code=$3,updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state='unknown'`,
    [projectId,operationId,errorCode]);
}

/** Records a Turn observed despite an unknown outcome; the state stays `unknown`. */
export async function recordSessionCompactionObservedTurn(db:Queryable,projectId:string,operationId:string,turnId:string):Promise<void>{
  await db.query(`UPDATE session_compaction SET native_turn_id=$3,updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state='unknown'`,
    [projectId,operationId,turnId]);
}

/** Marks an `unknown` operation whose failure cannot be told apart from a crash around the call. */
export async function markSessionCompactionPreflightOrUnknown(db:Queryable,projectId:string,operationId:string):Promise<void>{
  await db.query(`UPDATE session_compaction SET error_code='preflight_or_unknown',updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state='unknown'`,[projectId,operationId]);
}

/** Settles an operation from the observed Turn while its blocked recovery gate is unchanged. */
export async function settleSessionCompaction(db:Queryable,projectId:string,operationId:string,value:{state:string;
  turnId:string|null|undefined;compactionItemId:string|null|undefined;afterInputTokens:number|null;errorCode:string|null}):Promise<void>{
  await db.query(`UPDATE session_compaction SET state=$3,native_turn_id=$4,
    compaction_item_id=$5,after_input_tokens=$6,error_code=$7,updated_at=now()
    WHERE project_id=$1 AND operation_id=$2 AND state IN ('unknown','accepted')
      AND (native_turn_id IS NULL OR native_turn_id=$4)
      AND EXISTS (SELECT 1 FROM session_recovery_gate g WHERE g.project_id=$1
        AND g.session_id=session_compaction.session_id AND g.phase='blocked'
        AND g.version=session_compaction.gate_version)`,
    [projectId,operationId,value.state,value.turnId,value.compactionItemId,value.afterInputTokens,value.errorCode]);
}
