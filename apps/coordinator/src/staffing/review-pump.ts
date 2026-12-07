// A trial Role that reaches its review date gets a Task (DEC-056, PROP-012): reviews were a rule nobody was asked to carry out, so seven trials passed
// their date with no review on record. The pump reads the staffing check and, for each due trial, creates one review Task through the real
// `task.create` command, as the actor and for the owner the private configuration names. The Task id is derived from the Role and its review date, so
// a restart or a second round finds the same Task and does not make another, and a trial continued to a new date gets a new one when that date passes.
// Each attempt carries a fresh operation id: core journals a refusal under its operation id and replays it for the same id, so a derived one would
// keep a refused review Task refused forever, and after a configuration change would be refused as OPERATION_REUSED. Only the Task id deduplicates.
import { createHash, randomUUID } from "node:crypto";
import { usageDay } from "@evoloop/core/usage";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { StaffingCheck, StaffingTrialDue } from "@evoloop/contracts/staffing";

export interface ReviewTaskGrant {
  projectId: string;
  /** Who creates the Task; needs Task write permission in the project. */
  actorId: string;
  /** The Role that owns the review (a trial or active Role). */
  owner: string;
  /** The identity that accepts the review's delivery; never the author. */
  consumer: string;
  /** Calendar shared with the runtime daily window. */
  timeZone?: string;
}
export interface TrialReviewDeps {
  canWrite(): boolean;
  /** The grants of the enabled staffing section, read on each round. */
  grants(): Promise<ReviewTaskGrant[]>;
  /** The creating actor as a principal; null when the identity file no longer has it. */
  principal(grant: ReviewTaskGrant): Promise<Principal | null>;
  check(principal: Principal, projectId: string): Promise<StaffingCheck>;
  taskExists(principal: Principal, projectId: string, taskId: string): Promise<boolean>;
  createTask(principal: Principal, command: ReturnType<typeof reviewTaskCommand>): Promise<{ status: string; code?: string }>;
  onCreated?(projectId: string, taskId: string, due: StaffingTrialDue): void;
  /** A refused creation, said once per Task while the process runs. */
  onRefused?(projectId: string, taskId: string, code: string): void;
  onError?(error: unknown): void;
}

/** The grants a round acts on: none without an enabled staffing section, and only those for a project the section lists. */
export function reviewGrants(staffing: { enabled: boolean; projectIds: string[]; reviewTasks: ReviewTaskGrant[] } | undefined, timeZone?: string): ReviewTaskGrant[] {
  if (!staffing?.enabled) return [];
  const grants = staffing.reviewTasks.filter(grant => staffing.projectIds.includes(grant.projectId));
  return timeZone ? grants.map(grant => ({ ...grant, timeZone })) : grants;
}

/** Whether the review Task is already there. Only "not found" means no; any other failed read is thrown, so the round creates nothing. */
export async function reviewTaskExists(read: () => Promise<unknown>): Promise<boolean> {
  try { await read(); return true; }
  catch (error) { if (error instanceof DomainError && error.code === "NOT_FOUND") return false; throw error; }
}

