/** Watches a session's conversation for Turns that changed files (edited.ts). Kept while the window lives: a change made while the person was elsewhere is not lost. */
import { useEffect, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneChanges } from "@evoloop/contracts/scene";
import type { ChatView, Snapshot } from "../../../shared/bridge";
import { useOffline, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import { stepKind } from "../agent/rows";
import { changedBy, firstWatch, watch, type Edited, type StepSeen, type TurnSeen, type Watch } from "./edited";

const memory = new Map<string, Watch>();

/** The changes Turns made, and the Turns as seen here: when the latest one was first seen at work, and how many are over. */
export function useEdited(session: OwnSession, chat: Snapshot<ChatView>): { edits: readonly Edited[]; turns: { began: number | null; over: number } } {
  const { id: spaceId } = useSpace(), key = `${spaceId}:${session.id}`, offline = useOffline(chat);
  const [edits, setEdits] = useState<readonly Edited[]>(() => memory.get(key)?.edits ?? []);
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
      return [{ id: entry.id, turnId: entry.turnId, edits: ended && (kind === "edit" || !!entry.files?.length), command: kind === "command" || kind === "tool", ended }];
    });
    let kept = memory.get(key), unclear: string[] = [];
    if (kept) unclear = watch(kept, turns, steps, Date.now());
    else memory.set(key, kept = firstWatch(turns, steps, Date.now()));
    setEdits(kept.edits);
    for (const turnId of unclear) {
      const watched = kept;
      void ask("scene.read", { spaceId, sessionId: session.sessionId, read: { name: "changes", range: "turn" } }).then(reply => {
        const said = reply.ok ? reply.value as SceneChanges : null;
        // The service answers for its latest Turn, which may be one nobody sees yet, and may be unable to tell: only an answer that names this one and
        // holds no file says nothing changed.
        const unsure = !said || !!said.unavailable || said.turnId !== turnId;
        if (!unsure && !said.files.length) return;
        changedBy(watched, turnId, unsure);
        setEdits(watched.edits);
      });
    }
  }, [offline, chat.freshness, chat.data, key, spaceId, session.sessionId]);
  const kept = memory.get(key);
  return { edits, turns: { began: kept?.began ?? null, over: kept?.over.size ?? 0 } };
}
