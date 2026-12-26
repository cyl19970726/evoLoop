// 改进任务 that stand still past their day, and those the user has to agree to (docs/architecture/contracts.md). Nothing is written down about where a
// round stands: every message and every request has an id made from the wait and the step it belongs to, and what is stored under that id says whether
// it was sent and when. So a restart in the middle neither repeats one nor loses one, and a service that stood still for days takes one step at a time.
import type { Pool } from "pg";
import type { Command, CommandResult } from "@evoloop/contracts";
import { IMPROVEMENT_METHOD, MOVED_ON, nextChase, type ImprovementChase, type ImprovementWatch } from "@evoloop/core";
import type { AttentionPostResult } from "../session-attention/pump.js";
import { fixedId } from "../task-attention/recheck.js";
import { AGREE_OPTIONS, agreeQuestion, firstText, leaderText, STUCK_OPTIONS, turnText, userLook, userQuestion } from "./text.js";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Asked = DistributiveOmit<Extract<Command, { type: `decision.request.${string}` }>, "projectId" | "operationId">;
export interface ImprovementPumpDeps {
  pool: Pick<Pool, "query">;
  projects(): Promise<string[]>;
  watch(projectId: string): Promise<ImprovementWatch | null>;
  /** The ready Session an actor or Session identifier stands for, when the sender may write to it. */
  session(projectId: string, id: string, sender: string): Promise<string | null>;
  /** The Leader's Session, on the same terms. */
  leaderSession(projectId: string, sender: string): Promise<string | null>;
  post(projectId: string, sender: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
  command(projectId: string, sender: string, command: Asked, operationId: string): Promise<CommandResult>;
  now(): string;
  canWrite(): boolean;
  pollIntervalMs: number;
  onError(error: unknown): void;
}
const USER = "user";
interface Step { step: "first" | "leader" | "user"; to: string | null; id: string; sentAt: string | null }

export class ImprovementPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  constructor(private readonly deps: ImprovementPumpDeps) {}
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.deps.pollIntervalMs);
    this.timer.unref();
    void this.tick();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    this.busy ??= this.cycle().catch(this.deps.onError).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async cycle(): Promise<void> {
    if (!this.deps.canWrite()) return;
    for (const projectId of await this.deps.projects()) {
      try {
        const watch = await this.deps.watch(projectId);
        if (watch) await this.round(projectId, watch);
      } catch (error) { this.deps.onError(error); }
    }
  }

  private async round(projectId: string, watch: ImprovementWatch): Promise<void> {
    const leader = await this.deps.leaderSession(projectId, watch.sender), standing = [...watch.standing, ...watch.ask.map(item => item.requestId)];
    // One that cannot be told or asked does not hold up the others.
    const each = async (work: () => Promise<void>) => { try { await work(); } catch (error) { this.deps.onError(error); } };
    for (const item of watch.ask) await each(() => this.ask(projectId, watch, leader, item.requestId, item.taskId, agreeQuestion(item), AGREE_OPTIONS));
    const { turn } = watch;
    if (turn && leader) await each(async () => {
      const id = fixedId("improvement-turn", projectId, turn.taskId, turn.freedAt);
      if (!(await this.sent(projectId, [id])).has(id)) await this.post(projectId, watch, leader, turnText(projectId, turn), id);
    });
    for (const chase of watch.chase) await each(async () => { standing.push(...await this.chase(projectId, watch, leader, chase)); });
    await each(() => this.withdraw(projectId, watch, standing));
  }

  /** Takes the step that is due, if any. Returns the ids a request to the user about this wait stands under. */
  private async chase(projectId: string, watch: ImprovementWatch, leader: string | null, chase: ImprovementChase): Promise<string[]> {
    const idOf = (step: string) => fixedId("improvement-message", projectId, ...chase.key, step);
    // Under the id every live-use reminder has, so turning this on or off tells nobody twice.
    const firstId = chase.look ? fixedId("live-use-message", projectId, chase.look.deliveryId, chase.look.planVersion) : idOf("first");
    const byUser = chase.first?.id === watch.owner, ids = { first: firstId, leader: idOf("leader"), user: idOf("user") }, sent = await this.sent(projectId, Object.values(ids));
    const steps: Step[] = [
      { step: "first", to: byUser ? USER : chase.first && await this.deps.session(projectId, chase.first.id, watch.sender), id: ids.first, sentAt: sent.get(ids.first) ?? null },
      { step: "leader", to: leader, id: ids.leader, sentAt: sent.get(ids.leader) ?? null },
      { step: "user", to: USER, id: ids.user, sentAt: sent.get(ids.user) ?? null }];
    const reached = { first: !!steps[0]!.sentAt, leader: !!steps[1]!.sentAt, same: !!leader && steps[0]!.to === leader };
    for (;;) {
      const next = nextChase(chase.from, steps, this.deps.now(), watch.everyMs);
      if (!next) break;
      if (next.to === USER) {
        await this.ask(projectId, watch, leader, next.id, chase.taskId, next.step === "first" && chase.look ? userLook(chase) : userQuestion(chase, reached), STUCK_OPTIONS);
        break;
      }
      if (await this.post(projectId, watch, next.to!, next.step === "first" ? firstText(projectId, chase) : leaderText(projectId, chase, reached.first), next.id)) break;
      next.to = null; // It took nothing in: whoever is next hears it in this same round.
    }
    return Object.values(ids);
  }

  /** What stands under these ids, and since when: a message, or a request to the user. */
  private async sent(projectId: string, ids: string[]): Promise<Map<string, string>> {
    const rows = (await this.deps.pool.query(`SELECT message_id AS id,created_at FROM session_message WHERE project_id=$1 AND message_id=ANY($2::uuid[])
      UNION ALL SELECT request_id,created_at FROM decision_request WHERE project_id=$1 AND request_id=ANY($2::uuid[])`, [projectId, ids])).rows;
    return new Map(rows.map(row => [row.id as string, new Date(row.created_at).toISOString()]));
  }
  /**
   * The message or request id is what keeps a second one out. The operation id is for one try: a refusal is kept under it, and what was refused may be
   * taken an hour later, or in other words. Asking and taking back are two, also within the hour.
   */
  private operation(id: string, ...what: string[]): string { return fixedId("improvement-operation", id, this.deps.now().slice(0, 13), ...what); }
  /** False: the Session refused it. A failure that says nothing is thrown, and looked at again next round. */
  private async post(projectId: string, watch: ImprovementWatch, sessionId: string, content: string, id: string): Promise<boolean> {
    const result = await this.deps.post(projectId, watch.sender, sessionId, content, id, this.operation(id, sessionId, content));
    if (!result.ok && !result.definitelyRejected) throw new Error(`improvement message not sent: ${result.reason}`);
    return result.ok;
  }
  private async ask(projectId: string, watch: ImprovementWatch, leader: string | null, requestId: string, taskId: string,
    words: { subject: string; question: string }, options: string[]): Promise<void> {
    // Raised from the Leader's Session: that is where the answer is delivered.
    const result = await this.deps.command(projectId, watch.sender, { type: "decision.request.create", requestId, requestedFrom: watch.owner, taskId, ...words, options,
      ...(leader && { sessionId: leader }) }, this.operation(requestId, leader ?? "-", words.subject, words.question));
    if (result.status === "rejected") throw new Error(`improvement request not raised: ${result.code}`);
  }
  /** What was asked and is not to be answered any more: the text changed, or what stood still has moved. */
  private async withdraw(projectId: string, watch: ImprovementWatch, standing: string[]): Promise<void> {
    const stale = (await this.deps.pool.query(`SELECT q.request_id,q.version FROM decision_request q
      JOIN task t ON t.project_id=q.project_id AND t.task_id=q.task_id
      JOIN task_revision r ON r.project_id=t.project_id AND r.task_id=t.task_id AND r.revision_id=t.current_revision_id AND r.method=$3
      WHERE q.project_id=$1 AND q.state='open' AND q.requested_by=$2 AND q.options IN ($4::jsonb,$5::jsonb) AND NOT q.request_id=ANY($6::uuid[])`,
      [projectId, watch.sender, IMPROVEMENT_METHOD, JSON.stringify(AGREE_OPTIONS), JSON.stringify(STUCK_OPTIONS), standing])).rows;
    for (const { request_id: requestId, version } of stale) {
      const result = await this.deps.command(projectId, watch.sender, { type: "decision.request.withdraw", requestId, expectedVersion: Number(version), reason: MOVED_ON }, this.operation(requestId, "withdraw"));
      if (result.status === "rejected") throw new Error(`improvement request not withdrawn: ${result.code}`);
    }
  }
}
