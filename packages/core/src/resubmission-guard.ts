import { pullRequestBinding, pullRequestUrl, sendsNothingBack } from "@evoloop/contracts";
import { currentRound } from "./live-use.js";
import { DomainError, type Reader } from "@evoloop/contracts/ports";
import { canonicalTaskInputJson, taskInputSignature } from "./task-input.js";
import { samePieces } from "./task-parts.js";
import type { DeliveryPart } from "@evoloop/contracts/task-parts";

/** The one error code of this guard (Task 399fdac2): the artifact was already sent back and nothing it was judged against has changed. */
export const RESUBMIT_REJECTED_CODE = "RESUBMIT_REJECTED_ARTIFACT";

const firstSentence = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[。！？!?]|\.(?:\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > 300 ? `${sentence.slice(0, 300)}…` : sentence;
};

/**
 * Refuses a delivery that repeats an artifact the consumer already sent back. In this Task, the newest Delivery that has a `failed` or `notUsed` observation is looked at:
 * when the new artifact has the same fingerprint (`artifactRevision` and `contentHash`, which for a PR is its head commit; and the same pieces beside it) AND the Task's business input is still what it
 * was when that observation was made (title, content, acceptance, owner, basis and the like; a revision the system makes with the same content does not count), the delivery
 * is refused. A changed artifact, a changed Task, a last observation of `used`, or another Task is never refused. Reads only: nothing is written.
 * Both entries use it: the signed submission (`ordinary.submit`) and `delivery.record`.
 */
export async function assertNotRejectedResubmission(reader: Reader, taskId: string, artifact: { artifactRevision: string; contentHash: string; parts?: DeliveryPart[] | undefined }): Promise<void> {
  const task = await reader.getTask(taskId);
  if (!task) return;
  const observations = await reader.listObservations(taskId);
  const deliveries = await reader.listDeliveries(taskId);
  const proposal = await reader.getTaskProposal(taskId);
  const flowName = proposal?.flowName;
  const waits = (observation: (typeof observations)[number]) => sendsNothingBack(observation, flowName);
  const sentBack = new Map<string, (typeof observations)[number]>();
  for (const observation of observations) {
    if (observation.result !== "failed" && observation.result !== "notUsed") continue;
    const earlier = sentBack.get(observation.deliveryId);
    // A review that only could not check something does not hide the one that sent the Delivery back.
    if (!earlier || observation.createdAt > earlier.createdAt && (!waits(observation) || waits(earlier))) sentBack.set(observation.deliveryId, observation);
  }
  // A `bad` record of real use sends a Delivery back as well; only a change of the artifact or the Task lifts it.
  // Only a `used` Task is judged by its uses; the others never read those tables, which a database migrated only part way does not have.
  const uses = proposal?.completionBoundary === "used" ? await reader.liveUse?.listLiveUses(taskId) ?? [] : [];
  const badUses = uses.filter(use => use.result === "bad");
  const same = (delivery: (typeof deliveries)[number]) => delivery.artifactRevision.toLowerCase() === artifact.artifactRevision.toLowerCase() &&
    delivery.contentHash.toLowerCase() === artifact.contentHash.toLowerCase() && samePieces(delivery.parts, artifact.parts, task.projectId);
  for (const use of badUses) {
    const delivery = deliveries.find(item => item.id === use.deliveryId);
    if (!delivery || !same(delivery)) continue;
    if (await sameInput(reader, task, use.createdAt, delivery.taskRevisionId))
      throw new DomainError(RESUBMIT_REJECTED_CODE,
        `这份产物（${artifact.artifactRevision.slice(0, 12)}）已被退回：真用记录 ${use.id}（${use.actorId}）对交付 ${delivery.id}，`
        + `实际看到：${firstSentence(use.seen)} 产物和任务从那以后都没有变，请改好再交。`);
  }
  const candidates = deliveries.filter(delivery => sentBack.has(delivery.id));
  if (!candidates.length) return;
  const delivery = candidates.reduce((a, b) => (b.createdAt > a.createdAt || (b.createdAt === a.createdAt && b.id > a.id)) ? b : a);
  const observation = sentBack.get(delivery.id)!;
  // A `used` observation after that one (on this delivery or on a later one) means the judgement moved on: do not block.
  if (observations.some(item => item.result === "used" && item.createdAt > observation.createdAt)) return;
  if (!same(delivery)) return;
  // The Task changed since: the same artifact against the new Task is a fair new check.
  if (!await sameInput(reader, task, observation.createdAt, delivery.taskRevisionId)) return;
  if (waits(observation)) throw new DomainError(RESUBMIT_REJECTED_CODE,
    `这份产物（${artifact.artifactRevision.slice(0, 12)}）还在等验收，没有被退回：观察 ${observation.id}（${observation.observer}）对交付 ${delivery.id} 还有条目没核到。`
    + `产物和任务从那以后都没有变，不用再交一次；把缺的证据交给 ${observation.observer}，由它对同一份交付重新登记观察。`);
  const why = firstSentence(observation.reason || observation.evidence || "");
  throw new DomainError(RESUBMIT_REJECTED_CODE,
    `这份产物（${artifact.artifactRevision.slice(0, 12)}）已被退回：观察 ${observation.id}（${observation.observer}，${observation.result === "failed" ? "没做到" : "没用上"}）对交付 ${delivery.id}，`
    + `退回原因：${why || "（原因没有写）"} 产物和任务从那以后都没有变，再交一次只会让验收者重复核同一个东西。`
    + `请按退回原因修改后再交；如果认为不用改，请需求 Session 改任务的验收条件（任务有新修订后，同一份产物可以按新条件重新交）。`);
}

