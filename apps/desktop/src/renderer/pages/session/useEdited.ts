/** Watches a session's conversation for Turns that changed files (edited.ts). Kept while the window lives: a change made while the person was elsewhere is not lost. */
import { useEffect, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { ChatView, Snapshot } from "../../../shared/bridge";
import { useOffline, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import { stepKind } from "../agent/rows";
import { changedBy, firstWatch, watch, type Edited, type StepSeen, type TurnSeen, type Watch } from "./edited";

const memory = new Map<string, Watch>();

export function useEdited(session: OwnSession, chat: Snapshot<ChatView>): Edited | null {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${session.id}`, offline = useOffline(chat);
  const [edited, setEdited] = useState<Edited | null>(() => memory.get(key)?.edited ?? null);
  useEffect(() => {
    if (offline || chat.freshness !== "current" || !chat.data) return;
    const segments = chat.data.segments;
    // Not over while it waits to run, or while nobody can tell.
    const turns: TurnSeen[] = segments.flatMap(segment => segment.turns).map(turn => ({ id: turn.id, startedAt: turn.startedAt,
      running: turn.state === "running" || turn.state === "pending" || turn.state === "unknown", changed: !!turn.diffSummary?.filesChanged }));
    const steps: StepSeen[] = segments.flatMap(segment => segment.entries).flatMap(entry => {
      if (entry.kind !== "tool" || !entry.turnId) return [];
      const kind = stepKind(entry);
      const ended = entry.state !== "running" && entry.state !== "pending";
      return [{ id: entry.id, turnId: entry.turnId, edits: ended && (kind === "edit" || !!entry.files?.length), command: kind === "command", ended }];
    });
    let kept = memory.get(key), unclear: string[] = [];
    if (kept) unclear = watch(kept, turns, steps, Date.now());
    else memory.set(key, kept = firstWatch(turns, steps, Date.now()));
    setEdited(kept.edited);
    for (const turnId of unclear) {
      const watched = kept;
      void ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "changes", range: "turn" } }).then(reply => {
        if (!reply.ok || !(reply.value as { files: unknown[] }).files.length) return;
        changedBy(watched, turnId);
        setEdited(watched.edited);
      });
    }
  }, [offline, chat.freshness, chat.data, key, spaceId, session.sessionId]);
  return edited;
}
