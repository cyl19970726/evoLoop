/**
 * Opens a new Session that goes on from this one (`continues`) and goes into it. What the person had written and not sent goes along, unsent.
 * Pressed again after no answer it is the same request under the same numbers, also after a restart, so that there is one new Session.
 */
import { useEffect, useRef } from "react";
import type { OwnSession, OwnSessionCreateRequest } from "@evoloop/contracts/own-sessions";
import { carriedKey } from "../../../shared/draft-keys";
import { draftText, writeDraft } from "../../data/draft";
import { ask, chatDraftKey, useSpace } from "../../data/hooks";
import { justMade } from "./made";

interface Sent { model: string; effort: string | null; create: OwnSessionCreateRequest }
const read = (text: string): Sent | null => { try { return text ? JSON.parse(text) as Sent : null; } catch { return null; } };

export function useCarry(session: OwnSession, words: () => string, onOpen: (id: string) => void) {
  const { id: spaceId } = useSpace(), going = useRef(false), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  /** Why it was not opened; null when it was, or when one is on its way already. */
  return async (model: string, effort: string | null): Promise<string | null> => {
    if (going.current || !session.repository) return null;
    going.current = true;
    const key = carriedKey(session.id), kept = read(await draftText(spaceId, key));
    const sent: Sent = kept && kept.model === model && kept.effort === effort ? kept : { model, effort, create: {
      operationId: crypto.randomUUID(), id: crypto.randomUUID(), messageId: crypto.randomUUID(), text: words(),
      mode: "branch_new", repositoryId: session.repository.id, model, ...effort ? { effort } : {}, continues: session.id } };
    writeDraft(spaceId, key, JSON.stringify(sent));
    const reply = await ask("own.create", { spaceId, create: sent.create });
    if (!reply.ok && reply.error.code === "UNREACHABLE") { going.current = false; return "没收到回话。再按一次，不会建出两个。"; }
    writeDraft(spaceId, key, "");
    if (!reply.ok) { going.current = false; return reply.error.message; }
    const made = reply.value;
    justMade.set(made.id, made);
    // Gone to another page meanwhile: it is in the sidebar, nobody is pulled away, and what is in the box stays where it was written.
    if (!here.current) return null;
    const from = chatDraftKey({ seatId: session.seatId }), left = await draftText(spaceId, from);
    if (left) {
      const to = chatDraftKey({ seatId: made.seatId }), there = await draftText(spaceId, to);
      writeDraft(spaceId, to, there ? `${there}\n${left}` : left);
      writeDraft(spaceId, from, "");
    }
    going.current = false;
    onOpen(made.id);
    return null;
  };
}
