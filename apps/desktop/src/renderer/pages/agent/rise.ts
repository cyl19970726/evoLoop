/** The words just sent from the box rise out of it, once, where they first show: on their way, or already in the record. */
import { useLayoutEffect, useState } from "react";
import { findSent, over, type Which } from "./sentWords";
import "./rise.css";

export interface Rise { rising: boolean; /** Milliseconds of the motion already gone by. */ into: number; risen(): void }

/** `rising` until the motion is over. Null: not the words of a person's own box. */
export function useRise(which: Which | null): Rise {
  const [start] = useState(() => {
    const sent = which ? findSent(which) : null;
    return sent ? { sent, into: sent.drawn === undefined ? 0 : Date.now() - sent.drawn } : null;
  });
  const [rising, setRising] = useState(!!start);
  useLayoutEffect(() => { if (start) start.sent.drawn ??= Date.now(); }, []);
  return { rising, into: start?.into ?? 0, risen: () => { if (start) over(start.sent); setRising(false); } };
}
