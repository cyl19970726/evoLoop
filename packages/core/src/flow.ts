import type { Principal } from "@evoloop/contracts";
import { DomainError, type Transaction } from "@evoloop/contracts/ports";
import { flowProblems, flowVerdictWords, type FlowCommand, type FlowCheck, type FlowRevision } from "@evoloop/contracts/flow";

function fail(code: string, message: string): never { throw new DomainError(code, message); }

/**
 * One revision of one named Flow. The member names are checked against the current team revision and recorded with
 * it; a Task pins the Flow revision it was registered under, so a later revision never changes a registered Task.
 */
export async function applyFlow(tx: Transaction, principal: Principal, c: FlowCommand, at: string) {
  const store = tx.flows ?? fail("CAPABILITY_UNAVAILABLE", "Flow storage unavailable");
  const previous = await store.get(c.name);
  if ((previous?.version ?? 0) !== c.expectedVersion) fail("VERSION_CONFLICT", "Flow changed. Read flow show.");
  if (!c.spec && !previous?.spec) fail("FLOW_NOT_FOUND", "There is no current revision of this Flow to retire");
  const team = await tx.team?.current() ?? null;
  if (c.spec) {
    const problems = flowProblems(c.name, c.spec, team?.spec ?? null, await store.current());
    if (problems.length) fail(problems[0]!.code === "KIND_CLAIMED" ? "FLOW_KIND_CLAIMED" : "FLOW_MEMBER_INVALID",
      problems.map(p => `${p.path}: ${p.message}`).join("; "));
  }
  const version = c.expectedVersion + 1;
  await store.configure({ projectId: c.projectId, name: c.name, version, spec: c.spec,
    teamVersion: c.spec ? team?.version ?? null : null, actorId: principal.actorId, reason: c.reason, at });
  return {
    result: { status: "applied" as const, operationId: c.operationId, entityId: c.projectId, version },
    effects: [{ kind: c.type, entityId: c.projectId, version }],
  };
}

/**
 * The Flow revision that claims a Task kind, and the member its first required check goes to now. Null when no current
 * Flow claims the kind or nobody listed for that check is bound: the Task then keeps the acceptance it declared.
 * With `named`, the creator named a consumer: the Flow takes the Task only when that consumer is a member of the first
 * check step, and picks the named consumer's seat first.
 */
export async function flowPin(tx: Transaction, taskId: string, kind: string, named?: string) {
  const flow = (await tx.flows?.current() ?? []).find(f => f.spec?.for.taskKind.some(k => k === kind));
  const first = flow?.spec?.checks.find(c => c.required && !c.when);
  if (!flow || !first) return null;
  if (named !== undefined && !(await tx.flows!.stepActors(first.to, flow.teamVersion)).includes(named)) return null;
  // A named consumer is taken over only as itself: with none of its seats bound to a Session, the Task stays as written
  // (arranged by hand) rather than going to someone else.
  if (named !== undefined && !(await tx.flows!.boundStepActors(first.to)).includes(named)) return null;
  const consumer = await tx.flows!.pick({ taskId, checkId: first.id, names: first.to, teamVersion: flow.teamVersion, preferred: named ?? null });
  if (named !== undefined && consumer !== named) return null;
  return consumer ? { flowName: flow.name, flowVersion: flow.version, consumer } : null;
}

/** The members whose check items are queued for this Delivery of a pinned Task. */
export async function flowRecipients(tx: Transaction, proposal: { flowName?: string } | null, deliveryId: string) {
  if (!proposal?.flowName) return [];
  return (await tx.flows?.checkItems(deliveryId) ?? []).map(item => item.recipient);
}

/** Whether a `when`/`accept` step applies to this Delivery's Task and the verdict on its commit. */
type ReviewedDelivery = { taskId: string; artifactRevision: string; submittedByActorId?: string | null; actorId?: string | null };
/** The author of a Delivery, the same way everywhere: who submitted it, else who recorded it. */
const deliveryAuthor = (delivery: ReviewedDelivery) => delivery.submittedByActorId ?? delivery.actorId ?? null;
function reviewState(tx: Transaction, flow: FlowRevision, check: FlowCheck, delivery: ReviewedDelivery) {
  return tx.flows!.reviewState({ taskId: delivery.taskId, commit: delivery.artifactRevision, names: check.to,
    teamVersion: flow.teamVersion, author: deliveryAuthor(delivery) });
}

/**
 * Whether this observer's only check items on the Delivery are `accept: verdict` steps: then plain use would never
 * settle the step, so the observation must carry a verdict.
 */
