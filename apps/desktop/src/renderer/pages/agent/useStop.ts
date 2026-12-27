/**
 * "停下" for the Turn now running. Pressed it says so at once and takes no second press; still running three seconds on, it says that and can be
 * pressed again. The Turns stopped from here are kept with the drafts, so that their ending is said as the person's own after a restart too.
 */
import { useEffect, useState } from "react";
import { stoppedKey } from "../../../shared/draft-keys";
import { ask, useDraft, useSpace } from "../../data/hooks";

const slowAfterMs = 3000, mostKept = 20;

export interface Stop {
  phase: "ready" | "stopping" | "slow";
  trouble: string | null;
  press(): void;
}

/** `doing`: the running Turn as far as the chat knows it; `runId` when it is a Task's run. `since` alone where no chat is read: whatever the Session has been at since before then. */
export function useStop(sessionId: string | null, busy: boolean, doing: { id: string; runId: string | undefined } | { since: string } | null): { stop: Stop; byYou: ReadonlySet<string> } {
  const { id: spaceId } = useSpace(), [kept, keep] = useDraft(stoppedKey(sessionId ?? ""));
  const [press, setPress] = useState<{ session: string; turn: string | null; at: number; slow: boolean; trouble: string | null } | null>(null);
  const seen = doing && "since" in doing ? doing.since : null, turn = doing && "id" in doing ? doing : null, turnId = turn?.id ?? null;
  // A press belongs to the Turn it was made on: gone once that is over, or once another one runs.
  const mine = press && press.session === sessionId && busy && !(press.turn && turnId && press.turn !== turnId) ? press : null;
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
    const at = Date.now();
    setPress({ session: sessionId, turn: turnId, at, slow: false, trouble: null });
    const reply = await ask("turn.stop", { spaceId, sessionId, ...seen ? { current: { since: seen } } : turn?.runId ? { runId: turn.runId } : turnId ? { turnId } : {} });
    if (!reply.ok) { setPress(now => now && now.at === at ? { ...now, trouble: reply.error.message } : now); return; }
    // A run is answered without its Turn, which is the one seen here.
    const stopped = reply.value.turnId ?? (reply.value.runId ? turnId : null);
    if (stopped) remember(stopped);
    // Nothing was found to stop, though it looked busy: said, and the button stays.
    else if (!reply.value.runId) setPress(now => now && now.at === at ? { ...now, trouble: "没找到可以停的这一轮。" } : now);
    setPress(now => now && now.at === at && !now.turn ? { ...now, turn: stopped } : now);
  };

  return { stop: { phase: waiting !== null ? "stopping" : mine?.slow ? "slow" : "ready", trouble: mine?.trouble ?? null, press: () => void pressed() },
    byYou: new Set(kept.split(",").filter(Boolean)) };
}
