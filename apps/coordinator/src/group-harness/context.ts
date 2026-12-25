// The harness part of every group assistant Turn (§5.3–5.4): the unanswered takeovers, the order reminders and the practice book, added after
// the Role context so a practice written in one Turn applies from the next, whatever the model remembers.
import type { Practice, SessionGroup, Takeover } from "@evoloop/adapter-postgres/group-harness";
import { acts, type GroupHarnessEntry } from "./configuration.js";
import { groupContext } from "./takeovers.js";

/** The stored Turn context's limit (session_message_processing.role_context, migration 062). */
export const TURN_CONTEXT_LIMIT = 3500;
export interface HarnessContextStore {
  sessionGroup(sessionId: string): Promise<SessionGroup | null>;
  practices(filter: { forGroup?: string | undefined; limit?: number | undefined }): Promise<Practice[]>;
  takeovers(filter: { sessionId?: string | undefined; state?: "open" | "answered" | undefined; limit?: number | undefined; told?: boolean | undefined }): Promise<Takeover[]>;
}
/** Lines later blocks add for one group (reminders), within the same budget. */
export type ExtraLines = (entry: GroupHarnessEntry, group: SessionGroup) => Promise<string[]>;

/**
 * The Role context with the harness part after it, or the Role context unchanged when the Session is not a group assistant on duty or the
 * project's harness only records.
 */
export async function withHarnessContext(base: string | null, target: { projectId: string; sessionId: string }, entries: readonly GroupHarnessEntry[],
  store: HarnessContextStore, extra?: ExtraLines): Promise<string | null> {
  const entry = entries.find(e => acts(e) && e.projectId === target.projectId);
  if (!entry) return base;
  const group = await store.sessionGroup(target.sessionId);
  if (!group || (group.state !== "trial" && group.state !== "active")) return base;
  const budget = TURN_CONTEXT_LIMIT - (base ? base.length + 1 : 0);
  // No room: nothing is taken, so a reminder is not marked delivered without being shown.
  if (budget < 200) return base;
  const [practices, openTakeovers, lines] = await Promise.all([store.practices({ forGroup: group.groupId, limit: 100 }),
    // Takeovers recorded while the harness only recorded are kept for the ledger and never put to the group assistant, also after it acts.
    store.takeovers({ sessionId: target.sessionId, state: "open", limit: 50, told: true }), extra ? extra(entry, group) : Promise.resolve([])]);
  const harness = groupContext({ groupLabel: group.label, groupId: group.groupId, practices, openTakeovers: [...openTakeovers].reverse(), extra: lines, budget });
  if (!harness) return base;
  return base ? `${base}\n${harness}` : harness;
}
