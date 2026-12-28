import { RuntimeProtocolError, RuntimeUnknownError, type RuntimeBinding, type RuntimeTurn } from "@evoloop/contracts/runtime";
import type { ManagedRuntime } from "../runtime/runner.js";

export interface TurnStarts {
  /** Whether this Session's Turns are copied. Asked for every start; must answer at once. */
  own(projectId: string, sessionId: string): boolean;
  /** Why no Turn may begin in this Session yet, for a person; null when nothing is in the way. For a Session that is not the owner's own null at once, and no promise. */
  held(projectId: string, sessionId: string): Promise<string | null> | null;
  /** Before the start; bounded in time. Throws only `RuntimeLocalBusyError`, while an undo that was cut off is not done: nothing was sent then. */
  before(projectId: string, sessionId: string, operationId: string): Promise<void>;
  after(projectId: string, sessionId: string, operationId: string, turnId: string): void;
  /** The runtime refused it, or it was never sent. An answer that was lost is neither. */
  notStarted(projectId: string, sessionId: string, operationId: string): void;
}
const starts = ["startTurn", "startConversationTurn", "startConnectorTurn"] as const;
type Qualification = Awaited<ReturnType<NonNullable<ManagedRuntime["qualifyConversationThread"]>>>;
type Start = (binding: RuntimeBinding, input: string, operationId: string, ...rest: unknown[]) => Promise<RuntimeTurn>;

/**
 * Every way a Turn starts, on every runtime, passes here: a message, a queued one, a Run, a Connector's. Words added to a running Turn do not start one.
 * For any Session that is not the owner's own the original method is called and its own promise returned: nothing waits and nothing is changed.
 *
 * Whoever begins one there, with queued words or with words said straight to it, first asks whether the Thread is free: that is where it is held, before anything
 * is written down or sent.
 */
export function withTurnCopies<T extends ManagedRuntime>(runtime: T, turns: TurnStarts): T {
  const methods = runtime as unknown as Record<string, Start | undefined>;
  for (const name of starts) {
    const original = methods[name];
    if (typeof original !== "function") continue;
    methods[name] = function (this: unknown, binding, input, operationId, ...rest) {
      const call = () => original.call(runtime, binding, input, operationId, ...rest), { projectId, sessionId } = binding;
      if (!turns.own(projectId, sessionId)) return call();
      return (async () => {
        await turns.before(projectId, sessionId, operationId);
        try { const turn = await call(); turns.after(projectId, sessionId, operationId, turn.id); return turn; }
        catch (error) { if (error instanceof RuntimeProtocolError && !(error instanceof RuntimeUnknownError)) turns.notStarted(projectId, sessionId, operationId); throw error; }
      })();
    };
  }
  const free = runtime.qualifyConversationThread;
  if (typeof free === "function") runtime.qualifyConversationThread = function (this: unknown, binding: RuntimeBinding) {
    const held = turns.held(binding.projectId, binding.sessionId);
    if (!held) return free.call(runtime, binding);
    return held.then((reason): Qualification | Promise<Qualification> => reason === null ? free.call(runtime, binding) : { available: false, reason, fingerprint: null });
  };
  return runtime;
}
