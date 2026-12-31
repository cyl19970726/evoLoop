import type { OwnSessionRecord, OwnSessionStore } from "@evoloop/contracts/own-session-store";
import type { Reader, Transaction } from "@evoloop/contracts/ports";
import type { Principal } from "@evoloop/contracts";
import { releasedByWords } from "@evoloop/core";

/**
 * Words the service writes for the owner of an own Session, who pressed a button for them: when they may be said, and what became of them. The first are said
 * with the press; those after them later, by the service alone, and then nothing its owner stopped is let go of for them.
 */
const store = (reader: Reader) => reader.ownSessions as OwnSessionStore;

/** What is said along with the words: written with them, or neither is. `later` than the press: they release no stop, and take up no Session that was put aside. */
export interface Along { write(tx: Transaction): Promise<void>; later: boolean }

/** Whatever is said to one that stopped by itself waits until its owner lets it go on; one they stopped goes on with their next words. */
export async function wouldGoOn(reader: Reader, principal: Principal, sessionId: string): Promise<boolean> {
  if (await store(reader).activity(sessionId) !== "blocked") return true;
  const session = await reader.getRuntimeSession(sessionId);
  return !!session && await releasedByWords(reader, principal, session, await reader.recovery?.getRecoveryGate(session.id) ?? null);
}
/** Whether the service may still say something by itself: `gone`: it was put aside or ended; `stopped`: also one whose stop was pressed and is not over yet, for
 * words said now would let go of it once it is. */
export async function mayStillSay(reader: Reader, { id, sessionId }: OwnSessionRecord, since: string): Promise<"yes" | "gone" | "stopped"> {
  const records = store(reader);
  if ((await records.get(id))?.state !== "open") return "gone";
  return await records.activity(sessionId) === "blocked" || (await records.turnsSince(sessionId, since))[0]?.stopped ? "stopped" : "yes";
}
/** How the Turn of words that are over ended, and what its owner said since. Whoever stops it, or takes the words back, wants no more of it. */
export async function endOf(reader: Reader, { sessionId }: OwnSessionRecord, messageId: string, since: string): Promise<"stopped" | "failed" | "done"> {
  const words = await reader.seats?.message(messageId), turns = await store(reader).turnsSince(sessionId, since), [turn] = turns;
  // Also where they said something else right after it, and that Turn is the last by now.
  if (words?.state !== "sent" || turn?.stopped || turns.some(one => one.stopped && one.messageId === words.sessionMessageId) || (await reader.sessionMessages?.getSessionMessage(words.sessionMessageId!))?.state === "cancelled") return "stopped";
  return turn?.state === "failed" ? "failed" : "done";
}
/** What the Session answered to words it had a Turn of its own for, and after that: a helper may have been waited for. Oldest first. */
export async function answersSince(reader: Reader, { sessionId }: OwnSessionRecord, messageId: string, since: string): Promise<string[]> {
  const words = await reader.seats?.message(messageId), turns = await store(reader).turnsSince(sessionId, since);
  const own = words?.sessionMessageId ? turns.findIndex(one => one.messageId === words.sessionMessageId) : -1, said: string[] = [];
  for (const turn of turns.slice(0, own + 1).reverse()) { const { response } = await reader.sessionMessages?.getSessionMessageProcessing(turn.messageId) ?? { response: null }; if (response) said.push(response); }
  return said;
}
