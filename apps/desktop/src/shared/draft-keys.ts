/**
 * The draft under this begins the record of an answer in one's own words that went out: a copy of what the box still holds, so it is not
 * one more thing left unsent.
 */
export const askSentPrefix = "ask-sent:";
export const isWordsKept = (key: string): boolean => !key.startsWith(askSentPrefix);
