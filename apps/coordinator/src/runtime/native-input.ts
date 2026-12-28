import { hasDecisionAuthority, hasPermission, mayAccessSession, type Principal, type RuntimeSessionRecord }
  from "@evoloop/contracts";
import type { NativeInputEvent, NativeInputRecord, NobodyAnswered } from "@evoloop/contracts/native-input";
import type { SessionQuestion } from "@evoloop/contracts/decision-requests";
import type { NativeInputView } from "@evoloop/contracts/session-observation";
import type { RuntimePort } from "@evoloop/contracts/runtime";
import { DomainError } from "@evoloop/contracts/ports";
import { nobodyAnsweredText, nobodyAnswers, takesText, type NativeInputService } from "@evoloop/core/native-input";

/** Why a question can no longer be answered, for the person who tries. */
const closedReason: Record<string, string> = {
  native_resolved: "这个问题已经有了回答，席位接着做了。要补充，请直接给这个会话发消息。",
  disconnected: "提问的那次运行已经断开，这个问题不能再回答了。要补充，请直接给这个会话发消息。",
  request_unavailable: "提问的那次运行已经结束，这个问题不能再回答了。要补充，请直接给这个会话发消息。",
};
const notReplyable = (record: NativeInputRecord) => nobodyAnsweredText(record)
  ?? (record.state === "response_saved" ? "这个问题已经有人回答了，答案正在交给席位。" : closedReason[record.reason ?? ""] ?? record.reason ?? "原生请求当前不可回复。");
/** Says nothing about who may answer: it is over as soon as this service can write again. */
const CANNOT_WRITE_NOW = "服务现在只能看，不能写。正在自己恢复，过一会儿再答。";
/** What a reader who is not a person sees of a seat's question. */
const WITHHELD = "有一个等使用者回答的问题";
const ROLE_MAY_NOT_ASK = "这个席位不能停下来问使用者，没有人会回答。请按你的判断继续，并在交付或回复里写明你想问什么、按什么做的。";
const notAnsweredInTime = (ms: number) => `使用者 ${Math.round(ms / 360_000) / 10} 小时内没有回答这个问题。请按你的判断继续，并在交付或回复里写明这个问题和你的做法；使用者之后可以再找你。`;
const STOP_AND_WAIT = "他还没回，先停在这里，等他回话再做。";

/** How long a seat's question waits for this service to be able to write again, before the seat is told that nobody can be asked. */
const SAVE_WITHIN_MS = 30_000;

/** Lives inside the existing runner cycle. It does not start Turns or own another work queue. */
export class NativeInputBridge {
  private runtime: RuntimePort | null = null;
  private unsubscribe: (() => void) | null = null;
  private pending = new Set<Promise<void>>();
  /** What waits for this service to be able to write again, by the connection it came from. */
  private waits = new Set<{ connectionId: string; end(): void }>();
  constructor(private readonly deps: {
    service: NativeInputService;
    canWrite(): boolean;
    /** True as soon as this service may write; false when that takes longer than `withinMs`, or when it will not any more (it stops). */
    whenWritable(withinMs?: number): Promise<boolean>;
    projects(): Promise<string[]>;
    principal(projectId: string, actorId: string): Promise<Principal | null>;
    session(projectId: string, sessionId: string): Promise<RuntimeSessionRecord | null>;
    executionAuthorized(session: RuntimeSessionRecord, sourceActorId: string): Promise<boolean>;
    now(): string;
    /** Whether this Session's Role may put questions to the owner (`runtime.nativeUserInputRoles`); others are answered at once. Absent: any Role. */
    mayAsk?(session: RuntimeSessionRecord): boolean;
    /** How long a question waits for the owner before it is answered "not answered, go on" (`runtime.nativeUserInputAnswerHours`). */
    answerWithinMs?: number;
    /** Whether this Session stops there and waits for the owner instead of going on: one the owner opened. */
    stopsFor?(session: RuntimeSessionRecord): boolean;
  }) {}

