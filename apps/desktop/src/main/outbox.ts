import { randomUUID } from "node:crypto";
import { commandSchema, type CommandResult, type Operation } from "@evoloop/contracts";
import type { DirectInputCapability, DirectInputReceipt } from "@evoloop/contracts/direct-input";
import type { WorkspaceMessage } from "@evoloop/contracts/session-timeline";
import { hangingKey, readHanging, writeHanging, type Attached, type Hanging } from "../shared/attach";
import { outboxPrefix } from "../shared/draft-keys";
import { chatDraftKey, type ChatTarget, type CommandOutcome, type Failure, type OperationStanding, type OutgoingMessage, type PendingOperation, type Reply } from "../shared/bridge";
import { failureOf, projectPath, ServiceError, type Api } from "./api";
import type { SeatMessage } from "@evoloop/contracts/seats";
import { readSeatMessage, sayToSeat, seatIdOf, seatOutcome } from "./seat-send";
import type { ChatLog } from "./chat-log";
import type { Store, StoredOutgoing } from "./store";

/** What is sent for a chat message. `way` null: it was never handed to the network. */
/** `seat`: said to a seat, and the service picks the Session. `as`: the ID the words have in that Session, when it is another one. */
/** `taken`: a seat's Session took the words into its running Turn while its chat was closed; they go into it when it is opened. */
interface ChatRequest {
  /** What goes with the words. Only words for a seat carry any. */
  attachments?: Attached[];
  /** In the Session's queue with a reason to wait. */
  queued?: boolean; content: string; way: "direct" | "queue" | "seat" | null; interject: boolean; expectedTurnId: string | null; as?: string; taken?: { sessionKey: string; at: string } }
export interface OutboxDeps {
  api: Api; store: Store; projectId: string; actorId: string;
  mayRead(): boolean;
  onUnauthenticated(code: string): void;
  /** What is on its way changed: for one chat, or for the operations. */
  onChanged(target: string | null): void;
  /** The service has something new for this chat: read it. */
  onArrived(target: string): void;
  showInput(target: string, message: WorkspaceMessage): void;
  isOpen(target: string): boolean;
  /** For tests: the first wait before an unknown result is looked up again. */
  lookupMs?: number;
}
/**
 * These carry no version the service could turn a second one down by: a person's opinion or check of a delivery, and how it served. Let go while
 * the service had not heard of it, the first may still arrive. The same said again goes out as that very command under its operation ID, so that
 * the service takes the two for one; something else said waits until half a minute has passed since the first went.
 */
const unversioned = new Set(["observation.record", "task.liveUse.record"]);
interface LetGo { request: { type: string; operationId: string; taskId?: string; deliveryId?: string }; at: string }
const letGoKey = (operationId: string) => `${outboxPrefix}let-go:${operationId}`;
/** The ID the page asks by, where the command went out under an earlier one. */
const asKey = (operationId: string) => `${outboxPrefix}as:${operationId}`;
/** What the person said: without the ID, and without what is taken anew at every press. */
const saidIn = (request: object): string => JSON.stringify(request, (key, value: unknown) => key === "operationId" || key === "usedAt" || key === "expectedVersion" ? undefined : value);
const sessionIdOf = (target: string): string => (JSON.parse(target) as { sessionKey: string }).sessionKey.slice("owned:".length);
const notSent: Failure = { code: "NOT_SENT", message: "没有发出去。" };
const notKept = (trouble: Failure | null): Failure => ({ code: "NOT_SENT", message: `本机记不下这条，没有发出去。${trouble?.code === "STORAGE_FULL" ? "先腾出一点磁盘空间，再发一次。" : ""}` });
/** The project was closed while something was on its way. */
class Closed extends Error {}
/** Which way the words go could not be written down. */
class NotKept extends Error {}
/** The service has the words and cannot say whether the agent got them (docs/architecture/agent-seats.md uses the same code). Only the person can decide to say them again. */
const doubtful = "DELIVERY_UNCONFIRMED";
/** The service answered no before it wrote anything down, because the agent is busy with something else: the message can wait in its queue instead. */
const busy = new Set(["SESSION_BUSY", "SOURCE_AMBIGUOUS", "TURN_CHANGED", "DIRECT_GRANT_MISSING", "NATIVE_ADMISSION_MISSING", "NATIVE_UNAVAILABLE", "NATIVE_CAPABILITY_UNKNOWN",
  "DIRECT_RUNTIME_UNAVAILABLE", "PROVIDER_HELD", "SESSION_NOT_READY",
  // The Session is stopped until someone releases it, or still recovering: said before anything is written or sent.
  "RECOVERY_BLOCKED", "RECOVERY_IN_PROGRESS", "TURN_UNSETTLED"]);
