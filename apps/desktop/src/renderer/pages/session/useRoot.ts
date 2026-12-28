/** Where a session of one's own works, as the service says it with the top of its tree: asked for once, when a reply first links to a full path. */
import { useCallback, useRef, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneTree } from "@evoloop/contracts/scene";
import { useSpace } from "../../data/hooks";
import { ask } from "../../data/store";

const roots = new Map<string, string>();

export function useRoot(session: OwnSession): { root: string | null; need(): void } {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${session.id}`;
  const [root, setRoot] = useState<string | null>(() => roots.get(key) ?? null);
  const asking = useRef(false);
  const need = useCallback(() => {
    if (asking.current || roots.has(key)) return;
    asking.current = true;
    void ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "tree", path: "" } }).then(reply => {
      // Not said (offline, an older service): asked again with the next such link.
      asking.current = false;
      const said = reply.ok ? (reply.value as SceneTree).root : undefined;
      if (said) { roots.set(key, said); setRoot(said); }
    });
  }, [key, spaceId, session.sessionId]);
  return { root, need };
}
