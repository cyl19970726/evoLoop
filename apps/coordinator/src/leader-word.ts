// A message to the project's Leader notice Session (leaderResultNotices). A Session that is not ready is looked at first and gets nothing posted, so
// no refused operation is left on record each round; not being ready is never "told".

export interface LeaderTold { ok: boolean; /** Looked at before posting: nothing was posted and no operation is on record. */ notReady?: boolean; definitelyRejected?: boolean; reason?: string }
export interface LeaderTarget { sessionId: string; senderActorId?: string | undefined }
export interface LeaderWordDeps {
  target(projectId: string): Promise<LeaderTarget | undefined>;
  ready(projectId: string, sessionId: string): Promise<boolean>;
  post(projectId: string, target: LeaderTarget, content: string, messageId: string, operationId: string): Promise<LeaderTold>;
}
/** Null: no Leader notice target is configured for the project. */
export type LeaderWord = (projectId: string, content: string, messageId: string, operationId: string) => Promise<LeaderTold | null>;

export const leaderWord = (deps: LeaderWordDeps): LeaderWord => async (projectId, content, messageId, operationId) => {
  const target = await deps.target(projectId);
  if (!target) return null;
  if (!await deps.ready(projectId, target.sessionId)) return { ok: false, notReady: true };
  return deps.post(projectId, target, content, messageId, operationId);
};

/** It stopped being ready between the look and the post: that refusal is on record, so the next try needs an operation of its own. */
export const refusedNotReady = (told: LeaderTold): boolean => /SESSION_NOT_READY/.test(told.reason ?? "");

/**
 * Tells one thing once: true when it was told, or refused for good; false when it is to be tried again. The same `about` is always the same
 * message, so it arrives at most once however many operations it took. The count starts anew with the service: an operation refused before then
 * is answered as it was, and the one after it is new.
 */
export function onceToLeader(say: LeaderWord, id: (kind: "message" | "operation", ...parts: string[]) => string): (projectId: string, about: string, words: string) => Promise<boolean> {
  const refused = new Map<string, number>();
  return async (projectId, about, words) => {
    const key = `${projectId}:${about}`, tries = refused.get(key) ?? 0;
    const told = await say(projectId, words, id("message", projectId, about), id("operation", projectId, about, ...(tries ? [String(tries)] : [])));
    if (!told || told.notReady) return false;
    if (refusedNotReady(told)) { refused.set(key, tries + 1); return false; }
    refused.delete(key);
    return told.ok || !!told.definitelyRejected;
  };
}