/** No answer, or an answer that does not say whether it was done. */
const unclear = (error: unknown): boolean => !(error instanceof ServiceError) || error.status >= 500 || error.status === 408 || error.status === 429;
/**
 * The service turned it away before anything was written down. Of a closed section of its configuration that is so for a chat message only: a
 * command may have got further before it met it.
 */
const shutOut = (error: unknown, kind: "chat" | "command"): boolean => error instanceof ServiceError && error.status === 503
  && (error.code === "UNAVAILABLE" || kind === "chat" && error.code === "CONFIGURATION_SECTION_CLOSED");

/**
 * What the person sends: chat messages and commands. Each is written down with its IDs before it goes out, so an answer that is lost can be asked for
 * by the same ID, after a restart too. Nothing is ever sent twice as two operations, and nothing is sent again unless the person says so.
 */
export class Outbox {
  private rows: StoredOutgoing[];
  private lookups = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly busyRows = new Set<string>();
  /** Commands an application that has ended was sending, or had lost the answer to: their requests went with it. */
  private readonly left: ReadonlySet<string>;
  private closed = false;

  constructor(private readonly deps: OutboxDeps) {
    // What was on its way when the application ended is settled and written down, and nobody is told: the one who would be is still being built,
    // with this in it (`put` would call it). Whoever looks afterwards is given the state as it is then.
    this.rows = deps.store.outgoing().map(row => {
      if (row.state !== "sending") return row;
      const never = row.kind === "chat" && (row.request as ChatRequest).way === null;
      const settled: StoredOutgoing = { ...row, state: never ? "refused" : "unconfirmed", error: never ? notSent : null };
      deps.store.putOutgoing(settled);
      return settled;
    });
    this.left = new Set(this.rows.filter(row => row.kind === "command" && row.state === "unconfirmed").map(row => row.operationId));
  }
  /**
   * What is on its way stays written down as it is: with a `way` it may have gone out and its result is unknown at the next start, without one it was
   * never sent, and is not sent any more (`going`).
   */
  close(): void { this.closed = true; if (this.timer) clearTimeout(this.timer); }

  /**
   * Waits for an answer of the service. Every waiting between writing words down and handing them to the network goes through here: when the project was
   * closed meanwhile (another one, signed out, the application ends) nothing goes out any more, because nobody could write down that it did.
   */
  private async going<T>(work: Promise<T>): Promise<T> {
    const value = await work;
    if (this.closed) throw new Closed();
    return value;
  }
  /**
   * Writes down which way the words go, right before they do. Throws when that cannot be kept and something on disk would say at the next start that they
   * were never sent: this operation, the draft they come from, or the one they are said again for. The person would then send them twice.
   */
  private leaving(row: StoredOutgoing): StoredOutgoing {
    const { store } = this.deps, before = store.hasWritten(row.operationId), old = this.find(row.operationId) ?? row;
    this.put(row);
    if (store.hasWritten(row.operationId) || !before && !store.wouldReturn(row.target!, chatDraftKey(JSON.parse(row.target!) as ChatTarget))) return row;
    this.put(old);
    throw new NotKept();
  }
  private put(row: StoredOutgoing): StoredOutgoing {
    if (this.closed) return row;
    this.deps.store.putOutgoing(row);
    const at = this.rows.findIndex(item => item.operationId === row.operationId);
    this.rows = at < 0 ? [...this.rows, row] : this.rows.with(at, row);
    this.deps.onChanged(row.kind === "chat" ? row.target : null);
    return row;
  }
  /** `again`: not because it is settled, but because the person says the same words again or takes them back. */
  private remove(row: StoredOutgoing, again = false, againIn = row.target): void {
    if (this.closed || !this.rows.includes(row) && !this.find(row.operationId)) return;
    this.deps.store.deleteOutgoing(row.operationId, again ? againIn : null);
    this.rows = this.rows.filter(item => item.operationId !== row.operationId);
    this.deps.onChanged(row.kind === "chat" ? row.target : null);
  }
  private find(operationId: string): StoredOutgoing | undefined { return this.rows.find(row => row.operationId === operationId); }

