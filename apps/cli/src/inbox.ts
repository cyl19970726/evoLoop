// `work inbox`: everything that waits for the signed-in identity to act, in one answer. The personal handoffs page keeps the keys it always had
// (`items`, `nextCursor`, …) so a script reading it still works; the decision requests that wait for this identity's answer and the deliveries it is the
// declared consumer of and has not signed are added beside it. A leg that could not be read says so (`state: "unread"`): an empty list is never
// the answer for a read that failed.

type Leg<T> = { state: "ok"; value: T } | { state: "unread"; reason: string };

const unread = (reason: unknown): Leg<never> => ({ state: "unread", reason: reason instanceof Error ? reason.message : String(reason) });
export const readLeg = async <T>(read: () => Promise<T>): Promise<Leg<T>> => {
  try { return { state: "ok", value: await read() }; } catch (error) { return unread(error); }
};

const record = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const list = (value: unknown): unknown[] | null => Array.isArray(value) ? value : null;

export function inboxView(handoffs: unknown, decisions: Leg<unknown>, deliveries: Leg<unknown>, liveUses: Leg<unknown>): Record<string, unknown> {
  const page = record(handoffs) ?? {};
  const asked = decisions.state === "ok" ? record(decisions.value) : null;
  const askedItems = asked ? list(asked.items) : null;
  const mine = deliveries.state === "ok" ? record(deliveries.value) : null;
  const direct = mine ? list(mine.direct) : null;
  const relays = mine ? list(mine.items) : null;
  const decisionRequests = decisions.state === "unread" ? decisions
    : askedItems ? { state: "ok" as const, items: askedItems,
      ...(list(asked!.pendingMethodReviews)?.length ? { pendingMethodReviews: asked!.pendingMethodReviews } : {}),
      ...(list(asked!.sessionQuestions)?.length ? { sessionQuestions: asked!.sessionQuestions } : {}) }
    : unread("待我决定的响应不完整");
  // The service says when the direct list could not be read whole (directComplete false, directError): an empty list then is not "nothing owed".
  const deliveriesToUse = deliveries.state === "unread" ? deliveries
    : !direct ? unread("等我使用的交付的响应不完整")
    : mine!.directComplete === false ? { state: "unread" as const, reason: String(mine!.directMessage ?? "等我使用的交付没有读完整"), items: direct }
    : { state: "ok" as const, items: direct };
  const acceptanceRelays = deliveries.state === "unread" ? deliveries : relays ? { state: "ok" as const, items: relays } : unread("待我验收的安排的响应不完整");
  const used = liveUses.state === "ok" ? list(record(liveUses.value)?.items) : null;
  const liveUsesDue = liveUses.state === "unread" ? liveUses : !used ? unread("到日子该真用的响应不完整")
    : { state: "ok" as const, items: used.filter(item => record(item)?.forYou === true && record(item)?.due === true) };
  const count = (leg: { state: string; items?: unknown[] }) => leg.state === "ok" ? leg.items!.length : null;
  return {
    ...page,
    decisionRequests, deliveriesToUse, acceptanceRelays, liveUses: liveUsesDue,
    waiting: { handoffs: list(page.items)?.length ?? 0, decisionRequests: count(decisionRequests), deliveriesToUse: count(deliveriesToUse), acceptanceRelays: count(acceptanceRelays), liveUses: count(liveUsesDue) },
  };
}
