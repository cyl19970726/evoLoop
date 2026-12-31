import { createHash } from "node:crypto";
import type { CommandResult, Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { OwnSessionHelper } from "@evoloop/contracts/own-sessions";
import { isOwnSessionScope, type OwnSessionReader, type OwnSessionRecord, type OwnSessionStore } from "@evoloop/contracts/own-session-store";
import type { Reader, Transaction, UnitOfWork } from "@evoloop/contracts/ports";
import type { RuntimeHelper } from "@evoloop/contracts/runtime";
import { fixedId } from "../task-attention/recheck.js";

/**
 * An own Session whose helpers are all over goes on by itself (docs/architecture/own-sessions.md, 帮手都停了接着说). The engine puts what each
 * answered into the Session's Thread and begins no Turn for it, so whatever the Session said it would do with that is never done. The service says one
 * thing in the Session then, as an ordinary message whose sender is the owner, for whom alone the Session works; that it is not the owner's own words
 * is told by its two IDs, and everything that shows it or hands it on asks `saidForHelpers`.
 */
export const saidForHelpers = (message: { projectId: string; id: string; operationId: string }) => message.operationId === fixedId("own-helpers-said", message.projectId, message.id);
/** How the two IDs are made is no secret, and whoever posts a message picks both: only the service itself may send such a pair. */
export function refuseSaidForHelpers(message: { projectId: string; messageId: string; operationId: string }): void {
  // A UUID may come in capitals; the database gives it back without.
  const [projectId, id, operationId] = [message.projectId, message.messageId, message.operationId].map(one => one.toLowerCase()) as [string, string, string];
  if (saidForHelpers({ projectId, id, operationId })) throw new DomainError("INVALID_REQUEST", "这两个号是服务自己说话用的，换一对再发。");
}
/** How often in a row it goes on by itself; then it waits until the owner says something. */
export const GOES_ON = 5;
/** The engine puts what a helper answered into the Thread right after it says that the helper is over: a Turn begun at once might come before that. */
const HANDED_MS = 500;
const NAMED = 60, WHY = 160, LISTED = 20;

/** As clients are shown them. */
export const helperShown = (one: RuntimeHelper): OwnSessionHelper => ({ id: one.id, asked: one.asked, state: one.state, startedAt: new Date(one.startedAt).toISOString(),
  endedAt: one.endedAt === null ? null : new Date(one.endedAt).toISOString(), ...one.problem ? { problem: one.problem } : {},
  ...one.runs ? { runs: { command: one.runs.command, startedAt: new Date(one.runs.startedAt).toISOString() } } : {} });

/** Those whose end its model has not had before it, once all are over; null while one is at work, when there are none, and when one of them was told to stop: whoever did that did not ask for more. */
export function toTell(helpers: readonly RuntimeHelper[]): RuntimeHelper[] | null {
  const unread = helpers.filter(one => one.unread);
  return unread.length && helpers.every(one => one.state !== "working") && !unread.some(one => one.rested) ? unread : null;
}
const whichOf = (helpers: readonly RuntimeHelper[]) => createHash("sha256").update(JSON.stringify(helpers.map(one => [one.id, one.startedAt]).sort())).digest("hex");
const short = (text: string, most: number) => { const line = text.replace(/\s+/gu, " ").trim(); return line.length > most ? `${line.slice(0, most)}…` : line; };
/** `last`: it does not go on by itself after this one. */
export function helpersText(helpers: readonly RuntimeHelper[], last: boolean): string {
  const how = (one: RuntimeHelper) => one.state === "done" ? "交了" : one.state === "failed" ? "没办成" : "中途停了，没做完";
  const lines = helpers.slice(0, LISTED).map((one, index) => `${index + 1}. ${how(one)}${one.asked ? `：${short(one.asked, NAMED)}` : ""}${one.problem ? `（原因：${short(one.problem, WHY)}）` : ""}`);
  const missed = helpers.filter(one => one.state !== "done").length;
  return [`你开的帮手都停下来了，${helpers.length} 个${missed ? `里 ${helpers.length - missed} 个交了、${missed} 个没做成` : "都交了"}。`, ...lines, ...helpers.length > LISTED ? [`还有 ${helpers.length - LISTED} 个没列。`] : [],
    "接着做使用者前面要你做的，把结果说给他；他没要的不加。帮手自己说没办成的，也算没办成。",
    ...missed ? ["没成的直说是哪个、差什么，不要说成都成了。"] : [],
    ...last ? [`你已经连着 ${GOES_ON} 次自己接着做了，到头了。这一轮别再开帮手，说清做到哪、还剩什么，然后停下等他回话。`] : []].join("\n");
}

export interface HelpersDoneDeps {
  uow: UnitOfWork;
  helpers(sessionId: string): RuntimeHelper[];
  /** Also a helper's own helpers. */
  atWork(sessionId: string): boolean;
  principal(record: OwnSessionRecord): Promise<Principal | null>;
  /** `guard` runs in the transaction that writes the message; what it throws leaves nothing written. */
  post(principal: Principal, command: Record<string, unknown>, guard: (tx: Transaction) => Promise<void>): Promise<CommandResult>;
  nudge(): void;
}
const SPOKEN = "OWNER_SPOKE: 他又说了话，由那一句接着做，这一句不送了。";
/**
 * One of these that still waits (the engine was away, the account paused) when the owner's own words wait behind it: those have what the helpers
 * answered before them, so it is withdrawn, or it would begin a Turn before theirs. Asked when it is due to go; says whether it was.
 */
export async function withdrawnForWords(uow: UnitOfWork, { projectId, id }: { projectId: string; id: string }, now: () => string): Promise<boolean> {
  return uow.transaction(projectId, async tx => {
    const item = await tx.sessionMessages?.getSessionMessage(id);
    if (item?.state !== "queued" || item.target.kind !== "owned" || !saidForHelpers(item)) return false;
    const { sessionId } = item.target, scope = (await tx.getRuntimeSession(sessionId))?.authorizationScope;
    const records = tx.ownSessions as OwnSessionStore, record = isOwnSessionScope(scope) ? await records.get(scope!.slice("own-session:".length)) : null;
    if (!record || !(await records.unsent(record.seatId, sessionId)).some(words => words.sessionMessageId !== id)) return false;
    await tx.sessionMessages!.updateSessionMessage({ ...item, state: "cancelled", blockedReason: SPOKEN, version: item.version + 1, updatedAt: now() }, item.version);
    return true;
  });
}

/** Not written: `for good` when nothing will change that for these helpers. */
class NotNow extends Error { constructor(readonly forGood: boolean) { super("a Session does not go on by itself now"); } }

export class HelpersDone {
  /** The helpers each Session was told of, or is not to be. In memory, as they are themselves. */
  private readonly settled = new Map<string, string>();
  constructor(private readonly deps: HelpersDoneDeps) {}

  /** Looks whether this one is to go on now. */
  async look(record: OwnSessionRecord): Promise<void> {
    const { projectId, sessionId } = record, helpers = toTell(this.deps.helpers(sessionId));
    if (!helpers || this.deps.atWork(sessionId) || helpers.some(one => Date.now() - one.endedAt! < HANDED_MS)) return;
    const which = whichOf(helpers);
    if (this.settled.get(sessionId) === which) return;
    const principal = await this.deps.principal(record);
    if (!principal) return;
    try {
      const before = await this.deps.uow.read(projectId, reader => this.mayGoOn(reader, record));
      const messageId = fixedId("own-helpers", projectId, sessionId, which);
      const result = await this.deps.post(principal, { type: "session.message.post", projectId, operationId: fixedId("own-helpers-said", projectId, messageId), messageId,
        target: { kind: "owned", sessionId }, content: helpersText(helpers, before === GOES_ON - 1) },
        // The owner may have said something, or pressed stop, since that was read.
        async tx => { if (await this.mayGoOn(tx, record) !== before) throw new NotNow(false); });
      if (result.status === "rejected") console.warn(`An own Session could not go on after its helpers: ${result.code}`);
      this.settled.set(sessionId, which);
      this.deps.nudge();
    } catch (error) {
      if (!(error instanceof NotNow)) throw error;
      if (error.forGood) this.settled.set(sessionId, which);
    }
  }

  /** Its helpers are over, and whether it goes on for that is not settled yet. */
  due({ sessionId }: OwnSessionRecord): boolean { const helpers = toTell(this.deps.helpers(sessionId)); return !!helpers && this.settled.get(sessionId) !== whichOf(helpers); }
  /** The owner had its helpers stopped when they had just ended: that is not a wish for more. */
  leave(sessionId: string): void { const helpers = toTell(this.deps.helpers(sessionId)); if (helpers) this.settled.set(sessionId, whichOf(helpers)); }

  /** How often it went on by itself since the owner last said something; throws when it may not now. */
  private async mayGoOn(reader: Reader, { id, seatId, sessionId, createdAt }: OwnSessionRecord): Promise<number> {
    const records = reader.ownSessions as OwnSessionStore, now = await records.get(id), session = await reader.getRuntimeSession(sessionId);
    const gate = await reader.recovery?.getRecoveryGate(sessionId) ?? null;
    if (now?.state !== "open" || now.sessionId !== sessionId || now.pullRequestMessageId || session?.state !== "ready" || gate && gate.phase !== "open") throw new NotNow(false);
    // Words on their way have what the helpers answered before them: they are what goes on. And so has a Turn that is under way, unless it is over before it could.
    if ((await records.unfinishedTurns(sessionId)).length || (await records.unsent(seatId, sessionId)).length) throw new NotNow(false);
    const [turn] = await records.turnsSince(sessionId, createdAt);
    if (turn?.state !== "completed" || turn.stopped) throw new NotNow(true);
    const count = await this.count(records, seatId, sessionId);
    if (count >= GOES_ON) throw new NotNow(true);
    return count;
  }
  private async count(records: OwnSessionReader, seatId: string, sessionId: string): Promise<number> {
    return (await records.messagesSince(sessionId, await records.lastSaid(seatId), 50)).filter(saidForHelpers).length;
  }
}
