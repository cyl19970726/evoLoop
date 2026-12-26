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
interface Words { message: SessionMessageRecord; processing: SessionMessageProcessing | null }

export interface StopTiming { waitMs?: number; everyMs?: number; againMs?: number }
/** `turnId`: the Turn asked to stop, null when none could be told. `runId`: a Task's run was stopped, and this is it. */
export interface Stopped { turnId: string | null; runId?: string }

const ended = () => new ServiceError(409, "TURN_ENDED", "那一轮已经结束了。");
const notBegun = () => new ServiceError(409, "TURN_NOT_STARTED", "它还没开始，停不了。等一下再按。");

const wordsOf = (api: Api, projectId: string, messageId: string): Promise<Words> => api.read<Words>(projectPath(projectId, `/session-messages/${messageId}`));
const over = (processing: SessionMessageProcessing): boolean => processing.state !== "running" && processing.state !== "dispatching";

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
    const { message, processing } = await wordsOf(api, projectId, messageId);
    const turnId = processing?.nativeTurnId;
    if (processing && over(processing)) throw ended();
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
 * Goes through the words of a Session, newest first, to the ones being answered (`running`). None are: the ones whose turn is next, which are the
 * oldest still waiting. Any number may stand before those being answered, waiting, withdrawn or put into this very Turn, so only the end of the
 * list says there are none.
 */
async function lookFor(api: Api, projectId: string, sessionId: string, seen: string | undefined): Promise<{ running: string } | { next: string | null }> {
  const path = projectPath(projectId, `/session-work/${encodeURIComponent(`owned:${sessionId}`)}/messages?limit=50`);
  let next: string | null = null, cursor: string | null = null;
  do {
    const page: { items: Listed[]; nextCursor?: string | null } = await api.read(cursor ? `${path}&cursor=${encodeURIComponent(cursor)}` : path);
    for (const { id, state, processing } of page.items) {
      const turnId = processing?.nativeTurnId, running = processing?.state === "running" && !!turnId;
      if (seen && turnId && (turnId === seen ? over(processing) : running)) throw ended();
      if (running) return { running: id };
      if (coming.has(state)) next = id;
    }
    cursor = page.nextCursor ?? null;
  } while (cursor);
  return { next };
}

/** What the board says the Session is at now. One it does not have, as a person's own Session, is at nothing here. */
const currentOf = async (api: Api, projectId: string, sessionId: string) =>
  (await api.read<WorkBoardSnapshot>(projectPath(projectId, "/work-board"))).sessions.find(session => session.sessionId === sessionId)?.current ?? null;

/** The Task's run whose Turn this is, if the Session is at one: a Turn that streams does not say that it is a run's. */
async function runOf(api: Api, projectId: string, sessionId: string, seen: string): Promise<string | null> {
  const current = await currentOf(api, projectId, sessionId);
  if (current?.kind !== "run") return null;
  // Another run has begun since.
  if ((await api.read<{ nativeTurnId: string | null }>(projectPath(projectId, `/runtime/runs/${current.id}`))).nativeTurnId !== seen) throw ended();
  return current.id;
}

/**
 * `turnId`: the Turn asked to stop; null when nothing was being answered. Throws when it could not be asked. `seen` is the Turn the person was
 * looking at: another one that has begun since is not stopped in its place.
 */
export async function stopTurn(api: Api, projectId: string, sessionId: string, runId: string | undefined, seen?: string, { waitMs = 15_000, everyMs = 200, againMs = 2000 }: StopTiming = {}): Promise<Stopped> {
  if (runId) return stopRun(api, projectId, runId);
  const until = Date.now() + waitMs;
  for (let next: string | null = null, looked = 0;;) {
    // Some that wait hold nobody up, and others go past them: so the list is gone through again now and then.
    if (next === null || Date.now() - looked >= againMs) {
      looked = Date.now();
      const found = await lookFor(api, projectId, sessionId, seen);
      if ("running" in found) return stopWords(api, projectId, sessionId, found.running);
      const run = seen ? await runOf(api, projectId, sessionId, seen) : null;
      if (run) return stopRun(api, projectId, run);
      if (found.next === null) return { turnId: null };
      next = found.next;
    } else {
      const { message, processing } = await wordsOf(api, projectId, next);
      // One that nobody knows the end of is not said to have ended.
      if (processing && over(processing) && processing.state !== "unknown") throw ended();
      if (processing?.state === "running" && processing.nativeTurnId) {
        if (seen && processing.nativeTurnId !== seen) throw ended();
        return stopWords(api, projectId, sessionId, next);
      }
      // Withdrawn, or put into another Turn.
      if (!coming.has(message.state)) { next = null; continue; }
    }
    // Sent a moment ago and no Turn yet: it is stopped as soon as there is one.
    if (Date.now() >= until) throw notBegun();
    await new Promise(wake => setTimeout(wake, everyMs));
  }
}

/**
 * Asked from where the conversation is not read (今天): stops what the board says the Session is at now, a Task's run or the words it answers, and
 * nothing that only comes after it. At nothing, nothing is stopped. What began after `since` is not what the person saw: that one is over.
 * The words are taken by their own id, which the board gives: there is nothing to look for.
 */
export async function stopCurrent(api: Api, projectId: string, sessionId: string, since: string): Promise<Stopped> {
  const current = await currentOf(api, projectId, sessionId);
  if (!current) return { turnId: null };
  if (current.startedAt && Date.parse(current.startedAt) > Date.parse(since)) throw ended();
  return current.kind === "run" ? stopRun(api, projectId, current.id) : stopWords(api, projectId, sessionId, current.id);
}
