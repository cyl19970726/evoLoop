/**
 * What "问这句" points at goes above the box, as what is picked on the right half does. A page with a right half keeps that itself; a chat with none
 * (a Task's page) keeps it here, while the window lives.
 */
import { useCallback, useRef, useState } from "react";
import { fitted, type Pointed } from "../../../shared/pointed";
import type { ComposerExtras } from "./Composer";

const kept = new Map<string, Pointed | null>();

export function usePointing(name: string, given: ComposerExtras["attach"]): { attach: NonNullable<ComposerExtras["attach"]>; askAbout: (pointed: Pointed) => void } {
  const [, setVersion] = useState(0);
  const point = useCallback((next: Pointed | null) => { kept.set(name, next && fitted(next)); setVersion(value => value + 1); }, [name]);
  const attach = given ?? { pointed: kept.get(name) ?? null, point, small: false, leave: () => undefined };
  const latest = useRef(attach.point);
  latest.current = attach.point;
  // The words go into the box; what is already being written there stays.
  const askAbout = useCallback((pointed: Pointed) => {
    latest.current(pointed);
    const box = document.querySelector<HTMLTextAreaElement>("textarea[data-composer]");
    if (!box) return;
    delete box.dataset.reading;
    box.focus({ preventScroll: true });
  }, []);
  return { attach, askAbout };
}
