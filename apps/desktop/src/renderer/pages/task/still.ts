/**
 * While the page waits for this person — to look at what was handed in, to use it, to give an opinion — what they are reading changes only by a
 * press of their own, or when they ask for what is there now. Where the pointer is says nothing: gone to read the pull request in a browser, they
 * come back to what they left. What is held is the whole Task, not only which time it is at: left, right and spread are of one copy.
 *
 * At every other time the Task is read as it comes, and only which time the page is at waits for a hand that is on it.
 */
import { useState } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import { asksMe, currentDelivery, mayRecordUse, newest, othersWrote, type Phase } from "./model";

const waits = (detail: TaskDetail, phase: Phase, me: string): boolean =>
  phase === "review" ? !!currentDelivery(detail) && asksMe(detail, me) : phase === "done" && mayRecordUse(detail, me);

/** What of this reading the person wrote: what `othersWrote` leaves out. */
function mine(detail: TaskDetail, me: string): string[] {
  const theirs = new Set(othersWrote(detail, me));
  return [detail.revision, ...detail.deliveries ?? [], ...detail.observations ?? [], ...detail.completion?.liveUse?.records ?? [], ...detail.closures ?? []]
    .map(item => item.id).filter(id => !theirs.has(id));
}
/** Something of theirs is there that was not: pressed here or anywhere, it was their own doing. */
function wroteSince(before: TaskDetail, now: TaskDetail, me: string): boolean {
  const had = new Set(mine(before, me));
  return mine(now, me).some(id => !had.has(id));
}

export interface Still {
  /** The Task as the two columns read it, and the time they are at. */
  detail: TaskDetail; phase: Phase;
  /** Something else is there now, and is not shown until asked for. */
  holding: boolean; redelivered: boolean;
  take: () => void;
}

/**
 * `asRead`: what is read now is the service's, not what this computer kept from before. `own`: all that others wrote was there at the person's
 * last press. `free`: no hand is on the page.
 */
export function useStill(latest: TaskDetail, phase: Phase, { me, asRead, own, free }: { me: string; asRead: boolean; own: boolean; free: boolean }): Still {
  // `of`: the time the kept copy itself is at, which is not the time the page is at while a hand holds that back. `read`: this copy was read
  // whole, so it is one the person can be looking over; each copy taken in its place is asked anew. `heard`: the service has been heard since the
  // page came up, so there is something under a hand that is worth holding the time back for.
  const [kept, keep] = useState({ detail: latest, phase, of: phase, read: asRead, heard: asRead });
  const same = kept.phase === phase && currentDelivery(kept.detail)?.id === currentDelivery(latest)?.id && kept.detail.revision.id === latest.revision.id;
  const waiting = kept.read && kept.phase === kept.of && waits(kept.detail, kept.phase, me);
  const heard = kept.heard || asRead, anew = { detail: latest, phase, of: phase, read: asRead, heard };
  let next = kept;
  if (same) next = { ...anew, read: kept.read || asRead };
  else if (!waiting) next = { ...anew, phase: own || free || !kept.heard ? phase : kept.phase };
  else if (own || wroteSince(kept.detail, latest, me)) next = anew;
  if (next.detail !== kept.detail || next.phase !== kept.phase || next.of !== kept.of || next.read !== kept.read || next.heard !== kept.heard) keep(next);
  return {
    detail: next.detail, phase: next.phase,
    holding: next.detail !== latest,
    redelivered: newest(latest.deliveries)?.id !== newest(next.detail.deliveries)?.id,
    take: () => keep(anew),
  };
}
