// 群里作答 (docs/product/decisions-and-authority.md#群里作答): the group assistant, or a manager, points at a group message that answers an open
// decision request; the service reads who wrote it and what it says from the group's own records, and closes the one request it answers, asks
// 是指哪一条 once when it fits several, or refuses. Nothing the recorder says about the speaker or the words is taken on trust.
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import type { DecisionGroupAnswer } from "@evoloop/contracts/decision-requests";
import type { WorkflowService } from "@evoloop/core";
import { shortIds } from "@evoloop/core/group-answer";
import { PgDecisionGroupAnswers, type GroupAnswerSettleContext, type GroupSpeakerBinding } from "@evoloop/adapter-postgres/decision-group-answers";
import { PgGroupTakeovers, stableUuid } from "@evoloop/adapter-postgres/group-harness";
import type { GroupHarnessEntry } from "./configuration.js";
import { groupHarnessReader, mayWriteForGroup, readsGroupWords } from "./routes.js";

/** The senders of one group that the private configuration binds to an identity. Only an enabled entry counts: the harness stores the messages. */
export function groupSpeakersOf(entries: readonly Pick<GroupHarnessEntry, "projectId" | "enabled" | "groups">[], projectId: string, groupId: string): GroupSpeakerBinding[] {
  const entry = entries.find(e => e.enabled && e.projectId === projectId);
  return (entry?.groups.find(g => g.groupId === groupId)?.owners ?? []).flatMap(o => o.actorId ? [{ senderId: o.senderId, actorId: o.actorId, label: o.label }] : []);
}

type Store = Pick<PgDecisionGroupAnswers, "submit" | "settle" | "claim" | "list" | "waiting" | "waitingAll" | "unnoticed" | "markNotice" | "returnedToCaller">;
export interface GroupAnswerDeps {
  store(projectId: string): Store;
  /** The group's bound senders; throws when the configuration cannot be read (nothing is settled then). */
  speakers(projectId: string, groupId: string): Promise<GroupSpeakerBinding[]>;
  /** The decision subjects an identity holds now in the project. */
  subjectsFor(projectId: string, actorId: string): string[];
  now(): string;
}

const context = async (deps: GroupAnswerDeps, projectId: string, groupId: string): Promise<GroupAnswerSettleContext> => {
  const speakers = await deps.speakers(projectId, groupId);
  return { now: deps.now(), speakers, subjectsFor: actorId => deps.subjectsFor(projectId, actorId) };
};

/**
 * The ids of the noticed message and its operation: fixed by the submission and its attempt, so a retry posts the same message once, and a
 * submission pointed at again after MESSAGE_NOT_VERIFIED is told its new outcome in a new message.
 */
export const groupAnswerNoticeIds = (claimId: string, attempt = 1) => ({ messageId: stableUuid("evoloop-group-answer-notice", claimId, String(attempt)),
  operationId: stableUuid("evoloop-group-answer-notice-op", claimId, String(attempt)) });

/** The command that sends the 是指哪一条 question through the send gate; the submission's id is the operation, so it goes out once. */
export const clarificationCommand = (projectId: string, claim: DecisionGroupAnswer): string =>
  `evoloop group send --project ${projectId} --group ${claim.groupId} --operation ${claim.claimId} --stdin`;

/** What the recorder is told when the service settled its submission after the submission returned. */
/**
 * The one hint sent to the group when a reply answered nothing (the service wrote it on the refusal: how to answer those requests, with the
 * short id and an option letter where they have options). Once per message, through the send gate with the submission as its operation; none
 * for a question, none when no request there may be answered in the group, at most one a day per person and request.
 */
const hintFor = (claim: DecisionGroupAnswer): string | null => claim.state === "refused" && claim.question ? claim.question : null;

