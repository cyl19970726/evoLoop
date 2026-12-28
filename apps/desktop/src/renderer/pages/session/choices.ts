/**
 * What a new session is made with, as it was last chosen, and the request that has no answer yet: kept on this computer. A request is
 * written down before it leaves, so that sending the same again, after a restart too, is answered by what it did and makes no second one.
 */
import { useCallback, useEffect, useState } from "react";
import type { OwnSessionCreateRequest, OwnSessionMode } from "@evoloop/contracts/own-sessions";
import { ask, useSpace } from "../../data/hooks";

/** `effort`: how hard to think, sent only where the service listed the steps (an older one lists none, and takes none). */
export type Body = Omit<OwnSessionCreateRequest, "operationId" | "id" | "messageId"> & { effort?: string };
export interface Sent { ids: Pick<OwnSessionCreateRequest, "operationId" | "id" | "messageId">; body: Body }
export interface Choices { mode: OwnSessionMode; repositoryId: string | null; branch: string | null; model: string | null; effort: string | null; sent: Sent | null }

const unused: Choices = { mode: "branch_new", repositoryId: null, branch: null, model: null, effort: null, sent: null };
const modes: readonly OwnSessionMode[] = ["branch_new", "branch_existing", "look", "talk"];
const window_ = new Map<string, Choices>();

/** What was written down, as far as it can still be understood. */
function reread(text: string | null): Choices {
  try {
    const kept = JSON.parse(text ?? "") as Partial<Choices>;
    const word = (value: unknown) => typeof value === "string" ? value : null;
    const sent = kept.sent && typeof kept.sent.ids?.id === "string" && typeof kept.sent.body?.text === "string" ? kept.sent : null;
    return { mode: kept.mode && modes.includes(kept.mode) ? kept.mode : unused.mode, repositoryId: word(kept.repositoryId), branch: word(kept.branch), model: word(kept.model), effort: word(kept.effort), sent };
  } catch { return unused; }
}

/** Null until what was written down has been read, so that nothing is put over it before. Writing says whether it is written down. */
export function useChoices(): [Choices | null, (more: Partial<Choices>) => Promise<boolean>] {
  const { id: spaceId } = useSpace();
  const [choices, setChoices] = useState(() => window_.get(spaceId) ?? null);
  useEffect(() => {
    if (window_.has(spaceId)) return;
    let gone = false;
    void ask("place.read", { spaceId, page: "new-session" }).then(reply => {
      if (gone) return;
      const read = window_.get(spaceId) ?? reread(reply.ok ? reply.value.text : null);
      window_.set(spaceId, read);
      setChoices(read);
    });
    return () => { gone = true; };
  }, [spaceId]);
  const change = useCallback((more: Partial<Choices>) => {
    const next = { ...window_.get(spaceId) ?? unused, ...more };
    window_.set(spaceId, next);
    setChoices(next);
    return ask("place.write", { spaceId, page: "new-session", text: JSON.stringify(next) }).then(reply => reply.ok);
  }, [spaceId]);
  return [choices, change];
}