  chat(target: string): OutgoingMessage[] {
    return this.rows.filter(row => row.kind === "chat" && row.target === target && !(row.request as ChatRequest).taken).map(row => ({ operationId: row.operationId, messageId: (row.request as ChatRequest).as ?? row.messageId!,
      content: (row.request as ChatRequest).content, createdAt: row.createdAt, state: row.state, error: row.error, ...(row.request as ChatRequest).queued ? { queued: true as const } : {},
      ...carried((row.request as ChatRequest).attachments) }));
  }
  operations(): PendingOperation[] {
    return this.rows.filter(row => row.kind === "command")
      .map(row => ({ operationId: row.operationId, type: (row.request as { type: string }).type, createdAt: row.createdAt, state: row.state as PendingOperation["state"], error: row.error }));
  }
  /** The person has seen that it was refused. */
  dismiss(operationId: string): void { const row = this.find(this.sentAs(operationId)); if (row?.state === "refused") this.remove(row); }
  private sentAs(operationId: string): string { return this.deps.store.draft(asKey(operationId)) || operationId; }
  /** What became of it: by what is still here, else by what the service recorded under this operation ID. Words leave here once the service has them. */
  async fate(asked: string, kind: "chat" | "command"): Promise<Reply<OperationStanding>> {
    const operationId = this.sentAs(asked), row = this.find(operationId), { api, projectId } = this.deps;
    if (row) return { ok: true, value: row.state === "refused" ? { state: "refused", error: row.error! } : row.state === "waiting" ? { state: "applied" }
      : { state: "pending", ...row.state === "unconfirmed" ? { unconfirmed: true as const, ...row.kind === "chat" && row.error?.code !== doubtful ? { again: true as const } : {} } : {} } };
    if (kind === "chat") return { ok: true, value: { state: "applied" } };
    try {
      const { result } = await api.read<Operation>(projectPath(projectId, `/operations/${operationId}`));
      return { ok: true, value: result.status === "rejected" ? { state: "refused", error: { code: result.code, message: result.message } } : { state: "applied" } };
    } catch (error) {
      if (error instanceof ServiceError && error.code === "OPERATION_NOT_FOUND") return { ok: true, value: { state: "unknown" } };
      return { ok: false, error: failureOf(error) };
    }
  }

  // ---- Chat -----------------------------------------------------------------------------------------------------------------------------

