// A message to the project's Leader notice Session (leaderResultNotices). A Session that is not ready is looked at first and gets nothing posted, so
// no refused operation is left on record each round; not being ready is never "told".
import { DomainError } from "@evoloop/contracts/ports";

export interface LeaderTold { ok: boolean; /** Looked at before posting: nothing was posted and no operation is on record. */ notReady?: boolean; definitelyRejected?: boolean; reason?: string }
export interface LeaderTarget { sessionId: string; senderActorId?: string | undefined }
export interface LeaderWordDeps {
  target(projectId: string): Promise<LeaderTarget | undefined>;
  ready(projectId: string, sessionId: string): Promise<boolean>;
  post(projectId: string, target: LeaderTarget, content: string, messageId: string, operationId: string): Promise<LeaderTold>;
}

/** Refusals core throws that may pass on their own: tried again, as an unexpected error. */
const PASSING = new Set(["UNAVAILABLE", "VERSION_CONFLICT", "CONFLICT", "RUNTIME_UNAVAILABLE"]);
/**
 * Core refuses some posts by throwing rather than with a rejected result (an identity not allowed that Session, say): that is the same
 * refusal for good, recorded as one, not counted towards giving up as an error five times.
 */
export function thrownRefusal(error: unknown): { ok: false; notReady?: boolean; definitelyRejected: true; reason: string } {
  if (error instanceof DomainError && !PASSING.has(error.code)) return { ok: false, definitelyRejected: true, reason: `MESSAGE_POST_REJECTED:${error.code}` };
  throw error;
}

const sayTo = async (deps: LeaderWordDeps, projectId: string, target: LeaderTarget, content: string, messageId: string, operationId: string): Promise<LeaderTold> =>
  await deps.ready(projectId, target.sessionId) ? deps.post(projectId, target, content, messageId, operationId) : { ok: false, notReady: true };

/** Null: no Leader notice target is configured for the project. */
export const leaderWord = (deps: LeaderWordDeps) => async (projectId: string, content: string, messageId: string, operationId: string): Promise<LeaderTold | null> => {
  const target = await deps.target(projectId);
  return target ? sayTo(deps, projectId, target, content, messageId, operationId) : null;
};

export interface OnceToLeaderDeps extends LeaderWordDeps {
  id(kind: "message" | "operation", ...parts: string[]): string;
  /** Why nobody was told: once for each reason and Session until it is told, not every round. */
  note(words: string): void;
}
/** Whether the Leader has this one already, also from before the service was restarted. One that cannot be looked up is not known to be there. */
export const leaderHas = (deps: Pick<OnceToLeaderDeps, "target" | "id"> & { message(projectId: string, messageId: string): Promise<unknown> }) => async (projectId: string, about: string): Promise<boolean> => {
  try {
    const target = await deps.target(projectId);
    return !!target && !!await deps.message(projectId, deps.id("message", projectId, target.sessionId, about));
  } catch { return false; }
};

/** `never`: nobody is named, or it is refused for good. After that and after `told` there is nothing left to wait for. */
export type LeaderHeard = "told" | "never" | "later";
/**
 * Tells the Leader one thing once, however often it is called while the thing lasts. Never throws: what is held up by it must not depend on
 * whether the Leader could be told. The message id is of the Session and the thing: one Leader gets it at most once, also after a restart, and
 * one that takes over while it lasts gets its own. An operation that was refused because the Session closed just then, or that was used for
 * other words or by another sender (the count starts anew with the service), stays on record; the next round takes a new one.
 */
export function onceToLeader(deps: OnceToLeaderDeps): (projectId: string, about: string, words: string) => Promise<LeaderHeard> {
  const settled = new Map<string, LeaderHeard>(), noted = new Map<string, Set<string>>(), used = new Map<string, number>();
  return async (projectId, about, words) => {
    let sessionId = "-";
    const note = (why: string) => {
      const at = `${projectId}:${sessionId}`, known = noted.get(at) ?? new Set<string>();
      if (known.has(why)) return;
      noted.set(at, known.add(why));
      deps.note(`The Leader of project ${projectId} (Session ${sessionId}) was not told: ${why}`);
    };
    const later = (why: string): LeaderHeard => { note(why); return "later"; };
    try {
      const target = await deps.target(projectId);
      if (!target) return "never";
      sessionId = target.sessionId;
      const key = `${projectId}:${sessionId}:${about}`, tries = used.get(key) ?? 0;
      const before = settled.get(key);
      if (before) return before;
      const answer = await sayTo(deps, projectId, target, words, deps.id("message", projectId, sessionId, about), deps.id("operation", projectId, sessionId, about, String(tries))).catch(thrownRefusal);
      if (answer.notReady) return later("SESSION_NOT_READY; looked at again every round");
      const reason = answer.reason ?? "UNKNOWN";
      if (/SESSION_NOT_READY|OPERATION_REUSED/.test(reason)) { used.set(key, tries + 1); return later(`${reason}; tried again under a new operation`); }
      // Here already, from before the service was restarted.
      const there = /ALREADY_EXISTS/.test(reason);
      if (!answer.ok && !there) note(answer.definitelyRejected ? `${reason}; refused for good` : `${reason}; tried again every round`);
      if (answer.ok || there) noted.delete(`${projectId}:${sessionId}`);
      const heard: LeaderHeard = answer.ok || there ? "told" : answer.definitelyRejected ? "never" : "later";
      if (heard !== "later") { settled.set(key, heard); used.delete(key); }
      return heard;
    } catch (error) { return later(`${error instanceof Error ? (error as { code?: string }).code ?? error.name : "unknown error"}; tried again every round`); }
  };
}
