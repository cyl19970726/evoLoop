// One message through the send gate (§5.5): who may send for the group, the history the rules read, the verdict, and its record.
import { cursorAfter, outboundTextHash, type GroupOutbound, type GroupTarget, type NewOutbound, type StoredIncomingMessage } from "@evoloop/adapter-postgres/group-harness";
import { DEFAULT_GATE_TUNING, judge, type GateTuning } from "./gate.js";

export interface OutboundStore {
  target(groupId: string): Promise<GroupTarget | null>;
  outbound(id: string): Promise<GroupOutbound | null>;
  passed(groupId: string, filter?: { since?: string | undefined; questions?: boolean | undefined; limit?: number | undefined }): Promise<GroupOutbound[]>;
  lastIncoming(groupId: string): Promise<string | null>;
  /** Incoming messages of the group seen since a time, newest first. */
  incomingSince(groupId: string, since: string, limit?: number): Promise<StoredIncomingMessage[]>;
  hadDailyTodo(groupId: string, since: string): Promise<boolean>;
  save(input: NewOutbound): Promise<GroupOutbound>;
}
export class OutboundRefusal extends Error { constructor(readonly code: string, message: string) { super(message); } }
export interface OutboundRequest { outboundId: string; groupId: string; text: string; kind: "message" | "daily_todo" }
export interface OutboundReply { outbound: GroupOutbound; conversationId?: string; provider?: string }

/** observe: record what the rules would stop and send it all the same; enforce: stop it. */
export type SendGateMode = "observe" | "enforce";
/** A project enforces only when its enabled groupHarness entry says sendGate: "enforce"; no entry, a disabled one or the default: observe. */
export function sendGateModeOf(entries: ReadonlyArray<{ projectId: string; enabled: boolean; sendGate: SendGateMode }>, projectId: string): SendGateMode {
  return entries.some(entry => entry.enabled && entry.projectId === projectId && entry.sendGate === "enforce") ? "enforce" : "observe";
}
/** What the gate reads from the project's configuration for one group: its thresholds and the group's owners. */
export interface GateSettings { tuning: GateTuning; owners: ReadonlyArray<{ senderId: string; label: string }> }
export const DEFAULT_GATE_SETTINGS: GateSettings = { tuning: DEFAULT_GATE_TUNING, owners: [] };
/** The enabled entry of the project gives the thresholds and the group's owners; otherwise the defaults and no owners. */
export function gateSettingsOf(entries: ReadonlyArray<{ projectId: string; enabled: boolean; gateRules: GateTuning; groups: ReadonlyArray<{ groupId: string; owners: ReadonlyArray<{ senderId: string; label: string }> }> }>,
  projectId: string, groupId: string): GateSettings {
  const entry = entries.find(e => e.enabled && e.projectId === projectId);
  return entry ? { tuning: entry.gateRules, owners: entry.groups.find(g => g.groupId === groupId)?.owners ?? [] } : DEFAULT_GATE_SETTINGS;
}
/**
 * Judge and record one message. The same id with the same text returns the first verdict (a retried CLI call judges nothing new); with a
 * different text it is refused. A message to be sent (passed, or would_block while observing) comes back with the conversation to send to.
 */
export async function submitOutbound(store: OutboundStore, practices: (groupId: string) => Promise<ReadonlyArray<{ text: string; keywords: readonly string[] }>>,
  actor: { actorId: string; mayWrite(sessionActorId: string): boolean }, request: OutboundRequest, now: string, mode: SendGateMode = "observe",
  settings: GateSettings = DEFAULT_GATE_SETTINGS): Promise<OutboundReply> {
  const target = await store.target(request.groupId);
  if (!target || target.state === "retired") throw new OutboundRefusal("NOT_FOUND", "Group is unavailable");
  if (!actor.mayWrite(target.sessionActorId)) throw new OutboundRefusal("FORBIDDEN", "Only this group's assistant or a project manager sends to its group");
  const reply = (outbound: GroupOutbound): OutboundReply => outbound.verdict !== "blocked" ? { outbound, conversationId: target.conversationId, provider: target.provider } : { outbound };
  const existing = await store.outbound(request.outboundId);
  if (existing) {
    if (existing.groupId !== request.groupId || existing.textHash !== outboundTextHash(request.text)) throw new OutboundRefusal("OUTBOUND_ID_CONFLICT", "This outbound id already holds a different message");
    return reply(existing);
  }
  const weekAgo = new Date(Date.parse(now) - 7 * 86_400_000).toISOString(), dayAgo = new Date(Date.parse(now) - 86_400_000).toISOString();
  const [recent, questions, lastIncoming, book, dailyTodoAllowed, incoming] = await Promise.all([store.passed(request.groupId, { limit: 3 }),
    store.passed(request.groupId, { since: weekAgo, questions: true, limit: 50 }), store.lastIncoming(request.groupId), practices(request.groupId),
    request.kind === "daily_todo" ? store.hadDailyTodo(request.groupId, dayAgo) : Promise.resolve(false), store.incomingSince(request.groupId, weekAgo)]);
  // A question's replies, oldest first: the incoming messages after the newest one seen when it was asked; when none had been seen, those first
  // seen after it was asked (never what was already there).
  const replies = (q: GroupOutbound) => incoming.filter(m => q.seenCursor !== null ? cursorAfter(m.cursor, q.seenCursor) : m.seenAt > q.createdAt).reverse();
  const verdict = judge({ text: request.text, kind: request.kind, dailyTodoAllowed, recent: recent.map(o => o.text),
    questions: questions.map(q => ({ text: q.text, replies: replies(q) })), practices: book, owners: settings.owners, tuning: settings.tuning });
  return reply(await store.save({ outboundId: request.outboundId, groupId: request.groupId, sessionId: target.sessionId, text: request.text, kind: request.kind,
    verdict: verdict.verdict === "blocked" && mode === "observe" ? "would_block" : verdict.verdict, rules: verdict.findings.map(f => f.rule), findings: verdict.findings, isQuestion: verdict.isQuestion, withResult: verdict.withResult,
    seenCursor: lastIncoming, actorId: actor.actorId, createdAt: now }));
}
