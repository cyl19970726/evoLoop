import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { SceneTree } from "@evoloop/contracts/scene";
import { ask, useSpace } from "../../data/hooks";

const roots = new Map<string, string>();
const asking = new Set<string>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A full path needs the working directory once, even when several links ask or the reader comes back to the page. */
export function useLinkedFiles(sessionId: string | null, open: (path: string) => void, openChanged = open) {
  const { id: spaceId } = useSpace(), key = sessionId && `${spaceId}:${sessionId}`;
  const root = useSyncExternalStore(subscribe, () => key ? roots.get(key) ?? null : null);
  const need = useCallback(() => {
    if (!sessionId || !key || asking.has(key) || roots.has(key)) return;
    asking.add(key);
    void ask("scene.read", { spaceId, sessionId, read: { name: "tree", path: "" } }).then(reply => {
      const said = reply.ok ? (reply.value as SceneTree).root : undefined;
      if (!said) return;
      roots.set(key, said);
      for (const listener of listeners) listener();
    }, () => undefined).finally(() => asking.delete(key));
  }, [key, spaceId, sessionId]);
  return useMemo(() => sessionId ? { root, need, open, openChanged } : null, [sessionId, root, need, open, openChanged]);
}
