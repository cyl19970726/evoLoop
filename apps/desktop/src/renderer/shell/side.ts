/** What the side remembers on this computer (canvas board 127): whether the Sessions put aside are shown. */
import { useEffect, useState } from "react";
import { ask, useSpace } from "../data/hooks";

const read = (text: string | null): boolean => {
  try { return (JSON.parse(text ?? "") as { keptOpen?: unknown }).keptOpen === true; } catch { return false; }
};

export function useKeptOpen(): [boolean, (open: boolean) => void] {
  const { id: spaceId } = useSpace();
  const [held, setHeld] = useState<{ spaceId: string; open: boolean }>();
  useEffect(() => {
    let stale = false;
    // Pressed before it was read: what was pressed stands.
    void ask("place.read", { spaceId, page: "side" }).then(reply => { if (!stale && reply.ok) setHeld(now => now?.spaceId === spaceId ? now : { spaceId, open: read(reply.value.text) }); });
    return () => { stale = true; };
  }, [spaceId]);
  return [held?.spaceId === spaceId && held.open, open => {
    setHeld({ spaceId, open });
    void ask("place.write", { spaceId, page: "side", text: JSON.stringify({ keptOpen: open }) });
  }];
}
