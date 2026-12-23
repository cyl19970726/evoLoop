import type { SessionKey } from "@evoloop/contracts/session-work";

/** The bytes of a picture as an address the page may show. The read through the main process is not there yet: see the note to the shell. */
export function useMediaUrl(_sessionKey: SessionKey, _mediaId: string, _variant: "thumb" | "original"): { url: string | null; failed: boolean } {
  return { url: null, failed: true };
}
