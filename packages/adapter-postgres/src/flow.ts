import type { PoolClient, QueryResultRow } from "pg";
import { flowSpecSchema, type FlowCheckItem, type FlowReviewState, type FlowRevision, type FlowStepState, type FlowTransaction } from "@evoloop/contracts/flow";

function revision(r: QueryResultRow): FlowRevision {
  return { projectId: r.project_id, name: r.name, version: r.version,
    spec: r.spec === null ? null : flowSpecSchema.parse(r.spec), teamVersion: r.team_version ?? null,
    actorId: r.actor_id, reason: r.reason, at: r.at.toISOString() };
}
export class PgFlows implements FlowTransaction {
  constructor(private readonly client: PoolClient, private readonly projectId: string) {}
  async current(): Promise<FlowRevision[]> {
    const { rows } = await this.client.query("SELECT * FROM flow_current WHERE project_id=$1 ORDER BY name", [this.projectId]);
    return rows.map(revision);
  }
  async get(name: string, version?: number): Promise<FlowRevision | null> {
    const { rows: [r] } = await this.client.query(`SELECT * FROM flow_revision WHERE project_id=$1 AND name=$2
      AND ($3::integer IS NULL OR version=$3) ORDER BY version DESC LIMIT 1`, [this.projectId, name, version ?? null]);
    return r ? revision(r) : null;
  }
  async checkItems(deliveryId: string): Promise<FlowCheckItem[]> {
    const { rows } = await this.client.query(`SELECT q.check_id,q.recipient,q.state,EXISTS (SELECT 1 FROM consumer_observation o
        WHERE o.project_id=q.project_id AND o.delivery_id=q.delivery_id AND o.actor_id=q.recipient AND o.review_verdict IS NOT NULL) AS verdict_given
      FROM delivery_acceptance_queue q WHERE q.project_id=$1 AND q.delivery_id=$2 AND q.check_id<>'' ORDER BY q.check_id`, [this.projectId, deliveryId]);
    return rows.map(r => ({ checkId: r.check_id, recipient: r.recipient, state: r.state, verdictGiven: r.verdict_given }));
  }
  async deliverySteps(deliveryId: string): Promise<FlowStepState[]> {
    const { rows } = await this.client.query("SELECT * FROM flow_delivery_steps($1,$2) ORDER BY ord", [this.projectId, deliveryId]);
    return rows.map(r => ({ checkId: r.check_id, required: r.required, verdict: r.accepts_verdict, state: r.state,
      actorId: r.actor_id, sessionId: r.session_id, observationId: r.observation_id, unchecked: r.unchecked }));
  }
  async reviewState(input: { taskId: string; commit: string; names: string[]; teamVersion: number | null; author: string | null }): Promise<FlowReviewState> {
    const { rows: [r] } = await this.client.query("SELECT * FROM flow_review_state($1,$2,$3,$4,$5,$6)",
      [this.projectId, input.taskId, input.commit, input.names, input.teamVersion, input.author]);
    return { nominated: !!r?.nominated, verdict: r?.verdict ?? null, reviewers: r?.reviewers ?? [], verdictObservationId: r?.observation_id ?? null };
  }
  async stepActors(names: string[], teamVersion: number | null): Promise<string[]> {
    const { rows: [r] } = await this.client.query("SELECT flow_step_actors($1,$2,$3) AS actors", [this.projectId, names, teamVersion]);
    return r?.actors ?? [];
  }
  async boundStepActors(names: string[]): Promise<string[]> {
    const { rows } = await this.client.query(`SELECT DISTINCT m->>'actorId' AS actor FROM team_revision t
      CROSS JOIN LATERAL jsonb_array_elements(t.spec->'members') m
      WHERE t.project_id=$1 AND t.version=(SELECT max(version) FROM team_revision WHERE project_id=$1 AND spec IS NOT NULL)
        AND m->>'name'=ANY($2) AND m->>'sessionId' IS NOT NULL`, [this.projectId, names]);
    return rows.map(r => r.actor);
  }
  async pick(input: { taskId: string; checkId: string; names: string[]; teamVersion: number | null; preferred?: string | null }): Promise<string | null> {
    const { rows: [r] } = await this.client.query("SELECT flow_pick_member($1,$2,$3,$4,$6,NULL,$5) AS actor",
      [this.projectId, input.taskId, input.checkId, input.names, input.teamVersion, input.preferred ?? null]);
    return r?.actor ?? null;
  }
  async configure(r: FlowRevision) {
    await this.client.query(`INSERT INTO flow_revision(project_id,name,version,spec,team_version,actor_id,reason,at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [this.projectId, r.name, r.version, r.spec, r.teamVersion, r.actorId, r.reason, r.at]);
  }
}
