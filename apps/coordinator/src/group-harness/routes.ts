// Read routes of the 群助手 harness (docs/architecture/group-assistant-harness.md): the patrol, the review and the Leader's daily report read here.
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { hasPermission, isProjectMember, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { WorkflowService } from "@evoloop/core";
import { PgGroupNotices } from "@evoloop/adapter-postgres/group-notice";
import { findPlace, PgGroupFind } from "@evoloop/adapter-postgres/group-find";
import { GroupHarnessConflict, PgGroupHarness, PgGroupLedger, PgGroupOrders, PgGroupOutbound, PgGroupTakeovers } from "@evoloop/adapter-postgres/group-harness";
import { DEFAULT_GATE_SETTINGS, OutboundRefusal, readSendGate, recordLateOutbound, SendGateUnavailable, submitOutbound, type GateSettings, type LateOutboundStore, type SendGateMode } from "./outbound.js";
import { FIND_DAYS, findWords, type FindSettings } from "./find.js";
import { isTimeZone, ledgerWindow } from "./ledger.js";
import { answerProblem } from "./takeovers.js";

const uuid = z.uuid();
export async function groupHarnessReader(service: Pick<WorkflowService, "getProject">, principal: Principal | null, projectId: string): Promise<Principal> {
  if (!principal || !isProjectMember(principal, projectId)) throw new DomainError("FORBIDDEN", "The group harness requires project membership");
  await service.getProject(principal, projectId);
  return principal;
}
/**
 * Who may write for one group: the group assistant Session's own business actor (it answers its takeovers and writes its practices), or a
 * project member with management permission (the owner, the Leader). Both need Task write permission.
 */
export function mayWriteForGroup(principal: Principal, projectId: string, sessionActorId: string | null): boolean {
  if (!hasPermission(principal, projectId, "task")) return false;
  return principal.actorId === sessionActorId || hasPermission(principal, projectId, "management");
}
/** Who reads what was said in a group: whoever may write there. Of all groups at once: a project manager. */
export async function readsGroupWords(pool: Pool, who: Principal, projectId: string, groupId: string | undefined): Promise<void> {
  const group = groupId ? await new PgGroupTakeovers(pool, projectId).groupSession(groupId) : null;
  if (!mayWriteForGroup(who, projectId, group?.sessionActorId ?? null))
    throw new DomainError("FORBIDDEN", groupId ? "Only this group's assistant or a project manager reads what was said in it" : "Only a project manager reads what was said in every group: name one with groupId (--group)");
}
const conflict = async <T>(work: () => Promise<T>): Promise<T> => {
  try { return await work(); }
  catch (error) { if (error instanceof GroupHarnessConflict) throw new DomainError(error.code, error.message); throw error; }
};
const orderRef = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const keywords = z.array(z.string().trim().min(1).max(30)).max(5).default([]);
/** The send gate's mode for one project: enforce only when its enabled groupHarness entry says so. */
export type SendGateModeOf = (projectId: string) => Promise<SendGateMode>;
/** The gate's thresholds and the group's owners for one project and group; throws when the configuration cannot be read. */
export type GateSettingsOf = (projectId: string, groupId: string) => Promise<GateSettings>;
export interface LateOutboundRouteDeps {
  service: Pick<WorkflowService, "getProject">;
  outbound(projectId: string): LateOutboundStore;
  practices(projectId: string, groupId: string): Promise<ReadonlyArray<{ text: string; keywords: readonly string[] }>>;
  /**
   * A send that relayed a group notice (§5.8): recorded as that notice's relay into this group, as a judged send is. False: the notice was not
   * written to this group, so there is nothing to record it against (the send is recorded all the same).
   */
  relay?(projectId: string, noticeId: string, groupId: string, outboundId: string, at: string): Promise<boolean>;
  now(): string;
}
/**
 * A message the CLI sent while the gate could not be reached (fail-open in an observing project), recorded once the gate answers again. Only the
 * group's own assistant or a manager may record it; a message already on record takes its result only from its sender or a manager, as /result.
 */
export function registerLateOutboundRoute(app: FastifyInstance, deps: LateOutboundRouteDeps): void {
  app.post("/api/projects/:projectId/group-harness/outbound/:outboundId/late", async request => {
    const p = z.strictObject({ projectId: uuid, outboundId: uuid }).parse(request.params);
    // noticeId: sent with --for-notice while the gate was away; kept so that the late record still counts as that notice possibly in the group.
    const { noticeId, ...body } = z.strictObject({ groupId: uuid, text: z.string().trim().min(1).max(2000), kind: z.enum(["message", "daily_todo"]).default("message"), sent: z.boolean().nullable(),
      detail: z.string().trim().min(1).max(450).nullable().default(null), sentAt: z.iso.datetime({ offset: true }), noticeId: uuid.optional() }).parse(request.body);
    const who = await groupHarnessReader(deps.service, request.principal, p.projectId);
    const store = deps.outbound(p.projectId);
    const existing = await store.outbound(p.outboundId);
    if (existing && existing.actorId !== who.actorId && !hasPermission(who, p.projectId, "management")) throw new DomainError("FORBIDDEN", "Only the sender records its send result");
    try {
      const recorded = await recordLateOutbound(store, groupId => deps.practices(p.projectId, groupId), { actorId: who.actorId, mayWrite: sessionActorId => mayWriteForGroup(who, p.projectId, sessionActorId) },
        { ...body, outboundId: p.outboundId }, deps.now());
      if (noticeId && deps.relay) await deps.relay(p.projectId, noticeId, body.groupId, p.outboundId, deps.now());
      return recorded;
    } catch (error) { if (error instanceof OutboundRefusal) throw new DomainError(error.code, error.message); throw error; }
  });
}

/** Who may look for words: what the private configuration says of the project, and how many groups an identity signs for. */
export interface FindAccess { settings(projectId: string): Promise<FindSettings | null>; groupsServedBy(projectId: string, actorId: string): Promise<number> }
export const NOBODY_FINDS: FindAccess = { settings: async () => null, groupsServedBy: async () => 0 };

export function registerGroupHarnessRoutes(app: FastifyInstance, service: WorkflowService, pool: Pool, clock: { now(): string } = { now: () => new Date().toISOString() },
  sendGateMode: SendGateModeOf = async () => "observe", gateSettings: GateSettingsOf = async () => DEFAULT_GATE_SETTINGS,
  /** `ownSessionsOfOthers`: of these Sessions, those somebody opened for themselves and this reader is not that person. */
  find: FindAccess & { ownSessionsOfOthers(projectId: string, sessionIds: string[], actorId: string): Promise<readonly string[]> } = { ...NOBODY_FINDS, ownSessionsOfOthers: async () => [] }): void {
  const project = (raw: unknown) => z.strictObject({ projectId: uuid }).parse(raw);
  const readsWords = (who: Principal, projectId: string, groupId: string | undefined) => readsGroupWords(pool, who, projectId, groupId);
  app.get("/api/projects/:projectId/group-harness/problem-cards", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ includeSuperseded: z.enum(["true", "false"]).optional(), limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    return { items: await new PgGroupHarness(pool, p.projectId).cards({ includeSuperseded: q.includeSuperseded === "true", limit: q.limit }) };
  });
  app.get("/api/projects/:projectId/group-harness/problem-cards/:errorCode", async request => {
    const p = z.strictObject({ projectId: uuid, errorCode: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/) }).parse(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ generation: z.coerce.number().int().min(1).optional() }).parse(request.query);
    const store = new PgGroupHarness(pool, p.projectId);
    const card = await store.card(p.errorCode, q.generation);
    if (!card) throw new DomainError("NOT_FOUND", "Problem card is unavailable");
    return { card, occurrences: await store.occurrences(card.errorCode, card.generation) };
  });

  app.get("/api/projects/:projectId/group-harness/takeovers", async request => {
    const p = project(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), sessionId: uuid.optional(), state: z.enum(["open", "answered"]).optional(), since: z.iso.datetime({ offset: true }).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    // An excerpt of what was said is in each.
    await readsWords(who, p.projectId, q.groupId);
    return { items: await new PgGroupTakeovers(pool, p.projectId).takeovers(q) };
  });
  app.post("/api/projects/:projectId/group-harness/takeovers/:takeoverId/answer", async request => {
    const p = z.strictObject({ projectId: uuid, takeoverId: uuid }).parse(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const body = z.strictObject({ cause: z.string().trim().min(1).max(1000),
      practice: z.strictObject({ text: z.string().trim().min(1).max(500), keywords, scope: z.enum(["group", "project"]).default("group") }).optional(),
      noPracticeReason: z.string().trim().min(1).max(500).optional() }).parse(request.body);
    const store = new PgGroupTakeovers(pool, p.projectId);
    const takeover = await store.takeover(p.takeoverId);
    if (!takeover) throw new DomainError("NOT_FOUND", "Takeover is unavailable");
    const group = await store.groupSession(takeover.groupId);
    if (!mayWriteForGroup(who, p.projectId, group?.sessionActorId ?? null))
      throw new DomainError("FORBIDDEN", "Only this group's assistant or a project manager answers its takeover");
    if (body.practice?.scope === "project" && !hasPermission(who, p.projectId, "management"))
      throw new DomainError("FORBIDDEN", "A practice for every group needs management permission");
    const problem = answerProblem(body);
    if (problem) throw new DomainError(problem.code, problem.message);
    return conflict(() => store.answer({ takeoverId: p.takeoverId, cause: body.cause, actorId: who.actorId, at: clock.now(), practice: body.practice, noPracticeReason: body.noPracticeReason }));
  });
  app.get("/api/projects/:projectId/group-harness/practices", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ forGroup: uuid.optional(), groupId: uuid.optional(), includeRetired: z.enum(["true", "false"]).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(request.query);
    return { items: await new PgGroupTakeovers(pool, p.projectId).practices({ ...q, includeRetired: q.includeRetired === "true" }) };
  });
  app.post("/api/projects/:projectId/group-harness/practices", async request => {
    const p = project(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const body = z.strictObject({ practiceId: uuid, groupId: uuid.nullable(), text: z.string().trim().min(1).max(500), keywords,
      sourceKind: z.enum(["group_message", "leader"]), sourceRef: z.string().trim().min(1).max(200).nullable().default(null) }).parse(request.body);
    const store = new PgGroupTakeovers(pool, p.projectId);
    const group = body.groupId ? await store.groupSession(body.groupId) : null;
    if (body.groupId && !group) throw new DomainError("NOT_FOUND", "Group is unavailable");
    if (body.groupId ? !mayWriteForGroup(who, p.projectId, group!.sessionActorId) : !(hasPermission(who, p.projectId, "task") && hasPermission(who, p.projectId, "management")))
      throw new DomainError("FORBIDDEN", "Only the group's assistant or a project manager writes its practice book; every group needs management permission");
    const saved = await store.addPractice({ ...body, writtenBy: who.actorId, at: clock.now() });
    if (saved.text !== body.text || saved.groupId !== body.groupId || saved.writtenBy !== who.actorId)
      throw new DomainError("PRACTICE_ID_CONFLICT", "This practice id already holds a different practice");
    return saved;
  });
  app.post("/api/projects/:projectId/group-harness/practices/:practiceId/retire", async request => {
    const p = z.strictObject({ projectId: uuid, practiceId: uuid }).parse(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    if (!hasPermission(who, p.projectId, "management")) throw new DomainError("FORBIDDEN", "Retiring a practice needs management permission");
    const body = z.strictObject({ reason: z.string().trim().min(1).max(500) }).parse(request.body);
    const practice = await new PgGroupTakeovers(pool, p.projectId).retirePractice(p.practiceId, who.actorId, body.reason, clock.now());
    if (!practice) throw new DomainError("NOT_FOUND", "Practice is unavailable");
    return practice;
  });

  app.get("/api/projects/:projectId/group-harness/orders", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), state: z.enum(["open", "done"]).optional(), stuckHours: z.coerce.number().int().min(1).max(720).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(request.query);
    const stuckSince = q.stuckHours ? new Date(Date.parse(clock.now()) - q.stuckHours * 3_600_000).toISOString() : undefined;
    return { items: await new PgGroupOrders(pool, p.projectId).orders({ groupId: q.groupId, state: q.state, stuckSince, limit: q.limit }) };
  });
  app.get("/api/projects/:projectId/group-harness/order-reminders", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), orderRef: orderRef.optional(), since: z.iso.datetime({ offset: true }).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    return { items: await new PgGroupOrders(pool, p.projectId).reminders(q) };
  });
  const orderWriter = async (request: { principal: Principal | null }, projectId: string, groupId: string): Promise<Principal> => {
    const who = await groupHarnessReader(service, request.principal, projectId);
    const group = await new PgGroupTakeovers(pool, projectId).groupSession(groupId);
    if (!group) throw new DomainError("NOT_FOUND", "Group is unavailable");
    if (!mayWriteForGroup(who, projectId, group.sessionActorId)) throw new DomainError("FORBIDDEN", "Only this group's assistant or a project manager writes its orders");
    return who;
  };
  app.post("/api/projects/:projectId/group-harness/orders", async request => {
    const p = project(request.params);
    const body = z.strictObject({ groupId: uuid, orderRef, step: z.string().trim().min(1).max(100).nullable().optional(), waitingOn: z.enum(["them", "us"]).nullable().optional(),
      remindAt: z.iso.datetime({ offset: true }).nullable().optional(), remindNote: z.string().trim().min(1).max(300).nullable().optional(),
      note: z.string().trim().min(1).max(300).nullable().optional() }).parse(request.body);
    if (body.remindNote && body.remindAt === null) throw new DomainError("INVALID_INPUT", "A reminder note needs a reminder time");
    const who = await orderWriter(request, p.projectId, body.groupId);
    const store = new PgGroupOrders(pool, p.projectId);
    if (body.remindNote && body.remindAt === undefined && !(await store.order(body.groupId, body.orderRef))?.remindAt)
      throw new DomainError("INVALID_INPUT", "A reminder note needs a reminder time: add --remind-at");
    const order = await store.setOrder({ ...body, actorId: who.actorId, at: clock.now() });
    if (!order) throw new DomainError("NOT_FOUND", "Group is unavailable");
    return order;
  });
  app.post("/api/projects/:projectId/group-harness/orders/done", async request => {
    const p = project(request.params);
    const body = z.strictObject({ groupId: uuid, orderRef }).parse(request.body);
    const who = await orderWriter(request, p.projectId, body.groupId);
    const order = await new PgGroupOrders(pool, p.projectId).doneOrder(body.groupId, body.orderRef, who.actorId, clock.now());
    if (!order) throw new DomainError("NOT_FOUND", "Order is unavailable");
    return order;
  });

  // The send gate (§5.5): judge one message before the CLI sends it, then record what the send command did.
  app.post("/api/projects/:projectId/group-harness/outbound", async (request, reply) => {
    const p = project(request.params);
    // noticeId: this message relays a group notice (§5.8) the group's assistant was given; its send is then counted as that notice reaching the group.
    const { noticeId, ...body } = z.strictObject({ outboundId: uuid, groupId: uuid, text: z.string().trim().min(1).max(2000), kind: z.enum(["message", "daily_todo"]).default("message"),
      noticeId: uuid.optional() }).parse(request.body);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const takeovers = new PgGroupTakeovers(pool, p.projectId);
    const groupNotices = new PgGroupNotices(pool, p.projectId);
    if (noticeId && !(await groupNotices.notice(noticeId))?.deliveries.some(d => d.groupId === body.groupId))
      throw new DomainError("NOT_FOUND", "This notice was not written to this group");
    let gate: { mode: SendGateMode; settings: GateSettings };
    try {
      gate = await readSendGate(async () => ({ mode: await sendGateMode(p.projectId), settings: await gateSettings(p.projectId, body.groupId) }),
        error => request.log.warn({ code: "SEND_GATE_UNAVAILABLE", projectId: p.projectId, err: error }, "send gate configuration unreadable; nothing judged"));
    } catch (error) {
      if (error instanceof SendGateUnavailable) return reply.code(503).send({ code: "SEND_GATE_UNAVAILABLE", message: error.message });
      throw error;
    }
    try {
      return await submitOutbound(new PgGroupOutbound(pool, p.projectId), async groupId => (await takeovers.practices({ forGroup: groupId, limit: 200 })).map(x => ({ text: x.text, keywords: x.keywords })),
        { actorId: who.actorId, mayWrite: sessionActorId => mayWriteForGroup(who, p.projectId, sessionActorId) }, body, clock.now(), gate.mode, gate.settings)
        .then(async judged => { if (noticeId) await groupNotices.recordRelay(noticeId, body.groupId, body.outboundId, clock.now()); return judged; });
    } catch (error) { if (error instanceof OutboundRefusal) throw new DomainError(error.code, error.message); throw error; }
  });
  registerLateOutboundRoute(app, { service, now: () => clock.now(), outbound: projectId => new PgGroupOutbound(pool, projectId),
    practices: async (projectId, groupId) => (await new PgGroupTakeovers(pool, projectId).practices({ forGroup: groupId, limit: 200 })).map(x => ({ text: x.text, keywords: x.keywords })),
    relay: async (projectId, noticeId, groupId, outboundId, at) => {
      const notices = new PgGroupNotices(pool, projectId);
      if (!(await notices.notice(noticeId))?.deliveries.some(d => d.groupId === groupId)) return false;
      await notices.recordRelay(noticeId, groupId, outboundId, at);
      return true;
    } });
  app.post("/api/projects/:projectId/group-harness/outbound/:outboundId/result", async request => {
    const p = z.strictObject({ projectId: uuid, outboundId: uuid }).parse(request.params);
    const body = z.strictObject({ sent: z.boolean(), detail: z.string().trim().min(1).max(500).nullable().default(null) }).parse(request.body);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const store = new PgGroupOutbound(pool, p.projectId);
    const outbound = await store.outbound(p.outboundId);
    if (!outbound) throw new DomainError("NOT_FOUND", "Outbound message is unavailable");
    if (outbound.actorId !== who.actorId && !hasPermission(who, p.projectId, "management")) throw new DomainError("FORBIDDEN", "Only the sender records its send result");
    if (outbound.verdict === "blocked") throw new DomainError("OUTBOUND_BLOCKED", "A blocked message was not sent");
    return store.markSent(p.outboundId, { ...body, at: clock.now() });
  });
  app.get("/api/projects/:projectId/group-harness/outbound", async request => {
    const p = project(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), verdict: z.enum(["pass", "blocked", "would_block"]).optional(), since: z.iso.datetime({ offset: true }).optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100) }).parse(request.query);
    await readsWords(who, p.projectId, q.groupId);
    return { items: await new PgGroupOutbound(pool, p.projectId).list(q) };
  });

  /** An account of the Hub may carry the same name and is another. An identity several groups share speaks for each of them, whoever wrote its name down. */
  const mayFind = async ({ params, principal: who }: { params: unknown; principal: Principal | null }): Promise<boolean> => {
    const projectId = z.object({ projectId: uuid }).safeParse(params).data?.projectId;
    return !!projectId && !!who && who.origin !== "hub" && hasPermission(who, projectId, "session") && !!(await find.settings(projectId))?.readers.includes(who.actorId) && await find.groupsServedBy(projectId, who.actorId) < 2;
  };
  // 按词找, for whom the private configuration names. A POST: each time is written down first, and the word stays out of the address.
  void app.register(async at => {
    // To everybody else nothing is at this address, whatever they send there: an unknown address takes a body of any kind, or of none, and leaves it.
    at.addContentTypeParser("*", (_request, _body, done) => done(null));
    at.post("/api/projects/:projectId/group-harness/find", { preValidation: async (request, reply) => { if (!await mayFind(request)) { reply.callNotFound(); return reply; } } }, async (request, reply) => {
      const { projectId } = project(request.params), who = await groupHarnessReader(service, request.principal, projectId), settings = await find.settings(projectId);
      if (!settings) { reply.callNotFound(); return reply; }
      const q = z.strictObject({ has: z.string().trim().min(1).max(100).regex(/^[^\x00-\x1f\x7f]+$/), groupId: uuid.optional(), since: z.iso.datetime({ offset: true }).optional(), until: z.iso.datetime({ offset: true }).optional(),
        after: z.string().max(600).refine(findPlace, "写上一次回答里给的 next").optional(), limit: z.number().int().min(1).max(50).default(20) }).parse(request.body);
      const window = ledgerWindow(clock.now(), q.since, q.until, FIND_DAYS);
      if (!window) throw new DomainError("INVALID_INPUT", `开始要早于结束，一次最多找 ${FIND_DAYS} 天。`);
      const mayRead = async (ids: string[]) => {
        const mine = ids.filter(id => mayAccessSession(who, projectId, id)), others = new Set(mine.length ? await find.ownSessionsOfOthers(projectId, mine, who.actorId) : []);
        return new Set(mine.filter(id => !others.has(id)));
      };
      return { has: q.has, ...window, ...await findWords(new PgGroupFind(pool, projectId), mayRead, settings, { actorId: who.actorId, now: () => clock.now(), word: q.has, groupId: q.groupId, ...window, after: q.after, limit: q.limit }) };
    });
  });

  // The per-turn ledger (§5.6): per group and local day, or per Turn. The review and the daily report read this instead of the chat.
  app.get("/api/projects/:projectId/group-harness/ledger", async request => {
    const p = project(request.params);
    await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), sessionId: uuid.optional(), since: z.iso.datetime({ offset: true }).optional(), until: z.iso.datetime({ offset: true }).optional(),
      by: z.enum(["day", "turn"]).default("day"), timeZone: z.string().min(1).max(64).refine(isTimeZone, "Unknown time zone").default("Asia/Shanghai"),
      limit: z.coerce.number().int().min(1).max(500).default(200) }).parse(request.query);
    const window = ledgerWindow(clock.now(), q.since, q.until);
    if (!window) throw new DomainError("INVALID_INPUT", "since must be before until, at most 92 days apart");
    const ledger = new PgGroupLedger(pool, p.projectId);
    if (q.by === "turn") return { by: "turn", ...window, items: await ledger.turns({ ...window, groupId: q.groupId, sessionId: q.sessionId, limit: q.limit }) };
    if (q.sessionId) throw new DomainError("INVALID_INPUT", "sessionId reads Turns: add by=turn");
    return { by: "day", ...window, timeZone: q.timeZone, items: await ledger.days({ ...window, groupId: q.groupId, timeZone: q.timeZone }) };
  });
}
