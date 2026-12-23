import type { DesktopBridge, Reply, RequestInput, RequestName, RequestValues, Topic, TopicMessage } from "../../shared/bridge";

declare global { interface Window { readonly evoloop: DesktopBridge } }

/** Ask the main process for something. Never throws: look at `ok`. */
export const ask = <N extends RequestName>(name: N, input: RequestInput<N>): Promise<Reply<RequestValues[N]>> => window.evoloop.request(name, input);

interface Watched { value: unknown; listeners: Set<() => void>; leave: () => void; timer: ReturnType<typeof setTimeout> | null }
const watched = new Map<string, Watched>();
/** A topic nobody shows any more is kept this long: going back to an agent then draws in the same frame. */
const keepMs = 60_000;

/** One subscription per topic however many components use it. `fold` turns a message into the value the page sees. */
export function watchTopic<T extends Topic, V>(topic: T, listener: () => void, fold: (before: V | undefined, message: TopicMessage<T>) => V | undefined): () => void {
  const key = JSON.stringify(topic);
  let item = watched.get(key);
  if (!item) {
    const made: Watched = item = { value: undefined, listeners: new Set(), leave: () => undefined, timer: null };
    watched.set(key, made);
    made.leave = window.evoloop.subscribe(topic, message => {
      made.value = fold(made.value as V | undefined, message);
      for (const each of made.listeners) each();
    });
  }
  const mine = item;
  if (mine.timer) clearTimeout(mine.timer);
  mine.timer = null;
  mine.listeners.add(listener);
  return () => {
    mine.listeners.delete(listener);
    if (!mine.listeners.size) mine.timer = setTimeout(() => { mine.leave(); watched.delete(key); }, topic.kind === "app" || topic.kind === "link" ? 0 : keepMs);
  };
}
export const topicValue = (topic: Topic): unknown => watched.get(JSON.stringify(topic))?.value;
