/**
 * Whether a session of one's own has answered since the person last looked at it (canvas board 124, 说明 16 to 18). What was seen is kept on
 * this computer only, by the service's own times, so that neither clock has to agree with the other.
 */
export interface Side {
  /** Whether the Sessions put aside are shown (canvas board 127). */
  keptOpen: boolean;
  /** By Session: up to when what it said has been seen. Null: nothing has been counted as seen yet. */
  seen: Record<string, string> | null;
}

/** A reply is written down a moment after its words are all there: within this of what was seen, it is the one that was seen. */
const writtenDown = 10_000;

export const unreadReply = (repliedAt: string | null | undefined, seen: string | undefined): boolean =>
  !!repliedAt && !(seen && Date.parse(repliedAt) - Date.parse(seen) <= writtenDown);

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