  attach(runtime: RuntimePort): void {
    this.unsubscribe?.();
    this.runtime = runtime;
    this.unsubscribe = runtime.onNativeInput?.(event => {
      const write = this.observe(runtime, event);
      this.pending.add(write);
      void write.finally(() => this.pending.delete(write)).catch(() => {});
      return write;
    }) ?? null;
  }
  async opened(): Promise<void> {
    const connectionId = this.runtime?.nativeInputConnectionId?.();
    if (!connectionId || !await this.deps.whenWritable()) return;
    for (const projectId of await this.deps.projects()) {
      // Gone while that was waited for: what the next connection brought is not to be ended in the name of this one.
      if (this.runtime?.nativeInputConnectionId?.() !== connectionId) return;
      await this.deps.service.invalidateConnections(projectId, connectionId);
    }
  }
  /**
   * Refused on the spot, a question would be lost because of a few seconds in which this service could not write. The reader of the engine's
   * messages does not wait for this, so other Sessions go on. Recording the same event twice changes nothing.
   */
  private async observe(runtime: RuntimePort, event: NativeInputEvent): Promise<void> {
    const until = Date.now() + SAVE_WITHIN_MS, connectionId = event.type === "closed" ? event.connectionId : event.request.connectionId;
    for (let failed = 0; ;) {
      if (!await this.writable(connectionId, until - Date.now())) throw new Error("Native input persistence is unavailable");
      try { return await this.record(runtime, event); }
      catch (error) { if (error instanceof DomainError || (this.deps.canWrite() && ++failed >= 2)) throw error; }
    }
  }
  private async writable(connectionId: string, withinMs: number): Promise<boolean> {
    if (this.deps.canWrite()) return true;
    return new Promise((resolve, reject) => {
      const wait = { connectionId, end: () => done(false) }, done = (can: boolean) => { this.waits.delete(wait); resolve(can); };
      this.waits.add(wait);
      this.deps.whenWritable(Math.max(0, withinMs)).then(done, reject);
    });
  }
  private async record(runtime: RuntimePort, event: NativeInputEvent): Promise<void> {
    if (event.type === "closed") {
      await this.deps.service.closed(event.projectId, event.id, event.connectionId, event.reason, event.observedAt);
      return;
    }
    const request = await this.deps.service.capture(event.request);
    // A resolved/disconnect notification can overtake the database insert. Never leave a dead RPC answerable.
    if (request.supported && !runtime.hasPendingInput?.(request.id, request.connectionId)) {
      await this.deps.service.closed(request.projectId, request.id, request.connectionId, "request_unavailable", this.deps.now());
      return;
    }
    // The switch reaches every Session of the shared App Server; a Role not on the list (an assistant facing customers) must not stop and wait.
    if (request.state === "pending" && request.supported && request.method === "item/tool/requestUserInput") {
      const session = await this.deps.session(request.projectId, request.sessionId);
      if (session && this.deps.mayAsk && !this.deps.mayAsk(session)) await this.answerForNobody(runtime, request, ROLE_MAY_NOT_ASK, "role_not_allowed");
    }
  }
  /**
   * Releases a question nobody answered, so its Turn goes on instead of waiting: when the Session's Role may not ask, and when the owner
   * has not answered within the time allowed. The reply is saved first, only while the question is still pending (an answer the owner
   * saved a moment earlier wins and goes out as theirs), then sent like an owner's answer: a send that fails or whose outcome is unknown
   * stays recorded as such, never quietly closed.
   */
  private async answerForNobody(runtime: RuntimePort, record: NativeInputRecord, text: string, by: NobodyAnswered) {
    const connectionId = runtime.nativeInputConnectionId?.();
    if (!runtime.respondToInput || !connectionId || !runtime.hasPendingInput?.(record.id, record.connectionId)) return;
    const saved = await this.deps.service.answerForNobody(record.projectId, record.id, record.connectionId, by, nobodyAnswers(record.questions, text));
    if (saved) await this.deliver(runtime, connectionId, saved);
  }
  /** The one send attempt of a saved reply: durable intent first, then the wire, then what came of it (`submitted` or `unknown`). */
  private async deliver(runtime: RuntimePort, connectionId: string, record: NativeInputRecord): Promise<void> {
    const projectId = record.projectId;
    if (!record.response || !runtime.respondToInput || !this.deps.canWrite()) return;
    if (!runtime.hasPendingInput?.(record.id, record.connectionId)) {
      await this.deps.service.closed(projectId, record.id, record.connectionId, "request_unavailable", this.deps.now());
      return;
    }
    // An owner's answer: revalidate the signed respondent and current source grant before the one allowed send attempt.
    if (!record.response.by) {
      const principal = await this.deps.principal(projectId, record.response.actorId);
      if (!principal || await this.notTheirs(principal, { ...record, state: "pending" })) {
        await this.deps.service.closed(projectId, record.id, record.connectionId, "authorization_revoked", this.deps.now());
        return;
      }
    }
    // Lost meanwhile: it stays saved, and goes out once this service can write again.
    if (!this.deps.canWrite()) return;
    const claimed = await this.deps.service.claimResponse(projectId, record.id, connectionId);
    if (!claimed?.response) return;
    try {
      await runtime.respondToInput(claimed.id, connectionId, claimed.response.answers);
    } catch {
      await this.deps.service.finishResponse(projectId, claimed.id, connectionId, "unknown", this.deps.now());
      return;
    }
    await this.deps.service.finishResponse(projectId, claimed.id, connectionId, "submitted", this.deps.now());
  }
  /** Everything under way is over. Asked for when a connection was closed: whoever asked over it is gone, so that is not waited for. */
  async drain(): Promise<void> {
    for (const wait of [...this.waits]) if (wait.connectionId !== this.runtime?.nativeInputConnectionId?.()) wait.end();
    await Promise.allSettled([...this.pending]);
  }
  detach(): void { this.unsubscribe?.(); this.unsubscribe = null; this.runtime = null; }