  /** The chat of a seat shows these. */
  shown(target: string, messageIds: ReadonlySet<string>): void {
    for (const row of this.rows) if (row.kind === "chat" && row.target === target && row.state !== "refused" && messageIds.has((row.request as ChatRequest).as ?? row.messageId!)) this.remove(row);
  }
  private heardFromSeat(row: StoredOutgoing, message: SeatMessage): void {
    // The conversation may have shown the words, and the row gone, before the service answered: it is not written back.
    const now = this.find(row.operationId);
    if (!now) return;
    const { state, error, as } = seatOutcome(message);
    if (state === "gone") { this.remove(now); return; }
    // Taken by the running Turn: nothing waits any more. It goes into that Session's chat, as for a Session's own (`received`).
    if (state === "read" && message.sessionKey) {
      this.put({ ...now, request: { ...now.request as ChatRequest, ...as === null ? {} : { as }, taken: { sessionKey: message.sessionKey, at: message.updatedAt } }, state: "waiting", error: null });
      this.opened(message.sessionKey);
      return;
    }
    // Kept by the service: it has it, whatever it is still doing with it.
    const queued = message.state === "sent" && !!message.waiting;
    const next: StoredOutgoing = { ...now, request: { ...now.request as ChatRequest, ...as === null ? {} : { as }, queued }, state: state === "unconfirmed" ? "unconfirmed" : "waiting", error };
    // Asked again and nothing new: nothing is read again for it, or the asking would set itself off.
    if (JSON.stringify(next) === JSON.stringify(now)) return;
    this.put(next);
    if (state === "unconfirmed") this.lookSoon(); else if (this.deps.isOpen(row.target!)) this.deps.onArrived(row.target!);
  }
  /** The seat answered about words of its own: a row of them here follows. */
  heardSeat(target: string, message: SeatMessage): void {
    const row = this.rows.find(item => item.kind === "chat" && item.target === target && item.messageId === message.messageId);
    if (row) this.heardFromSeat(row, message);
  }
  /**
   * The seat was read: what waits here and is neither kept there nor unconfirmed there has moved on since it was last asked about, into a
   * Turn or into a Session's queue. Asked by its ID which.
   */
  seatRead(target: string, listed: ReadonlySet<string>): void {
    for (const row of this.rows) if (row.kind === "chat" && row.target === target && row.state === "waiting" && !(row.request as ChatRequest).taken && !listed.has(row.messageId!)) void this.askSeat(row);
  }
  private async askSeat(row: StoredOutgoing): Promise<void> {
    if (this.closed || this.busyRows.has(row.operationId) || !this.deps.mayRead()) return;
    this.busyRows.add(row.operationId);
    try { await this.lookUp(row); }
    // Not read this time: the next reading of the seat asks again.
    catch (error) { if (!this.closed && error instanceof ServiceError && error.status === 401) this.deps.onUnauthenticated(error.code); }
    finally { this.busyRows.delete(row.operationId); }
  }
  /** A Session's chat is open: what it took while it was closed is put into it. */
  opened(sessionKey: string): void {
    const target = JSON.stringify({ sessionKey } satisfies ChatTarget);
    if (!this.deps.isOpen(target)) return;
    for (const row of this.rows.filter(item => item.kind === "chat" && (item.request as ChatRequest).taken?.sessionKey === sessionKey)) {
      const { content, as, taken, attachments } = row.request as ChatRequest;
      this.inChat(target, as ?? row.messageId!, content, { steer: true, turnId: null, at: taken!.at, seenAt: taken!.at }, attachments);
      this.remove(row);
      this.deps.onArrived(row.target!);
    }
  }
  /** `draftKey`: the draft these words come from, when they were typed in the box. It goes in the same moment as they are written down here. */
  send(target: string, content: string, interject: boolean, draftKey: string | null, operationId: string = randomUUID(), attachments?: Attached[]): { operationId: string; messageId: string; done: Promise<void> } {
    const earlier = this.find(operationId), messageId = earlier?.messageId ?? randomUUID();
    if (earlier) return { operationId, messageId, done: Promise.resolve() };
    const request: ChatRequest = { content, way: null, interject, expectedTurnId: null, ...carried(attachments) };
    const row: StoredOutgoing = { operationId, kind: "chat", target, messageId, request, state: "sending", error: null, createdAt: new Date().toISOString() };
    this.deps.store.together(() => {
      this.put(row);
      if (!draftKey) return;
      this.deps.store.setDraft(draftKey, "");
      // What hung on the box went with them. Words that carry none leave it hanging.
      if (request.attachments) this.deps.store.setDraft(hangingKey(draftKey), "");
    });
    return { operationId, messageId, done: this.deliver(row) };
  }
  /** How a message stands; null: the service has it and nothing is left of it here. */
  standing(operationId: string): { state: OutgoingMessage["state"]; error: Failure | null } | null {
    const row = this.find(operationId);
    return row ? { state: row.state, error: row.error } : null;
  }
  /** The same operation again. What was refused, or may not have reached the agent, goes out as a new message instead. */
  retry(operationId: string): Reply<null> {
    const row = this.find(operationId);
    if (!row || row.kind !== "chat" || row.state !== "unconfirmed" && row.state !== "refused") return { ok: false, error: { code: "INVALID_REQUEST", message: "这条已经不需要再发。" } };
    if (!this.deps.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有发送。" } };
    if (row.state === "unconfirmed" && row.error?.code !== doubtful) void this.deliver(this.put({ ...row, state: "sending", error: null }), true);
    else {
      const target = row.target!, { content, interject, attachments } = row.request as ChatRequest;
      const next = this.deps.store.together(() => {
        this.remove(row, true);
        return this.put({ ...row, operationId: randomUUID(), messageId: randomUUID(), request: { content, way: null, interject, expectedTurnId: null, ...carried(attachments) } satisfies ChatRequest, target, state: "sending", error: null });
      });
      void this.deliver(next);
    }
    return { ok: true, value: null };
  }
  /** `into`: the chat whose draft takes the words, when that is not the one they were sent to. What they carried hangs on that box again. */
  edit(operationId: string, draftKey: string, into?: string): Reply<{ text: string; attachments?: Hanging[] }> {
    const row = this.find(operationId);
    if (!row || row.kind !== "chat" || row.state !== "refused" && row.error?.code !== doubtful) return { ok: false, error: { code: "INVALID_REQUEST", message: "这条已经不能改了。" } };
    const { store } = this.deps, draft = store.draft(draftKey), { content, attachments } = row.request as ChatRequest, text = draft ? `${content}\n\n${draft}` : content;
    // They went up before the words were written down.
    const hung = (attachments ?? []).map(item => ({ ...item, uploadedAt: row.createdAt }));
    store.together(() => {
      store.setDraft(draftKey, text);
      // Ahead of what hangs there already, as their words are.
      if (hung.length) store.setDraft(hangingKey(draftKey), writeHanging([...hung, ...readHanging(store.draft(hangingKey(draftKey)))]));
      this.remove(row, true, into ?? row.target);
    });
    return { ok: true, value: { text, ...hung.length ? { attachments: hung } : {} } };
  }

  /** `before`: these words may be there already, from an earlier try. */
  private async deliver(row: StoredOutgoing, before = false): Promise<void> {
    if (this.busyRows.has(row.operationId)) return;
    this.busyRows.add(row.operationId);
    try { await this.tryDeliver(row); }
    catch (error) {
      if (this.closed) return;
      const now = this.find(row.operationId) ?? row, never = (now.request as ChatRequest).way === null, failure = error instanceof NotKept ? notKept(this.deps.store.trouble) : failureOf(error);
      const shut = shutOut(error, "chat");
      if (never) this.put({ ...now, state: "refused", error: unclear(error) && !shut && !(error instanceof NotKept) ? notSent : failure });
      // Not allowed now says nothing about the time before, and no more does being turned away now.
      else if (error instanceof ServiceError && (error.status === 401 || before && error.status === 403)) this.put({ ...now, state: "unconfirmed", error: failure });
      else if (unclear(error) && (before || !shut)) { this.put({ ...now, state: "unconfirmed", error: failure }); this.lookAnew(); }
      else this.put({ ...now, state: "refused", error: failure });
      if (error instanceof ServiceError && error.status === 401) this.deps.onUnauthenticated(error.code);
    } finally { this.busyRows.delete(row.operationId); }
  }
  private async tryDeliver(row: StoredOutgoing): Promise<void> {
    const { api, projectId } = this.deps, request = row.request as ChatRequest, seatId = seatIdOf(row.target!);
    if (seatId) {
      const said = this.leaving({ ...row, request: { ...request, way: "seat" } });
      this.heardFromSeat(said, await this.going(sayToSeat(api, projectId, seatId, { operationId: row.operationId, messageId: row.messageId!, content: request.content, whenBusy: request.interject ? "interject" : "queue",
        ...request.attachments ? { attachmentIds: request.attachments.map(item => item.mediaId) } : {} })));
      return;
    }
    const sessionId = sessionIdOf(row.target!);
    const base = projectPath(projectId, `/sessions/${sessionId}`);
    let { way, expectedTurnId } = request, now = row;
    if (way === null) {
      way = "queue";
      if (request.interject) {
        const able = await this.going(api.read<DirectInputCapability>(`${base}/direct-input-capability`));
        if (able.available) { way = "direct"; expectedTurnId = able.mode === "steer" ? able.expectedTurnId : null; }
      }
      now = this.leaving({ ...now, request: { ...request, way, expectedTurnId } });
    }
    if (way === "direct") {
      try {
        const receipt = await this.submit(`${base}/direct-inputs`, { inputId: row.messageId, operationId: row.operationId, content: request.content, expectedTurnId });
        this.received(now, receipt);
        return;
      } catch (error) {
        // Not written down there under this ID, so the same IDs may take the other way.
        if (this.closed || !(error instanceof ServiceError) || !busy.has(error.code)) throw error;
        now = this.put({ ...now, request: { ...request, way: "queue", expectedTurnId: null } });
      }
    }
    const result = await api.write<CommandResult>("/api/commands", { type: "session.message.post", projectId, operationId: row.operationId, messageId: row.messageId, target: { kind: "owned", sessionId }, content: request.content });
    this.posted(now, result);
  }
  /** Another input of this Session is just going in: the same one again, a moment later. */
  private async submit(path: string, body: unknown): Promise<DirectInputReceipt> {
    for (let attempt = 0; ; attempt += 1) {
      try { return await this.deps.api.write<DirectInputReceipt>(path, body, 30_000); }
      catch (error) {
        if (!(error instanceof ServiceError) || error.code !== "SESSION_INPUT_BUSY" || attempt >= 4) throw error;
        await this.going(new Promise(done => setTimeout(done, 300 * (attempt + 1))));
      }
    }
  }
  private posted(row: StoredOutgoing, result: CommandResult): void {
    if (result.status === "rejected") { this.put({ ...row, state: "refused", error: { code: result.code, message: result.message } }); return; }
    this.arrived(row);
  }
  /** The service has it. It leaves this list when the conversation shows it. */
  private arrived(row: StoredOutgoing): void { this.put({ ...row, state: "waiting", error: null }); if (this.deps.isOpen(row.target!)) this.deps.onArrived(row.target!); }
  private received(row: StoredOutgoing, receipt: DirectInputReceipt): void {
    // Refused by the runtime, but saved as an ordinary message under the same ID.
    if (receipt.queuedMessageId) { this.arrived(row); return; }
    if (receipt.state === "rejected") { this.put({ ...row, state: "refused", error: { code: "REJECTED", message: receipt.reason ?? "没有被接受。" } }); return; }
    // Written down and nothing more for a minute: whoever was handing it over is gone.
    if (receipt.state === "unknown" || receipt.state !== "accepted" && Date.now() - Date.parse(row.createdAt) > 60_000) {
      if (row.error?.code !== doubtful) this.put({ ...row, state: "unconfirmed", error: { code: doubtful, message: receipt.reason ?? "这句登记了，没确认它收到。" } });
      this.lookSoon(); return;
    }
    if (receipt.state !== "accepted") { this.put({ ...row, state: "unconfirmed", error: null }); this.lookSoon(); return; }
    // It is being read now. The record says so later: at once or a second after for one that began a Turn, when the Turn ends for one said into it.
    if (receipt.actualTurnId && this.deps.isOpen(row.target!)) {
      this.inChat(row.target!, receipt.inputId, (row.request as ChatRequest).content, { steer: receipt.mode === "steer", turnId: receipt.actualTurnId, at: receipt.mode === "steer" ? receipt.updatedAt : receipt.createdAt, seenAt: receipt.updatedAt });
      this.remove(row);
      this.deps.onArrived(row.target!);
    } else this.arrived(row);
  }
  /** Words the runtime took, put into their Session's chat before its record says whose they are, with what they carried. */
  private inChat(target: string, inputId: string, content: string, said: { steer: boolean; turnId: string | null; at: string; seenAt: string }, carried: readonly Attached[] = []): void {
    const media = carried.map(item => ({ mediaId: item.mediaId, kind: item.kind, state: "stored" as const, name: item.name, width: item.width, height: item.height, byteSize: item.byteSize,
      reason: null, sessionKey: `owned:${item.sessionId}` }));
    this.deps.showInput(target, { ...media.length ? { media } : {}, id: `message:${inputId}`, kind: "message", role: "input", phase: "unknown", body: content, clientId: said.steer ? inputId : null, state: "completed",
      turnId: said.turnId, nativeItemId: null, nativeKind: null, author: { kind: "actor", id: this.deps.actorId, label: this.deps.actorId },
      origin: { kind: "message", id: inputId, taskId: null, taskRevisionId: null, initiatingActorId: this.deps.actorId },
      occurredAt: said.at, observedAt: said.seenAt, freshness: "live", truncated: false });
  }
  /** The timeline of a chat was read. */
  onRead(target: string, log: ChatLog): void {
    for (const row of this.rows) {
      if (row.kind !== "chat" || row.target !== target || row.state === "refused" || row.state === "sending") continue;
      // Long settled and no longer among what was read: it is further up.
      if (log.shows(row.messageId!) || row.state === "waiting" && !log.saved.has(`message:${row.messageId}`) && Date.now() - Date.parse(row.createdAt) > 600_000) this.remove(row);
      else if (row.state === "unconfirmed" && log.saved.has(`message:${row.messageId}`)) this.put({ ...row, state: "waiting", error: null });
    }
  }

  // ---- Commands -------------------------------------------------------------------------------------------------------------------------------

  async run(command: { type: string; operationId?: string | undefined }): Promise<Reply<CommandOutcome>> {
    let operationId = command.operationId ?? randomUUID();
    const request = { ...command, projectId: this.deps.projectId, operationId };
    if (this.find(operationId)) return { ok: true, value: { status: "unconfirmed", operationId } };
    const parsed = commandSchema.safeParse(request);
    if (!parsed.success) return { ok: false, error: { code: "INVALID_REQUEST", message: "这条操作的内容不完整。" } };
    if (!this.deps.mayRead()) return { ok: false, error: { code: "OFFLINE", message: "现在连不上服务，没有发送。" } };
    // As far as it is looked at here: of most commands only the type and the ID.
    let body = parsed.data as LetGo["request"], earlier: LetGo | null = null;
    if (unversioned.has(body.type)) earlier = this.letGo(body);
    if (earlier && saidIn(earlier.request) === saidIn(body)) {
      this.deps.store.setDraft(asKey(operationId), earlier.request.operationId);
      body = earlier.request;
      operationId = body.operationId;
      if (this.find(operationId)) return { ok: true, value: { status: "unconfirmed", operationId } };
    } else if (earlier) {
      const wait = 30_000 - (Date.now() - Date.parse(earlier.at));
      if (wait > 0) return { ok: true, value: { status: "rejected", operationId, currentVersion: null,
        error: { code: "EARLIER_MAY_ARRIVE", message: `刚才那次可能还在路上。原样现在就能交；改过的还要等 ${Math.ceil(wait / 1000)} 秒。` } } };
      this.deps.store.setDraft(letGoKey(earlier.request.operationId), "");
      earlier = null;
    }
    const row = this.put({ operationId, kind: "command", target: null, messageId: null, request: body, state: "sending", error: null, createdAt: new Date().toISOString() });
    try {
      const result = await this.deps.api.write<CommandResult>("/api/commands", body, 30_000);
      this.answered(earlier);
      this.remove(row);
      return { ok: true, value: outcome(result) };
    } catch (error) {
      // Turned away at the door it was not done, unless the very same went out before and may still arrive.
      if (!this.closed && (!unclear(error) || shutOut(error, "command") && !earlier)) {
        this.answered(earlier);
        this.remove(row);
        if ((error as ServiceError).status === 401) this.deps.onUnauthenticated((error as ServiceError).code);
        const version = (error as ServiceError).currentVersion;
        return { ok: true, value: { status: "rejected", operationId, error: failureOf(error), currentVersion: version } };
      }
      this.put({ ...row, state: "unconfirmed" });
      this.lookAnew();
      return { ok: true, value: { status: "unconfirmed", operationId } };
    }
  }

  /** The service has said what it made of it: there is nothing left that may still arrive. */
  private answered(earlier: LetGo | null): void { if (earlier) this.deps.store.setDraft(letGoKey(earlier.request.operationId), ""); }
  /** What was let go of the same delivery, if anything still is. */
  private letGo(like: LetGo["request"]): LetGo | null {
    for (const { text } of this.deps.store.draftsUnder(letGoKey(""))) {
      const found = JSON.parse(text) as LetGo;
      if (found.request.type === like.type && found.request.taskId === like.taskId && found.request.deliveryId === like.deliveryId) return found;
    }
    return null;
  }

  // ---- What became of it ------------------------------------------------------------------------------------------------------------------------

  /** The connection is back: ask about everything whose answer was lost. */
  resumed(): void { this.lookups = 0; this.lookSoon(0); }
  /** One more answer was lost: an older one that nobody can settle may have made the wait a minute long. */
  private lookAnew(): void { this.lookups = 0; if (this.timer) clearTimeout(this.timer); this.timer = null; this.lookSoon(); }
  private lookSoon(wait?: number): void {
    if (this.closed) return;
    if (this.timer) { if (wait !== 0) return; clearTimeout(this.timer); }
    const first = this.deps.lookupMs ?? 2000;
    this.timer = setTimeout(() => { this.timer = null; void this.look(); }, wait ?? Math.min(first * 2 ** this.lookups, 60_000));
  }
  private async look(): Promise<void> {
    const open = this.rows.filter(row => row.state === "unconfirmed" && !this.busyRows.has(row.operationId));
    if (this.closed || !open.length || !this.deps.mayRead()) return;
    this.lookups += 1;
    for (const row of open) {
      try { await this.lookUp(row); }
      catch (error) { if (this.closed) return; if (error instanceof ServiceError && error.status === 401) { this.deps.onUnauthenticated(error.code); return; } }
      if (this.closed) return;
    }
    if (this.rows.some(row => row.state === "unconfirmed")) this.lookSoon();
  }
  private async lookUp(row: StoredOutgoing): Promise<void> {
    const { api, projectId } = this.deps, still = () => this.find(row.operationId) === row;
    const seatId = row.kind === "chat" ? seatIdOf(row.target!) : null;
    if (seatId) {
      // Not found: it is not known whether it is still on its way. It stays unknown, and the person may send the same one again.
      const message = await this.going(readSeatMessage(api, projectId, seatId, row.messageId!));
      if (still()) this.heardFromSeat(row, message);
      return;
    }
    if (row.kind === "chat" && (row.request as ChatRequest).way === "direct") {
      const receipt = await api.read<DirectInputReceipt>(projectPath(projectId, `/sessions/${sessionIdOf(row.target!)}/direct-inputs/${row.messageId}`));
      if (still()) this.received(row, receipt);
      return;
    }
    // Not found does not prove that it is not on its way: it stays unknown, and the person may send the same one again.
    const found = await api.read<Operation>(projectPath(projectId, `/operations/${row.operationId}`)).catch(error => {
      // A choice nobody has heard of half a minute on is let go, and may be made again: should the first still arrive, the second is refused by its version.
      // Left by an application that has ended, nothing is still sending it: a few seconds are given to what was already on the wire.
      if (row.kind === "command" && error instanceof ServiceError && error.code === "OPERATION_NOT_FOUND" && Date.now() - Date.parse(row.createdAt) > (this.left.has(row.operationId) ? 5_000 : 30_000)) return null;
      throw error;
    });
    if (!still()) return;
    if (!found) {
      const request = row.request as LetGo["request"];
      if (unversioned.has(request.type)) this.deps.store.setDraft(letGoKey(row.operationId), JSON.stringify({ request, at: row.createdAt } satisfies LetGo));
      this.remove(row);
      return;
    }
    const { result } = found;
    if (row.kind === "chat") this.posted(row, result);
    // Whoever asked for it was told that nobody knows. That it was refused has to be said, or it would be taken for done.
    else if (result.status === "rejected") this.put({ ...row, state: "refused", error: { code: result.code, message: result.message } });
    else this.remove(row);
  }
}
/** Nothing is written where there is nothing. */
const carried = (attachments: Attached[] | undefined): { attachments?: Attached[] } => attachments?.length ? { attachments } : {};
const outcome = (result: CommandResult): CommandOutcome => result.status === "applied" ? { status: "applied", operationId: result.operationId, entityId: result.entityId }
  : { status: "rejected", operationId: result.operationId, error: { code: result.code, message: result.message }, currentVersion: result.currentVersion ?? null };
