/** What could not be read does not stay on screen: it is asked again every ten seconds while the page is seen, and at once when the Session has
 * moved on. The pushes say when a part changed; nothing says that a failure has passed. */
import { createContext, useContext, useEffect, useRef } from "react";
import { useIO, type Read, type Reads } from "./io";

export const retryMs = 10_000;
/** Changes when the Session has moved on: its state, whether it works, how many files it has changed. */
export const Moved = createContext("");

/** `act` every ten seconds, while `on` and the page is seen. */
export function useEvery(on: boolean, act: () => void): void {
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => { if (!document.hidden) latest.current(); }, retryMs);
    return () => clearInterval(timer);
  }, [on]);
}

/** `act` when the Session has moved on; not at the first look. */
export function useMoved(act: () => void): void {
  const moved = useContext(Moved), was = useRef(moved), latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (was.current === moved) return;
    was.current = moved;
    latest.current();
  }, [moved]);
}

/** A reading that does not stay failed, whether refused or answered with a sentence that it cannot be given. */
export function useSteadyRead<N extends keyof Reads>(name: N, input: Reads[N]["input"] | null): Read<Reads[N]["data"]> {
  const read = useIO().useRead(name, input);
  useEvery(input !== null && (!!read.error || !!(read.data as { unavailable?: string | null } | null)?.unavailable), read.again);
  useMoved(read.again);
  return read;
}
