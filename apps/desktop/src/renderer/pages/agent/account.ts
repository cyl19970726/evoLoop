/** Whether a session of one's own that ran out of quota can go on with another model, and whether a stop was let go since. */
import { ownSessionOldModelSpent, type OwnSession, type OwnSessionModel } from "@evoloop/contracts/own-sessions";
import type { SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
import { useListIf, useResourceIf } from "../../data/hooks";

/** Whose quota a model uses: the part of its number before the slash, and without one the engine's own (docs/architecture/session-runtime.md; `model_account` of migration 232). */
const accountOf = (model: string) => model.slice(0, Math.max(0, model.indexOf("/")));

/**
 * The name of a model to pick whose account is another than the one that ran out: the service lets the session go as soon as it has one. It is named
 * because the menu does not say which models share an account. Null: there is none, or the last change came to nothing for want of quota of the model
 * before, which is refused again until there is some. The account of a change that waits is spent too: held as before, it did not help. Whether any
 * other has quota left is not known here.
 */
export function otherAccount(session: OwnSession | undefined, models: readonly OwnSessionModel[] | undefined): string | null {
  // An older service says no `effort` of a session: it can change neither.
  if (!session || session.state !== "open" || session.effort === undefined || session.modelRefused?.code === ownSessionOldModelSpent) return null;
  const { model, next, modelRefused } = session, spent = [model, next?.model, modelRefused?.model].flatMap(one => one ? [accountOf(one.model)] : []);
  return models?.find(one => one.runtime === model.runtime && !spent.includes(accountOf(one.model)))?.name ?? null;
}
/** The same of the session a chat shows, read only while it is out of quota. */
export function useOtherAccount(sessionId: string | null, spent: boolean): string | null {
  const own = useListIf("ownSessions", spent).data?.find(session => session.sessionId === sessionId), models = useListIf("ownOptions", spent).data?.models;
  return spent ? otherAccount(own, models) : null;
}

/**
 * Whether what held a Session after the Turn that ended then has been let go: open since before, it has only not been closed yet. An engine may say when
 * a Turn ended in whole seconds, so one that failed at once after a release can look let go, for as long as it takes to close.
 */
export const letGoSince = (gate: Pick<SessionRecoveryGate, "phase" | "updatedAt"> | null | undefined, ended: string | null): boolean =>
  gate?.phase === "open" && ended !== null && Date.parse(gate.updatedAt) > Date.parse(ended);
/**
 * And whether words would begin a Turn in it now: an account can be spent again by another Session, which closes the gate of that one only. Null: being
 * asked. Not told, as to a reader without a grant for it, is no.
 */
export function useLetGo(sessionId: string | null, since: boolean): boolean | null {
  const { data, freshness } = useResourceIf("startable", since ? sessionId : null);
  return since && (data ? data.can === true : freshness === "checking" ? null : false);
}
