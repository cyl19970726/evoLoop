import { createHash, randomUUID } from "node:crypto";
import { hasDecisionAuthority, hasPermission, isProjectMember, mayAccessSession, principalFromAuthEntry, type AuthConfig,
  type CommandResult, type Principal } from "@evoloop/contracts";
import type { DirectInputCapability, DirectInputCommand, DirectInputReceipt } from "@evoloop/contracts/direct-input";
import type { OwnSessionAskable } from "@evoloop/contracts/own-session-questions";
import { DomainError, type Reader, type Transaction, type UnitOfWork } from "@evoloop/contracts/ports";
import { teamUnreadable } from "@evoloop/contracts/team-spec";
import { clearsByItself, holdMarks, sessionSendBlock, waitCodeOf, whileReadOnly, whileReadOnlyHeld, type MessageTaskContext } from "@evoloop/contracts/session-messages";
import { toMediaRef } from "@evoloop/contracts/session-media";
import type { RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";
import { releaseOwnStop } from "@evoloop/core";
import type { SeatAssignRequest, SeatAttachmentCode, SeatDetail, SeatHoldCode, SeatMessage, SeatMessageRecord, SeatPlan, SeatPlanEntry,
  SeatGrantGap, SeatReader, SeatRecord, SeatRegisterRequest, SeatSegment, SeatSendRequest, SeatSuccessionPreview, SeatSummary, SeatTenure,
  SeatTenureRecord, SeatTransaction, SeatWaitCode, SeatWorkPage, SeatBlock } from "@evoloop/contracts/seats";
import { sameIds } from "../direct-input/service.js";
import { takeUp } from "../own-sessions/room.js";
import { attachmentBlock, letsOthersPass, noSessionForRestricted, recoveryBlock, seatBlock, UNCONFIRMED, WAITING } from "./blocks.js";
import { missingGrants, type SessionGrants } from "./grants.js";

/** Records, in the same transaction as the delivery, that the words went into this Session; it refuses when the seat moved
 * or the words changed since they were read. */
type Claim = (tx: Pick<Transaction, "seats">) => Promise<void>;
/** Not a DomainError: the whole transaction rolls back and nothing reaches the operation journal. */
class SeatStale extends Error {}
/** The longest the pump waits, when nothing it can see has changed, after the read-only check refused; and after a command was
 * refused, which each new try adds to the journal. */
const MAX_BACKOFF_MS = 60_000, MAX_COMMAND_BACKOFF_MS = 3_600_000;
const flightKey = (row: SeatMessageRecord) => `${row.projectId}\u0000${row.messageId}`;
/** What the words themselves are refused for: asking again cannot change it, so the operation stays the same one. */
const REFUSED_FOR_GOOD = new Set(["CONTEXT_NOT_FOUND", "TASK_REVISION_MISMATCH", "INVALID_REVIEW_NOMINATION", "ALREADY_EXISTS"]);

export interface SeatServiceDeps {
  uow: UnitOfWork;
  /** The same command entry the workbench uses, so a seat message is checked like any other. `claim` runs inside the
   * transaction that posts the message. */
  execute(principal: Principal, command: unknown, claim: Claim): Promise<CommandResult>;
  /** The read-only check the web entry makes before a message command: a refusal here journals nothing. */
  authority(principal: Principal, projectId: string, sessionId: string, taskId?: string, within?: Parameters<typeof releaseOwnStop>[0]): Promise<{ code: string; message: string } | null>;
  /** Changes whenever configuration or identities do, so that held words are tried again at once. */
  revision(projectId: string): Promise<string>;
  /** Absent when this instance runs no runtime: nothing can be interjected. */
  directInput?: {
    capability(principal: Principal, projectId: string, sessionId: string, context?: MessageTaskContext): Promise<DirectInputCapability>;
    submit(principal: Principal, projectId: string, sessionId: string, command: DirectInputCommand,
      caller: { claim: Claim; sending(): void }): Promise<DirectInputReceipt>;
    abandon(projectId: string, inputId: string, reason: string): Promise<void>;
    get(principal: Principal, projectId: string, inputId: string): Promise<DirectInputReceipt>;
  } | undefined;
  /** Read on every use: private configuration with the applied team.yml composed in. */
  grants(projectId: string): Promise<SessionGrants & { messagesEnabled: boolean; /** How many own Sessions may be open at once; null: the project has no entry. */ ownSessionsMaxOpen: number | null;
    hubGrant(actorId: string, sessionId: string): boolean }>;
  identities(): Promise<AuthConfig>;
  /** The identity a Session receives messages as, or null when the service cannot tell (the message route then refuses). */
  signer(projectId: string, sessionId: string): Promise<string | null>;
  /** A message was queued in a Session: let the dispatcher look now. */
  posted(): void;
  /** Whether the engine of a Session takes pictures; null while that is not known. Absent: nothing here knows. */
  takesImages?(session: RuntimeSessionRecord): boolean | null;
  /** What is wrong with how the engine works in a Session now. Absent: nobody looks. */
  troubles?(projectId: string, sessionId: string): SessionTrouble[];
  canWrite(): boolean;
  /** The database is newer than this service: it is read until another version is installed, and no Session goes on by itself before that. */
  readOnly?: boolean;
  now(): string;
}

const sessionKey = (sessionId: string) => `owned:${sessionId}` as const;
const publicTenure = ({ seatId: _seat, operationId: _operation, transfers: _transfers, missingGrants: _missing, againAt: _again, freeFrom: _free,
  ...tenure }: SeatTenureRecord): SeatTenure => tenure;
const seats = (reader: Reader): SeatReader => reader.seats ?? unavailable();
function unavailable(): never { throw new DomainError("CAPABILITY_UNAVAILABLE", "这个实例的席位功能暂时用不了。"); }
const notFound = (label: string): never => { throw new DomainError("NOT_FOUND", `找不到${label}。`); };
/** The same words to the same Session, with nothing changed, are the same operation: a repeat adds no journal row. */
function operationFor(...parts: string[]) {
  const hex = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
const AHEAD_WAIT_MS = 10_000, INPUT_BUSY_TRIES = 20, INPUT_BUSY_PAUSE_MS = 100;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** Settles with `work`, or after `ms` without it. */
const within = async (work: Promise<void>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>(resolve => { timer = setTimeout(resolve, ms); })]);
  clearTimeout(timer);
};
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export class SeatService {
  /** Words being delivered right now; one coordinator owns the database, so this is enough to keep two senders apart. */
  private readonly inFlight = new Map<string, Promise<SeatMessageRecord>>();
  /** The last delivery started of one sender's words to one seat. */
  private readonly lanes = new Map<string, Promise<void>>();
  /** Refused deliveries, by message: the pump waits longer each time while what it was refused over stays the same. */
  private readonly refusals = new Map<string, { fingerprint: string; tries: number; commands: number; notBefore: number }>();
  private readonly complaints = new Map<string, string>();
  constructor(private readonly deps: SeatServiceDeps) {}

  private requireMember(principal: Principal, projectId: string) {
    if (!isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "只有本项目的成员能用席位。");
  }
  private requireManage(principal: Principal, projectId: string) {
    this.requireWrite();
    if (!hasDecisionAuthority(principal, projectId, "management"))
      throw new DomainError("FORBIDDEN", "登记席位或换主会话需要本项目的管理决定权限。");
  }
  private requireTeamSeat(seat: SeatRecord) {
    if (seat.kind) throw new DomainError("FORBIDDEN", "这是使用者自己开的会话，不换会话。");
  }
  private requireWrite() {
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "服务现在不能写入，稍后再试。");
  }
  /** What the next Session lacks: grants the previous one had, and an identity to receive messages as. */
  private async gaps(config: SessionGrants, identities: AuthConfig, projectId: string, previous: string, next: string): Promise<SeatGrantGap[]> {
    const gaps = missingGrants(config, identities, projectId, previous, next);
    if (!await this.deps.signer(projectId, next)) gaps.unshift({ kind: "recipient", actorId: null, source: config.fromTeam ? "team" : "private",
      fix: "关掉同一职责里不用的旧会话，或请实例管理员给接手的会话单独配一个收话身份。" });
    return gaps;
  }
  private transaction<T>(projectId: string, action: (tx: Parameters<Parameters<UnitOfWork["transaction"]>[1]>[0], store: SeatTransaction) => Promise<T>) {
    return this.deps.uow.transaction(projectId, tx => action(tx, tx.seats ?? unavailable()));
  }

  /** Why the seat's current Session takes no messages from anyone, or null. */
  private async sessionBlock(reader: Reader, seat: SeatRecord, messagesEnabled: boolean): Promise<SeatHoldCode | null> {
    if (!seat.currentSessionId) return "SEAT_NO_SESSION";
    const session = await reader.getRuntimeSession(seat.currentSessionId);
    const blocked = sessionSendBlock(session?.state, !!session?.nativeThreadId);
    if (blocked) return blocked.code;
    return messagesEnabled ? null : "SESSION_MESSAGES_UNAVAILABLE";
  }
  /**
   * The Session is stopped or recovering: it would save the words and start no Turn for them, so they wait at the seat, where
   * their order and reason show. A Turn running now can still be spoken into.
   */
  private async stopped(reader: Reader, sessionId: string): Promise<SeatBlock | null> {
    const { held } = await seats(reader).stop(sessionId, this.deps.readOnly);
    return held ? recoveryBlock(held, !!held.providerWide && await seats(reader).otherProvider(sessionId)) : null;
  }
  /** What is said of a Turn still being checked: by nobody, where the service can only be read. */
  private async unsettled(reader: Reader, sessionId: string) {
    const held = await seats(reader).unsettled(sessionId);
    return held && whileReadOnlyHeld(held, this.deps.readOnly);
  }
  private async summary(reader: Reader, seat: SeatRecord, messagesEnabled: boolean, held: SeatMessageRecord[]): Promise<SeatSummary> {
    const current = (await seats(reader).tenures(seat.seatId, null, 1))[0];
    const role = await reader.getRole(seat.roleId);
    const block = await this.sessionBlock(reader, seat, messagesEnabled);
    // While a Turn runs, words can join it: the seat is not blocked yet. One whose outcome is unknown runs nothing, and one
    // that ended without a completion time only looks as if it were running.
    const unsettled = !block && seat.currentSessionId ? await this.unsettled(reader, seat.currentSessionId) : null;
    const stopped = unsettled ? recoveryBlock(unsettled)
      : !block && seat.currentSessionId && !await seats(reader).running(seat.currentSessionId)
        ? await this.stopped(reader, seat.currentSessionId) : null;
    const retryAt = !block && !stopped && seat.currentSessionId ? await this.retryAt(reader, seat.currentSessionId) : null;
    const troubles = seat.currentSessionId ? this.deps.troubles?.(seat.projectId, seat.currentSessionId) : null;
    const takesImages = await this.takesImages(reader, seat.currentSessionId);
    return { projectId: seat.projectId, seatId: seat.seatId, roleId: seat.roleId, name: seat.name, createdBy: seat.createdBy,
      createdAt: seat.createdAt, current: current ? publicTenure(current) : null, roleName: role?.proposal.title ?? "",
      sessionKey: seat.currentSessionId ? sessionKey(seat.currentSessionId) : null, blocked: block ? seatBlock(block) : stopped,
      heldCount: held.filter(value => value.seatId === seat.seatId).length, ...(retryAt ? { retryAt } : {}), ...(takesImages === null ? {} : { takesImages }),
      ...(troubles?.length ? { troubles } : {}) };
  }
  /** When what the model service had no room for is sent again without anybody doing anything; null as well where that is not so, as while the
   * Session is at work: a Task may have begun meanwhile, and nothing is sent before it ends. */
  private async retryAt(reader: Reader, sessionId: string): Promise<string | null> {
    if (this.deps.readOnly) return null;
    const again = await seats(reader).retrying(sessionId);
    if (!again || !clearsByItself(again.blockedReason) || Date.parse(again.retryAt) <= Date.now() || await seats(reader).busy(sessionId)) return null;
    const { held, pausedFor } = await seats(reader).stop(sessionId);
    return held || pausedFor ? null : again.retryAt;
  }
  private async takesImages(reader: Reader, sessionId: string | null): Promise<boolean | null> {
    const session = sessionId && this.deps.takesImages ? await reader.getRuntimeSession(sessionId) : null;
    return session ? this.deps.takesImages!(session) : null;
  }

  async list(principal: Principal, projectId: string): Promise<SeatSummary[]> {
    this.requireMember(principal, projectId);
    const { messagesEnabled } = await this.deps.grants(projectId);
    return this.deps.uow.read(projectId, async reader => {
      const held = await seats(reader).heldMessages(null);
      const result: SeatSummary[] = [];
      // The seat of an own Session is not a team member.
      for (const seat of await seats(reader).list()) if (!seat.kind) result.push(await this.summary(reader, seat, messagesEnabled, held));
      return result;
    });
  }

  /** The chat, newest tenure first. Each segment is read through the Session's own timeline, with its own permissions. */
  async detail(principal: Principal, projectId: string, seatId: string, page: { beforeSeq?: number | undefined; limit: number }): Promise<SeatDetail> {
    this.requireMember(principal, projectId);
    const config = await this.deps.grants(projectId), identities = await this.deps.identities();
    return this.deps.uow.read(projectId, async reader => {
      const seat = await seats(reader).get(seatId) ?? notFound("这个席位");
      // One newer tenure closes the newest segment's window; one older names the predecessor of the oldest.
      const rows = await seats(reader).tenures(seatId, page.beforeSeq === undefined ? null : page.beforeSeq + 1, page.limit + 2);
      const newer = page.beforeSeq !== undefined && rows[0]?.seq === page.beforeSeq ? rows.shift() : undefined;
      const shown = rows.slice(0, page.limit);
      const newest = !newer && shown[0]?.source === "team" && rows[1]
        ? await this.gaps(config, identities, projectId, rows[1].sessionId, shown[0].sessionId) : null;
      const segments: SeatSegment[] = shown.map((tenure, index) => {
        const next = index ? shown[index - 1] : newer, previous = rows[index + 1];
        // The first tenure takes the Session's earlier history, except what it held as another seat's.
        return { seq: tenure.seq, sessionKey: sessionKey(tenure.sessionId), from: previous ? tenure.startedAt : tenure.freeFrom,
          to: next?.startedAt ?? null, againFrom: tenure.againAt,
          handover: previous ? { at: tenure.startedAt, by: tenure.by, reason: tenure.reason,
            fromSessionKey: sessionKey(previous.sessionId), toSessionKey: sessionKey(tenure.sessionId), transfers: tenure.transfers,
            missingGrants: !index && newest ? newest : tenure.missingGrants } : null };
      });
      const oldest = shown.at(-1);
      return { seat: await this.summary(reader, seat, config.messagesEnabled, await seats(reader).heldMessages(seatId)),
        segments, olderSeq: oldest && oldest.seq > 1 ? oldest.seq : null };
    });
  }

  /**
   * The project's team revisions, the last one being the team now. A last one this version cannot read is refused: the one before it is not the
   * team now, and answering with it (or with no team) would hand seats to Sessions the team has moved on from.
   */
  private async teamHistory(store: SeatReader) {
    const history = await store.teamHistory(), current = history.at(-1);
    if (current?.unreadable) throw teamUnreadable(current.version, current.unreadable);
    return history;
  }
  private async teamMember(store: SeatReader, name: string) {
    return (await this.teamHistory(store)).at(-1)?.spec?.members.find(member => member.name === name);
  }
  private followsTeam(): never {
    throw new DomainError("SEAT_FOLLOWS_TEAM", "这个席位是团队成员：换主会话请在 team.yml 里改该成员的 sessionId，再 team apply。");
  }
  private async usableSession(reader: Reader, store: SeatReader, roleId: string, sessionId: string, seatId: string) {
    const session = await reader.getRuntimeSession(sessionId) ?? notFound("这个会话");
    if (session.roleId !== roleId) throw new DomainError("SEAT_ROLE_MISMATCH", "这个会话属于另一个职责。");
    if (session.state === "closing" || session.state === "closed") throw new DomainError("SEAT_SESSION_UNUSABLE", "这个会话已经关闭或正在关闭。");
    const holder = (await store.list()).find(seat => seat.currentSessionId === sessionId && seat.seatId !== seatId);
    if (holder) throw new DomainError("SEAT_SESSION_TAKEN", `这个会话已经是席位 ${holder.name} 的主会话。`);
  }

  async register(principal: Principal, projectId: string, request: SeatRegisterRequest): Promise<SeatDetail> {
    this.requireManage(principal, projectId);
    if (request.sessionId && !mayAccessSession(principal, projectId, request.sessionId))
      throw new DomainError("FORBIDDEN", "这个身份无权操作该会话。");
    await this.transaction(projectId, async (tx, store) => {
      const prior = await store.byOperation(request.operationId);
      if (prior) {
        if (prior.seatId !== request.seatId || prior.name !== request.name || prior.roleId !== request.roleId ||
          prior.createdReason !== request.reason || (await store.tenureByOperation(request.operationId))?.sessionId !== request.sessionId)
          throw new DomainError("OPERATION_REUSED", "这个操作编号已经用在另一个席位上了。");
        return;
      }
      if (!await tx.getRole(request.roleId)) notFound("这个职责");
      if ((await tx.ownSessions?.roleIds())?.includes(request.roleId))
        throw new DomainError("FORBIDDEN", "这个职责是给使用者自己开会话用的，不能登记团队席位。");
      const existing = await store.list();
      if (existing.some(seat => seat.seatId === request.seatId)) throw new DomainError("ALREADY_EXISTS", "这个席位编号已经用过了。");
      if (existing.some(seat => seat.name === request.name)) throw new DomainError("SEAT_NAME_TAKEN", "这个项目里已经有同名席位。");
      const member = await this.teamMember(store, request.name);
      if (member && member.roleId !== request.roleId) throw new DomainError("SEAT_ROLE_MISMATCH", "team.yml 里这位成员属于另一个职责。");
      if (member?.sessionId && request.sessionId && member.sessionId !== request.sessionId) this.followsTeam();
      if (request.sessionId) await this.usableSession(tx, store, request.roleId, request.sessionId, request.seatId);
      const at = this.deps.now();
      await store.insert({ projectId, seatId: request.seatId, roleId: request.roleId, name: request.name, currentSeq: 0,
        currentSessionId: null, operationId: request.operationId, createdReason: request.reason, createdBy: principal.actorId, createdAt: at });
      if (request.sessionId) await store.changeSession({ seatId: request.seatId, sessionId: request.sessionId, at, actorId: principal.actorId,
        reason: request.reason, source: "register", teamVersion: null, operationId: request.operationId, missingGrants: [] });
    });
    await this.deliverAfter(projectId);
    return this.detail(principal, projectId, request.seatId, { limit: 5 });
  }

  async preview(principal: Principal, projectId: string, seatId: string, sessionId: string): Promise<SeatSuccessionPreview> {
    this.requireManage(principal, projectId);
    const config = await this.deps.grants(projectId), identities = await this.deps.identities();
    return this.deps.uow.read(projectId, async reader => {
      const store = seats(reader), seat = await store.get(seatId) ?? notFound("这个席位");
      this.requireTeamSeat(seat);
      if (await this.teamMember(store, seat.name)) this.followsTeam();
      await this.usableSession(reader, store, seat.roleId, sessionId, seatId);
      const previous = seat.currentSessionId;
      return { expectedSeq: seat.currentSeq, sessionKey: sessionKey(sessionId),
        transfers: previous && previous !== sessionId ? (await store.unprocessed(previous))
          .map(item => ({ fromMessageId: item.messageId, leftReason: item.leftReason })) : [],
        missingGrants: previous && previous !== sessionId ? await this.gaps(config, identities, projectId, previous, sessionId) : [] };
    });
  }

  async assign(principal: Principal, projectId: string, seatId: string, request: SeatAssignRequest): Promise<SeatDetail> {
    this.requireManage(principal, projectId);
    if (!mayAccessSession(principal, projectId, request.sessionId)) throw new DomainError("FORBIDDEN", "这个身份无权操作该会话。");
    const config = await this.deps.grants(projectId), identities = await this.deps.identities();
    await this.transaction(projectId, async (tx, store) => {
      const prior = await store.tenureByOperation(request.operationId);
      if (prior) {
        if (prior.seatId !== seatId || prior.sessionId !== request.sessionId || prior.reason !== request.reason)
          throw new DomainError("OPERATION_REUSED", "这个操作编号已经用在另一次换人上了。");
        return;
      }
      const seat = await store.get(seatId) ?? notFound("这个席位");
      this.requireTeamSeat(seat);
      if (await this.teamMember(store, seat.name)) this.followsTeam();
      if (seat.currentSeq !== request.expectedSeq) throw new DomainError("SEAT_CHANGED", "席位的主会话已经变过，请重新读取后再换。");
      if (seat.currentSessionId === request.sessionId) throw new DomainError("SEAT_SESSION_UNUSABLE", "这个会话已经是该席位的主会话。");
      await this.usableSession(tx, store, seat.roleId, request.sessionId, seatId);
      await store.changeSession({ seatId, sessionId: request.sessionId, at: this.deps.now(), actorId: principal.actorId,
        reason: request.reason, source: "assign", teamVersion: null, operationId: request.operationId,
        missingGrants: seat.currentSessionId ? await this.gaps(config, identities, projectId, seat.currentSessionId, request.sessionId) : [] });
    });
    await this.deliverAfter(projectId);
    return this.detail(principal, projectId, seatId, { limit: 5 });
  }

  private async view(reader: Reader, row: SeatMessageRecord): Promise<SeatMessage> {
    let waiting: SeatMessage["waiting"] = null;
    const attachments = (await seats(reader).attachments(row.sessionMessageId ?? row.messageId)).map(item =>
      ({ ...toMediaRef(item), sessionId: item.sessionId, hasThumbnail: item.hasThumbnail }));
    // Looked at before the record is read: a delivery that ends in between is then still shown as on its way, never as lost.
    const onItsWay = this.inFlight.has(flightKey(row));
    // The row says which way the words went; only the interjection's own record says that the runtime took them.
    const input = row.state === "sent" && row.delivery === "interjected" && row.sessionId && row.sessionMessageId
      ? await seats(reader).interjection(row.sessionId, row.sessionMessageId) : null;
    const open = Boolean(input && input.state !== "accepted"), sending = open && onItsWay, unconfirmed = open && !onItsWay ? UNCONFIRMED : null;
    if (row.state === "sent" && row.delivery === "posted" && row.sessionMessageId && row.sessionId) {
      const message = await reader.sessionMessages?.getSessionMessage(row.sessionMessageId);
      if (message?.state === "queued") {
        // The reason is shown only while it still holds: once the Turn is over, nothing claims the agent is busy.
        const unsettled = await this.unsettled(reader, row.sessionId);
        const stop = await seats(reader).stop(row.sessionId, this.deps.readOnly), stopped = unsettled ?? stop.held;
        // Said with the name of the program, which only the queue was told.
        const running = /^COMMANDS_STILL_RUNNING: (.+)$/s.exec(message.blockedReason ?? "")?.[1];
        let again: { blockedReason: string | null } | null = null;
        const code: SeatWaitCode | null = stopped?.code ??
          (waitCodeOf(message.blockedReason) === "PROVIDER_HELD" ? "PROVIDER_HELD" :
            await seats(reader).busy(row.sessionId) ? row.waitCode ?? "SESSION_BUSY" :
              (again = await seats(reader).retrying(row.sessionId)) ? "RATE_LIMITED" : running ? "COMMANDS_STILL_RUNNING" : null);
        // Sent again by itself: not in a service that can only be read, nor while the model service is paused or somebody has to act on one of the two.
        const alone = !this.deps.readOnly && !stop.pausedFor && clearsByItself(message.blockedReason) && clearsByItself(again?.blockedReason);
        // The queue found out at their turn that what they carry cannot go: they wait for their sender, whatever else is going on.
        const media = attachments.length ? /^(MEDIA_NOT_STORED|IMAGE_INPUT_UNSUPPORTED): (.+)$/s.exec(message.blockedReason ?? "") : null;
        if (media) waiting = { code: media[1] as SeatAttachmentCode, canRelease: false,
          reason: media[1] === "MEDIA_NOT_STORED" ? `${media[2]}先把排着的这句撤回。` : WAITING.IMAGE_INPUT_UNSUPPORTED };
        else if (code) waiting = stopped ? { code, reason: `${stopped.reason}话已经排队，${unsettled ? "" : "恢复后"}按先后顺序读。`,
          canRelease: stopped.canRelease, ...holdMarks(stopped) } : { code, reason: whileReadOnly(code === "COMMANDS_STILL_RUNNING" ? running! : WAITING[code], this.deps.readOnly),
          ...(code === "RATE_LIMITED" || code === "COMMANDS_STILL_RUNNING" ? { canRelease: false, ...(alone ? { recovers: true } : {}) } : {}),
          ...(code === "PROVIDER_HELD" ? holdMarks(stop) : {}) };
      }
    }
    return { projectId: row.projectId, seatId: row.seatId, messageId: row.messageId, senderActorId: row.senderActorId,
      content: row.content, context: row.context, ...(attachments.length ? { attachments } : {}), state: row.state, delivery: open ? null : row.delivery, sending, unconfirmed,
      sessionKey: row.sessionId ? sessionKey(row.sessionId) : null, sessionMessageId: row.state === "sent" ? row.sessionMessageId : null,
      held: row.state === "held" ? row.held && whileReadOnlyHeld(row.held, this.deps.readOnly) : null, waiting, version: row.version, createdAt: row.createdAt, updatedAt: row.updatedAt };
  }
  private read(projectId: string, row: SeatMessageRecord) {
    return this.deps.uow.read(projectId, reader => this.view(reader, row));
  }

  /**
   * The seats this person can put a question to now: a Session that takes messages, and every grant it needs. One of a team member who is only
   * stopped or busy is among them; the words wait there.
   */
  async askable(principal: Principal, projectId: string): Promise<OwnSessionAskable[]> {
    this.requireMember(principal, projectId);
    const { messagesEnabled } = await this.deps.grants(projectId);
    const found = await this.deps.uow.read(projectId, async reader => {
      const result: Array<OwnSessionAskable & { sessionId: string }> = [];
      for (const seat of await seats(reader).list()) if (!seat.kind && seat.currentSessionId && !await this.sessionBlock(reader, seat, messagesEnabled))
        result.push({ seatId: seat.seatId, name: seat.name, roleName: (await reader.getRole(seat.roleId))?.proposal.title ?? "", sessionId: seat.currentSessionId });
      return result;
    });
    const result: OwnSessionAskable[] = [];
    for (const { sessionId, ...seat } of found)
      if (mayAccessSession(principal, projectId, sessionId) && !await this.deps.authority(principal, projectId, sessionId)) result.push(seat);
    return result;
  }

  /**
   * `asked` makes the words a question from an own Session: it writes what it keeps in the transaction that saves them, and they release no stop.
   * `along` is for words written for their sender: what it writes is saved with them, and what it throws leaves neither. Those said later than its sender
   * pressed for them (`later`) release no stop either.
   */
  async send(principal: Principal, projectId: string, seatId: string, request: SeatSendRequest,
    asked?: (tx: Transaction, seat: SeatRecord) => Promise<void>, along?: { write(tx: Transaction): Promise<void>; later: boolean }): Promise<SeatMessage> {
    this.requireWrite();
    if (!hasPermission(principal, projectId, "session")) throw new DomainError("FORBIDDEN", "发消息需要本项目的会话权限。");
    const conflict = (): never => { throw new DomainError("SEAT_MESSAGE_CONFLICT", "这个消息编号或操作编号已经用过了。"); };
    const { messagesEnabled, ownSessionsMaxOpen } = await this.deps.grants(projectId);
    const mediaIds = [...new Set(request.attachmentIds?.map(id => id.toLowerCase()))];
    const saved = await this.transaction(projectId, async (tx, store) => {
      const seat = await store.get(seatId) ?? notFound("这个席位");
      if (asked && seat.kind) notFound("这个席位");
      if (seat.kind && seat.createdBy !== principal.actorId) throw new DomainError("FORBIDDEN", "这是别人自己开的会话，只有开的人能在里面说话。");
      if (seat.currentSessionId && !mayAccessSession(principal, projectId, seat.currentSessionId))
        throw new DomainError("FORBIDDEN", "这个身份无权给该会话发消息。");
      const prior = await store.message(request.messageId) ?? await store.messageByOperation(request.operationId);
      if (prior) {
        if (prior.seatId !== seatId || prior.messageId !== request.messageId || prior.operationId !== request.operationId ||
          prior.senderActorId !== principal.actorId || prior.content !== request.content || prior.whenBusy !== request.whenBusy ||
          prior.context?.taskId !== request.context?.taskId || prior.context?.taskRevisionId !== request.context?.taskRevisionId ||
          !sameIds((await store.attachments(prior.messageId)).map(item => item.id), mediaIds)) conflict();
        return { row: prior, fresh: false };
      }
      if (seat.kind === "own") {
        // While it ends, only the words that ask for its pull request still go in; anything else would be lost with it.
        const own = (await tx.ownSessions?.list())?.find(value => value.seatId === seatId);
        if (own && (own.state === "ended" || own.state === "ending" && own.pullRequestMessageId !== request.messageId))
          throw new DomainError("INVALID_STATE", own.state === "ended" ? "这个会话已经结束了。" : "这个会话正在结束，发不进去了。");
        // New words to a Session put aside take it up again, in the transaction that saves them; a repeat does not get here.
        // What the service says by itself does not: its owner may have put it aside a moment ago.
        if (own?.state === "kept" && !along?.later) await takeUp(tx.ownSessions!, own, ownSessionsMaxOpen, this.deps.now());
      }
      if (await tx.sessionMessages?.getSessionMessage(request.messageId)) conflict();
      if (request.context && !await tx.getTaskRevision(request.context.taskId, request.context.taskRevisionId)) notFound("这个任务版本");
      if (mediaIds.length) await this.checkAttachments(tx, store, seat.currentSessionId, mediaIds);
      const at = this.deps.now();
      const row: SeatMessageRecord = { projectId, seatId, messageId: request.messageId, operationId: request.operationId,
        senderActorId: principal.actorId, senderOrigin: principal.origin ?? null, content: request.content,
        context: request.context ?? null, whenBusy: request.whenBusy, state: "held", delivery: null, sessionId: null, sessionMessageId: null, held: null,
        waitCode: null, orderedAt: at, version: 1, createdAt: at, updatedAt: at };
      await store.insertMessage(row);
      await store.attach(row.messageId, mediaIds);
      if (asked) { await asked(tx, seat); return { row, fresh: true }; }
      await along?.write(tx);
      if (along?.later) return { row, fresh: true };
      // Their own next words to a Session they stopped release that stop, with the saving of them. Words kept from before and
      // sent by the pump release nothing, and neither does a repeat.
      // Words that cannot be handed to the Session release nothing: the same check delivery makes, asked only where a gate is closed.
      const sessionId = seat.currentSessionId;
      if (sessionId && !await this.sessionBlock(tx, seat, messagesEnabled) && (await tx.recovery?.getRecoveryGate(sessionId))?.phase === "blocked" &&
        !await this.deps.authority(principal, projectId, sessionId, request.context?.taskId, tx))
        await releaseOwnStop(tx, principal, projectId, sessionId, at, randomUUID);
      return { row, fresh: true };
    });
    // The words are saved. A repeat of a saved request reports where they are, after any delivery of them still under way.
    if (!saved.fresh) {
      await this.inFlight.get(flightKey(saved.row))?.catch(() => undefined);
      const now = await this.stored(saved.row);
      // Saved with nothing said about them yet: the first request has not got to delivering. Deliver, so both get one answer.
      if (now.state !== "held" || now.held) return this.read(projectId, now);
    }
    // A failure from here on is not a failure to send the request: the words are kept and the pump tries again.
    return this.read(projectId, await this.inOrder(saved.row, principal).catch(error => {
      this.complain(saved.row, error);
      return this.stored(saved.row);
    }));
  }

  /** Refused before anything is saved: what is not there, and a picture for an engine that is known to take none. */
  private async checkAttachments(reader: Reader, store: SeatTransaction, sessionId: string | null, mediaIds: string[]) {
    const found = sessionId ? await store.media(sessionId, mediaIds) : [];
    if (found.length !== mediaIds.length) throw new DomainError("NOT_FOUND", sessionId ? "有一张图或一个文件不在现在这个会话里。重新加一次再发。"
      : "这个席位现在没有主会话，图和文件没有地方放。先给席位选一个主会话。");
    const gone = found.find(item => item.state !== "stored");
    if (gone) throw new DomainError("MEDIA_NOT_STORED", `「${gone.name}」已经不在了，这句没有送。重新加一次再发。`);
    if (found.some(item => item.kind === "image") && await this.takesImages(reader, sessionId) === false)
      throw new DomainError("IMAGE_INPUT_UNSUPPORTED", "这个会话的引擎看不了图，这句没有送。去掉图再发。");
  }

  /**
   * One sender's words to one seat go in the order said: send what still waits ahead, then these. Words sent together
   * therefore all leave at once; only words behind words that cannot go are kept, unless those are kept for what they carry.
   */
  private async inOrder(row: SeatMessageRecord, principal: Principal): Promise<SeatMessageRecord> {
    const lane = (await this.deps.uow.read(row.projectId, reader => seats(reader).heldMessages(row.seatId)))
      .filter(value => value.senderActorId === row.senderActorId);
    for (const ahead of lane.slice(0, Math.max(lane.findIndex(value => value.messageId === row.messageId), 0))) {
      const sent = await this.deliver(ahead, principal, ahead.whenBusy).catch(error => { this.complain(ahead, error); return null; });
      if (!sent || sent.state === "held" && !letsOthersPass(sent.held)) break;
    }
    return this.deliver(row, principal, row.whenBusy);
  }

  private deliver(row: SeatMessageRecord, principal: Principal | null, whenBusy: "interject" | "queue"): Promise<SeatMessageRecord> {
    const key = flightKey(row);
    const running = this.inFlight.get(key);
    if (running) return running;
    // Words said while the sentence before them is still on its way wait for it: taken together they would find the Session's
    // input taken and be queued instead of spoken into the Turn. A sentence that never answers holds nothing up for long.
    const lane = `${row.projectId}\u0000${row.seatId}\u0000${row.senderActorId}`;
    const ahead = this.lanes.get(lane);
    const next = (ahead ? within(ahead, AHEAD_WAIT_MS) : Promise.resolve())
      .then(() => this.attempt(row, principal, whenBusy)).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, next);
    const settled: Promise<void> = next.then(() => undefined, () => undefined)
      .then(() => { if (this.lanes.get(lane) === settled) this.lanes.delete(lane); });
    this.lanes.set(lane, settled);
    return next;
  }

  private async save(row: SeatMessageRecord, change: Partial<SeatMessageRecord>): Promise<SeatMessageRecord> {
    return this.transaction(row.projectId, async (_tx, store) => {
      const current = await store.message(row.messageId) ?? notFound("这句话");
      // Cancelled or moved meanwhile: what happened then stands.
      if (current.version !== row.version) return current;
      const next = { ...current, ...change, version: current.version + 1, updatedAt: this.deps.now() };
      await store.updateMessage(next, current.version);
      return next;
    });
  }
  /** As `hold`, for reasons that change with what stopped the Session while the code stays. */
  private keep(row: SeatMessageRecord, block: SeatBlock) {
    return row.held?.code === block.code && row.held.reason === block.reason && row.held.canRelease === block.canRelease && row.held.recovers === block.recovers && row.held.pausedFor === block.pausedFor &&
      row.held.actions.join() === block.actions.join()
      ? Promise.resolve(row)
      : this.save(row, { held: block, waitCode: null });
  }
  private hold(row: SeatMessageRecord, code: SeatHoldCode) {
    return row.held?.code === code ? Promise.resolve(row) : this.save(row, { held: seatBlock(code), waitCode: null });
  }

  private async stored(row: SeatMessageRecord): Promise<SeatMessageRecord> {
    return this.deps.uow.read(row.projectId, async reader => await seats(reader).message(row.messageId) ?? notFound("这句话"));
  }
  private forget(messageId: string) {
    this.refusals.delete(messageId);
    this.complaints.delete(messageId);
  }
  private complain(row: SeatMessageRecord, error: unknown) {
    const text = message(error);
    // Once per message and cause: the pump comes back every few seconds.
    if (this.complaints.get(row.messageId) === text) return;
    this.complaints.set(row.messageId, text);
    console.warn(`Seat message ${row.messageId} was not delivered: ${text}`);
  }

  private claim(row: SeatMessageRecord, sessionId: string, sessionMessageId: string, delivery: "posted" | "interjected",
    waitCode: SeatWaitCode | null): Claim {
    return async tx => {
      const store = tx.seats ?? unavailable();
      const current = await store.message(row.messageId), seat = await store.get(row.seatId);
      if (!current || current.state !== "held" || current.version !== row.version || seat?.currentSessionId !== sessionId) throw new SeatStale();
      await store.updateMessage({ ...current, state: "sent", delivery, sessionId, sessionMessageId, held: null, waitCode,
        version: current.version + 1, updatedAt: this.deps.now() }, current.version);
    };
  }

  /** Writes down what an interjection record says, in the Session it names. */
  private async settle(row: SeatMessageRecord, targetId: string,
    receipt: Pick<DirectInputReceipt, "state" | "sessionId" | "queuedMessageId">): Promise<SeatMessageRecord> {
    const refused = receipt.state === "rejected" && !receipt.queuedMessageId;
    const next = await this.transaction(row.projectId, async (_tx, store) => {
      const current = await store.message(row.messageId) ?? notFound("这句话");
      // Moved to a successor or withdrawn meanwhile: what happened then stands.
      if (current.state === "cancelled" || (current.sessionMessageId ?? current.messageId) !== targetId) return current;
      // Accepted, or its outcome is not known yet: either way it must not be sent a second time.
      const change: Partial<SeatMessageRecord> = refused
        // Refused before anything ran. That ID is used up, so the words wait under another one.
        ? { state: "held", delivery: null, sessionId: null, sessionMessageId: randomUUID(), held: null, waitCode: null }
        : { state: "sent", delivery: receipt.queuedMessageId ? "posted" : "interjected", sessionId: receipt.sessionId,
            sessionMessageId: receipt.queuedMessageId ?? targetId, held: null, waitCode: receipt.queuedMessageId ? "SESSION_BUSY" : null };
      const saved = { ...current, ...change, version: current.version + 1, updatedAt: this.deps.now() };
      if (refused) await store.carryAttachments(targetId, saved.sessionMessageId!,
        (await store.get(row.seatId))?.currentSessionId ?? receipt.sessionId);
      await store.updateMessage(saved, current.version);
      return saved;
    });
    if (refused && next.state === "held") throw new SeatStale();
    if (next.state === "sent") this.forget(next.messageId);
    return next;
  }

  private async attempt(input: SeatMessageRecord, principal: Principal | null, whenBusy: "interject" | "queue"): Promise<SeatMessageRecord> {
    // The seat or the words changed between reading and delivering: read again. A third change waits for the pump.
    for (let tries = 0; tries < 3; tries++) {
      try { return await this.once(input, principal, whenBusy); }
      catch (error) { if (!(error instanceof SeatStale)) throw error; }
    }
    return this.stored(input);
  }

  private async once(input: SeatMessageRecord, principal: Principal | null, whenBusy: "interject" | "queue"): Promise<SeatMessageRecord> {
    const { projectId } = input;
    const config = await this.deps.grants(projectId);
    const facts = await this.deps.uow.read(projectId, async reader => {
      const store = seats(reader);
      const row = await store.message(input.messageId) ?? notFound("这句话");
      const seat = await store.get(row.seatId) ?? notFound("这个席位");
      // Words of one sender to one seat keep their order.
      const queue = (await store.heldMessages(row.seatId)).filter(value => value.senderActorId === row.senderActorId &&
        (value.messageId === row.messageId || !letsOthersPass(value.held)));
      const earlier = queue.findIndex(value => value.messageId === row.messageId) > 0;
      const block = await this.sessionBlock(reader, seat, config.messagesEnabled);
      const sessionId = seat.currentSessionId;
      const targetId = row.sessionMessageId ?? row.messageId;
      const posted = await reader.sessionMessages?.getSessionMessage(targetId);
      const session = sessionId ? await reader.getRuntimeSession(sessionId) : null;
      const stopped = !block && sessionId ? await this.stopped(reader, sessionId) : null;
      const attachments = await store.attachments(targetId);
      return { row, sessionId, targetId, block, stopped, earlier, attachments,
        unsendable: attachments.length ? attachmentBlock(attachments, await this.takesImages(reader, sessionId)) : null, busy: sessionId ? await store.busy(sessionId) : false,
        postedTo: posted?.target.kind === "owned" && posted.senderActorId === row.senderActorId && posted.content === row.content
          ? posted.target.sessionId : null,
        changes: [await reader.team?.version() ?? null, session?.state ?? null, session?.version ?? null,
          session ? await reader.countLiveSessionsForRole?.(session.roleId) ?? null : null] };
    });
    const { row, sessionId, targetId } = facts;
    if (row.state !== "held") { this.forget(row.messageId); return row; }
    // Words of an identity limited to some Sessions, for a seat with none: say now what would keep them from ever going.
    if (!sessionId && await this.restricted(row, principal)) return this.keep(row, noSessionForRestricted());
    // Posted before the service could record it.
    if (facts.postedTo) return this.save(row, { state: "sent", delivery: "posted", sessionId: facts.postedTo,
      sessionMessageId: targetId, held: null, waitCode: null });
    if (facts.earlier) return this.hold(row, "EARLIER_MESSAGE_HELD");
    if (facts.block || !sessionId) return this.hold(row, facts.block ?? "SEAT_NO_SESSION");
    const sender = principal ?? await this.senderPrincipal(row, sessionId, config.hubGrant);
    if (!sender || !mayAccessSession(sender, projectId, sessionId)) return this.hold(row, "SENDER_UNAVAILABLE");
    if (facts.unsendable) return this.keep(row, facts.unsendable);

    let waitCode: SeatWaitCode | null = facts.busy ? "SESSION_BUSY" : null;
    const direct = this.deps.directInput;
    // Words that already moved once have their own message ID; an interjection keeps the original one, so they queue.
    const mayJoin = facts.busy && !!direct && whenBusy === "interject" && targetId === row.messageId;
    if (facts.stopped && !mayJoin) return this.keep(row, facts.stopped);

    const fingerprint = createHash("sha256").update(JSON.stringify([await this.deps.revision(projectId), sessionId,
      sender.actorId, sender.origin ?? null, ...facts.changes])).digest("hex");
    const last = this.refusals.get(row.messageId), before = last?.fingerprint === fingerprint ? last : undefined;
    // The pump only; a person sending, or a change it can see, asks again at once.
    if (!principal && before && Date.now() < before.notBefore) return row;
    let commands = before?.commands ?? 0;
    const refuse = async (code: string, fromCommand = false) => {
      const tries = (before?.tries ?? 0) + 1;
      // The check passed and the command did not: a repeat of that operation would only replay the refusal.
      const added = fromCommand && !REFUSED_FOR_GOOD.has(code);
      this.refusals.set(row.messageId, { fingerprint, tries, commands: commands + (added ? 1 : 0),
        notBefore: Date.now() + Math.min(3000 * 2 ** (tries - 1), added ? MAX_COMMAND_BACKOFF_MS : MAX_BACKOFF_MS) });
      return this.hold(row, await this.holdCode(row, projectId, sessionId, code));
    };
    const problem = await this.deps.authority(sender, projectId, sessionId, row.context?.taskId);
    if (problem) return refuse(problem.code);

    if (mayJoin && direct) {
      // Someone else's input takes the Session for a moment only: ask again rather than queue for it.
      let capability = await direct.capability(sender, projectId, sessionId, row.context ?? undefined);
      for (let tries = 0; capability.reasonCode === "SESSION_INPUT_BUSY" && tries < INPUT_BUSY_TRIES; tries++) {
        await pause(INPUT_BUSY_PAUSE_MS);
        capability = await direct.capability(sender, projectId, sessionId, row.context ?? undefined);
      }
      if (capability.available && capability.mode === "steer") {
        const command = { inputId: targetId, operationId: row.operationId, content: row.content,
          ...(row.context ? { context: row.context } : {}), expectedTurnId: capability.expectedTurnId,
          ...(facts.attachments.length ? { attachmentIds: facts.attachments.map(item => item.id) } : {}) };
        const claim = this.claim(row, sessionId, targetId, "interjected", null);
        // A second try only for an input that was reserved and then proved unsent.
        for (let tries = 0; ; tries++) {
          let sending = false, receipt: DirectInputReceipt;
          try { receipt = await direct.submit(sender, projectId, sessionId, command, { claim, sending: () => { sending = true; } }); }
          catch (error) {
            if (error instanceof SeatStale) throw error;
            // Nothing was reserved, so nothing was sent: queue it below.
            if ((await this.stored(row)).state !== "sent") {
              if (!(error instanceof DomainError)) throw error;
              if (error.code !== "SESSION_INPUT_BUSY" || tries >= INPUT_BUSY_TRIES) break;
              await pause(INPUT_BUSY_PAUSE_MS);
              continue;
            }
            // Proof that nothing left: thrown before the native call, or the adapter refused before writing.
            const busy = error instanceof DomainError && error.code === "SESSION_INPUT_BUSY";
            if (sending && !busy) {
              // It may have arrived. It stays counted as sent, and is shown as unconfirmed until its record says more.
              this.complain(row, error);
              return this.stored(row);
            }
            if (busy && !tries) continue;
            await direct.abandon(projectId, targetId, `Not sent: ${message(error)}`.slice(0, 500));
            return this.settle(row, targetId, { state: "rejected", sessionId });
          }
          return this.settle(row, targetId, receipt);
        }
      } else if (capability.reasonCode === "NATIVE_STEER_UNAVAILABLE" || capability.reasonCode === "NATIVE_UNAVAILABLE") waitCode = "STEER_UNSUPPORTED";
      else if (capability.reasonCode === "DIRECT_GRANT_MISSING" || capability.reasonCode === "DIRECT_STEER_DISABLED") waitCode = "STEER_NOT_GRANTED";
      else if (capability.reasonCode === "PROVIDER_HELD") waitCode = "PROVIDER_HELD";
    }
    // It could not join the running Turn, and no new Turn starts until the Session has recovered.
    if (facts.stopped) return this.keep(row, facts.stopped);
    const operation = (number: number) => operationFor(projectId, targetId, sessionId, fingerprint, String(number));
    // The count of refused operations is lost with the process: step over those already on record, so that an old refusal is
    // never replayed and waited for again.
    commands = await this.deps.uow.read(projectId, async reader => {
      for (let number = commands; ; number++) {
        const prior = (await reader.getOperation(operation(number)))?.result;
        if (prior?.status !== "rejected" || REFUSED_FOR_GOOD.has(prior.code)) return number;
      }
    });
    let result: CommandResult;
    try {
      result = await this.deps.execute(sender, { type: "session.message.post", projectId,
        operationId: operation(commands), messageId: targetId,
        target: { kind: "owned", sessionId }, content: row.content, ...(row.context ? { context: row.context } : {}) },
      this.claim(row, sessionId, targetId, "posted", waitCode));
    } catch (error) {
      if (error instanceof DomainError && error.code === "FORBIDDEN") return refuse(error.code);
      throw error;
    }
    if (result.status === "applied") {
      this.forget(row.messageId);
      this.deps.posted();
      return this.stored(row);
    }
    // An interjection with this ID is already on record, wherever it went: the record says what happened to the words.
    if (result.code === "INPUT_ID_IS_DIRECT_INPUT" && direct)
      return this.settle(row, targetId, await direct.get(sender, projectId, targetId));
    return refuse(result.code, true);
  }

  /** Says what the refusal was about; one that fits none of these says so instead of blaming the team's rules. */
  private async holdCode(row: SeatMessageRecord, projectId: string, sessionId: string, code: string): Promise<SeatHoldCode> {
    if (code === "COMMUNICATION_TASK_REQUIRED") return "MESSAGE_ROUTE_DENIED";
    if (code === "TASK_REVISION_MISMATCH" || code === "CONTEXT_NOT_FOUND") return "TASK_MISMATCH";
    if (code === "INVALID_REVIEW_NOMINATION") return "REVIEW_NOMINATION_INVALID";
    if (code === "ALREADY_EXISTS") return "MESSAGE_ID_TAKEN";
    if (code === "FORBIDDEN") return "SENDER_UNAVAILABLE";
    if (code === "SESSION_NOT_READY") return "SESSION_STATE_UNKNOWN";
    if (code === "MESSAGE_GRANT_MISSING" || code === "SESSION_BINDING_CHANGED")
      return await this.deps.signer(projectId, sessionId) ? "MESSAGE_GRANT_MISSING" : "RECIPIENT_UNIDENTIFIED";
    this.complain(row, new Error(`refused with ${code}`));
    return "DELIVERY_REFUSED";
  }

  /** Whether the sender may only enter some Sessions: by the request's identity, or else by every configured one. */
  private async restricted(row: SeatMessageRecord, principal: Principal | null): Promise<boolean> {
    if (principal) return !!principal.sessionIds?.length;
    if (row.senderOrigin === "hub") return false;
    const entries = (await this.deps.identities()).filter(entry => entry.actorId === row.senderActorId && entry.projectIds.includes(row.projectId))
      .map(principalFromAuthEntry).filter(entry => hasPermission(entry, row.projectId, "session"));
    return entries.length > 0 && entries.every(entry => !!entry.sessionIds?.length);
  }

  /** Who held words are sent as later: the sender's identity as it is configured now, never a copy of an old right. */
  private async senderPrincipal(row: SeatMessageRecord, sessionId: string, hubGrant: (actorId: string, sessionId: string) => boolean): Promise<Principal | null> {
    if (row.senderOrigin === "hub") return hubGrant(row.senderActorId, sessionId)
      ? { actorId: row.senderActorId, origin: "hub", projectIds: [row.projectId], permissions: ["session"] } : null;
    const entries = (await this.deps.identities()).filter(entry => entry.actorId === row.senderActorId && entry.projectIds.includes(row.projectId))
      .map(principalFromAuthEntry);
    return entries.find(entry => hasPermission(entry, row.projectId, "session") && mayAccessSession(entry, row.projectId, sessionId)) ?? null;
  }

  /** Sends whatever can go now. Run by the pump, and right after a seat changes its Session. */
  async deliverHeld(projectId: string): Promise<void> {
    if (!this.deps.canWrite()) return;
    await this.settleRefused(projectId);
    const held = await this.deps.uow.read(projectId, reader => seats(reader).heldMessages(null));
    const stopped = new Set<string>(), queued = new Set<string>();
    for (const row of held) {
      const lane = `${row.seatId}\u0000${row.senderActorId}`;
      // One that cannot be delivered holds up its own lane and nothing else.
      try {
        if (stopped.has(lane)) {
          if (!row.held) await this.hold(row, "EARLIER_MESSAGE_HELD");
        } else {
          // As it was said: an interjection still joins the Turn now running, unless an earlier sentence of this lane had to queue.
          const sent = await this.deliver(row, null, queued.has(lane) ? "queue" : row.whenBusy);
          if (sent.state === "held") { if (!letsOthersPass(sent.held)) stopped.add(lane); }
          else if (sent.delivery === "posted") queued.add(lane);
        }
      } catch (error) {
        stopped.add(lane);
        this.complain(row, error);
      }
    }
  }
  /** An interjection refused on record before the seat could write it down: its words go back to waiting, or are where the
   * refusal queued them. One whose outcome is unknown is left alone. */
  private async settleRefused(projectId: string): Promise<void> {
    const rows = await this.deps.uow.read(projectId, async reader => {
      const store = seats(reader), found: Array<{ row: SeatMessageRecord; queued: boolean }> = [];
      for (const row of await store.unconfirmedInterjections(null)) {
        const input = await store.interjection(row.sessionId!, row.sessionMessageId!);
        if (input?.state === "rejected") found.push({ row, queued: input.queued });
      }
      return found;
    });
    for (const { row, queued } of rows) {
      try {
        await this.settle(row, row.sessionMessageId!,
          { state: "rejected", sessionId: row.sessionId!, ...(queued ? { queuedMessageId: row.sessionMessageId! } : {}) });
      } catch (error) { if (!(error instanceof SeatStale)) this.complain(row, error); }
    }
  }
  /** Delivery after a change that is already saved: its failure must not read as the change's. */
  private async deliverAfter(projectId: string): Promise<void> {
    await this.deliverHeld(projectId).catch(error => console.warn(`Held seat messages were not delivered: ${message(error)}`));
  }

  /** Who reads the words themselves: whoever said them, and whoever may enter the Session they went to, or would go to now. */
  private mayRead(principal: Principal, row: SeatMessageRecord, seat: SeatRecord): boolean {
    if (row.senderActorId === principal.actorId) return true;
    const sessionId = row.state === "sent" ? row.sessionId : seat.currentSessionId;
    return sessionId ? mayAccessSession(principal, row.projectId, sessionId)
      : hasPermission(principal, row.projectId, "session") && !principal.sessionIds?.length;
  }
  private async views(principal: Principal, projectId: string, seatId: string,
    rows: (store: SeatReader) => Promise<SeatMessageRecord[]>): Promise<SeatMessage[]> {
    this.requireMember(principal, projectId);
    return this.deps.uow.read(projectId, async reader => {
      const seat = await seats(reader).get(seatId) ?? notFound("这个席位");
      const result: SeatMessage[] = [];
      for (const row of await rows(seats(reader))) if (this.mayRead(principal, row, seat)) result.push(await this.view(reader, row));
      return result;
    });
  }
  async held(principal: Principal, projectId: string, seatId: string): Promise<SeatMessage[]> {
    return this.views(principal, projectId, seatId, store => store.heldMessages(seatId));
  }
  /** Interjections nothing has confirmed. A Session's timeline shows only accepted ones, so these are read from here. */
  async unconfirmed(principal: Principal, projectId: string, seatId: string): Promise<SeatMessage[]> {
    // One still being delivered is on its way, not unconfirmed.
    return (await this.views(principal, projectId, seatId, store => store.unconfirmedInterjections(seatId)))
      .filter(message => message.unconfirmed);
  }
  async message(principal: Principal, projectId: string, seatId: string, messageId: string): Promise<SeatMessage> {
    this.requireMember(principal, projectId);
    return this.deps.uow.read(projectId, async reader => {
      const row = await seats(reader).message(messageId);
      if (!row || row.seatId !== seatId) return notFound("这句话");
      const seat = await seats(reader).get(seatId) ?? notFound("这个席位");
      if (!this.mayRead(principal, row, seat)) throw new DomainError("FORBIDDEN", "这个身份无权读这句话。");
      return this.view(reader, row);
    });
  }

  async cancel(principal: Principal, projectId: string, seatId: string, messageId: string,
    request: { expectedVersion: number }): Promise<SeatMessage> {
    this.requireWrite();
    const row = await this.transaction(projectId, async (_tx, store) => {
      const current = await store.message(messageId);
      if (!current || current.seatId !== seatId) return notFound("这句话");
      if (current.senderActorId !== principal.actorId || !hasPermission(principal, projectId, "session"))
        throw new DomainError("FORBIDDEN", "只有发话人可以撤回还没送出的话。");
      if (current.state === "cancelled") return current;
      // A delivery under way claims the row in its own transaction, so whichever commits first stands.
      if (current.state !== "held")
        throw new DomainError("SEAT_MESSAGE_NOT_HELD", "这句话已经送进会话，不能在席位这里撤回。");
      if (current.version !== request.expectedVersion) throw new DomainError("VERSION_CONFLICT", "message changed", current.version);
      const next: SeatMessageRecord = { ...current, state: "cancelled", held: null, version: current.version + 1, updatedAt: this.deps.now() };
      await store.updateMessage(next, current.version);
      return next;
    });
    this.forget(messageId);
    await this.deliverAfter(projectId);
    return this.read(projectId, row);
  }

  /** The Task work of one tenure, so the client can fold its Turns into cards. */
  async work(principal: Principal, projectId: string, seatId: string, query: { seq?: number | undefined; cursor?: string | undefined; limit: number }): Promise<SeatWorkPage> {
    this.requireMember(principal, projectId);
    return this.deps.uow.read(projectId, async reader => {
      const store = seats(reader), seat = await store.get(seatId) ?? notFound("这个席位");
      const seq = query.seq ?? seat.currentSeq;
      if (!seq) return { items: [], nextCursor: null };
      const rows = await store.tenures(seatId, seq + 2, 2);
      const tenure = rows.find(value => value.seq === seq) ?? notFound("这一段任期");
      const next = rows.find(value => value.seq === seq + 1);
      const items = await store.work(tenure.sessionId, seq === 1 ? tenure.freeFrom : tenure.startedAt, next?.startedAt ?? null, query.cursor ?? null, query.limit + 1);
      const shown = items.slice(0, query.limit), last = shown.at(-1);
      return { items: shown, nextCursor: items.length > query.limit && last ? `${last.at}|${last.id}` : null };
    });
  }

  private async planFrom(store: SeatReader): Promise<SeatPlan> {
    const history = await this.teamHistory(store), current = history.at(-1);
    const unreadableTeam = history.flatMap(revision => revision.unreadable ? [{ version: revision.version, part: revision.unreadable }] : []);
    const existing = await store.list(), mains = new Map<string, string>();
    for (const seat of existing) if (seat.currentSessionId) mains.set(seat.currentSessionId, seat.name);
    const entries: SeatPlanEntry[] = [];
    for (const member of current?.spec?.members ?? []) {
      const tenures: SeatPlanEntry["tenures"] = [];
      for (const revision of history) {
        const at = revision.spec?.members.find(value => value.name === member.name);
        if (at?.sessionId && at.roleId === member.roleId && tenures.at(-1)?.sessionId !== at.sessionId)
          tenures.push({ sessionId: at.sessionId, startedAt: revision.at, by: revision.actorId, reason: revision.reason, teamVersion: revision.version });
      }
      const registered = existing.find(seat => seat.name === member.name), last = tenures.at(-1)?.sessionId;
      let status: SeatPlanEntry["status"] = registered ? "registered" : "new", problem: string | null = null;
      if (registered && (registered.roleId !== member.roleId || last && registered.currentSessionId !== last)) {
        status = "conflict";
        problem = "已登记的席位和团队设置不一致（职责或主会话不同）。";
      } else if (!registered && last) {
        const holder = mains.get(last);
        if (holder) { status = "conflict"; problem = `这个会话已经是席位 ${holder} 的主会话。`; }
        else mains.set(last, member.name);
      }
      entries.push({ name: member.name, roleId: member.roleId, tenures, status, problem });
    }
    const unseatedSessions = (await store.liveSessions()).filter(session => session.state === "ready" && !mains.has(session.sessionId));
    const teamVersion = current?.version ?? null;
    const gaps = unreadableTeam.length ? { unreadableTeam } : {};
    return { teamVersion, seats: entries, unseatedSessions, ...gaps,
      hash: createHash("sha256").update(JSON.stringify({ teamVersion, seats: entries, ...gaps })).digest("hex") };
  }
  async plan(principal: Principal, projectId: string): Promise<SeatPlan> {
    this.requireManage(principal, projectId);
    return this.deps.uow.read(projectId, reader => this.planFrom(seats(reader)));
  }
  /** Registers the previewed new seats with their past from team history. Nothing moves: they start where the team already is. */
  async apply(principal: Principal, projectId: string, request: { operationId: string; hash: string }): Promise<SeatPlan> {
    this.requireManage(principal, projectId);
    await this.transaction(projectId, async (_tx, store) => {
      if (await store.byOperation(request.operationId)) return;
      const plan = await this.planFrom(store);
      if (plan.hash !== request.hash) throw new DomainError("SEAT_PLAN_CHANGED", "预览之后团队或席位变了，请重新预览。");
      let first = true;
      for (const entry of plan.seats) {
        if (entry.status !== "new") continue;
        const seatId = randomUUID(), operationId = first ? request.operationId : randomUUID();
        first = false;
        await store.insert({ projectId, seatId, roleId: entry.roleId, name: entry.name, currentSeq: 0, currentSessionId: null,
          operationId, createdReason: null, createdBy: principal.actorId,
          createdAt: this.deps.now() });
        for (const [index, tenure] of entry.tenures.entries()) await store.appendHistory({ seatId, sessionId: tenure.sessionId,
          at: tenure.startedAt, actorId: tenure.by, reason: tenure.reason, source: "history", teamVersion: tenure.teamVersion,
          operationId, missingGrants: [] }, index === entry.tenures.length - 1);
      }
    });
    return this.plan(principal, projectId);
  }
}
