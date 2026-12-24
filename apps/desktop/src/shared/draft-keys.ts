/**
 * The draft under this begins the record of an answer in one's own words that went out: a copy of what the box still holds, so it is not
 * one more thing left unsent.
 */
export const askSentPrefix = "ask-sent:";
/** Begins the record of what the service took and a reading does not show yet: sent, so not unsent. */
export const taskTakenPrefix = "task-done:";
/** Begins what the outbox remembers of operations it has let go: nobody's words. */
export const outboxPrefix = "outbox:";
export const isWordsKept = (key: string): boolean => !key.startsWith(askSentPrefix) && !key.startsWith(taskTakenPrefix) && !key.startsWith(outboxPrefix);
