import type { AcceptanceRoute, FlowRecipient } from "@evoloop/adapter-postgres/acceptance-queue";

export interface FlowRouteInput {
  flow: FlowRecipient[];
  /** Team members' Sessions that a declared-consumer item concerns (listDeclaredRecipients). */
  declared?: FlowRecipient[];
  /** The old private `automaticAcceptance` routes. */
  legacy: AcceptanceRoute[];
  /** Explicit `flowCheckSenders` entries, then the project's legacy acceptance sender, then its Leader notice sender. */
  senders: Array<{ projectId: string; sender: string }>;
  /** null: the section that names them cannot be read. */
  leaderSenders: Array<{ projectId: string; sender: string }> | null;
}
export interface MergedRoutes { routes: AcceptanceRoute[]; overridden: string[]; unsent: string[]; undecided: string[] }

/**
 * A Flow's route to a team member's Session dispatches only the Flow's check items (scope `checks`). The items of a
 * Task no Flow pins go to its declared consumer's own Session in the team (scope `declared`), with or without any Flow
 * in the project; a private route that names the recipient or the Session wins over that. An old `automaticAcceptance` route keeps dispatching declared-consumer items; where a team route
 * names the same recipient or Session it takes only those (scope `declared`), and where both are the very same route
 * one route takes both. `overridden` names the projects where both existed and `unsent` the projects whose Flow
 * routes have no sender, for the startup log. `undecided` are those of them that may have one in a section that cannot be read.
 */
export function mergeAcceptanceRoutes(input: FlowRouteInput): MergedRoutes {
  const sender = (projectId: string) => input.senders.find(s => s.projectId === projectId)?.sender
    ?? input.legacy.find(r => r.projectId === projectId)?.sender
    ?? input.leaderSenders?.find(s => s.projectId === projectId)?.sender;
  const routes: AcceptanceRoute[] = [];
  const unsent = new Set<string>();
  for (const f of input.flow) {
    const from = sender(f.projectId);
    if (!from) { unsent.add(f.projectId); continue; }
    if (from === f.recipient) continue; // a sender never queues to itself
    routes.push({ projectId: f.projectId, recipient: f.recipient, sessionId: f.sessionId, sender: from, scope: "checks" });
  }
  const overridden = new Set<string>();
  const legacy: AcceptanceRoute[] = [];
  for (const r of input.legacy) {
    const same = routes.find(f => f.projectId === r.projectId && f.recipient === r.recipient && f.sessionId === r.sessionId && f.sender === r.sender);
    const near = routes.some(f => f.projectId === r.projectId && (f.recipient === r.recipient || f.sessionId === r.sessionId));
    if (near) overridden.add(r.projectId);
    if (same) delete same.scope;
    else legacy.push(near ? { ...r, scope: "declared" } : r);
  }
  for (const d of input.declared ?? []) {
    if (input.legacy.some(r => r.projectId === d.projectId && (r.recipient === d.recipient || r.sessionId === d.sessionId))) continue;
    const from = sender(d.projectId);
    if (!from) { unsent.add(d.projectId); continue; }
    if (from === d.recipient) continue;
    const same = routes.find(f => f.projectId === d.projectId && f.recipient === d.recipient && f.sessionId === d.sessionId && f.sender === from);
    if (same) delete same.scope;
    else legacy.push({ projectId: d.projectId, recipient: d.recipient, sessionId: d.sessionId, sender: from, scope: "declared" });
  }
  return { routes: [...routes, ...legacy], overridden: [...overridden].sort(), unsent: [...unsent].sort(), undecided: input.leaderSenders ? [] : [...unsent].sort() };
}
