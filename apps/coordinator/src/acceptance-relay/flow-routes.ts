import type { AcceptanceRoute, FlowRecipient } from "@evoloop/adapter-postgres/acceptance-queue";

export interface FlowRouteInput {
  flow: FlowRecipient[];
  /** The old private `automaticAcceptance` routes. */
  legacy: AcceptanceRoute[];
  /** Explicit `flowCheckSenders` entries, then the project's legacy acceptance sender, then its Leader notice sender. */
  senders: Array<{ projectId: string; sender: string }>;
  leaderSenders: Array<{ projectId: string; sender: string }>;
}
export interface MergedRoutes { routes: AcceptanceRoute[]; overridden: string[]; unsent: string[] }

/**
 * A route made from a team member's Session dispatches only the Flow's check items (scope `checks`): turning a Flow on
 * never sends the items of Tasks it did not pin, such as every Task registered before it, which keep waiting for the
 * Leader as before. An old `automaticAcceptance` route keeps dispatching declared-consumer items; where a team route
 * names the same recipient or Session it takes only those (scope `declared`), and where both are the very same route
 * one route takes both. `overridden` names the projects where both existed and `unsent` the projects whose Flow
 * routes have no sender, for the startup log.
 */
export function mergeAcceptanceRoutes(input: FlowRouteInput): MergedRoutes {
  const sender = (projectId: string) => input.senders.find(s => s.projectId === projectId)?.sender
    ?? input.legacy.find(r => r.projectId === projectId)?.sender
    ?? input.leaderSenders.find(s => s.projectId === projectId)?.sender;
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
  return { routes: [...routes, ...legacy], overridden: [...overridden].sort(), unsent: [...unsent].sort() };
}
