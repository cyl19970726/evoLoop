/**
 * Whether a session of one's own has answered since the person last looked at it (canvas board 124, 说明 16 to 18). What was seen is kept on
 * this computer only, by the service's own times, so that neither clock has to agree with the other.
 */
export interface Side {
  /** Whether the Sessions put aside are shown (canvas board 127). */
  keptOpen: boolean;
  /**
   * By Session: the time of the reply that was seen. Written with `~`, the words were seen up to then and the reply to them was not on record
   * yet. Null: nothing has been counted as seen yet.
   */
  seen: Record<string, string> | null;
}

/** A reply is written down a moment after its words are all there: within this of the words that were seen, it is the reply to them. */
const writtenDown = 10_000;
const wordsOnly = "~";
const time = (held: string) => Date.parse(held.startsWith(wordsOnly) ? held.slice(1) : held);
const toWords = (repliedAt: string, held: string) => held.startsWith(wordsOnly) && Date.parse(repliedAt) >= time(held) && Date.parse(repliedAt) - time(held) <= writtenDown;

export const unreadReply = (repliedAt: string | null | undefined, held: string | undefined): boolean =>
  !!repliedAt && !(held && (Date.parse(repliedAt) <= time(held) || toWords(repliedAt, held)));

/** The reply to words already seen takes their place once it is on record, so that the next one after it is new however soon it comes. */
export const onRecord = (held: string | undefined, repliedAt: string | null | undefined): string | undefined =>
  held && repliedAt && toWords(repliedAt, held) ? repliedAt : held;

/** What is held once this is on screen: the reply on record, and the words that run past it. `ended`: when the last answer shown was over. */
export function seenNow(held: string | undefined, repliedAt: string | null | undefined, ended: string | null): string | undefined {
  const shown = ended && !(repliedAt && Date.parse(repliedAt) >= Date.parse(ended)) ? wordsOnly + ended : repliedAt;
  const before = onRecord(held, repliedAt);
  return shown && !(before && time(before) >= time(shown)) ? shown : before;
}

export const later = (one: string | null | undefined, other: string | null | undefined): string | null =>
  !one ? other ?? null : other && Date.parse(other) > Date.parse(one) ? other : one;

export function readSide(text: string | null): Side {
  let held: { keptOpen?: unknown; seen?: unknown } = {};
  try { held = (JSON.parse(text ?? "") as typeof held | null) ?? {}; } catch { /* nothing was written down that can be read */ }
  const seen = held.seen && typeof held.seen === "object"
    ? Object.fromEntries(Object.entries(held.seen).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : null;
  return { keptOpen: held.keptOpen === true, seen };
}

/**
 * What there was when this computer began to keep count: all of it seen, or the whole side would light up at once. Null while the list does not
 * say when anything was replied to, as a service from before this does.
 */
export function seenBefore(list: ReadonlyArray<{ id: string; repliedAt?: string | null }>): Record<string, string> | null {
  if (list.length && list.every(item => item.repliedAt === undefined)) return null;
  return Object.fromEntries(list.flatMap(item => item.repliedAt ? [[item.id, item.repliedAt]] : []));
}
