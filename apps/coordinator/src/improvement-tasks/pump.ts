// 改进任务 that stand still past their day, and those the user has to agree to (docs/architecture/contracts.md). Nothing is written down about where a
// round stands: every message and every request has an id made from the wait and the step it belongs to, and what is stored under that id says whether
// it was sent and when. So a restart in the middle neither repeats one nor loses one, and a service that stood still for days takes one step at a time.
import type { Pool } from "pg";
import type { Command, CommandResult } from "@evoloop/contracts";
import { MOVED_ON, nextChase, type ImprovementChase, type ImprovementWatch } from "@evoloop/core";
import type { SectionProblem } from "../configuration-sections.js";
import type { AttentionPostResult } from "../session-attention/pump.js";
import { fixedId } from "../task-attention/recheck.js";
import { AGREE_OPTIONS, agreeQuestion, firstText, leaderText, STUCK_OPTIONS, turnText, userFirst, userQuestion, type Question } from "./text.js";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Asked = DistributiveOmit<Extract<Command, { type: "decision.request.create" }>, "projectId" | "operationId">;
type TakenBack = DistributiveOmit<Extract<Command, { type: "decision.request.withdraw" }>, "projectId" | "operationId">;
export interface ImprovementPumpDeps {
  pool: Pick<Pool, "query">;
  projects(): Promise<string[]>;
  watch(projectId: string): Promise<ImprovementWatch | null>;
  /** The ready Session an actor or Session identifier stands for, when the sender may write to it. */
  session(projectId: string, id: string, sender: string): Promise<string | null>;
  /** The Leader's Session, on the same terms, and whether it takes a message now. An answer to it is kept until it does. */
  leaderSession(projectId: string, sender: string): Promise<{ id: string; ready: boolean } | null>;
  post(projectId: string, sender: string, sessionId: string, content: string, messageId: string, operationId: string): Promise<AttentionPostResult>;
  ask(projectId: string, sender: string, command: Asked, operationId: string): Promise<CommandResult>;
  /** The one thing done as whoever raised a request, also when the project does not write as them any more. Null: nobody may do that as them now. */
  takeBack(projectId: string, raisedBy: string, command: TakenBack, operationId: string): Promise<CommandResult | null>;
  log(line: string): void;
  now(): string;
  canWrite(): boolean;
  pollIntervalMs: number;
  onError(error: unknown): void;
}
const USER = "user";
interface Step { step: "first" | "leader" | "user"; to: string | null; id: string; sentAt: string | null }
type Leader = { id: string; ready: boolean } | null;
/** The request a wait stands under, or would. */
interface Under { id: string; sentAt: string | null }
interface Raised { id: string; version: number; by: string }
const messageId = (projectId: string, chase: ImprovementChase, step: string) => fixedId("improvement-message", projectId, ...chase.key, step);
const OURS = [JSON.stringify(AGREE_OPTIONS), JSON.stringify(STUCK_OPTIONS)];
const operationAt = (at: string, id: string, ...what: string[]) => fixedId("improvement-operation", id, at.slice(0, 13), ...what);
/** The ids one and the same thing is asked under: the next one each time it was taken back because it had moved. */
const requestIds = (projectId: string, chase: ImprovementChase, from: number, count = 20) => Array.from({ length: count }, (_, at) => messageId(projectId, chase, from + at ? `user-${from + at}` : "user"));

