// The 群助手 harness pump (docs/architecture/group-assistant-harness.md §4–5). Each round, for every enabled project:
//   1. observe: read the native items of each settled group assistant Turn that has no observation yet and record, once, what was recognised;
//   2. hand over: for each problem card that reached its threshold, create the defect Task and hand it to the on-duty seat;
//   3. tell the group assistant of new takeovers, agreed reminder times that came, and (once a local day) its todo list.
// Nothing here asks a model. A Turn whose items cannot be read is tried again next round, and recorded as unreadable after a few tries so it
// does not hold the queue. The defect Task's id is fixed by the card; every attempt carries a fresh operation id (as the staffing review does),
// so a refusal is not replayed forever and a lost answer finds the same Task next round.
import { randomUUID } from "node:crypto";
import type { Principal } from "@evoloop/contracts";
import { dailyTodoMessageId, stableUuid, type DailyTodo, type IncomingGroupMessage, type DetectedTakeover, type DutyGroup, type GroupOrder, type OrderReminder, type OrderResult, type OrderState, type PlatformRejection, type ProblemCard, type ProblemOccurrence, type Takeover, type TurnObservation,
  type UnobservedGroupTurn } from "@evoloop/adapter-postgres/group-harness";
import { configurationUnknown } from "../configuration-sections.js";
import { acts, DEFAULT_INCOMING_RETENTION_DAYS, type GroupHarnessEntry } from "./configuration.js";
import { recognizeTurn, type TurnFacts } from "./recognize.js";
import { detectTakeovers, takeoverNotice } from "./takeovers.js";
import { dailyTodoMessage, localClock, minutesOf, orderResults, remindAtMessage, stalledText } from "./orders.js";
import { originNoticeText } from "./origins.js";
import type { JudgedObservation, TaskOriginChange, TaskOriginNotice, WaitingTaskOriginNotice } from "@evoloop/adapter-postgres/task-origin";
import { sendsBack } from "@evoloop/core";

