/** The bytes of a picture as an address the page may show. The address lives as long as the element that asked for it. */
import { useEffect, useState } from "react";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { ask, useSpace } from "../../data/hooks";

export type Variant = "thumb" | "original";

export function useMediaUrl(sessionKey: SessionKey, mediaId: string, variant: Variant): { url: string | null; failed: boolean; retry: () => void } {
  const { id: spaceId } = useSpace();
  const [attempt, setAttempt] = useState(0);
  const wanted = `${sessionKey} ${mediaId} ${variant} ${attempt}`;
  const [got, setGot] = useState<{ of: string; url: string | null }>({ of: "", url: null });
  useEffect(() => {
    let here = true, url: string | null = null;
    const lost = () => { if (here) setGot({ of: wanted, url: null }); };
    ask("chat.media", { spaceId, sessionKey, mediaId, variant }).then(reply => {
      if (!here || !reply.ok) return lost();
      url = URL.createObjectURL(new Blob([reply.value.bytes as Uint8Array<ArrayBuffer>], { type: reply.value.mediaType }));
      setGot({ of: wanted, url });
    }, lost);
    return () => { here = false; if (url) URL.revokeObjectURL(url); };
  }, [spaceId, sessionKey, mediaId, variant, wanted]);
  // What was read for another picture, or for the try before, is not shown.
  const fresh = got.of === wanted;
  return { url: fresh ? got.url : null, failed: fresh && got.url === null, retry: () => setAttempt(value => value + 1) };
}
