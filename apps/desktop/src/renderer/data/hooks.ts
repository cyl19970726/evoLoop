/** How a page gets data: docs/architecture/desktop-data-layer.md. A page uses only what is exported here. */
import { computerZone, type Zone } from "../../shared/day";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { chatDraftKey } from "../../shared/bridge";
import { applyChat } from "../../shared/chat";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { AppView, ChatTarget, Failure, ChatView, LinkView, PendingOperation, Snapshot, Space, Topic, TopicMessage } from "../../shared/bridge";
import type { ListName, ObjectName, ResourceName, ResourceRef, ResourceTypes } from "../../shared/resources";
import { marksElsewhere, marksIn, onlyOf, taskCheckKey, withMark, withoutMarks, type DeliveryRef, type PlaceMark, type TaskMarks } from "../../shared/task-check";
import { DraftBox } from "./draft";
import { partOf, type SceneRead, type SceneReads } from "../../shared/scene";
import { ask, topicValue, watchTopic } from "./store";
import { turnedBack } from "../../shared/attach";
import { HangingBox, markOld } from "./tray";

export { ask } from "./store";
export { chatDraftKey };

const latest = <V,>(_before: V | undefined, message: unknown): V => message as V;
function useTopic<T extends Topic, V>(topic: T | null, fold: (before: V | undefined, message: TopicMessage<T>) => V | undefined = latest): V | undefined {
  const key = JSON.stringify(topic);
  // The key says everything about the topic.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const same = useMemo(() => topic, [key]);
  const subscribe = useCallback((listener: () => void) => same ? watchTopic(same, listener, fold) : () => undefined, [same, fold]);
  return useSyncExternalStore(subscribe, () => same ? topicValue(same) as V | undefined : undefined);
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

/**
 * No connection, or one that is only just back: what was read before the break says nothing about now until `read` has been read again, or that
 * has failed.
 */
export function useOffline(read: Pick<Snapshot<unknown>, "readAt" | "freshness">): boolean {
  const { state } = useLink(), away = state === "offline" || state === "stopped";
  const [before, setBefore] = useState<{ readAt: string | null } | null>(null);
  const again = !away && (read.freshness === "current" || read.freshness === "failed" || before?.readAt !== read.readAt);
  if (away ? !before || before.readAt !== read.readAt : before && again) setBefore(away ? { readAt: read.readAt } : null);
  return away || before !== null && !again;
}

const nothing: Snapshot<never> = { data: null, readAt: null, freshness: "checking", error: null };
export function useResource<N extends ListName>(name: N): Snapshot<ResourceTypes[N]>;
export function useResource<N extends ObjectName>(name: N, id: string): Snapshot<ResourceTypes[N]>;
export function useResource(name: ResourceName, id?: string): Snapshot<unknown> {
  const { id: spaceId } = useSpace();
  const ref = (id === undefined ? { name } : { name, id }) as ResourceRef;
  return useTopic<Topic, Snapshot<unknown>>({ kind: "resource", spaceId, ref }) ?? nothing;
}

/** The same for an object there may be none of: null reads nothing. */
export function useResourceIf<N extends ObjectName>(name: N, id: string | null): Snapshot<ResourceTypes[N]> {
  const { id: spaceId } = useSpace();
  const topic: Topic | null = id === null ? null : { kind: "resource", spaceId, ref: { name, id } as ResourceRef };
  return useTopic<Topic, Snapshot<ResourceTypes[N]>>(topic) ?? nothing;
}

/** A list that may not be wanted at all: then it is not asked for. */
export function useListIf<N extends ListName>(name: N, wanted: boolean): Snapshot<ResourceTypes[N]> {
  const { id: spaceId } = useSpace();
  const topic: Topic | null = wanted ? { kind: "resource", spaceId, ref: { name } as ResourceRef } : null;
  return useTopic<Topic, Snapshot<ResourceTypes[N]>>(topic) ?? nothing;
}

/** The service watches a directory only while it is being read: asked again now and then, though nothing was said. */
const lookAgainMs = 10 * 60_000;
export interface Reading<T> { /** The last that was read; it stays while it is read again. */ data: T | null; error: Failure | null; reading: boolean }

/** One reading of a session's scene, read again when the service says that part changed. Null: nothing is read. Kept only while it is on screen. */
export function useSceneRead<N extends keyof SceneReads>(sessionId: string, read: (SceneRead & { name: N }) | null): Reading<SceneReads[N]> & { again(): void } {
  const { id: spaceId } = useSpace(), key = read && JSON.stringify([sessionId, read]);
  const [state, setState] = useState<Reading<SceneReads[N]> & { key: string | null }>({ key: null, data: null, error: null, reading: false });
  const now = useRef<() => void>(() => undefined);
  const again = useCallback(() => now.current(), []);
  useEffect(() => {
    if (!key) return;
    const [id, wanted] = JSON.parse(key) as [string, SceneRead];
    let gone = false, busy = false, more = false;
    const run = async () => {
      // One at a time: what changes while it is read is read once more after.
      if (busy) { more = true; return; }
      busy = true;
      do {
        more = false;
        setState(before => ({ key, data: before.key === key ? before.data : null, error: before.key === key ? before.error : null, reading: true }));
        const reply = await ask("scene.read", { spaceId, sessionId: id, read: wanted });
        if (gone) return;
        setState(before => reply.ok ? { key, data: reply.value as SceneReads[N], error: null, reading: false } : { key, data: before.data, error: reply.error, reading: false });
      } while (more);
      busy = false;
    };
    const leave = window.evoloop.subscribe({ kind: "scene", spaceId, sessionId: id }, push => { if (push.what?.includes(partOf[wanted.name])) void run(); });
    const timer = setInterval(() => void run(), lookAgainMs);
    now.current = () => void run();
    void run();
    return () => { gone = true; now.current = () => undefined; clearInterval(timer); leave(); };
  }, [key, spaceId]);
  return { ...state.key === key ? state : { data: null, error: null, reading: key !== null }, again };
}

/**
 * One kind of object for several ids: what was last read of each, by id; one no longer asked for stays. Those still on their way for the first time are
 * left out, and one that could not be read, or not without a connection, is there without `data`.
 * All are one store. A component for each, handing what it read up from an effect, makes every message an update inside an update to React,
 * which gives up past 50 in a row: as many as arrive at once when the client is opened after the service went on.
 */
export function useResources<N extends ObjectName>(name: N, ids: readonly string[]): ReadonlyMap<string, Snapshot<ResourceTypes[N]>> {
  const { id: spaceId } = useSpace(), key = JSON.stringify(ids);
  const topics = useMemo(() => (JSON.parse(key) as string[]).map(id => ({ id, topic: { kind: "resource", spaceId, ref: { name, id } as ResourceRef } satisfies Topic })), [spaceId, name, key]);
  const subscribe = useCallback((listener: () => void) => {
    const leaving = topics.map(({ topic }) => watchTopic(topic, listener, latest));
    return () => { for (const leave of leaving) leave(); };
  }, [topics]);
  const [held] = useState(() => ({ reads: new Map() as ReadonlyMap<string, Snapshot<ResourceTypes[N]>> }));
  return useSyncExternalStore(subscribe, () => {
    for (const { id, topic } of topics) {
      const read = topicValue(topic) as Snapshot<ResourceTypes[N]> | undefined;
      if (read && (read.data || read.freshness !== "checking") && held.reads.get(id) !== read) held.reads = new Map(held.reads).set(id, read);
    }
    return held.reads;
  });
}

/** The zone every day and clock time is shown in (`shared/day`): the project's, this computer's where none is written, null until it has been read once. */
export function useZone(): Zone {
  const { data } = useResource("zone");
  return data ? data.timeZone ?? computerZone() : null;
}

/** A whole conversation, with the text growing by itself. */
export function useChat(target: ChatTarget): Snapshot<ChatView> {
  const { id: spaceId } = useSpace();
  return useTopic<{ kind: "chat"; spaceId: string; target: ChatTarget }, Snapshot<ChatView>>({ kind: "chat", spaceId, target }, applyChat) ?? nothing;
}
const asking = new Set<string>();
/**
 * For the row that draws a message: the service cuts long ones in its list (`truncated`, after 4096 bytes: some 1300 Chinese characters), so a cut one
 * that is drawn is read whole, and grows in place. Offline, or when it fails, it stays cut; it is tried again when the row is next drawn or the link is back.
 */
export function useWholeMessage(sessionKey: SessionKey, entry: WorkspaceEntry): void {
  const { id: spaceId } = useSpace(), online = useLink().state === "online", { turnId, nativeItemId } = entry;
  const cut = entry.kind === "message" && entry.truncated && entry.state !== "running";
  useEffect(() => {
    const name = `${spaceId}:${sessionKey}:${turnId}:${nativeItemId}`;
    if (!cut || !online || !turnId || !nativeItemId || asking.has(name)) return;
    asking.add(name);
    void ask("chat.entry", { spaceId, sessionKey, turnId, nativeItemId }).finally(() => asking.delete(name));
  }, [spaceId, sessionKey, turnId, nativeItemId, cut, online]);
}
export function useOperations(): PendingOperation[] {
  const { id: spaceId } = useSpace();
  return useTopic<{ kind: "operations"; spaceId: string }, PendingOperation[]>({ kind: "operations", spaceId }) ?? [];
}

/** Takes a message that was not sent back into the box, before what is written there. False: it was not taken back. */
export async function editMessage(spaceId: string, target: ChatTarget, operationId: string, /** Why the service turned them back. */ error?: { code: string; message: string }): Promise<boolean> {
  const reply = await ask("chat.edit", { spaceId, operationId, into: target });
  if (!reply.ok) return false;
  DraftBox.shown(spaceId, chatDraftKey(target))?.show(reply.value.text);
  // What the words carried hangs on the box again, the bad ones marked.
  const carried = reply.value.attachments;
  if (carried && "seatId" in target) {
    const why = error ? turnedBack(error, carried) : null;
    if (why?.said === "这个服务收不了图") markOld(spaceId);
    void HangingBox.of(spaceId, chatDraftKey(target), target.seatId).back(carried, why && { said: why.said, why: error!.message, ids: why.bad });
  }
  return true;
}

/** Words not sent yet. The main process has every keystroke, so nothing is lost when the application is quit; still there after a restart, offline too. */
export function useDraft(key: string): [text: string, set: (text: string) => void] {
  const { id: spaceId } = useSpace(), box = useMemo(() => new DraftBox(spaceId, key), [spaceId, key]);
  return [useSyncExternalStore(box.subscribe, box.text), box.type];
}

export interface TaskCheck {
  /** Null for the few milliseconds until what was kept is read: nothing can be marked before. */
  marks: TaskMarks | null;
  /** `mark` null takes it back. Kept with every keystroke, as a draft is. */
  mark(place: string, mark: PlaceMark | null): void;
  /** Once the service took it. */
  clear(): void;
  /** Something was marked for another Delivery or revision of this Task and never sent. */
  stale: boolean;
  dropStale(): void;
}
/** What the person has made of each place of this Delivery so far: `shared/task-check`. Still there after a restart, offline too. Used once in a page and handed
 * down: each use holds the whole of it. */
export function useTaskCheck({ taskId, deliveryId, taskRevisionId }: DeliveryRef): TaskCheck {
  const { id: spaceId } = useSpace(), box = useMemo(() => new DraftBox(spaceId, taskCheckKey(taskId)), [spaceId, taskId]);
  const text = useSyncExternalStore(box.subscribe, box.kept);
  return useMemo(() => {
    const of = { taskId, deliveryId, taskRevisionId };
    // From what the box holds at the moment of the press, not at the last drawing: two presses in one frame both count.
    const change = (next: (kept: string) => string) => { const kept = box.kept(); if (kept !== undefined) box.type(next(kept)); };
    return { marks: text === undefined ? null : marksIn(text, of), mark: (place, mark) => change(kept => withMark(kept, of, place, mark)), clear: () => change(kept => withoutMarks(kept, of)),
      stale: text !== undefined && marksElsewhere(text, of), dropStale: () => change(kept => onlyOf(kept, of)) };
  }, [box, text, taskId, deliveryId, taskRevisionId]);
}
