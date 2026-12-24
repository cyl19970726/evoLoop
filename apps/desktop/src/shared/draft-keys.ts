/**
 * The draft under this begins the record of an answer in one's own words that went out: a copy of what the box still holds, so it is not
 * one more thing left unsent.
 */
export const askSentPrefix = "ask-sent:";
/** Begins the record of what the service took and a reading does not show yet: sent, so not unsent. */
export const taskTakenPrefix = "task-done:";
/** Begins what the outbox remembers of operations it has let go: nobody's words. */
export const outboxPrefix = "outbox:";
/** Begins the list of a Session's Turns the person stopped from here: nobody's words either. */
export const stoppedPrefix = "stopped:";
export const stoppedKey = (sessionId: string): string => `${stoppedPrefix}${sessionId}`;
export const isWordsKept = (key: string): boolean => ![askSentPrefix, taskTakenPrefix, outboxPrefix, stoppedPrefix].some(prefix => key.startsWith(prefix));