export function groupAnswerNotice(projectId: string, claim: DecisionGroupAnswer): string {
  const where = claim.evidence.kind === "incoming" ? `来信游标 ${claim.evidence.cursor}` : `发送闸记录 ${claim.evidence.outboundId}`;
  const head = `【群里作答 · 结果】你报的群消息（${where}）`;
  if (claim.state === "answered")
    return [`${head}已记为 ${claim.speakerLabel ?? claim.speaker} 对决定请求 ${shortIds([claim.requestId!]).get(claim.requestId!)} 的答复：${claim.answer}。`,
      "请在群里回一句已记下（短号和答案）。不要再让对方去工作台。"].join("\n");
  if (claim.state === "clarify" && claim.question)
    return [`${head}对得上 ${claim.candidates.length} 条待答的请求，没有猜。请把下面这句原样发到群里，只发一次：`, claim.question,
      `发送命令（标准输入就是上面那句）：${clarificationCommand(projectId, claim)}`,
      "对方回了短号以后，把那条回复也用 evoloop group answer 报上来。"].join("\n");
  if (claim.state === "clarify")
    return `${head}还是对不上唯一一条；“是指哪一条”已经问过（${claim.askedIn}），不要再问，等对方回短号，再把那条回复报上来。`;
  if (hintFor(claim))
    return [`${head}不是明确的答复，没有记成任何请求的答复（${claim.refusal!.code}）。请把下面这句原样发到群里，只发一次：`, hintFor(claim)!,
      `发送命令（标准输入就是上面那句）：${clarificationCommand(projectId, claim)}`].join("\n");
  return `${head}没有记成任何请求的答复：${claim.refusal?.code ?? claim.state}，${claim.refusal?.message ?? ""}`.trim();
}

/**
 * Settle the waiting submissions, one group's (its messages were just stored) or, with `groupId` null, the whole project's (each round, so that
 * one in a quiet group still runs out after a day), and tell the recorder of each one settled so. Each submission and each notice is tried on
 * its own: one that fails is reported and tried again next time, the others go on. A notice's message and operation ids come from the
 * submission, so however many loops post it, the group assistant gets one message.
 */
export async function settleGroupAnswers(deps: GroupAnswerDeps & {
  session(projectId: string, groupId: string): Promise<string | null>;
  post(sessionId: string, content: string, messageId: string, operationId: string): Promise<{ ok: boolean; definitelyRejected?: boolean | undefined; reason?: string | undefined }>;
  onError?(error: unknown, context: string): void;
}, projectId: string, groupId: string | null): Promise<number> {
  const store = deps.store(projectId);
  const report = deps.onError ?? (() => {});
  const waiting = groupId ? (await store.waiting(groupId)).map(claimId => ({ claimId, groupId })) : await store.waitingAll();
  // Each group's context is read once a round; a group whose configuration cannot be read is reported once and its submissions wait.
  const contexts = new Map<string, GroupAnswerSettleContext | null>();
  for (const item of waiting) {
    if (!contexts.has(item.groupId)) {
      try { contexts.set(item.groupId, await context(deps, projectId, item.groupId)); }
      catch (error) { contexts.set(item.groupId, null); report(error, `group answers of group ${item.groupId}`); }
    }
    const ctx = contexts.get(item.groupId);
    if (!ctx) continue;
    try { await store.settle(item.claimId, ctx, { later: true }); } catch (error) { report(error, `group answer ${item.claimId}`); }
  }
  let told = 0;
  for (const claim of await store.unnoticed()) {
    try {
      const sessionId = await deps.session(projectId, claim.groupId);
      if (!sessionId) { await store.markNotice(claim.claimId, claim.attempt, { refusal: "GROUP_HAS_NO_SESSION", at: deps.now() }); continue; }
      const ids = groupAnswerNoticeIds(claim.claimId, claim.attempt);
      const posted = await deps.post(sessionId, groupAnswerNotice(projectId, claim), ids.messageId, ids.operationId);
      if (posted.ok) { await store.markNotice(claim.claimId, claim.attempt, { messageId: ids.messageId, at: deps.now() }); told++; }
      else if (posted.definitelyRejected) await store.markNotice(claim.claimId, claim.attempt, { refusal: posted.reason ?? "REJECTED", at: deps.now() });
    } catch (error) { report(error, `group answer notice ${claim.claimId}`); }
  }
  return told;
}