/** Stable RFC 4122 UUID for one logical intent (the same construction as the managed loop's ids). */
const stableId = (...parts: string[]): string => {
  const bytes = Buffer.from(createHash("sha256").update(JSON.stringify(parts)).digest().subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
/** The review Task's id: one per Role and review date, whoever creates it and however many attempts it takes. */
export const reviewTaskId = (projectId: string, roleId: string, reviewAtUtc: string) => stableId("trial-review", projectId, roleId, reviewAtUtc, "task");

/** One attempt to create the review Task. The operation id is new for every attempt (see the head of this file). */
export function reviewTaskCommand(grant: ReviewTaskGrant, due: StaffingTrialDue, operationId: string = randomUUID()) {
  const zone = grant.timeZone ?? "UTC";
  const day = usageDay(due.reviewAtUtc, zone);
  const suffix = `（${day} 到期）${zone === "UTC" ? "（UTC）" : ""}`;
  const content = [
    `试行职责「${due.title}」的回看日是 ${day}，到这一天还没有回看记录。系统据此自动生成本任务。`,
    "",
    "## 要做什么",
    "",
    `对照这个职责试行以来的真实工作，给出四选一的结论，并用 \`role.review\` 记下：继续试行（写明下一个回看日）、转正、并入另一个职责、收回。`,
    "",
    "## 依据从哪里来",
    "",
    "- 分工检查（`staffing check`）：这个职责现在有几个打开的 Session，哪些连续多天没有工作。",
    "- 分工账（`npm run metrics:duties`）：这个职责在试行期里承接了多少、被接受多少、打回率和已记花费。",
    "- 提出这个职责时写下的基线、预期效果、花费上限和退出条件，在 Role 的当前修订里。",
    "",
    "## 约束",
    "",
    "- 结论要引用具体的任务、交付或统计，不写印象。",
    "- 回看没有记下之前，系统不允许再加业务 Session（确有必要时可写明例外）。",
    `- 职责编号：\`${due.roleId}\`。`,
    "",
    "关闭后下一步：结论是收回或合并时，由 Leader 按 role.handoff 交接并收回这个职责的 Session；结论是继续试行时，到新的回看日系统会再生成一个回看任务。",
  ].join("\n");
  return {
    affectsInterface: false, type: "task.create" as const, projectId: grant.projectId, taskId: reviewTaskId(grant.projectId, due.roleId, due.reviewAtUtc), operationId,
    title: `试行回看：${due.title}`.slice(0, 240 - suffix.length) + suffix, content,
    acceptance: `这个职责有一条回看日之后的 role.review 记录，结论是继续试行、转正、合并或收回之一，并引用了具体的任务、交付或统计。`,
    owner: grant.owner, kind: "operation" as const, noStage: true, noStageReason: "试行回看是组织维护，不属于某个交付阶段。",
    consumer: grant.consumer, completionBoundary: "delivered" as const,
  };
}

type Retry = { delayMs: number; attemptedAt: number };
const maxRetryMs = 24 * 60 * 60 * 1000;

export class TrialReviewPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private readonly told = new Set<string>();
  // Ephemeral by design: a restart or a changed/removed grant starts with a fresh attempt.
  private readonly retriesByGrant = new Map<string, Map<string, Retry>>();
  constructor(private readonly deps: TrialReviewDeps, private readonly pollMs = 300_000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.scan().catch(error => this.deps.onError?.(error)).finally(() => { this.busy = null; });
    return this.busy;
  }
  /** Every project and every due trial on its own: a failed read or a thrown creation is reported and the rest of the round goes on. */
  private async scan(): Promise<void> {
    if (!this.deps.canWrite()) return;
    const grants = new Map((await this.deps.grants()).map(grant =>
      [JSON.stringify([grant.projectId, grant.actorId, grant.owner, grant.consumer, grant.timeZone]), grant]));
    for (const key of this.retriesByGrant.keys()) if (!grants.has(key)) this.retriesByGrant.delete(key);
    for (const [key, grant] of grants) {
      let principal: Principal | null, check: StaffingCheck;
      try {
        principal = await this.deps.principal(grant);
        if (!principal) continue;
        check = await this.deps.check(principal, grant.projectId);
      } catch (error) { this.deps.onError?.(error); continue; }
      const retries = this.retriesByGrant.get(key) ?? new Map<string, Retry>();
      this.retriesByGrant.set(key, retries);
      const dueTasks = new Map(check.trialsDue.map(due => [reviewTaskId(grant.projectId, due.roleId, due.reviewAtUtc), due]));
      for (const id of retries.keys()) if (!dueTasks.has(id)) retries.delete(id);
      for (const [id, due] of dueTasks) {
        try { await this.review(principal, grant, id, due, retries); } catch (error) { this.deps.onError?.(error); }
      }
    }
  }
  private async review(principal: Principal, grant: ReviewTaskGrant, id: string, due: StaffingTrialDue, retries: Map<string, Retry>): Promise<void> {
    const retry = retries.get(id);
    if (retry) {
      const elapsed = Date.now() - retry.attemptedAt;
      // Retry on this poll if waiting for the next scheduled poll would exceed the one-day cap.
      if (elapsed < retry.delayMs && elapsed + this.pollMs <= maxRetryMs) return;
    }
    if (await this.deps.taskExists(principal, grant.projectId, id)) { retries.delete(id); return; }
    const command = reviewTaskCommand(grant, due);
    const attemptedAt = Date.now();
    const result = await this.deps.createTask(principal, command);
    if (result.status === "applied") {
      retries.delete(id);
      this.deps.onCreated?.(grant.projectId, id, due);
      return;
    }
    const delayMs = Math.min(maxRetryMs, (retry?.delayMs ?? this.pollMs) * 2);
    retries.set(id, { delayMs, attemptedAt });
    if (!this.told.has(id)) { this.told.add(id); this.deps.onRefused?.(grant.projectId, id, result.code ?? "unknown"); }
  }
}
