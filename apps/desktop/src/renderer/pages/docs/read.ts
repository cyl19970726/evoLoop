/** What 文档's pages read of a document besides its row: who wrote it, its words, and when it comes near the screen. */
import { useEffect, useState, type RefObject } from "react";
import { versionRead } from "../../../shared/docs";
import { nameOf } from "../../../shared/team";
import { ask, useLink, useResource, useResourceIf, useSpace } from "../../data/hooks";

/** The name an actor goes by in the team; what the service calls it where the team does not know it. */
export function useNameOf(): (actorId: string) => string {
  const me = useSpace().actorId, members = useResource("team").data?.members ?? [], file = useResource("teamFile").data;
  return actorId => actorId === me ? "你" : nameOf(actorId, members, file) ?? actorId.replace(/^(?:role|agent)-/, "");
}

export interface Words { words: string; whole: boolean; html: boolean; problem: string | null }

/**
 * The words of one revision the service keeps apart from its list (one brought in with pictures carries no inline body). Null while they are
 * not here, and when nothing is asked for. A read that failed is asked again when the service is back.
 */
export function useWords(documentId: string | null, revisionId: string | null): Words | null {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const [got, setGot] = useState<{ of: string; read: Words } | null>(null);
  const of = `${documentId} ${revisionId}`, read = got?.of === of ? got.read : null;
  const again = online && !!read?.problem;
  useEffect(() => {
    if (documentId === null || revisionId === null || read && !again) return undefined;
    let here = true;
    void ask("document.words", { spaceId, documentId, revisionId }).then(reply => {
      if (here) setGot({ of, read: reply.ok ? { ...reply.value, problem: null } : { words: "", whole: false, html: false, problem: reply.error.message } });
    });
    return () => { here = false; };
  }, [spaceId, documentId, revisionId, again]); // eslint-disable-line react-hooks/exhaustive-deps
  return read;
}

/** True from the first time the element comes within a little of the screen. What is far down is not read before somebody gets there. */
export function useNear(element: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !element.current) return undefined;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: "300px" });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, near]);
  return near;
}

/** The words of a row as it is read (of a rule, the version that counts), asked for only once it is wanted: near the screen. */
export function useBody(id: string, near: boolean, rule = false) {
  const detail = useResourceIf("document", near ? id : null).data, current = detail ? versionRead(detail, rule) : undefined;
  const apart = near && current && current.body === null && current.format === "markdown" ? id : null;
  const words = useWords(apart, apart ? current!.id : null);
  return { current, body: current ? current.body ?? words?.words ?? null : null };
}
