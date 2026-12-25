// One message through the send gate (§5.5): who may send for the group, the history the rules read, the verdict, and its record.
import { cursorAfter, outboundTextHash, type GroupOutbound, type GroupTarget, type NewOutbound, type StoredIncomingMessage } from "@evoloop/adapter-postgres/group-harness";
import { acts } from "./configuration.js";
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
/**
 * The verdict and, for a message to be sent, its conversation. `mode` is the project's gate mode now (the CLI keeps it, to decide what to do when
 * the gate cannot be reached next time); `repeated` says this operation was judged before (its first verdict is returned).
 */
export interface OutboundReply { outbound: GroupOutbound; conversationId?: string; provider?: string; mode: SendGateMode; repeated: boolean }
/** A message the CLI sent while the gate could not be reached, recorded afterwards with what the send command did. */
/** `sent` null: the send started and its end was never seen (it timed out): recorded as let through with no result, which may be in the group. */
export interface LateOutboundRequest extends OutboundRequest { sent: boolean | null; detail: string | null; sentAt: string }
export interface LateOutboundStore extends OutboundStore {
  markSent(id: string, result: { sent: boolean; detail: string | null; at: string }): Promise<GroupOutbound | null>;
}
export const LATE_DETAIL_PREFIX = "闸门不可用时发出";

/** observe: record what the rules would stop and send it all the same; enforce: stop it. */
export type SendGateMode = "observe" | "enforce";
/**
 * A project enforces only when its groupHarness entry is enabled, acts (mode act) and says sendGate: "enforce"; no entry, a disabled one, one
 * that only records, or the default: observe.
 */
export function sendGateModeOf(entries: ReadonlyArray<{ projectId: string; enabled: boolean; mode: "record" | "act"; sendGate: SendGateMode }>, projectId: string): SendGateMode {
  return entries.some(entry => acts(entry) && entry.projectId === projectId && entry.sendGate === "enforce") ? "enforce" : "observe";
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
 * The send gate's configuration could not be read (the integrations file does not parse, or its groupHarness section is invalid). The message is
 * stopped, never judged as observing: for an enforcing project that would let everything through. The route answers 503 and the CLI treats the
 * gate as unavailable (it sends only if this machine's last verdict from the gate said observe, within 24 hours).
 */
export class SendGateUnavailable extends Error {
  constructor(reason: string) { super(`The send gate's configuration cannot be read, so nothing is judged: ${reason}`); this.name = "SendGateUnavailable"; }
}
export async function readSendGate<T>(read: () => Promise<T>, warn: (error: string) => void): Promise<T> {
  try { return await read(); }
  catch (error) { const reason = error instanceof Error ? error.message.slice(0, 600) : String(error).slice(0, 600); warn(reason); throw new SendGateUnavailable(reason); }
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
  const reply = (outbound: GroupOutbound, repeated: boolean): OutboundReply => outbound.verdict !== "blocked"
    ? { outbound, conversationId: target.conversationId, provider: target.provider, mode, repeated } : { outbound, mode, repeated };
  const existing = await store.outbound(request.outboundId);
  if (existing) {
    if (existing.groupId !== request.groupId || existing.textHash !== outboundTextHash(request.text)) throw new OutboundRefusal("OUTBOUND_ID_CONFLICT", "This outbound id already holds a different message");
    return reply(existing, true);
  }
  const weekAgo = new Date(Date.parse(now) - 7 * 86_400_000).toISOString(), dayAgo = new Date(Date.parse(now) - 86_400_000).toISOString();
  const [recent, questions, lastIncoming, book, dailyTodoAllowed, incoming] = await Promise.all([store.passed(request.groupId, { limit: 3 }),
    store.passed(request.groupId, { since: weekAgo, questions: true, limit: 50 }), store.lastIncoming(request.groupId), practices(request.groupId),
    request.kind === "daily_todo" ? store.hadDailyTodo(request.groupId, dayAgo) : Promise.resolve(false), store.incomingSince(request.groupId, weekAgo)]);
  // A question's replies, oldest first: messages the group assistant read after it asked, and after the newest one seen when it asked. The read
  // time decides, not when the observer stored them (the Turn's end): what was read before asking, in the same Turn, is not a reply. A message
  // whose read time is unknown is not a reply: better to let a question through than to stop it wrongly.
  const asked = (q: GroupOutbound) => Date.parse(q.createdAt);
  const replies = (q: GroupOutbound) => incoming.filter(m => m.readAt !== null && Date.parse(m.readAt) > asked(q)
    && (q.seenCursor === null || cursorAfter(m.cursor, q.seenCursor))).reverse();
  const verdict = judge({ text: request.text, kind: request.kind, dailyTodoAllowed, recent: recent.map(o => o.text),
    questions: questions.map(q => ({ text: q.text, replies: replies(q) })), practices: book, owners: settings.owners, tuning: settings.tuning });
  return reply(await store.save({ outboundId: request.outboundId, groupId: request.groupId, sessionId: target.sessionId, text: request.text, kind: request.kind,
    verdict: verdict.verdict === "blocked" && mode === "observe" ? "would_block" : verdict.verdict, rules: verdict.findings.map(f => f.rule), findings: verdict.findings, isQuestion: verdict.isQuestion, withResult: verdict.withResult,
    seenCursor: lastIncoming, actorId: actor.actorId, createdAt: now }), false);
}

/**
 * Record a message that was sent while the gate could not be reached. It is judged as the gate only observes (it is already in the group: a
 * broken rule is would_block, never blocked), dated when it was sent (not later than now, not more than 7 days back), and its send result is
 * written at once with a detail that says the gate was not asked. An operation already recorded only takes its missing result.
 */
export async function recordLateOutbound(store: LateOutboundStore, practices: (groupId: string) => Promise<ReadonlyArray<{ text: string; keywords: readonly string[] }>>,
  actor: { actorId: string; mayWrite(sessionActorId: string): boolean }, request: LateOutboundRequest, now: string): Promise<GroupOutbound> {
  const sentAt = Date.parse(request.sentAt), at = Number.isNaN(sentAt) || sentAt > Date.parse(now) || sentAt < Date.parse(now) - 7 * 86_400_000 ? now : new Date(sentAt).toISOString();
  const judged = await submitOutbound(store, practices, actor, request, at, "observe");
  if (judged.outbound.verdict === "blocked") return judged.outbound;
  // A send whose end was never seen keeps no result (pending): it may have reached the group, and it is counted so (a notice's mayBeInGroup).
  if (request.sent === null) return judged.outbound;
  const detail = `${LATE_DETAIL_PREFIX}${request.detail ? `：${request.detail}` : ""}`.slice(0, 500);
  return await store.markSent(request.outboundId, { sent: request.sent, detail, at }) ?? judged.outbound;
}
