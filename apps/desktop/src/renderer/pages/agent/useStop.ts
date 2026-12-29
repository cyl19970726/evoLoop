/**
 * "停下" for the Turn now running, and, once that is over, for the helpers it opened that still work. Pressed it says so at once and takes no second
 * press; still running three seconds on, it says that and can be pressed again. The Turns stopped from here are kept with the drafts, so that their
 * ending is said as the person's own after a restart too.
 */
import { useEffect, useState } from "react";
import { stoppedKey } from "../../../shared/draft-keys";
import { ask, useDraft, useSpace } from "../../data/hooks";

const slowAfterMs = 3000, mostKept = 20;

export interface Stop {
  phase: "ready" | "stopping" | "slow";
  trouble: string | null;
  /** It is only its helpers that were told to stop: no words wait for that. */
  helpers: boolean;
  press(): void;
}

/** One press. `turn`: the Turn it was made on, once that is known. `helpers`: it stops the helpers, for no Turn ran, or the one it was made on had just ended. */
export interface Press { session: string; turn: string | null; helpers: boolean; at: number; slow: boolean; trouble: string | null }
/**
 * Whether a press still belongs to what is going on. One on a Turn is gone once that is over, or once another one runs; stopping it stops its helpers
 * too, so while they are still at work it stands past the end of the Turn, unless it stopped nothing. One on the helpers is never one on a Turn that
 * begins; the Turn that had just ended may still be taken to run.
 */
export const stands = (press: Press | null, now: { session: string | null; busy: boolean; turnId: string | null; helpers: boolean }): press is Press =>
  !!press && press.session === now.session && (now.busy ? press.helpers ? !!press.turn && (!now.turnId || press.turn === now.turnId) : !(press.turn && now.turnId && press.turn !== now.turnId) : now.helpers && (press.helpers || !press.trouble));

/** `doing`: the running Turn as far as the chat knows it; `runId` when it is a Task's run. `since` alone where no chat is read: whatever the Session has been at since before then.
 * `helpersOf`: one's own Session whose helpers are at work, by its ID. */
export function useStop(sessionId: string | null, busy: boolean, doing: { id: string; runId: string | undefined } | { since: string } | null, helpersOf: string | null = null): { stop: Stop; byYou: ReadonlySet<string> } {
  const { id: spaceId } = useSpace(), [kept, keep] = useDraft(stoppedKey(sessionId ?? ""));
  const [press, setPress] = useState<Press | null>(null);
  const seen = doing && "since" in doing ? doing.since : null, turn = doing && "id" in doing ? doing : null, turnId = turn?.id ?? null;
  const mine = stands(press, { session: sessionId, busy, turnId, helpers: helpersOf !== null }) ? press : null;
  if (press && !mine) setPress(null);
  const waiting = mine && !mine.slow && !mine.trouble ? mine.at : null;
  useEffect(() => {
    if (waiting === null) return;
    const timer = setTimeout(() => setPress(now => now && now.at === waiting ? { ...now, slow: true } : now), Math.max(0, waiting + slowAfterMs - Date.now()));
    return () => clearTimeout(timer);
  }, [waiting]);

  const remember = (id: string) => { const ids = kept.split(",").filter(one => one && one !== id); keep([...ids, id].slice(-mostKept).join(",")); };
  const pressed = async () => {
    if (!sessionId || waiting !== null) return;
    const at = Date.now(), helpers = !busy && helpersOf !== null;
    setPress({ session: sessionId, turn: turnId, helpers, at, slow: false, trouble: null });
    const stopHelpers = async (id: string) => {
      const reply = await ask("own.stopHelpers", { spaceId, id, operationId: crypto.randomUUID() });
      if (!reply.ok) setPress(now => now && now.at === at ? { ...now, trouble: reply.error.message } : now);
    };
    if (helpers) return stopHelpers(helpersOf);
    const reply = await ask("turn.stop", { spaceId, sessionId, ...seen ? { current: { since: seen } } : turn?.runId ? { runId: turn.runId } : turnId ? { turnId } : {} });
    // The Turn had ended by itself just then, so nothing was stopped: what goes on are the helpers it opened.
    if (helpersOf !== null && (reply.ok ? !reply.value.turnId && !reply.value.runId : reply.error.code === "TURN_ENDED")) {
      setPress(now => now && now.at === at ? { ...now, helpers: true } : now);
      return stopHelpers(helpersOf);
    }
    if (!reply.ok) { setPress(now => now && now.at === at ? { ...now, trouble: reply.error.message } : now); return; }
    // A run is answered without its Turn, which is the one seen here.
    const stopped = reply.value.turnId ?? (reply.value.runId ? turnId : null);
    if (stopped) remember(stopped);
    // Nothing was found to stop, though it looked busy: said, and the button stays.
    else if (!reply.value.runId) setPress(now => now && now.at === at ? { ...now, trouble: "没找到可以停的这一轮。" } : now);
    setPress(now => now && now.at === at && !now.turn ? { ...now, turn: stopped } : now);
  };

  return { stop: { phase: waiting !== null ? "stopping" : mine?.slow ? "slow" : "ready", trouble: mine?.trouble ?? null, helpers: mine?.helpers ?? false, press: () => void pressed() },
    byYou: new Set(kept.split(",").filter(Boolean)) };
}
