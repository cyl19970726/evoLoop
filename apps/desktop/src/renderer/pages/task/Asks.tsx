/**
 * What is asked of the person about this Task, answered here by the card 今天 uses, with its way of keeping a place and saying what became of a
 * press. Questions of a running Turn name no Task: they are in the chat of the Session that asked.
 */
import { useEffect, useState } from "react";
import { everyMinute } from "../../../shared/day";
import { stillWaiting, type TeamMember } from "../../../shared/team";
import { useResource, useSpace } from "../../data/hooks";
import { useElsewhere } from "../agent/elsewhere";
import { useHeld } from "../today/held";
import { waitingId, waitingInOrder } from "../today/order";
import { useSlots, type Below } from "../today/slots";
import { forget, remember, seenAnswered, useCards, Waiting } from "../today/Waiting";

const nothing: ReadonlySet<string> = new Set();

/** `state`: whether something is still to be answered. `unknown`: that has not been read, so nothing may be taken to be clear. */
export function useTaskAsks(taskId: string) {
  const { id: spaceId } = useSpace(), decisions = useResource("decisions");
  const [now, setNow] = useState(Date.now);
  useEffect(() => everyMinute(setNow), []);
  const open = decisions.data ? stillWaiting(decisions.data, new Date(now)) : null;
  const items = open ? waitingInOrder(open).filter(item => item.kind !== "turn" && "taskId" in item.item && item.item.taskId === taskId) : [];
  const keep = (id: string, below: Below) => remember(spaceId, { id, ...below, at: Date.now() });
  const back = (id: string) => forget(spaceId, id);
  const seen = (id: string) => seenAnswered(decisions.data, id);
  const asks = useSlots(new Set(items.map(waitingId)), !!open, seen, keep, back);
  const releases = useSlots(nothing, false, seen, keep, back);
  const [among, region] = useHeld();
  const cards = useCards(items, asks, [], [], releases, among);
  const state: "asked" | "clear" | "unknown" = !open ? "unknown" : items.some(item => !asks.pin(waitingId(item))?.doneAt) ? "asked" : "clear";
  const ids: ReadonlySet<string> = new Set(items.map(waitingId));
  const shown = cards.layout.large.length + cards.layout.small.length + cards.layout.after.length > 0;
  return { state, shown, ids, cards, region, now, gone: (id: string) => seen(id).line };
}

export function Asks({ asks, memberOf, onOpenAgent }: {
  asks: ReturnType<typeof useTaskAsks>; memberOf: (sessionId: string) => TeamMember | undefined; onOpenAgent: (memberId: string) => void;
}) {
  const { id: spaceId } = useSpace();
  const late = useElsewhere().filter(item => item.spaceId === spaceId);
  return <Waiting single cards={asks.cards} region={asks.region} renderStop={() => null} gone={asks.gone}
    said={new Map(late.map(item => [item.id, item.answer]))} now={asks.now} memberOf={memberOf} onOpenAgent={onOpenAgent} />;
}