/** The group that raised a task (§5.7), and the moment the harness acts from. */
export interface OriginStore {
  actingSince(): Promise<string | null>;
  setActing(since: string | null): Promise<string | null>;
  collect(actingSince: string | null, text: (change: TaskOriginChange) => string, at: string,
    sendsBack: (observation: JudgedObservation, flowName: string | null) => boolean): Promise<TaskOriginNotice[]>;
  noticesAwaitingPost(limit?: number): Promise<WaitingTaskOriginNotice[]>;
  markNoticePost(taskId: string, noticeKey: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void>;
  countNotReady(taskId: string, noticeKey: string): Promise<void>;
  countFailure(taskId: string, noticeKey: string, reason: string): Promise<boolean>;
  dropWaiting(refusal: string): Promise<number>;
}

export interface GroupHarnessStore {
  unobservedTurns(lookbackHours: number, limit?: number, notBefore?: string | null): Promise<UnobservedGroupTurn[]>;
  recordObservation(observation: TurnObservation, threshold: number, options?: { quiet?: boolean }): Promise<boolean>;
  /** When the harness first observed a Turn of the project, null when never; absent: the start is not tracked (no first look-back, nothing quiet). */
  startedAt?(): Promise<string | null>;
  cardsAwaitingTask(limit?: number): Promise<ProblemCard[]>;
  markTaskCreated(errorCode: string, generation: number, at: string): Promise<void>;
  markDispatch(errorCode: string, generation: number, result: { to: string; at: string } | { refusal: string; at: string }): Promise<void>;
  occurrences(errorCode: string, generation: number, limit?: number): Promise<ProblemOccurrence[]>;
}
export interface TakeoverStore {
  recordTakeovers(detected: readonly DetectedTakeover[]): Promise<Takeover[]>;
  takeoversAwaitingNotice(limit?: number): Promise<Takeover[]>;
  markNotice(id: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void>;
}
export interface OrderStore {
  applyResults(turn: { groupId: string; sessionId: string; turnId: string }, results: readonly OrderResult[], at: string, failuresBeforeReminder: number): Promise<OrderReminder[]>;
  remindStalled(now: string, stallHours: number, text: (order: GroupOrder) => string): Promise<OrderReminder[]>;
  remindDue(now: string, text: (order: GroupOrder) => string): Promise<OrderReminder[]>;
  remindersAwaitingPost(limit?: number): Promise<OrderReminder[]>;
  markReminderPost(id: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void>;
  dutyGroups(): Promise<DutyGroup[]>;
  orders(filter: { groupId?: string | undefined; state?: OrderState | undefined; limit?: number | undefined }): Promise<GroupOrder[]>;
  dailyTodo(groupId: string, day: string): Promise<DailyTodo | null>;
  recordDailyTodo(todo: { groupId: string; day: string; sessionId: string; openOrders: number; listed: number; text: string | null; at: string }): Promise<DailyTodo>;
  dailyTodosAwaitingPost(limit?: number): Promise<DailyTodo[]>;
  markDailyTodoPost(groupId: string, day: string, result: { messageId: string; at: string } | { refusal: string; at: string }): Promise<void>;
}
/** As postAttentionMessage answers: posted, refused for good (these ids will not be accepted), or not now. */
export interface PostOutcome { ok: boolean; definitelyRejected?: boolean | undefined; reason?: string | undefined }
export interface CommandOutcome { status: string; code?: string; message?: string }
export interface GroupHarnessDeps {
  canWrite(): boolean;
  /** The enabled entries of the private configuration, read each round. */
  entries(): Promise<GroupHarnessEntry[]>;
  store(projectId: string): GroupHarnessStore;
  /** Every native item of one Turn of one Session, all pages. Throws when the runtime cannot read it now. */
  items(projectId: string, sessionId: string, turnId: string): Promise<unknown[]>;
  principal(projectId: string, actorId: string): Promise<Principal | null>;
  /** The Task's current version, or null when it does not exist. Any other failed read throws. */
  taskVersion(principal: Principal, projectId: string, taskId: string): Promise<number | null>;
  teamVersion(principal: Principal, projectId: string): Promise<number | null>;
  execute(principal: Principal, command: Record<string, unknown>): Promise<CommandOutcome>;
  /** Takeovers (§5.2); absent: owner messages are not looked at. */
  takeovers?(projectId: string): TakeoverStore;
  /** Post one ordinary message to a group assistant's Session as the harness identity, with fixed ids. */
  post?(entry: GroupHarnessEntry, sessionId: string, content: string, messageId: string, operationId: string): Promise<PostOutcome>;
  /**
   * The send gate's record of what each group assistant read (§5.5): the newest cursor of every group, the messages of the configured groups
   * only, deleted after incomingRetentionDays; absent: not recorded.
   */
  incoming?(projectId: string): { recordIncoming(groupId: string, messages: readonly IncomingGroupMessage[], at: string, options?: { keepText?: boolean }): Promise<void>;
    pruneIncoming?(before: string): Promise<number> };
  /**
   * Delete the stored incoming messages older than `before` of every project not in `keep` (the projects with an enabled entry prune their own):
   * an entry that was disabled, removed or made invalid still has its stored text cleared. Absent: not done.
   */
  pruneLeftoverIncoming?(before: string, keep: readonly string[]): Promise<number>;
  /**
   * 群里作答: once a Turn's incoming messages of a group are stored, settle the answers pointed at in that group that waited for them, and tell
   * each recorder what became of its answer; with `groupId` null (once a round), every group's, so that one in a quiet group still runs out.
   * Absent: such answers settle only when pointed at again.
   */
  groupAnswers?(entry: GroupHarnessEntry, groupId: string | null): Promise<void>;
  /** Orders (§5.4); absent: orders are not followed. */
  orders?(projectId: string): OrderStore;
  /** Later blocks of the harness act on what one Turn showed, after its observation is saved. */
  afterObserved?(entry: GroupHarnessEntry, turn: UnobservedGroupTurn, facts: TurnFacts): Promise<void>;
  /**
   * The moment the harness acts from, kept across restarts, and the group-origin notices (§5.7). Absent: no persisted moment (a Turn is acted on
   * once the entry acts, whenever it settled) and no notices.
   */
  origins?(projectId: string): OriginStore;
  /** Clear the acting moment of every project not in `keep` (its entry disabled, removed or invalid): acting again starts a new moment. */
  clearActingExcept?(keep: readonly string[]): Promise<number>;
  now(): string;
  onError(error: unknown, context: string): void;
}

const UNREADABLE_AFTER = 3;

/** The rejections a Turn showed, as the card counts them. */
export function rejectionsOf(facts: TurnFacts): PlatformRejection[] {
  return facts.platform.filter(result => !result.ok && result.code).map(result => ({ code: result.code!, orderRef: result.orderRef, accountRef: result.accountRef,
    operation: result.operation, httpStatus: result.httpStatus, source: result.source }));
}

/** The defect Task of one card: what was seen, where and when, and what closes it. */
export function defectTaskCommand(entry: GroupHarnessEntry, projectId: string, card: ProblemCard, occurrences: readonly ProblemOccurrence[], operationId: string = randomUUID()) {
  const lines = occurrences.slice(0, 20).map(o => `- ${o.observedAt}｜${o.groupLabel ?? o.groupId}｜单号 ${o.orderRef ?? "未带"}${o.operation ? `｜操作 ${o.operation}` : ""}${o.httpStatus ? `｜HTTP ${o.httpStatus}` : ""}`);
  const content = [
    `群助手调用平台时，错误码 \`${card.errorCode}\` 已出现 ${card.occurrences} 次，涉及 ${card.groupCount} 个群。按群助手 harness 的规则，同一错误码第 ${card.threshold} 次出现即视为平台缺陷，本任务由系统自动建立，未经模型判断。`,
    "",
    "出现记录（按时间）：",
    ...lines,
    ...(occurrences.length > lines.length ? [`- 另有 ${occurrences.length - lines.length} 次，见问题卡。`] : []),
    "",
    card.previousTaskId ? `这是复发：上一代问题卡的任务 \`${card.previousTaskId}\` 关闭后同一错误码又出现。` : "这是该错误码的第一张问题卡。",
    "",
    "处理：30 分钟内复现并告诉群助手怎么绕；小改当天上线，大的转功能开发。问题卡读接口：`GET /api/projects/<项目>/group-harness/problem-cards`。",
  ].join("\n");
  return {
    type: "task.create" as const, projectId, taskId: card.taskId!, operationId,
    title: `平台错误 ${card.errorCode}：群助手已撞 ${card.occurrences} 次`.slice(0, 240),
    content, acceptance: `修复上线后用出现记录里的原单读回；之后的单子不再出现错误码 ${card.errorCode}。`,
    owner: entry.defect.owner, kind: "defect" as const,
    noStageReason: "群助手 harness 按错误码自动建的缺陷任务，不属于某个交付阶段。",
    ...(entry.defect.consumer ? { consumer: entry.defect.consumer } : {}),
  };
}

export class GroupHarnessPump {
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy: Promise<void> | null = null;
  private readonly readFailures = new Map<string, number>();
  private readonly prunedAt = new Map<string, number>();
  /** Each project's retention in the last configuration that could be read: kept while the configuration is invalid (until a restart). */
  private readonly retention = new Map<string, number>();
  /** The round in which this process first saw a project enabled with nothing observed yet: its start until a Turn is observed. */
  private readonly firstSeen = new Map<string, string>();
  constructor(private readonly deps: GroupHarnessDeps, private readonly pollMs = 15_000) {}
  start(): void { if (this.timer) return; this.timer = setInterval(() => { void this.tick(); }, this.pollMs); this.timer.unref(); void this.tick(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  tick(): Promise<void> {
    if (this.busy) return this.busy;
    this.busy = this.round().catch(error => this.deps.onError(error, "round")).finally(() => { this.busy = null; });
    return this.busy;
  }
  private async round(): Promise<void> {
    if (!this.deps.canWrite()) return;
    let entries: GroupHarnessEntry[];
    try { entries = await this.deps.entries(); }
    catch (error) {
      // An invalid configuration turns the harness off: no project keeps its acting moment (back on, it acts only on what comes after), and
      // what it stored is still cleared on time: a project by the retention its last readable configuration gave, any other after the default.
      try { await this.deps.clearActingExcept?.([]); } catch (clearError) { this.deps.onError(clearError, "acting moment"); }
      try {
        for (const [projectId, days] of this.retention) await this.pruneProject(projectId, days);
        await this.pruneLeftovers([...this.retention.keys()]);
      } catch (pruneError) { this.deps.onError(pruneError, "incoming retention"); }
      throw error;
    }
    this.retention.clear();
    for (const entry of entries) if (entry.enabled) this.retention.set(entry.projectId, entry.incomingRetentionDays);
    try { await this.pruneLeftovers(entries.filter(entry => entry.enabled).map(entry => entry.projectId)); }
    catch (error) { this.deps.onError(error, "incoming retention"); }
    // A project whose entry is disabled or gone loses its acting moment; once enabled again it acts only on what comes after.
    try { await this.deps.clearActingExcept?.(entries.filter(entry => entry.enabled).map(entry => entry.projectId)); }
    catch (error) { this.deps.onError(error, "acting moment"); }
    for (const entry of entries) {
      if (!entry.enabled) continue;
      try { await this.observe(entry); } catch (error) { this.deps.onError(error, `observe ${entry.projectId}`); }
      try { await this.handOver(entry); } catch (error) { this.deps.onError(error, `defect tasks ${entry.projectId}`); }
      try { await this.noticeTakeovers(entry); } catch (error) { this.deps.onError(error, `takeover notices ${entry.projectId}`); }
      try { await this.remindOrders(entry); } catch (error) { this.deps.onError(error, `order reminders ${entry.projectId}`); }
      try { await this.dailyTodos(entry); } catch (error) { this.deps.onError(error, `daily todo ${entry.projectId}`); }
      try { await this.pruneIncoming(entry); } catch (error) { this.deps.onError(error, `incoming retention ${entry.projectId}`); }
      try { await this.notifyOrigins(entry); } catch (error) { this.deps.onError(error, `origin notices ${entry.projectId}`); }
      if (this.deps.groupAnswers) try { await this.deps.groupAnswers(entry, null); } catch (error) { this.deps.onError(error, `group answers ${entry.projectId}`); }
    }
  }

  /** At most hourly: delete the stored group messages of every project without an enabled entry, after the default retention. */
  async pruneLeftovers(keep: readonly string[]): Promise<void> {
    const prune = this.deps.pruneLeftoverIncoming;
    const now = Date.parse(this.deps.now());
    if (!prune || now - (this.prunedAt.get("") ?? -Infinity) < 3_600_000) return;
    this.prunedAt.set("", now);
    await prune(new Date(now - DEFAULT_INCOMING_RETENTION_DAYS * 86_400_000).toISOString(), keep);
  }

  /** At most hourly: delete the stored group messages older than the entry keeps them. */
  async pruneIncoming(entry: GroupHarnessEntry): Promise<void> {
    await this.pruneProject(entry.projectId, entry.incomingRetentionDays);
  }
  private async pruneProject(projectId: string, days: number): Promise<void> {
    const prune = this.deps.incoming?.(projectId).pruneIncoming;
    const now = Date.parse(this.deps.now());
    if (!prune || now - (this.prunedAt.get(projectId) ?? -Infinity) < 3_600_000) return;
    this.prunedAt.set(projectId, now);
    await this.deps.incoming!(projectId).pruneIncoming!(new Date(now - days * 86_400_000).toISOString());
  }

  /**
   * When the harness started on a project: the round that first found it enabled with nothing observed, or after a restart its first observation;
   * null when the store does not track it.
   */
  async startOf(entry: GroupHarnessEntry): Promise<string | null> {
    const store = this.deps.store(entry.projectId);
    if (!store.startedAt) return null;
    const remembered = this.firstSeen.get(entry.projectId);
    if (remembered) return remembered;
    const started = await store.startedAt();
    if (started) return started;
    const now = this.deps.now();
    this.firstSeen.set(entry.projectId, now);
    return now;
  }

  /**
   * The moment the harness acts on this project from, kept across restarts: set when the entry is first found acting, cleared while it only
   * records, so the next act is a new moment. null: it only records, or no store keeps the moment.
   */
  async actingFrom(entry: GroupHarnessEntry): Promise<string | null> {
    const store = this.deps.origins?.(entry.projectId);
    if (!store) return null;
    return store.setActing(acts(entry) ? this.deps.now() : null);
  }

  /** Observe each unobserved Turn once. */
  async observe(entry: GroupHarnessEntry): Promise<void> {
    const store = this.deps.store(entry.projectId);
    const start = await this.startOf(entry);
    // Only the Turns settled after the moment it acts from are acted on: those from before (a backlog after the entry was off, or recorded
    // only) are recorded, whatever order the configuration was changed in.
    const actingSince = await this.actingFrom(entry);
    const notBefore = start === null ? null : new Date(Date.parse(start) - entry.firstLookbackHours * 3_600_000).toISOString();
    // mode record: every Turn is only recorded, and stays so after the project moves to act (it is observed once).
    const recording = !acts(entry);
    for (const turn of await store.unobservedTurns(entry.lookbackHours, undefined, notBefore)) {
      // A Turn from before the start is only recorded (quietStart): nothing is created, posted or reminded for it, and no takeover is looked for.
      const beforeStart = entry.quietStart && start !== null && Date.parse(turn.settledAt) < Date.parse(start);
      const beforeActing = actingSince !== null && Date.parse(turn.settledAt) < Date.parse(actingSince);
      const quiet = beforeStart || recording || beforeActing;
      if (!this.deps.canWrite()) return;
      const key = `${entry.projectId}:${turn.sessionId}:${turn.turnId}`;
      let items: unknown[];
      try { items = await this.deps.items(entry.projectId, turn.sessionId, turn.turnId); }
      catch (error) {
        const failures = (this.readFailures.get(key) ?? 0) + 1;
        this.readFailures.set(key, failures);
        if (failures < UNREADABLE_AFTER) { this.deps.onError(error, `read Turn ${turn.turnId}`); continue; }
        this.readFailures.delete(key);
        await store.recordObservation({ turn, readState: "unreadable", itemCount: 0, platformResults: 0, rejections: [], observedAt: this.deps.now() }, entry.defect.threshold, { quiet });
        continue;
      }
      this.readFailures.delete(key);
      const facts = recognizeTurn(items, entry.platform.recognizers, entry.wechat, turn.conversationId ?? null);
      const saved = await store.recordObservation({ turn, readState: "read", itemCount: facts.itemCount, platformResults: facts.platform.length,
        platformWrites: facts.platform.filter(result => result.write).length, bypassSends: facts.directSends, bypassSentAt: facts.directSentAt,
        rejections: rejectionsOf(facts), observedAt: this.deps.now() }, entry.defect.threshold, { quiet });
      if (saved && this.deps.takeovers && !beforeStart && !beforeActing) {
        const detected = detectTakeovers(entry, turn, facts, this.deps.now());
        if (detected.length) {
          try {
            const store = this.deps.takeovers(entry.projectId);
            const recorded = await store.recordTakeovers(detected);
            // Recorded for the ledger, and never told: a takeover seen while recording is not posted later either.
            if (recording) for (const takeover of recorded) await store.markNotice(takeover.takeoverId, { refusal: "RECORD_ONLY", at: this.deps.now() });
          } catch (error) { this.deps.onError(error, `takeovers of Turn ${turn.turnId}`); }
        }
      }
      if (saved && this.deps.incoming && facts.incoming.length) {
        let stored = false;
        try { await this.deps.incoming(entry.projectId).recordIncoming(turn.groupId, facts.incoming, turn.settledAt, { keepText: entry.groups.some(group => group.groupId === turn.groupId && group.owners.length > 0) }); stored = true; }
        catch (error) { this.deps.onError(error, `incoming of Turn ${turn.turnId}`); }
        if (stored && this.deps.groupAnswers) {
          try { await this.deps.groupAnswers(entry, turn.groupId); } catch (error) { this.deps.onError(error, `group answers of Turn ${turn.turnId}`); }
        }
      }
      const results = orderResults(facts);
      if (saved && this.deps.orders && results.length) {
        // A quiet Turn's failures count on the order, but never reach the reminder (failures start at 1).
        try { await this.deps.orders(entry.projectId).applyResults(turn, results, turn.settledAt, quiet ? 0 : entry.orders.failuresBeforeReminder); }
        catch (error) { this.deps.onError(error, `orders of Turn ${turn.turnId}`); }
      }
      if (saved && this.deps.afterObserved && !quiet) {
        try { await this.deps.afterObserved(entry, turn, facts); } catch (error) { this.deps.onError(error, `after Turn ${turn.turnId}`); }
      }
    }
  }

  /**
   * Tell the group that raised a task what became of it: done (or handed over and waiting to be really used), a real use that went badly,
   * stopped, sent back, rescheduled. Each change once, with a message id fixed by the change, to the group's Session at the time it is posted;
   * only changes made after the moment the harness acts from. While it records, changes are only taken in and the notices still waiting are
   * dropped, as takeover notices are. A Session that is not ready is not posted to; one that refuses because it is not ready gets the notice
   * again later under a new operation (the refused one stays on record). A retired group, or a refusal for good, is kept as the reason.
   */
  async notifyOrigins(entry: GroupHarnessEntry): Promise<void> {
    const store = this.deps.origins?.(entry.projectId);
    if (!store) return;
    const actingSince = await this.actingFrom(entry);
    await store.collect(actingSince, change => originNoticeText(change, entry), this.deps.now(),
      (observation, flowName) => sendsBack(observation as Parameters<typeof sendsBack>[0], flowName));
    if (actingSince === null) { await store.dropWaiting("RECORD_ONLY"); return; }
    if (!this.deps.post) return;
    for (const notice of await store.noticesAwaitingPost()) {
      if (!this.deps.canWrite()) return;
      if (!notice.currentSessionId) { await store.markNoticePost(notice.taskId, notice.noticeKey, { refusal: "GROUP_RETIRED", at: this.deps.now() }); continue; }
      if (!notice.ready) continue;
      const messageId = stableUuid("task-origin-notice", entry.projectId, notice.taskId, notice.noticeKey, "message");
      const operationId = stableUuid("task-origin-notice", entry.projectId, notice.taskId, notice.noticeKey, "operation", String(notice.attempts));
      // An unexpected error is this notice's own: counted on it (given up after five), never holding back the notices after it.
      try {
        const posted = await this.deps.post(entry, notice.currentSessionId, notice.text, messageId, operationId);
        if (posted.ok) await store.markNoticePost(notice.taskId, notice.noticeKey, { messageId, at: this.deps.now() });
        else if (/SESSION_NOT_READY/.test(posted.reason ?? "")) await store.countNotReady(notice.taskId, notice.noticeKey);
        else if (posted.definitelyRejected) await store.markNoticePost(notice.taskId, notice.noticeKey, { refusal: posted.reason ?? "REFUSED", at: this.deps.now() });
        else await store.countFailure(notice.taskId, notice.noticeKey, posted.reason ?? "NOT_POSTED");
      } catch (error) {
        this.deps.onError(error, `origin notice ${notice.taskId} ${notice.noticeKey}`);
        // Not its own: it waits until the private configuration is right again.
        if (configurationUnknown(error)) continue;
        await store.countFailure(notice.taskId, notice.noticeKey, `ERROR:${error instanceof Error ? (error as { code?: string }).code ?? error.name : "unknown"}`);
      }
    }
  }

  /** Tell the group assistant of each new takeover once, with ids fixed by the takeover; a refusal is kept and not retried. */
  async noticeTakeovers(entry: GroupHarnessEntry): Promise<void> {
    if (!this.deps.takeovers) return;
    const store = this.deps.takeovers(entry.projectId);
    // Recording: every takeover still waiting is marked never to be told. One whose mark failed when its Turn was observed is marked here, a
    // later round, so it never turns into a notice once the project acts.
    if (!acts(entry)) {
      for (const takeover of await store.takeoversAwaitingNotice()) {
        if (!this.deps.canWrite()) return;
        await store.markNotice(takeover.takeoverId, { refusal: "RECORD_ONLY", at: this.deps.now() });
      }
      return;
    }
    if (!this.deps.post) return;
    for (const takeover of await store.takeoversAwaitingNotice()) {
      if (!this.deps.canWrite()) return;
      const messageId = stableUuid("group-takeover-notice", entry.projectId, takeover.takeoverId, "message");
      const posted = await this.deps.post(entry, takeover.sessionId, takeoverNotice(takeover), messageId,
        stableUuid("group-takeover-notice", entry.projectId, takeover.takeoverId, "operation"));
      if (posted.ok) await store.markNotice(takeover.takeoverId, { messageId, at: this.deps.now() });
      else if (posted.definitelyRejected) await store.markNotice(takeover.takeoverId, { refusal: posted.reason ?? "REFUSED", at: this.deps.now() });
    }
  }

  /** Stall and agreed-time reminders: the first wait for the next Turn's context, the second wake the group assistant now. */
  async remindOrders(entry: GroupHarnessEntry): Promise<void> {
    if (!acts(entry) || !this.deps.orders) return;
    const store = this.deps.orders(entry.projectId), now = this.deps.now();
    await store.remindStalled(now, entry.orders.stallHours, order => stalledText(order, now, entry.timeZone));
    await store.remindDue(now, order => remindAtMessage(order, order.groupLabel ?? order.groupId, entry.timeZone));
    if (!this.deps.post) return;
    for (const reminder of await store.remindersAwaitingPost()) {
      if (!this.deps.canWrite()) return;
      const messageId = stableUuid("group-order-reminder-post", entry.projectId, reminder.reminderId, "message");
      const posted = await this.deps.post(entry, reminder.sessionId, reminder.text, messageId, stableUuid("group-order-reminder-post", entry.projectId, reminder.reminderId, "operation"));
      if (posted.ok) await store.markReminderPost(reminder.reminderId, { messageId, at: this.deps.now() });
      else if (posted.definitelyRejected) await store.markReminderPost(reminder.reminderId, { refusal: posted.reason ?? "REFUSED", at: this.deps.now() });
    }
  }

  /** Once a local day, from the configured time on, give each group on duty its todo list; a day with nothing open is recorded without a message. */
  async dailyTodos(entry: GroupHarnessEntry): Promise<void> {
    if (!acts(entry) || !this.deps.orders || !this.deps.post || entry.orders.dailyTodoAt === null) return;
    const store = this.deps.orders(entry.projectId), now = this.deps.now();
    const clock = localClock(now, entry.timeZone);
    // Started today after the list's time (quietStart): today's list is not sent; the first one is tomorrow's.
    const start = entry.quietStart ? await this.startOf(entry) : null;
    const startedLate = start !== null && (() => { const at = localClock(start, entry.timeZone); return at.day === clock.day && at.minutes > minutesOf(entry.orders.dailyTodoAt!); })();
    if (!startedLate && clock.minutes >= minutesOf(entry.orders.dailyTodoAt)) {
      const skipped = new Set(entry.groups.filter(group => !group.dailyTodo).map(group => group.groupId));
      for (const group of await store.dutyGroups()) {
        if (skipped.has(group.groupId) || await store.dailyTodo(group.groupId, clock.day)) continue;
        const orders = await store.orders({ groupId: group.groupId, state: "open", limit: 500 });
        const message = dailyTodoMessage({ groupLabel: group.label, groupId: group.groupId, day: clock.day, orders, now, timeZone: entry.timeZone, limit: entry.orders.dailyTodoLimit });
        await store.recordDailyTodo({ groupId: group.groupId, day: clock.day, sessionId: group.sessionId, openOrders: orders.length, listed: message.listed, text: message.text, at: now });
      }
    }
    for (const todo of await store.dailyTodosAwaitingPost()) {
      if (!this.deps.canWrite()) return;
      const messageId = dailyTodoMessageId(entry.projectId, todo.groupId, todo.day, "message");
      const posted = await this.deps.post(entry, todo.sessionId, todo.text!, messageId, dailyTodoMessageId(entry.projectId, todo.groupId, todo.day, "operation"));
      if (posted.ok) await store.markDailyTodoPost(todo.groupId, todo.day, { messageId, at: this.deps.now() });
      else if (posted.definitelyRejected) await store.markDailyTodoPost(todo.groupId, todo.day, { refusal: posted.reason ?? "REFUSED", at: this.deps.now() });
    }
  }

  /** Create each due defect Task and hand it to the on-duty seat. */
  async handOver(entry: GroupHarnessEntry): Promise<void> {
    if (!acts(entry)) return;
    const store = this.deps.store(entry.projectId);
    // Without an on-duty seat a created Task waits for the Leader: only cards still without their Task need this round.
    const cards = (await store.cardsAwaitingTask()).filter(card => card.state === "task_pending" || !!entry.defect.dispatchTo);
    if (!cards.length) return;
    const principal = await this.deps.principal(entry.projectId, entry.actorId);
    if (!principal) { this.deps.onError(new Error("The groupHarness actor is not in the identity file for this project"), `defect tasks ${entry.projectId}`); return; }
    for (const card of cards) {
      if (!this.deps.canWrite()) return;
      try { await this.handOverCard(entry, principal, card); } catch (error) { this.deps.onError(error, `defect task ${card.errorCode}#${card.generation}`); }
    }
  }
  private async handOverCard(entry: GroupHarnessEntry, principal: Principal, card: ProblemCard): Promise<void> {
    const store = this.deps.store(entry.projectId);
    let version = await this.deps.taskVersion(principal, entry.projectId, card.taskId!);
    if (version === null) {
      const command = defectTaskCommand(entry, entry.projectId, card, await store.occurrences(card.errorCode, card.generation));
      const created = await this.deps.execute(principal, command);
      if (created.status !== "applied") { this.deps.onError(new Error(`defect Task refused: ${created.code ?? "unknown"}`), `defect task ${card.errorCode}#${card.generation}`); return; }
      version = await this.deps.taskVersion(principal, entry.projectId, card.taskId!);
      if (version === null) return;
    }
    if (card.state === "task_pending") await store.markTaskCreated(card.errorCode, card.generation, this.deps.now());
    const to = entry.defect.dispatchTo;
    if (!to) return;
    const teamVersion = await this.deps.teamVersion(principal, entry.projectId);
    if (teamVersion === null) { await store.markDispatch(card.errorCode, card.generation, { refusal: "NO_TEAM: 项目没有 team.yml，任务留给 Leader 派", at: this.deps.now() }); return; }
    const dispatched = await this.deps.execute(principal, { type: "team.dispatch", projectId: entry.projectId, operationId: randomUUID(), expectedTeamVersion: teamVersion,
      to, taskId: card.taskId!, expectedTaskVersion: version, reason: `群助手 harness：错误码 ${card.errorCode} 第 ${card.occurrences} 次出现，交开发值班席。` });
    if (dispatched.status === "applied") await store.markDispatch(card.errorCode, card.generation, { to, at: this.deps.now() });
    // A version conflict is tried again next round with fresh versions; any other refusal is kept on the card for the Leader.
    else if (dispatched.code !== "VERSION_CONFLICT")
      await store.markDispatch(card.errorCode, card.generation, { refusal: `${dispatched.code ?? "REFUSED"}: ${dispatched.message ?? ""}`.trim(), at: this.deps.now() });
  }
}