/** Whether the Task's business input is still what it was at `at`: its newest revision not after that moment (else `fallback`). */
async function sameInput(reader: Reader, task: NonNullable<Awaited<ReturnType<Reader["getTask"]>>>, at: string, fallback: string): Promise<boolean> {
  const revisions = await reader.listTaskRevisions(task.id);
  const then = revisions.filter(revision => revision.createdAt <= at)
    .reduce<(typeof revisions)[number] | null>((a, b) => !a || b.version > a.version ? b : a, null)?.id ?? fallback;
  try {
    return canonicalTaskInputJson(await taskInputSignature(reader, task, then)) === canonicalTaskInputJson(await taskInputSignature(reader, task));
  } catch { return false; } // what the Task was cannot be read back: do not guess a refusal
}

/** Bind a merge-boundary Task on its first PR delivery. Task revision order is the delivery order. */
export async function assertTaskPullRequest(reader: Reader, taskId: string,
  candidate: { artifactRef: string; artifactRevision: string; technicalResult: string }): Promise<void> {
  const boundary = (await reader.getTaskProposal(taskId))?.completionBoundary;
  const ref = pullRequestUrl(candidate.artifactRef);
  if (boundary === "used") {
    // A `used` Task may deliver something that is no pull request. Two pull requests in one round would leave it never handed over.
    if (!ref) return;
    const round = pullRequestBinding(await currentRound(reader, taskId, await reader.listDeliveries(taskId)));
    if (round.conflict || (round.url && round.url !== ref))
      throw new DomainError("TASK_PR_MISMATCH", `任务本轮已绑定 ${round.url}，请交付该 PR 的新提交。`);
    return;
  }
  if (boundary !== "merged") return;
  if (!ref && candidate.technicalResult === "failed") return; // A blocked Run may deliver a diagnostic report.
  if (!ref || !/^[a-f0-9]{40}$/i.test(candidate.artifactRevision))
    throw new DomainError("MERGE_NOT_VERIFIABLE", "合并型任务的交付须填写 PR 地址和本次候选的 40 位完整提交。");
  const bound = pullRequestBinding(await reader.listDeliveries(taskId));
  if (bound.problem || (bound.url && bound.url !== ref))
    throw new DomainError("TASK_PR_MISMATCH", bound.problem ?? `任务已绑定 ${bound.url}，请交付该 PR 的新提交。`);
}
