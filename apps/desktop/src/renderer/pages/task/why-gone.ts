/**
 * Words typed into a box of a Task's page and not sent. Whatever takes the box away — somebody was first, the delivery changed, the Task was
 * cancelled — the words are told at the foot of the window with why, and stay there until seen. Why is worked out here and nowhere else;
 * what it says of a box has to agree with what the page shows (`TaskPage`, `Mine`).
 */
import type { TaskDetail, TaskRevision } from "@evoloop/contracts";
import { handInOf } from "./judge";
import { currentDelivery, mayRecordUse, phaseOf, placesOf } from "./model";

/** Which box: one place of the verdict, how it went in use, an opinion, or one of the two of a hand-off. */
export type Typed =
  | { box: "check"; delivery: string; revision: string; place: number }
  | { box: "use" | "opinion"; delivery: string }
  | { box: "handoff-return" | "handoff-result"; revision: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** What happened to the Task after the wording the words were typed under. Null: nothing but new words, or no history to be had (empty); undefined: not read yet. */
function since(revisions: readonly TaskRevision[] | null, then: string, now: string): string | null | undefined {
  if (revisions && !revisions.length) return null;
  const ordered = [...revisions ?? []].sort((a, b) => a.version - b.version);
  const from = ordered.findIndex(item => same(item.id, then));
  // A history that does not reach the Task as read is older than it.
  if (from < 0 || !ordered.some(item => same(item.id, now))) return undefined;
  const after = ordered.slice(from);
  if (after.some(item => item.state === "cancelled")) return "任务取消过，又重开了";
  return after.some((item, index) => index && item.state === "todo" && after[index - 1]!.state !== "todo") ? "任务重开了" : null;
}

/**
 * Why the box these words were typed into is not there to send them from, as the Task now reads. Null: it is there, or comes back by itself.
 * Undefined: this reading does not tell, and the words stay where they are.
 */
export function whyGone(typed: Typed, detail: TaskDetail, me: string, revisions: readonly TaskRevision[] | null, name: (id: string) => string): string | null | undefined {
  const { task, revision } = detail;
  if (task.state === "cancelled") return "任务取消了";
  if (task.state === "done") return "任务已经关了";

  if (!("delivery" in typed)) {
    const handoff = detail.personalHandoff;
    if (!handoff || handoff.state === "released") return "这份交接被收回了";
    if (handoff.recipientActorId !== me) return "改交给别人了";
    if (handoff.state === "submitted") return "结果已经交上去了";
    if (handoff.state === "returned") return "这份交接已经退回去了";
    if (handoff.state === "reviewed") return "交上去的结果已经核过了";
    if (!same(typed.revision, revision.id)) {
      const why = since(revisions, typed.revision, revision.id);
      return why === undefined ? undefined : why ?? "任务改过了";
    }
    const stale = handoff.taskRevisionId !== task.currentRevisionId;
    if (typed.box === "handoff-return") return handoff.state === "accepted" && !stale ? "你已经接过来了" : null;
    return handoff.state !== "accepted" ? "这份交接重新交过来了，还没接" : stale ? "任务改过了" : null;
  }

  const of = typed.delivery, delivery = detail.deliveries?.find(item => same(item.id, of));
  // The service lists every delivery a Task ever had: one the latest reading does not have is not waited for.
  if (!delivery) return "交付换过了";
  const then = typed.box === "check" ? typed.revision : delivery.taskRevisionId;
  const current = currentDelivery(detail);
  if (!same(then, revision.id)) {
    const why = since(revisions, then, revision.id);
    if (why === undefined) return undefined;
    return why ?? (detail.deliveries!.at(-1) === delivery ? "任务改过了" : "交付换过了");
  }
  if (!current || !same(current.id, delivery.id)) return "交付换过了";
  const seen = (detail.observations ?? []).filter(item => same(item.deliveryId, delivery.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const who = (id: string) => id === me ? "你" : name(id);

  if (typed.box === "use") {
    const records = (detail.completion?.liveUse?.records ?? []).filter(item => same(item.deliveryId, delivery.id));
    const good = records.find(item => item.result === "good"), bad = records.find(item => item.result === "bad");
    if (good) return good.actorId === me ? "你已经记过“好用”了" : `${who(good.actorId)}先记了“好用”`;
    if (bad && !detail.completion?.handedOver) return `${who(bad.actorId)}记了“不好用”，退回返工了`;
    if (detail.completion?.liveUse?.plan?.by !== me) return "现在不用你记了";
    if (detail.deliveries!.some(item => (item.submittedByActorId ?? item.actorId) === me)) return "你交过这件任务，它的真用要别人记";
    return mayRecordUse(detail, me) && phaseOf(detail, me) === "done" ? null : "这份交付现在不在等真用";
  }

  if (typed.box === "opinion" && seen.some(item => item.observer === me && item.result === "used")) return "这份交付的意见已经记过了";
  if (typed.box === "check") {
    const places = placesOf(detail, me);
    const { looked, closed } = handInOf(places.length ? places : [{ number: 0, how: "", expect: null, mine: null, said: null }], null, null);
    if (looked.find(place => place.number === typed.place)?.recorded) return "这一处已经记过了";
    if (closed && places.length) return "这份交付已经记过了";
  }
  if (phaseOf(detail, me) === "review") return null;
  const last = seen.filter(item => item.observer !== me && item.result !== "used").at(-1);
  if (seen.some(item => item.observer === me)) return "这份交付已经记过了";
  if (last) return `${who(last.observer)}先记了没通过，退回去了`;
  if (detail.proposal?.consumer !== me) return "现在不用你看了";
  return delivery.technicalResult !== "passed" ? "这份交付现在没过检查" : "这件任务往下走了";
}
