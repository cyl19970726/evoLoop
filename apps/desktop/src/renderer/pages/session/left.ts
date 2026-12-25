/** How the right half of each session was left, and what was pointed at there: kept on this computer, so it is there after a restart too. */
import { useCallback, useEffect, useState } from "react";
import type { Pointed } from "../../../shared/pointed";
import { ask, useSpace } from "../../data/hooks";
import type { SceneTab } from "./slot";

/** A tab not chosen yet is null: what it opens on then depends on the session. */
export interface Left { open: boolean; wide: boolean; tab: SceneTab | null; pointed: Pointed | null }
const unused: Left = { open: true, wide: false, tab: null, pointed: null };
const tabs: readonly SceneTab[] = ["preview", "changes", "terminal", "files", "pr"];
const window_ = new Map<string, Left>();

/** What was written down, as far as it can still be understood. */
function reread(text: string | null): Left {
  try {
    const kept = JSON.parse(text ?? "") as Partial<Left>;
    const pointed = kept.pointed && typeof kept.pointed.label === "string" && Array.isArray(kept.pointed.where) && typeof kept.pointed.quote === "string" ? kept.pointed : null;
    return { open: kept.open !== false, wide: kept.wide === true, tab: kept.tab && tabs.includes(kept.tab) ? kept.tab : null, pointed };
  } catch { return unused; }
}

/** The last: whether what was written down has been read, so that nothing is put over it before. */
export function useLeft(id: string): [Left, (more: Partial<Left>) => void, boolean] {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${id}`;
  const [left, setLeft] = useState(() => window_.get(key) ?? unused);
  useEffect(() => {
    if (window_.has(key)) return;
    let gone = false;
    void ask("place.read", { spaceId, page: "session", id }).then(reply => {
      // Changed while it was being read: what the person just did stands.
      if (gone || window_.has(key)) return;
      const read = reread(reply.ok ? reply.value.text : null);
      window_.set(key, read);
      setLeft(read);
    });
    return () => { gone = true; };
  }, [key, spaceId, id]);
  const change = useCallback((more: Partial<Left>) => {
    const next = { ...window_.get(key) ?? unused, ...more };
    window_.set(key, next);
    setLeft(next);
    void ask("place.write", { spaceId, page: "session", id, text: JSON.stringify(next) });
  }, [key, spaceId, id]);
  return [left, change, window_.has(key)];
}
