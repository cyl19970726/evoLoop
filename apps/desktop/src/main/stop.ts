/**
 * Stopping what a Session is doing now. The Turn that answers saved words is interrupted through those words (`session.message.interrupt`), which
 * needs their processing record as it is at this moment: read here, so the page asks with the Session alone. A Task's run is stopped as a run.
 */
import { randomUUID } from "node:crypto";
import type { CommandResult } from "@evoloop/contracts";
import type { SessionMessageProcessing, SessionMessageRecord } from "@evoloop/contracts/session-messages";
import type { WorkBoardSnapshot } from "@evoloop/contracts/work-board";
import { projectPath, ServiceError, type Api } from "./api";

const reason = "使用者在客户端按了停下";
/** A message in one of these states may still be on its way to a Turn. */
const coming = new Set<SessionMessageRecord["state"]>(["queued", "processing"]);
type Listed = Pick<SessionMessageRecord, "id" | "state"> & { processing?: SessionMessageProcessing | null };

export interface StopTiming { waitMs?: number; everyMs?: number }
/** `turnId`: the Turn asked to stop, null when none could be told. `runId`: a Task's run was stopped, and this is it. */
export interface Stopped { turnId: string | null; runId?: string }

const ended = () => new ServiceError(409, "TURN_ENDED", "那一轮已经结束了。");
const notBegun = () => new ServiceError(409, "TURN_NOT_STARTED", "它还没开始，停不了。等一下再按。");

const codeOf = (error: unknown): string | null => error instanceof ServiceError ? error.code : null;

/** The service interrupts a thing once: asked already, from here or elsewhere, is as good as asked. */
async function command(api: Api, projectId: string, body: Record<string, unknown>): Promise<void> {
  try {
    const result = await api.write<CommandResult>("/api/commands", { ...body, projectId, operationId: randomUUID(), reason });
    if (result.status === "rejected") throw new ServiceError(409, result.code, result.message);
  } catch (error) { if (codeOf(error) !== "INTERRUPT_ALREADY_REQUESTED") throw error; }
}
async function stopRun(api: Api, projectId: string, runId: string): Promise<Stopped> {
  await command(api, projectId, { type: "runtime.run.interrupt", runId });
  return { turnId: null, runId };
}
/** Asks the Turn that answers these words to stop, by their record as it is at this moment, and says which Turn that is. */
async function stopWords(api: Api, projectId: string, sessionId: string, messageId: string): Promise<Stopped> {
  for (let moved = 0;;) {
    const { message, processing } = await api.read<{ message: SessionMessageRecord; processing: SessionMessageProcessing | null }>(projectPath(projectId, `/session-messages/${messageId}`));
    const turnId = processing?.nativeTurnId;
    if (processing && processing.state !== "running" && processing.state !== "dispatching") throw ended();
    if (!turnId) throw notBegun();
    if (processing.interruptOperationId) return { turnId };
    try {
      await command(api, projectId, { type: "session.message.interrupt", messageId: message.id, sessionId, processingId: processing.id, nativeTurnId: turnId,
        expectedMessageVersion: message.version, expectedProcessingVersion: processing.version });
      return { turnId };
    } catch (error) { if (codeOf(error) !== "VERSION_CONFLICT" || ++moved > 3) throw error; }
  }
}

/**
 * `turnId`: the Turn asked to stop; null when nothing was being answered. Throws when it could not be asked. `seen` is the Turn the person was
 * looking at: another one that has begun since is not stopped in its place.
 */
export async function stopTurn(api: Api, projectId: string, sessionId: string, runId: string | undefined, seen?: string, { waitMs = 15_000, everyMs = 200 }: StopTiming = {}): Promise<Stopped> {
  if (runId) return stopRun(api, projectId, runId);
  const until = Date.now() + waitMs;
  for (;;) {
    const { items } = await api.read<{ items: Listed[] }>(projectPath(projectId, `/session-work/${encodeURIComponent(`owned:${sessionId}`)}/messages?limit=20`));
    const its = seen && items.find(item => item.processing?.nativeTurnId === seen)?.processing;
    if (its && its.state !== "running" && its.state !== "dispatching") throw ended();
    const running = items.find(item => item.processing?.state === "running" && item.processing.nativeTurnId);
    if (running) {
      if (seen && running.processing!.nativeTurnId !== seen) throw ended();
      return stopWords(api, projectId, sessionId, running.id);
    }
    if (!items.some(item => coming.has(item.state))) return { turnId: null };
    // Sent a moment ago and no Turn yet: it is stopped as soon as there is one.
    if (Date.now() >= until) throw notBegun();
    await new Promise(next => setTimeout(next, everyMs));
  }
}

/**
 * Asked from where the conversation is not read (今天): stops what the board says the Session is at now, a Task's run or the words it answers, and
 * nothing that only comes after it. At nothing, nothing is stopped. What began after `since` is not what the person saw: that one is over.
 * The words are taken by their own id: the list of a Session's words is short, and those that wait stand before the one being answered.
 */
export async function stopCurrent(api: Api, projectId: string, sessionId: string, since: string): Promise<Stopped> {
  const board = await api.read<WorkBoardSnapshot>(projectPath(projectId, "/work-board")), current = board.sessions.find(session => session.sessionId === sessionId)?.current;
  if (!current) return { turnId: null };
  if (current.startedAt && Date.parse(current.startedAt) > Date.parse(since)) throw ended();
  return current.kind === "run" ? stopRun(api, projectId, current.id) : stopWords(api, projectId, sessionId, current.id);
}