const uuid = z.uuid();
const cursor = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
/** How a submission reads to its caller: the row, the short ids it names, and for a question, the command that sends it. */
function view(projectId: string, claim: DecisionGroupAnswer, created: boolean) {
  const named = [...(claim.requestId ? [claim.requestId] : []), ...claim.candidates];
  const short = shortIds(named);
  return { claim, created, shortIds: Object.fromEntries([...short.entries()]),
    ...(claim.state === "clarify" && claim.question ? { send: { text: claim.question, operation: claim.claimId, command: clarificationCommand(projectId, claim) } }
      : hintFor(claim) ? { send: { text: hintFor(claim)!, operation: claim.claimId, command: clarificationCommand(projectId, claim) } } : {}) };
}

export function registerDecisionAnswerRoutes(app: FastifyInstance, service: Pick<WorkflowService, "getProject">, pool: Pool, deps: Omit<GroupAnswerDeps, "store"> & { store?: GroupAnswerDeps["store"] }): void {
  const store = deps.store ?? ((projectId: string) => new PgDecisionGroupAnswers(pool, projectId));
  const full: GroupAnswerDeps = { ...deps, store };
  app.post("/api/projects/:projectId/group-harness/decision-answers", async request => {
    const p = z.strictObject({ projectId: uuid }).parse(request.params);
    const body = z.strictObject({ groupId: uuid, cursor: cursor.optional(), outboundId: uuid.optional(), requestRef: z.string().trim().max(64).regex(/^[0-9a-fA-F-]+$/).refine(ref => ref.replace(/-/g, "").length >= 8, "requestRef needs 8 or more hex digits").optional() })
      .refine(b => (b.cursor === undefined) !== (b.outboundId === undefined), "Give exactly one of cursor (an incoming message) or outboundId (a message sent through the send gate)")
      .parse(request.body);
    const who: Principal = await groupHarnessReader(service, request.principal, p.projectId);
    const group = await new PgGroupTakeovers(pool, p.projectId).groupSession(body.groupId);
    if (!group) throw new DomainError("NOT_FOUND", "Group is unavailable");
    if (!mayWriteForGroup(who, p.projectId, group.sessionActorId))
      throw new DomainError("FORBIDDEN", "Only this group's assistant or a project manager records an answer given in the group");
    const evidence = body.cursor !== undefined ? { kind: "incoming" as const, cursor: body.cursor } : { kind: "outbound" as const, outboundId: body.outboundId! };
    const s = store(p.projectId);
    const submitted = await s.submit({ groupId: body.groupId, evidence, requestRef: body.requestRef ?? null, submittedBy: who.actorId, at: deps.now() });
    if (submitted.claim.state !== "waiting") {
      // Settled by the harness since: when the one who reported it asks again, this answer is the result, so the notice still owed to it is
      // dropped (told once, not twice). Someone else asking does not cancel the reporter's notice.
      const dropped = who.actorId === submitted.claim.submittedBy && submitted.claim.notice.needed && !submitted.claim.notice.at && !submitted.claim.notice.refusal
        && await s.returnedToCaller(submitted.claim.claimId, submitted.claim.attempt);
      return view(p.projectId, dropped ? { ...submitted.claim, notice: { ...submitted.claim.notice, refusal: "RETURNED_TO_CALLER" } } : submitted.claim, submitted.created);
    }
    let ctx: GroupAnswerSettleContext;
    try { ctx = await context(full, p.projectId, body.groupId); }
    catch { throw new DomainError("CAPABILITY_UNAVAILABLE", "The group harness configuration cannot be read: the submission is kept and settled once it can"); }
    const settled = await s.settle(submitted.claim.claimId, ctx);
    return view(p.projectId, settled.claim, submitted.created);
  });
  app.get("/api/projects/:projectId/group-harness/decision-answers", async request => {
    const p = z.strictObject({ projectId: uuid }).parse(request.params);
    const who = await groupHarnessReader(service, request.principal, p.projectId);
    const q = z.strictObject({ groupId: uuid.optional(), state: z.enum(["waiting", "answered", "clarify", "resolved", "lapsed", "refused"]).optional(),
      since: z.iso.datetime({ offset: true }).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(request.query);
    // The message itself is in each.
    await readsGroupWords(pool, who, p.projectId, q.groupId);
    return { items: await store(p.projectId).list(q) };
  });
}
