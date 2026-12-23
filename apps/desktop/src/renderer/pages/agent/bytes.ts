/**
 * The bytes of a picture as an address the page may show. The address lives as long as the element that asked for it.
 * `chat.media` is added to the bridge by the shell; until it is in this branch the call is written out here by shape.
 */
import { useEffect, useState } from "react";
import type { SessionKey } from "@evoloop/contracts/session-work";
import type { Reply } from "../../../shared/bridge";
import { useSpace } from "../../data/hooks";

export type Variant = "thumb" | "original";
type ReadMedia = (name: "chat.media", input: { spaceId: string; sessionKey: SessionKey; mediaId: string; variant: Variant }) => Promise<Reply<{ mediaType: string; bytes: Uint8Array<ArrayBuffer> }>>;

export function useMediaUrl(sessionKey: SessionKey, mediaId: string, variant: Variant): { url: string | null; failed: boolean; retry: () => void } {
  const { id: spaceId } = useSpace();
  const [attempt, setAttempt] = useState(0);
  const wanted = `${sessionKey} ${mediaId} ${variant} ${attempt}`;
  const [got, setGot] = useState<{ of: string; url: string | null }>({ of: "", url: null });
  useEffect(() => {
    let here = true, url: string | null = null;
    const lost = () => { if (here) setGot({ of: wanted, url: null }); };
    (window.evoloop.request as unknown as ReadMedia)("chat.media", { spaceId, sessionKey, mediaId, variant }).then(reply => {
      if (!here || !reply.ok) return lost();
      url = URL.createObjectURL(new Blob([reply.value.bytes], { type: reply.value.mediaType }));
      setGot({ of: wanted, url });
    }, lost);
    return () => { here = false; if (url) URL.revokeObjectURL(url); };
  }, [spaceId, sessionKey, mediaId, variant, wanted]);
  // What was read for another picture, or for the try before, is not shown.
  const fresh = got.of === wanted;
  return { url: fresh ? got.url : null, failed: fresh && got.url === null, retry: () => setAttempt(value => value + 1) };
}