  /** Why no answer of this person is taken now, or null. */
  private async replyReason(principal: Principal, record: NativeInputRecord): Promise<string | null> {
    return await this.notTheirs(principal, record) ?? (this.deps.canWrite() ? null : CANNOT_WRITE_NOW);
  }
  /** Why this question is not, or no longer, this person's to answer. That the service cannot write for the moment is no such reason. */
  private async notTheirs(principal: Principal, record: NativeInputRecord): Promise<string | null> {
    if (!hasPermission(principal, record.projectId, "session") ||
        !mayAccessSession(principal, record.projectId, record.sessionId)) return "当前身份没有本会话的回复权限。";
    if (record.state !== "pending" || !record.supported) return notReplyable(record);
    if (!record.source) return "原生请求的运行或消息归属仍在核对。";
    // A seat's question is put to the people of the project: the answer reaches the seat as theirs, without a name, so no agent identity
    // (the Leader that sent the work, an assistant with decision rights) may answer it in their place.
    if (principal.identityKind !== "human") return "席位的提问只能由使用者本人回答，智能体身份不能代答。";
    if (record.source.actorId !== principal.actorId && !hasDecisionAuthority(principal, record.projectId, "session"))
      return "需要原请求发起者或本项目复核者回复。";
    if (!this.runtime?.hasPendingInput?.(record.id, record.connectionId)) return "原生请求已清理，或连接已断开。";
    const current = await this.deps.principal(record.projectId, principal.actorId);
    if (!current || current.identityKind !== "human" || !hasPermission(current, record.projectId, "session") ||
        !mayAccessSession(current, record.projectId, record.sessionId) ||
        (record.source.actorId !== current.actorId && !hasDecisionAuthority(current, record.projectId, "session")))
      return "当前回复身份的授权已失效。";
    const session = await this.deps.session(record.projectId, record.sessionId);
    if (!session || session.state !== "ready" || session.nativeThreadId !== record.threadId ||
        !await this.deps.executionAuthorized(session, record.source.actorId))
      return "原 Session 的绑定或现行执行授权已失效。";
    return null;
  }
  async requireReply(principal: Principal, projectId: string, id: string): Promise<void> {
    const record = await this.deps.service.get(projectId, id);
    if (!record) throw new DomainError("NOT_FOUND", "Native input was not found");
    const reason = await this.replyReason(principal, record);
    if (reason) throw new DomainError("NATIVE_INPUT_UNAVAILABLE", reason);
  }
  /** What Turns in this project are waiting on, for the owner who may answer them: one line each in the list of things to decide. */
  async sessionQuestions(principal: Principal, projectId: string): Promise<SessionQuestion[]> {
    const items: SessionQuestion[] = [];
    for (const record of await this.deps.service.pendingQuestions(projectId, 50)) {
      // Listed also while no answer can be taken: a list without it would say that nothing is asked.
      if (await this.notTheirs(principal, record)) continue;
      const first = record.questions[0];
      items.push({ id: record.id, title: (first?.header || "会话在等你回答").slice(0, 120), detail: (first?.question ?? "").slice(0, 400),
        proposedBy: record.source?.actorId ?? "", at: record.createdAt, sessionId: record.sessionId, turnId: record.turnId, version: record.version,
        taskId: record.source?.kind === "run" ? record.source.taskId : null,
        questions: record.questions.map(q => ({ id: q.id, header: q.header, question: q.question, options: q.options, isOther: q.isOther })) });
    }
    return items;
  }
  async views(principal: Principal, projectId: string, sessionId: string): Promise<NativeInputView[]> {
    return Promise.all((await this.deps.service.list(projectId, sessionId, 20)).map(record => this.view(principal, record)));
  }
  async one(principal: Principal, projectId: string, id: string): Promise<NativeInputView> {
    const record = await this.deps.service.get(projectId, id);
    if (!record) throw new DomainError("NOT_FOUND", "Native input was not found");
    return this.view(principal, record);
  }
  private async view(principal: Principal, record: NativeInputRecord): Promise<NativeInputView> {
      const reason = await this.replyReason(principal, record);
      // The same rule as answering: a seat's question is the people's to read, not an agent's, whatever else it may read in the Session.
      const person = principal.identityKind === "human";
      return { id: record.id, sessionId: record.sessionId, version: record.version, turnId: record.turnId,
        itemId: record.itemId, isBlocking: record.isBlocking, state: record.state,
        questions: person ? record.questions : record.questions.map(q => ({ id: q.id, header: "等使用者回答", question: WITHHELD, isOther: false, options: null })),
        source: record.source, canReply: reason === null, reason,
        response: person || !record.response ? record.response : { ...record.response, answers: {} },
        createdAt: record.createdAt, updatedAt: record.updatedAt, ...(person ? {} : { withheld: WITHHELD }) };
  }
  async pump(projectId: string, sessions: RuntimeSessionRecord[]): Promise<void> {
    const runtime = this.runtime;
    const connectionId = runtime?.nativeInputConnectionId?.();
    if (!runtime?.respondToInput || !connectionId || !this.deps.canWrite()) return;
    for (const session of sessions) await this.deps.service.refreshSources(projectId, session.id);
    // An unanswered question holds its Turn, the messages behind it and any restart; past the time allowed a seat goes on by itself and an own Session stops there.
    const within = this.deps.answerWithinMs;
    if (within && within > 0) {
      const now = Date.parse(this.deps.now());
      for (const record of await this.deps.service.pendingQuestions(projectId, 50))
        if (record.connectionId === connectionId && now - Date.parse(record.createdAt) >= within) {
          const session = this.deps.stopsFor ? await this.deps.session(projectId, record.sessionId) : null;
          // One that only takes an option cannot be told anything (`nobodyAnswers`), so nobody is told later that it was.
          if (session && this.deps.stopsFor!(session) && record.questions.some(takesText)) await this.answerForNobody(runtime, record, STOP_AND_WAIT, "answer_timeout_stopped");
          else await this.answerForNobody(runtime, record, notAnsweredInTime(within), "answer_timeout");
        }
    }
    for (const record of await this.deps.service.pendingResponses(projectId, 20)) await this.deliver(runtime, connectionId, record);
  }
}
