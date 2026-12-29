/**
 * Opens a new Session that goes on from this one (`continues`) and goes into it. What the person had written and not sent goes along, unsent.
 * The numbers it is asked for under are written down, also over a restart, one set for each company, and stay through every refusal and silence: the
 * next press asks first whether that one was made. While the one made is not over, a press goes back into it, so there are never two of the same
 * name; once it is over, or was never built and has been seen so, another is asked for.
 */
import { useEffect, useRef } from "react";
import type { OwnSession, OwnSessionModel } from "@evoloop/contracts/own-sessions";
import { carriedKey } from "../../../shared/draft-keys";
import { draftText, writeDraft } from "../../data/draft";
import { ask, chatDraftKey, useSpace } from "../../data/hooks";
import { justMade } from "./made";

interface Asked { operationId: string; id: string; messageId: string; /** It has been answered with and gone into. */ made?: boolean }
const read = (text: string): Asked | null => { try { return text ? JSON.parse(text) as Asked : null; } catch { return null; } };
/** One that still takes words. */
const takes = (made: OwnSession) => made.state === "open" || made.state === "preparing";

export function useCarry(session: OwnSession, words: () => string, onOpen: (id: string) => void) {
  const { id: spaceId } = useSpace(), going = useRef(false), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  const goInto = async (key: string, { operationId, id, messageId }: Asked, made: OwnSession) => {
    writeDraft(spaceId, key, JSON.stringify({ operationId, id, messageId, made: true }));
    justMade.set(made.id, made);
    // Gone to another page meanwhile: it is in the sidebar, nobody is pulled away, and what is in the box stays where it was written.
    if (!here.current) return;
    // Words are moved only to a box there is.
    if (takes(made)) {
      const from = chatDraftKey({ seatId: session.seatId }), to = chatDraftKey({ seatId: made.seatId });
      const there = await draftText(spaceId, to), left = await draftText(spaceId, from);
      if (left) {
        writeDraft(spaceId, to, there ? `${there}\n${left}` : left);
        writeDraft(spaceId, from, "");
      }
    }
    onOpen(made.id);
  };

  const open = async (to: Pick<OwnSessionModel, "model" | "runtime">, effort: string | null, repositoryId: string): Promise<string | null> => {
    const key = carriedKey(session.id, to.runtime);
    // The version before wrote the numbers under the Session alone, whichever company they were for, and kept them only while unanswered.
    let asked = read(await draftText(spaceId, key)) ?? read(await draftText(spaceId, `carried:${session.id}`));
    if (asked) {
      const before = await ask("own.find", { spaceId, id: asked.id });
      if (!before.ok) return asked.made ? "没问到带过去的那个还在不在。再按一次。" : "没问到上一次建成了没有。再按一次。";
      const there = before.value;
      // Over, gone, or of another company: nothing to go back into. One that was never built is gone into once, so that why is seen. One on its
      // way to an end is not over yet: it may come back.
      const spent = there ? there.model.runtime !== to.runtime || there.state === "ended" || there.state === "failed" && !!asked.made : !!asked.made;
      if (there && !spent) { await goInto(key, asked, there); return null; }
      if (spent) asked = null;
    }
    asked ??= { operationId: crypto.randomUUID(), id: crypto.randomUUID(), messageId: crypto.randomUUID() };
    // Not sent unless the numbers are written down.
    if (!(await ask("draft.write", { spaceId, key, text: JSON.stringify(asked) })).ok) return "没发出去：这台电脑没记下来。";
    const { operationId, id, messageId } = asked;
    const reply = await ask("own.create", { spaceId, create: { operationId, id, messageId, text: words(), mode: "branch_new", repositoryId, model: to.model, ...effort ? { effort } : {}, continues: session.id } });
    if (!reply.ok) return reply.error.code === "UNREACHABLE" ? "没收到回话。再按一次，不会建出两个。" : reply.error.message;
    await goInto(key, asked, reply.value);
    return null;
  };

  /** Why it was not opened; null when it was, or when one is on its way already. */
  return async (to: Pick<OwnSessionModel, "model" | "runtime">, effort: string | null): Promise<string | null> => {
    if (going.current || !session.repository) return null;
    going.current = true;
    try { return await open(to, effort, session.repository.id); } finally { going.current = false; }
  };
}
