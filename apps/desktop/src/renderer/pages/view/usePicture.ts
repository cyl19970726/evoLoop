/**
 * The bytes of a picture and an address the page may show them at. When the same place gets a newer picture (a file changed under the person), the
 * one on screen stays until the new one is here. Another place starts empty.
 */
import { useEffect, useRef, useState } from "react";
import type { Loaded } from "./keep";
import { unreadable, type Unreadable } from "./words";

export interface Shown { url: string; bytes: Uint8Array }
interface Got { slot: string; version: string; shown: Shown | null; failed: Unreadable | null }

export function usePicture(slot: string, version: string, load: () => Promise<Loaded>): { shown: Shown | null; failed: Unreadable | null; retry(): void } {
  const [attempt, setAttempt] = useState(0);
  const [got, setGot] = useState<Got>({ slot: "", version: "", shown: null, failed: null });
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let here = true;
    const done = (shown: Shown | null, failed: Unreadable | null) => setGot({ slot, version, shown, failed });
    latest.current().then(result => {
      if (!here) return;
      if (!("bytes" in result)) return done(null, unreadable(result.code, result.message));
      done({ url: URL.createObjectURL(new Blob([result.bytes as Uint8Array<ArrayBuffer>], { type: result.mediaType })), bytes: result.bytes }, null);
    }, () => { if (here) done(null, unreadable(null)); });
    return () => { here = false; };
  }, [slot, version, attempt]);
  // An address goes once the one that took its place has been drawn.
  const url = got.shown?.url;
  useEffect(() => () => { if (url) setTimeout(() => URL.revokeObjectURL(url), 0); }, [url]);
  const here = got.slot === slot;
  return { shown: here ? got.shown : null, failed: here && got.version === version ? got.failed : null,
    retry: () => { setGot(now => ({ ...now, failed: null })); setAttempt(value => value + 1); } };
}
