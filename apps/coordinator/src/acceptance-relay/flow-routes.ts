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
 * Routes from team members' Sessions come first. An old route stays for a recipient and Session the team does not
 * route; for the same recipient or Session the Flow wins. `overridden` names the projects where both existed and
 * `unsent` the projects whose Flow routes have no sender, for the startup log.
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
    routes.push({ projectId: f.projectId, recipient: f.recipient, sessionId: f.sessionId, sender: from });
  }
  const overridden = new Set<string>();
  for (const r of input.legacy) {
    const taken = routes.some(f => f.projectId === r.projectId && (f.recipient === r.recipient || f.sessionId === r.sessionId));
    if (taken) overridden.add(r.projectId);
    else routes.push(r);
  }
  return { routes, overridden: [...overridden].sort(), unsent: [...unsent].sort() };
}
