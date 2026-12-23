/** The bytes of a picture as an address the page may show. The address lives as long as the element that asked for it. */
import { useEffect, useState } from "react";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { ask, useSpace } from "../../data/hooks";

export type Variant = "thumb" | "original";
/** Reading these again gives the same answer. */
const lasting = new Set(["NOT_AN_IMAGE", "IMAGE_TOO_LARGE", "MEDIA_UNAVAILABLE", "FORBIDDEN", "NOT_FOUND"]);

/** `why`: said in place of "try again" when trying again cannot help. */
export function useMediaUrl(sessionKey: SessionKey, mediaId: string, variant: Variant): { url: string | null; failed: boolean; why: string | null; retry: () => void } {
  const { id: spaceId } = useSpace();
  const [attempt, setAttempt] = useState(0);
  const wanted = `${sessionKey} ${mediaId} ${variant} ${attempt}`;
  const [got, setGot] = useState<{ of: string; url: string | null; why: string | null }>({ of: "", url: null, why: null });
  useEffect(() => {
    let here = true, url: string | null = null;
    const lost = (why: string | null = null) => { if (here) setGot({ of: wanted, url: null, why }); };
    ask("chat.media", { spaceId, sessionKey, mediaId, variant }).then(reply => {
      if (!here || !reply.ok) return lost(!reply.ok && lasting.has(reply.error.code) ? reply.error.message : null);
      url = URL.createObjectURL(new Blob([reply.value.bytes as Uint8Array<ArrayBuffer>], { type: reply.value.mediaType }));
      setGot({ of: wanted, url, why: null });
    }, () => lost());
    return () => { here = false; if (url) URL.revokeObjectURL(url); };
  }, [spaceId, sessionKey, mediaId, variant, wanted]);
  // What was read for another picture, or for the try before, is not shown.
  const fresh = got.of === wanted;
  return { url: fresh ? got.url : null, failed: fresh && got.url === null, why: fresh ? got.why : null, retry: () => setAttempt(value => value + 1) };
}
