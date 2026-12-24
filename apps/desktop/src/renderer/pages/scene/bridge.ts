/**
 * The right-hand side's reads and writes in the application: the scene's readings and its three writes through the main process (shared/scene.ts),
 * words half typed, links, and a command's output. The preview and terminals are not in the bridge yet; the side says so.
 */
import { useMemo, useRef } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneRead } from "../../../shared/scene";
import { useDraft, useSceneRead, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import type { Read, Reads, Refused, SceneIO } from "./io";

const missing = "这一版还读不到";

/** One reading under the name the side asks for it by. */
function useReading<N extends keyof Reads>(sessionId: string, name: N, input: Reads[N]["input"] | null): Read<Reads[N]["data"]> {
  const read = input && { name: name.slice("scene.".length), ...input } as SceneRead;
  const got = useSceneRead(sessionId, read);
  return { data: got.data as Reads[N]["data"] | null, error: got.error?.message ?? null, reading: got.reading, again: got.again };
}

export function useBridgeIO(sessionId: string, own: OwnSession | null): SceneIO {
  const { id: spaceId } = useSpace(), sessionKey = own?.sessionKey, ownId = own?.id;
  /** The same press again, after an answer that did not come, is the same operation: the service does it once. */
  const operations = useRef(new Map<string, string>());
  return useMemo(() => {
    const write = async <T,>(of: unknown, send: (operationId: string) => Promise<{ ok: true; value: T } | { ok: false; error: { message: string } }>): Promise<{ ok: true; value: T } | { ok: false; refused: Refused }> => {
      const key = JSON.stringify(of), operationId = operations.current.get(key) ?? crypto.randomUUID();
      operations.current.set(key, operationId);
      const reply = await send(operationId);
      if (!reply.ok) return { ok: false, refused: { message: reply.error.message } };
      operations.current.delete(key);
      return reply;
    };
    return {
      useRead: (name, input) => useReading(sessionId, name, input),
      command: async (turnId, nativeItemId) => {
        if (!sessionKey) return { message: missing };
        const reply = await ask("chat.entry", { spaceId, sessionKey, turnId, nativeItemId });
        if (!reply.ok) return { message: reply.error.message };
        const detail = reply.value.kind === "tool" ? reply.value.detail : undefined;
        return detail ? { output: detail.output ?? detail.error ?? "", cut: reply.value.truncated === true } : { message: "服务没有给出这条命令的输出。" };
      },
      undo: async input => {
        const done = await write(["undo", sessionId, input], operationId => ask("scene.undo", { spaceId, sessionId, operationId, ...input }));
        return done.ok ? { undoId: done.value.undoId, tree: done.value.tree, files: done.value.undone.length } : done.refused;
      },
      restore: async ({ undoId, expectedTree }) => {
        const done = await write(["restore", sessionId, undoId, expectedTree], operationId => ask("scene.restore", { spaceId, sessionId, undoId, operationId, expectedTree }));
        return done.ok ? null : done.refused;
      },
      pullRequest: async () => {
        if (!ownId) return { message: missing };
        const done = await write(["pullRequest", ownId], operationId => ask("own.pullRequest", { spaceId, id: ownId, operationId }));
        return done.ok ? null : done.refused;
      },
      openExternal: url => { void ask("external.open", { url }); },
      useKept: useDraft,
      terminals: null,
      preview: null,
    } satisfies SceneIO;
  }, [spaceId, sessionId, sessionKey, ownId]);
}