export async function flowVerdictRequired(tx: Transaction, proposal: { flowName?: string; flowVersion?: number } | null,
  deliveryId: string, observer: string) {
  if (!proposal?.flowName) return false;
  const mine = (await tx.flows?.checkItems(deliveryId) ?? []).filter(item => item.recipient === observer);
  if (!mine.length) return false;
  const flow = await tx.flows?.get(proposal.flowName, proposal.flowVersion);
  const verdictSteps = new Set(flow?.spec?.checks.filter(c => c.accept === "verdict").map(c => c.id) ?? []);
  // Any open verdict item still waiting for this person's verdict: a plain observation would leave it unanswered.
  const closed = new Set(["superseded", "cancelled", "withdrawn"]);
  return mine.some(item => verdictSteps.has(item.checkId) && !closed.has(item.state ?? "") && !item.verdictGiven);
}

/**
 * A nominated commit delivered again while its latest verdict (recorded on a Delivery) is 要改 or 不通过: the review is
 * not queued again, so the author gets the rework that verdict asked for, reusing its observation. Gate lines have no
 * observation to point at; they only decide queueing and closing.
 */
export async function flowReturnedCommitObservation(tx: Transaction, proposal: { flowName?: string; flowVersion?: number } | null,
  delivery: ReviewedDelivery) {
  if (!proposal?.flowName) return null;
  const flow = await tx.flows?.get(proposal.flowName, proposal.flowVersion);
  for (const check of flow?.spec?.checks.filter(c => c.accept === "verdict") ?? []) {
    const state = await reviewState(tx, flow!, check, delivery);
    if ((check.when !== "nominated" || state.nominated) && (state.verdict === "changes" || state.verdict === "reject") && state.verdictObservationId)
      return { id: state.verdictObservationId, verdict: state.verdict };
  }
  return null;
}

/** The identities that may give a verdict on this Delivery: members of an `accept: verdict` step of the pinned Flow, the author left out. */
export async function flowVerdictReviewers(tx: Transaction, proposal: { flowName?: string; flowVersion?: number } | null,
  delivery: ReviewedDelivery) {
  if (!proposal?.flowName) return [];
  const flow = await tx.flows?.get(proposal.flowName, proposal.flowVersion);
  const reviewers = new Set<string>();
  for (const check of flow?.spec?.checks.filter(c => c.accept === "verdict") ?? [])
    for (const actor of (await reviewState(tx, flow!, check, delivery)).reviewers) reviewers.add(actor);
  return [...reviewers];
}

/**
 * Closure of a pinned Task: every required check of the pinned revision has an item on this Delivery, and that item's
 * recipient's own latest observation of the Delivery is an independent agent `used`.
 */
export async function requireFlowChecksUsed(tx: Transaction, proposal: { flowName?: string; flowVersion?: number },
  delivery: ReviewedDelivery & { id: string }) {
  const flow = await tx.flows?.get(proposal.flowName!, proposal.flowVersion);
  if (!flow?.spec) fail("FLOW_UNAVAILABLE", "The pinned Flow revision cannot be read");
  const items = await tx.flows!.checkItems(delivery.id);
  const observations = (await tx.listObservations(delivery.taskId)).filter(o => o.deliveryId === delivery.id);
  const missing: string[] = [];
  for (const check of flow.spec.checks.filter(c => c.required)) {
    if (check.when || check.accept) {
      const state = await reviewState(tx, flow, check, delivery);
      if (check.when === "nominated" && !state.nominated) continue;
      if (check.accept === "verdict") {
        // Only 通过 on the commit of this Delivery settles it; an older commit's verdict does not carry over.
        if (state.verdict !== "pass") missing.push(`${check.id} (${state.verdict ? flowVerdictWords[state.verdict] : "还没有结论"} @ ${delivery.artifactRevision.slice(0, 12)})`);
        continue;
      }
    }
    const item = items.find(i => i.checkId === check.id);
    const latest = item && observations.filter(o => o.observer === item.recipient && o.actorId === item.recipient).at(-1);
    if (!item || latest?.result !== "used" || latest.observerKind !== "agent" || !delivery.submittedByActorId ||
        latest.actorId === delivery.submittedByActorId)
      missing.push(item ? `${check.id} (${item.recipient})` : check.id);
  }
  if (missing.length) fail("FLOW_CHECKS_INCOMPLETE", `Every required check of Flow ${flow.name} v${flow.version} needs independent use of the current Delivery; waiting: ${missing.join(", ")}`);
}
