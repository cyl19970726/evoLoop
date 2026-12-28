/** Watches a session's conversation for Turns that changed files (edited.ts). Kept while the window lives: a change made while the person was elsewhere is not lost. */
import { useEffect, useState, useRef } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneChanges } from "@evoloop/contracts/scene";
import type { ChatView, Snapshot } from "../../../shared/bridge";
import { useOffline, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import { stepKind } from "../agent/rows";
import { changedBy, firstWatch, watch, type Edited, type StepSeen, type TurnSeen, type Watch } from "./edited";

const memory = new Map<string, Watch>();

export function useEdited(session: OwnSession, chat: Snapshot<ChatView>): readonly Edited[] {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${session.id}`, offline = useOffline(chat);
  const [edits, setEdits] = useState<readonly Edited[]>(() => memory.get(key)?.edits ?? []);
  /** The latest Turn the conversation holds: what the service says of "the latest" is of that one only if it is the one asked about. */
  const newest = useRef<string | null>(null);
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
    newest.current = turns.reduce<TurnSeen | null>((best, turn) => !best || (turn.startedAt ?? "") > (best.startedAt ?? "") ? turn : best, null)?.id ?? null;
    let kept = memory.get(key), unclear: string[] = [];
    if (kept) unclear = watch(kept, turns, steps, Date.now());
    else memory.set(key, kept = firstWatch(turns, steps, Date.now()));
    setEdits(kept.edits);
    for (const turnId of unclear) {
      const watched = kept;
      void ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "changes", range: "turn" } }).then(reply => {
        const said = reply.ok ? reply.value as SceneChanges : null;
        // The service answers for its latest Turn, and may be unable to tell: only an answer about this one that holds no file says nothing changed.
        const unsure = !said || !!said.unavailable || newest.current !== turnId;
        if (!unsure && !said.files.length) return;
        changedBy(watched, turnId, unsure);
        setEdits(watched.edits);
      });
    }
  }, [offline, chat.freshness, chat.data, key, spaceId, session.sessionId]);
  return edits;
}
