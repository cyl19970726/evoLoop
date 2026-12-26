/** Where words that were said stand: put into the Turn that was running, or waiting in line behind how many. Pure: it follows from the chat. */
import type { WorkspaceEntry, WorkspaceMessage } from "@evoloop/contracts/session-timeline";
import type { ChatView } from "../../../shared/bridge";

const messageId = (entry: WorkspaceEntry): string => entry.id.startsWith("message:") ? entry.id.slice("message:".length) : entry.id;
const saidInput = (entry: WorkspaceEntry): entry is WorkspaceMessage => entry.kind === "message" && entry.role === "input";

/**
 * The entries of the words that went into a Turn already running. The record has no field that says so: an input with the ID its sender
 * chose, after other entries of the same Turn. (Words that began a Turn can carry such an ID too, and are first in it; one that is first of
 * what has been read, with more above, says nothing.) The receipt this client puts into the chat before the record has the words is filled
 * in only for words that went into a running Turn, so it is taken at its word.
 */
export function interjected(segments: ChatView["segments"]): ReadonlySet<string> {
  const found = new Set<string>();
  for (const segment of segments) {
    const begun = new Set<string>();
    for (const entry of segment.entries) {
      if (saidInput(entry) && entry.clientId && (!entry.id.startsWith("message:") || entry.id === `message:${entry.clientId}`)) {
        const receipt = entry.id.startsWith("message:") && entry.nativeItemId === null;
        if (receipt || entry.turnId !== null && begun.has(entry.turnId)) found.add(entry.id);
      }
      if (entry.turnId) begun.add(entry.turnId);
    }
  }
  return found;
}

/**
 * The place in line of each message no agent has read yet, by message ID: how many of anybody's words were sent before it and are not read
 * either, plus one. Null: it cannot be counted, so the line says only that it waits. `placed`: words on their way that are drawn above the
 * Turn they begin, which wait for nothing.
 */
export function placesInLine(view: Pick<ChatView, "segments" | "outgoing" | "older">, placed: ReadonlySet<string>): ReadonlyMap<string, number | null> {
  const waiting = new Map<string, { at: string; unsure: boolean }>();
  let oldestRead: string | null = null;
  for (const entry of view.segments.flatMap(segment => segment.entries)) {
    if (saidInput(entry) && entry.state === "pending") { waiting.set(messageId(entry), { at: entry.occurredAt ?? entry.sentAt ?? "", unsure: false }); continue; }
    if (entry.occurredAt && (oldestRead === null || entry.occurredAt < oldestRead)) oldestRead = entry.occurredAt;
  }
  for (const item of view.outgoing) {
    if (item.state === "refused" || placed.has(item.operationId)) continue;
    const seen = waiting.get(item.messageId);
    // Not known to have got there: it may or may not stand in the line, and what comes after it cannot be counted.
    waiting.set(item.messageId, { at: seen?.at ?? item.createdAt, unsure: item.state === "unconfirmed" });
  }
  const line = [...waiting].sort(([, a], [, b]) => a.at.localeCompare(b.at));
  // Read only in part, and nothing read is older than the first that waits: there may be more ahead above.
  const whole = view.older === "end" || oldestRead !== null && line.length > 0 && oldestRead < line[0]![1].at;
  const places = new Map<string, number | null>();
  let counted = whole;
  line.forEach(([id, item], index) => {
    if (item.unsure) counted = false;
    places.set(id, counted ? index + 1 : null);
  });
  return places;
}

/** What the line of a message that waits begins with. */
export const inLine = (place: number | null | undefined): string => place ? `排第 ${place}` : "排着";
