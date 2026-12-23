/** How a page gets data: docs/architecture/desktop-data-layer.md. A page uses only what is exported here. */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { chatDraftKey } from "../../shared/bridge";
import { applyChat } from "../../shared/chat";
import type { AppView, ChatTarget, ChatView, LinkView, PendingOperation, Snapshot, Space, Topic, TopicMessage } from "../../shared/bridge";
import type { ListName, ObjectName, ResourceName, ResourceRef, ResourceTypes } from "../../shared/resources";
import { ask, topicValue, watchTopic } from "./store";

export { ask } from "./store";
export { chatDraftKey };

const latest = <V,>(_before: V | undefined, message: unknown): V => message as V;
function useTopic<T extends Topic, V>(topic: T, fold: (before: V | undefined, message: TopicMessage<T>) => V | undefined = latest): V | undefined {
  const key = JSON.stringify(topic);
  // The key says everything about the topic.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const same = useMemo(() => topic, [key]);
  const subscribe = useCallback((listener: () => void) => watchTopic(same, listener, fold), [same, fold]);
  return useSyncExternalStore(subscribe, () => topicValue(same) as V | undefined);
}

/** Who is signed in and which project is open. Undefined for the first few milliseconds. */
export const useApp = (): AppView | undefined => useTopic<{ kind: "app" }, AppView>({ kind: "app" });

const SpaceContext = createContext<Space | null>(null);
export const SpaceProvider = SpaceContext.Provider;
/** The open project. Only inside the signed-in part of the client. */
export function useSpace(): Space {
  const space = useContext(SpaceContext);
  if (!space) throw new Error("useSpace is only for pages of an open project");
  return space;
}

export function useLink(): LinkView {
  const { id } = useSpace();
  return useTopic<{ kind: "link"; spaceId: string }, LinkView>({ kind: "link", spaceId: id }) ?? { state: "connecting" };
}

const nothing: Snapshot<never> = { data: null, readAt: null, freshness: "checking", error: null };
export function useResource<N extends ListName>(name: N): Snapshot<ResourceTypes[N]>;
export function useResource<N extends ObjectName>(name: N, id: string): Snapshot<ResourceTypes[N]>;
export function useResource(name: ResourceName, id?: string): Snapshot<unknown> {
  const { id: spaceId } = useSpace();
  const ref = (id === undefined ? { name } : { name, id }) as ResourceRef;
  return useTopic<Topic, Snapshot<unknown>>({ kind: "resource", spaceId, ref }) ?? nothing;
}

/** A whole conversation, with the text growing by itself. */
export function useChat(target: ChatTarget): Snapshot<ChatView> {
  const { id: spaceId } = useSpace();
  return useTopic<{ kind: "chat"; spaceId: string; target: ChatTarget }, Snapshot<ChatView>>({ kind: "chat", spaceId, target }, applyChat) ?? nothing;
}
export function useOperations(): PendingOperation[] {
  const { id: spaceId } = useSpace();
  return useTopic<{ kind: "operations"; spaceId: string }, PendingOperation[]>({ kind: "operations", spaceId }) ?? [];
}

/** The box that shows a draft now, so words put back into the draft from elsewhere appear in it. */
const boxes = new Map<string, { save(): Promise<unknown>; show(text: string): void }>();
/** Takes a message that was not sent back into the box, before what is written there. */
export async function editMessage(spaceId: string, target: ChatTarget, operationId: string): Promise<void> {
  const box = boxes.get(`${spaceId}:${chatDraftKey(target)}`);
  await box?.save();
  const reply = await ask("chat.edit", { spaceId, operationId });
  if (reply.ok) box?.show(reply.value.text);
}

/** Words not sent yet. Saved on this computer while typing; still there after a restart, offline too. */
export function useDraft(key: string): [text: string, set: (text: string) => void] {
  const { id: spaceId } = useSpace();
  const [state, setState] = useState({ key: "", text: "" });
  const typed = useRef(false), timer = useRef<ReturnType<typeof setTimeout>>(undefined), pending = useRef<(() => Promise<unknown>) | null>(null);
  useEffect(() => {
    let here = true;
    typed.current = false;
    const name = `${spaceId}:${key}`, save = async () => { clearTimeout(timer.current); const write = pending.current; pending.current = null; await write?.(); };
    const box = { save, show: (text: string) => { typed.current = true; setState({ key, text }); } };
    boxes.set(name, box);
    void ask("draft.read", { spaceId, key }).then(reply => { if (here && !typed.current && reply.ok) setState({ key, text: reply.value.text }); });
    return () => { here = false; if (boxes.get(name) === box) boxes.delete(name); void save(); };
  }, [spaceId, key]);
  const set = useCallback((text: string) => {
    typed.current = true;
    setState({ key, text });
    clearTimeout(timer.current);
    pending.current = () => ask("draft.write", { spaceId, key, text });
    timer.current = setTimeout(() => { void pending.current?.(); pending.current = null; }, 300);
  }, [spaceId, key]);
  return [state.key === key ? state.text : "", set];
}
