/** Where words that were said stand: put into the Turn that was running, or waiting in line behind how many. Pure: it follows from the chat. */
import type { WorkspaceEntry, WorkspaceMessage } from "@evoloop/contracts/session-timeline";
import type { ChatView } from "../../../shared/bridge";

export const messageIdOf = (entry: WorkspaceEntry): string => entry.id.startsWith("message:") ? entry.id.slice("message:".length) : entry.id;
const saidInput = (entry: WorkspaceEntry): entry is WorkspaceMessage => entry.kind === "message" && entry.role === "input";

/**
 * Words that went into a Turn already running. The service keeps the sender's ID only for those (words that began a Turn, ordinary words and a
 * Task's have none), and so does the receipt this client puts into the chat before the record has the words.
 */
export const wentIn = (entry: WorkspaceEntry): boolean => saidInput(entry) && !!entry.clientId;

/**
 * The place in line of each message that is waiting to be read, by message ID: how many of anybody's waiting words were sent before it, plus
 * one. What is being sent, may not have arrived or was refused is not waiting and takes no place. Null: it cannot be counted, so the line says
 * only that it waits. `placed`: words on their way that are drawn above the Turn they begin, which wait for nothing.
 */
export function placesInLine(view: Pick<ChatView, "segments" | "outgoing" | "older">, placed: ReadonlySet<string>): ReadonlyMap<string, number | null> {
  const waiting = new Map<string, string>();
  let oldestRead: string | null = null;
  for (const entry of view.segments.flatMap(segment => segment.entries)) {
    if (saidInput(entry) && entry.state === "pending") { waiting.set(messageIdOf(entry), entry.occurredAt ?? entry.sentAt ?? ""); continue; }
    if (entry.occurredAt && (oldestRead === null || entry.occurredAt < oldestRead)) oldestRead = entry.occurredAt;
  }
  for (const item of view.outgoing) {
    // One that the record has as well keeps the time the record gives.
    if (item.state === "waiting" && !placed.has(item.operationId) && !waiting.has(item.messageId)) waiting.set(item.messageId, item.createdAt);
  }
  const line = [...waiting].sort(([, a], [, b]) => a.localeCompare(b));
  // Read only in part, and nothing read is older than the first that waits: there may be more ahead above.
  const whole = view.older === "end" || oldestRead !== null && line.length > 0 && oldestRead < line[0]![1];
  return new Map(line.map(([id], index) => [id, whole ? index + 1 : null]));
}

/** What the line of a message that waits begins with. */
export const inLine = (place: number | null | undefined): string => place ? `排第 ${place}` : "排着";
const behind = new Set(["SESSION_BUSY", "SESSION_INPUT_BUSY"]);
/**
 * A waiting line: its place, and why, where something besides the Turn before holds the words up. Behind that Turn only it says its place alone,
 * and the reason is `unsaid`: for pointing at, and for a reader of the screen.
 */
export function waitLine(place: number | null | undefined, code: string | null | undefined, why: string): { said: string; unsaid: string } {
  return why && !behind.has(code ?? "") ? { said: `${inLine(place)}：${why}`, unsaid: "" } : { said: inLine(place), unsaid: why };
}
