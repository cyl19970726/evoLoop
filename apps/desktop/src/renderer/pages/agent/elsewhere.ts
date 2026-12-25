/**
 * A request this window answered too late: the service had taken another answer first, perhaps this person's own. What was chosen is said where this person was
 * looking, and only once it is read: a refusal for another reason says nothing here.
 */
import { useSyncExternalStore } from "react";
import type { DecisionsForMe } from "@evoloop/contracts/decision-requests";
import type { NativeInputView } from "@evoloop/contracts/session-observation";
import type { Snapshot, Topic } from "../../../shared/bridge";
import { ask, topicValue, watchTopic } from "../../data/store";

export interface Elsewhere { spaceId: string; id: string; title: string; answer: string; at: number }
let found: Elsewhere[] = [];
const watchers = new Set<() => void>();
const watch = (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher); }; };
export const useElsewhere = (): Elsewhere[] => useSyncExternalStore(watch, () => found);

const chosenIn = (data: unknown, id: string, sessionId: string | null): string | null => {
  if (sessionId === null) return (data as DecisionsForMe).recentlyAnswered?.find(item => item.id === id)?.answer ?? null;
  const input = (data as NativeInputView[]).find(item => item.id === id);
  // One the system filled in (`by`) is nobody's choice.
  return input?.response && !input.response.by ? input.questions.flatMap(question => input.response!.answers[question.id] ?? []).join("、") || null : null;
};

/** `sessionId`: the Session of a question of a running Turn; null for a request. */
export function lookElsewhere(spaceId: string, id: string, title: string, sessionId: string | null): void {
  const ref = sessionId === null ? { name: "decisions" as const } : { name: "inputs" as const, id: sessionId };
  const topic: Topic = { kind: "resource", spaceId, ref };
  let stop: (() => void) | null = null, done = false;
  const end = () => { done = true; stop?.(); };
  const look = () => {
    const data = (topicValue(topic) as Snapshot<unknown> | undefined)?.data;
    const answer = done || !data ? null : chosenIn(data, id, sessionId);
    if (answer === null) return;
    found = [...found.filter(item => item.id !== id), { spaceId, id, title, answer, at: Date.now() }];
    end();
    for (const watcher of watchers) watcher();
  };
  stop = watchTopic(topic, look, (_before, message) => message);
  if (done) stop(); else look();
  void ask("resource.refresh", { spaceId, ref });
  setTimeout(end, 15_000);
}
