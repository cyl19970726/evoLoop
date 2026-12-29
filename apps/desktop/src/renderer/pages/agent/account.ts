/** Whether a session of one's own that ran out of quota can go on with another model, and whether a stop was let go since. */
import { ownSessionOldModelSpent, type OwnSession, type OwnSessionModel } from "@evoloop/contracts/own-sessions";
import type { SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
import { useListIf } from "../../data/hooks";

/** Whose quota a model uses: the part of its name before the slash, and without one the engine's own (docs/architecture/session-runtime.md; `model_account` of migration 232). */
const accountOf = (model: string) => model.slice(0, Math.max(0, model.indexOf("/")));

/**
 * Whether there is a model to pick whose account is another than the one that ran out: the service lets the session go as soon as it has one. Not
 * where the last change came to nothing for want of quota of the model before, which is refused again until there is some. Whether that other
 * account has quota left is not known here.
 */
export function otherAccount(session: OwnSession | undefined, models: readonly OwnSessionModel[] | undefined): boolean {
  // An older service says no `effort` of a session: it can change neither.
  if (!session || session.state !== "open" || session.effort === undefined || session.modelRefused?.code === ownSessionOldModelSpent) return false;
  const { model, runtime } = (session.next ?? session).model, spent = [model, ...session.modelRefused ? [session.modelRefused.model.model] : []].map(accountOf);
  return !!models?.some(one => one.runtime === runtime && !spent.includes(accountOf(one.model)));
}
/** The same of the session a chat shows, read only while it is out of quota. */
export function useOtherAccount(sessionId: string | null, spent: boolean): boolean {
  const own = useListIf("ownSessions", spent).data?.find(session => session.sessionId === sessionId), models = useListIf("ownOptions", spent).data?.models;
  return spent && otherAccount(own, models);
}

/** Whether what held a Session after the Turn that ended then has been let go: open since before, it has only not been closed yet. Both times are the service's. */
export const letGoSince = (gate: Pick<SessionRecoveryGate, "phase" | "updatedAt"> | null | undefined, ended: string | null): boolean =>
  gate?.phase === "open" && ended !== null && Date.parse(gate.updatedAt) > Date.parse(ended);