export class ImprovementPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  /** Requests still open that nobody may take back, by project; and what the log was last told about them. */
  private left = new Map<string, number>();
  private readonly said = new Map<string, string>();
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
    const writing = await this.deps.projects(), left = new Map<string, number>();
    // Also where this was turned off since: what it asked before is not left standing there.
    const asking = (await this.deps.pool.query("SELECT DISTINCT project_id FROM decision_request WHERE state='open' AND options IN ($1::jsonb,$2::jsonb)", OURS)).rows;
    for (const projectId of new Set([...writing, ...asking.map(row => row.project_id as string)])) {
      try {
        const watch = await this.deps.watch(projectId);
        const kept = await this.takeBack(projectId, watch ? await this.round(projectId, watch) : []);
        if (kept) left.set(projectId, kept);
      } catch (error) { this.deps.onError(error); if (this.left.has(projectId)) left.set(projectId, this.left.get(projectId)!); }
    }
    this.left = left;
  }
  /** For /health: how many, and what to do about it; who raised them is in the log. */
  problems(): SectionProblem[] {
    const count = [...this.left.values()].reduce((sum, kept) => sum + kept, 0);
    return count ? [{ section: "improvementTasks", state: "partly", detail: `${count} open request(s) were raised under a former senderActorId that may not withdraw them now (not in the identity file, without task there, or with another token since): the Leader or the user has to` }] : [];
  }

  /** Returns the requests that still ask what is to be asked. */
  private async round(projectId: string, watch: ImprovementWatch): Promise<string[]> {
    const leader = await this.deps.leaderSession(projectId, watch.sender);
    // Known before anything is tried: what a failure keeps from being looked at is not taken back for that.
    const asked = new Map<ImprovementChase, Under>();
    for (const chase of watch.chase) asked.set(chase, await this.request(projectId, watch.sender, chase));
    const standing = [...watch.standing, ...watch.ask.map(item => item.requestId), ...[...asked.values()].map(request => request.id)];
    // One that cannot be told or asked does not hold up the others.
    const each = async (work: () => Promise<void>) => { try { await work(); } catch (error) { this.deps.onError(error); } };
    for (const item of watch.ask) await each(() => this.ask(projectId, watch, leader, item.requestId, item.taskId, agreeQuestion(item, leader), AGREE_OPTIONS));
    const { turn } = watch;
    if (turn && leader?.ready) await each(async () => {
      const id = fixedId("improvement-turn", projectId, turn.taskId, turn.freedAt);
      if (!(await this.sent(projectId, [id])).has(id)) await this.post(projectId, watch, leader.id, turnText(projectId, turn), id);
    });
    for (const chase of watch.chase) await each(() => this.chase(projectId, watch, leader, chase, asked.get(chase)!));
    return standing;
  }

  /** Takes the step that is due, if any. */
  private async chase(projectId: string, watch: ImprovementWatch, leader: Leader, chase: ImprovementChase, request: Under): Promise<void> {
    // Under the id every live-use reminder has, so turning this on or off tells nobody twice.
    const ids = { first: chase.look ? fixedId("live-use-message", projectId, chase.look.deliveryId, chase.look.planVersion) : messageId(projectId, chase, "first"), leader: messageId(projectId, chase, "leader") };
    const sent = await this.sent(projectId, [ids.first, ids.leader]), user: Step = { step: "user", to: USER, ...request };
    const told: Step = { step: "leader", to: leader?.ready ? leader.id : null, id: ids.leader, sentAt: sent.get(ids.leader) ?? null };
    const steps: Step[] = chase.first?.id === watch.owner ? [{ ...user, step: "first" }, told]
      : [{ step: "first", to: chase.first && await this.deps.session(projectId, chase.first.id, watch.sender), id: ids.first, sentAt: sent.get(ids.first) ?? null }, told, user];
    const first = !!steps[0]!.sentAt, reached = { first, leader: !!told.sentAt, same: !!leader && steps[0]!.to === leader.id };
    for (;;) {
      const next = nextChase(chase.from, steps, this.deps.now(), watch.everyMs);
      if (!next) return;
      if (next.to === USER)
        return this.ask(projectId, watch, leader, next.id, chase.taskId, next.step === "first" ? userFirst(chase, leader) : userQuestion(chase, reached, leader), STUCK_OPTIONS);
      if (await this.post(projectId, watch, next.to!, next.step === "first" ? firstText(projectId, chase) : leaderText(projectId, chase, first, !!user.sentAt), next.id)) return;
      next.to = null; // It took nothing in: whoever is next hears it in this same round.
    }
  }

  /** What was sent under these ids, and when. */
  private async sent(projectId: string, ids: string[]): Promise<Map<string, string>> {
    const rows = (await this.deps.pool.query("SELECT message_id,created_at FROM session_message WHERE project_id=$1 AND message_id=ANY($2::uuid[])", [projectId, ids])).rows;
    return new Map(rows.map(row => [row.message_id as string, new Date(row.created_at).toISOString()]));
  }
  /** The first of its ids whose request still counts, or that has none yet. One the service took back counts for nothing: it had moved, and stands still again. */
  private async request(projectId: string, sender: string, chase: ImprovementChase): Promise<Under> {
    for (let from = 0; ; from += 20) {
      const ids = requestIds(projectId, chase, from);
      const rows = new Map((await this.deps.pool.query("SELECT request_id,created_at,state,withdrawn_reason,requested_by FROM decision_request WHERE project_id=$1 AND request_id=ANY($2::uuid[])",
        [projectId, ids])).rows.map(row => [row.request_id as string, row]));
      for (const id of ids) {
        const row = rows.get(id);
        if (!row) return { id, sentAt: null };
        if (row.requested_by === sender && !(row.state === "withdrawn" && row.withdrawn_reason === MOVED_ON)) return { id, sentAt: new Date(row.created_at).toISOString() };
      }
    }
  }
  /**
   * The message or request id is what keeps a second one out. The operation id is for one try: a refusal is kept under it, and what was refused may be
   * taken an hour later, or in other words. Asking and taking back are two, also within the hour.
   */
  private operation(id: string, ...what: string[]): string { return operationAt(this.deps.now(), id, ...what); }
  /** False: the Session refused it. A failure that says nothing is thrown, and looked at again next round. */
  private async post(projectId: string, watch: ImprovementWatch, sessionId: string, content: string, id: string): Promise<boolean> {
    const result = await this.deps.post(projectId, watch.sender, sessionId, content, id, this.operation(id, sessionId, content));
    if (!result.ok && !result.definitelyRejected) throw new Error(`improvement message not sent: ${result.reason}`);
    return result.ok;
  }
  private async ask(projectId: string, watch: ImprovementWatch, leader: Leader, requestId: string, taskId: string, words: Question, options: string[]): Promise<void> {
    // Raised from the Leader's Session: that is where the answer is delivered, at once or when that Session is there again.
    const result = await this.deps.ask(projectId, watch.sender, { type: "decision.request.create", requestId, requestedFrom: watch.owner, taskId, ...words, options,
      ...(leader && { sessionId: leader.id }) }, this.operation(requestId, leader?.id ?? "-", words.subject, words.question));
    if (result.status === "rejected") throw new Error(`improvement request not raised: ${result.code}`);
  }
  /**
   * What the service itself asked here and still stands open, whoever it wrote as then and whatever became of the Task. The answers offered do not say that it
   * was the service, for anybody can offer the same: the operation it was raised under does, which follows from what was asked, by the clock of that hour.
   */
  private async raised(projectId: string): Promise<Raised[]> {
    const rows = (await this.deps.pool.query(`SELECT request_id,version,requested_by,session_id,subject,question,created_at FROM decision_request
      WHERE project_id=$1 AND state='open' AND options IN ($2::jsonb,$3::jsonb)`, [projectId, ...OURS])).rows;
    const under = rows.map(row => [0, 3_600_000].flatMap(before => [row.session_id as string | null ?? "-", "-"].map(session =>
      operationAt(new Date(new Date(row.created_at).getTime() - before).toISOString(), row.request_id, session, row.subject, row.question))));
    const done = new Set((await this.deps.pool.query("SELECT operation_id FROM operation_journal WHERE project_id=$1 AND command_type='decision.request.create' AND result->>'status'='applied' AND operation_id=ANY($2::uuid[])",
      [projectId, under.flat()])).rows.map(row => row.operation_id as string));
    return rows.filter((_, at) => under[at]!.some(id => done.has(id))).map(row => ({ id: row.request_id, version: Number(row.version), by: row.requested_by }));
  }
  /**
   * What is not to be answered any more: the text changed, what stood still has moved, or nobody asks as that one now. Each is taken back as whoever raised
   * it, and nothing else is ever done as them. Returns how many nobody may take back.
   */
  private async takeBack(projectId: string, standing: string[]): Promise<number> {
    const back = new Map<string, number>(), stay = new Map<string, number>();
    for (const { id: requestId, version, by } of await this.raised(projectId)) {
      if (standing.includes(requestId)) continue;
      try {
        const result = await this.deps.takeBack(projectId, by, { type: "decision.request.withdraw", requestId, expectedVersion: version, reason: MOVED_ON }, this.operation(requestId, "withdraw", String(version)));
        if (!result || result.status === "rejected" && result.code === "NOT_THE_ASKER") stay.set(by, (stay.get(by) ?? 0) + 1);
        else if (result.status === "rejected") throw new Error(`improvement request not withdrawn: ${result.code}`);
        else back.set(by, (back.get(by) ?? 0) + 1);
      } catch (error) { this.deps.onError(error); }
    }
    for (const [by, count] of back) this.deps.log(`Improvement tasks: took back ${count} open request(s) raised as ${by} in project ${projectId}`);
    const now = [...stay].map(([by, count]) => `Improvement tasks: ${count} open request(s) raised as ${by} in project ${projectId} cannot be taken back as them now`).join("\n");
    if (now && now !== this.said.get(projectId)) this.deps.log(now);
    this.said.set(projectId, now);
    return [...stay.values()].reduce((sum, count) => sum + count, 0);
  }
}
