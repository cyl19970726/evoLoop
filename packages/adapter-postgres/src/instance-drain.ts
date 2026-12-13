// Writes of the instance drain state (`instance_drain`, one row) and its history (`instance_drain_event`).
import type { Pool, PoolClient } from "pg";

type Queryable = Pick<Pool | PoolClient, "query">;

/**
 * Moves the drain state to `state` at `version` and records the change, in that order. Both run on `db`; the caller holds the transaction
 * and the row lock (`SELECT … FOR UPDATE`).
 */
export async function recordInstanceDrainChange(db: Queryable, change: {
  state: "draining" | "active"; version: number; action: "start" | "release"; actorId: string; reason: string; eventId: string;
}): Promise<void> {
  await db.query("UPDATE instance_drain SET state=$1,version=$2,actor_id=$3,reason=$4,changed_at=now() WHERE singleton", [change.state, change.version, change.actorId, change.reason]);
  await db.query("INSERT INTO instance_drain_event(event_id,action,version,actor_id,reason,at) VALUES($1,$2,$3,$4,$5,now())", [change.eventId, change.action, change.version, change.actorId, change.reason]);
}
