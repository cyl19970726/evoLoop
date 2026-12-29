/**
 * Opens a new Session that goes on from this one (`continues`) and goes into it. What the person had written and not sent goes along, unsent.
 * The numbers it is asked for under are written down until it is there, also over a restart, and stay through every refusal and silence: the next
 * press asks first whether that one was made, and asks for it under the same numbers if not. So there is one new Session, with the words as they
 * are when it is pressed.
 */
import { useEffect, useRef } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { carriedKey } from "../../../shared/draft-keys";
import { draftText, writeDraft } from "../../data/draft";
import { ask, chatDraftKey, useSpace } from "../../data/hooks";
import { justMade } from "./made";

interface Asked { operationId: string; id: string; messageId: string }
const read = (text: string): Asked | null => { try { return text ? JSON.parse(text) as Asked : null; } catch { return null; } };
/** One that still takes words. */
const takes = (made: OwnSession) => made.state === "open" || made.state === "preparing";

export function useCarry(session: OwnSession, words: () => string, onOpen: (id: string) => void) {
  const { id: spaceId } = useSpace(), going = useRef(false), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const key = carriedKey(session.id);

  const goInto = async (made: OwnSession) => {
    writeDraft(spaceId, key, "");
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

  const open = async (model: string, effort: string | null, repositoryId: string): Promise<string | null> => {
    let asked = read(await draftText(spaceId, key));
    if (asked) {
      const before = await ask("own.find", { spaceId, id: asked.id });
      if (!before.ok) return "没问到上一次建成了没有。再按一次。";
      // Made after all. One put aside or over has been dealt with since: another is asked for. Any other is the one.
      if (before.value) {
        if (takes(before.value) || before.value.state === "failed") { await goInto(before.value); return null; }
        asked = null;
      }
    }
    asked ??= { operationId: crypto.randomUUID(), id: crypto.randomUUID(), messageId: crypto.randomUUID() };
    // Not sent unless the numbers are written down.
    if (!(await ask("draft.write", { spaceId, key, text: JSON.stringify(asked) })).ok) return "没发出去：这台电脑没记下来。";
    const reply = await ask("own.create", { spaceId, create: { ...asked, text: words(), mode: "branch_new", repositoryId, model, ...effort ? { effort } : {}, continues: session.id } });
    if (!reply.ok) return reply.error.code === "UNREACHABLE" ? "没收到回话。再按一次，不会建出两个。" : reply.error.message;
    await goInto(reply.value);
    return null;
  };

  /** Why it was not opened; null when it was, or when one is on its way already. */
  return async (model: string, effort: string | null): Promise<string | null> => {
    if (going.current || !session.repository) return null;
    going.current = true;
    try { return await open(model, effort, session.repository.id); } finally { going.current = false; }
  };
}
