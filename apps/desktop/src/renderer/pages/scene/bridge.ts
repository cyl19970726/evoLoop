/**
 * The right-hand side's reads and writes in the application, all through the main process: the scene's readings and its three writes
 * (shared/scene.ts), the preview's native view (shared/preview.ts), terminals (shared/terminal.ts), words half typed, links, and a command's output.
 */
import { useMemo, useRef } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { SceneRead } from "../../../shared/scene";
import { useDraft, useSceneRead, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import type { Preview, Read, Reads, Refused, SceneIO, Terminals } from "./io";

const missing = "这一版还读不到";

/** One reading under the name the side asks for it by. */
function useReading<N extends keyof Reads>(sessionId: string, name: N, input: Reads[N]["input"] | null): Read<Reads[N]["data"]> {
  const read = input && { name: name.slice("scene.".length), ...input } as SceneRead;
  const got = useSceneRead(sessionId, read);
  return { data: got.data as Reads[N]["data"] | null, error: got.error?.message ?? null, reading: got.reading, again: got.again };
}

/** The one view of this session: the page says where it stands, the main process draws it. */
function previewOf(spaceId: string, sessionId: string): Preview {
  const at = { spaceId, sessionId };
  return {
    show: input => void ask("preview.show", { ...at, ...input }),
    hide: async () => { await ask("preview.hide", at); },
    go: input => void ask("preview.go", { ...at, ...input }),
    back: () => void ask("preview.back", at),
    reload: () => void ask("preview.reload", at),
    live: () => void ask("preview.live", at),
    still: async () => { const reply = await ask("preview.still", at); return reply.ok ? reply.value : null; },
    at: async point => { const reply = await ask("preview.at", { ...at, x: Math.max(0, point.x), y: Math.max(0, point.y) }); return reply.ok ? reply.value : null; },
    watch: listener => window.evoloop.subscribe({ kind: "preview", ...at }, listener),
  };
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
    const at = { spaceId, sessionId };
    const terminals: Terminals = {
      list: async () => {
        const reply = await ask("terminal.list", at);
        if (reply.ok && !reply.value.allowed) return { off: reply.value.reason ?? "这个会话开不了终端。" };
        // A closed one is only a record.
        return reply.ok ? reply.value.items.flatMap(({ id, title, state }) => state === "closed" ? [] : [{ id, title, state }]) : { message: reply.error.message };
      },
      open: async command => {
        const done = await write(["terminal", sessionId, command ?? null], operationId => ask("terminal.open", { ...at, open: { operationId, cols: 80, rows: 24, ...command ? { command } : {} } }));
        return done.ok ? { id: done.value.id } : done.refused;
      },
      close: async id => { const reply = await ask("terminal.close", { ...at, id }); return reply.ok ? null : { message: reply.error.message }; },
      watch: (id, listener) => window.evoloop.subscribe({ kind: "terminal", ...at, id }, push => {
        // Kept output sent again is marked by the main process; the screen's answers to it must not reach the shell.
        listener(push.kind === "data" ? { kind: "data", bytes: push.bytes, replayed: (push as { replay?: boolean }).replay === true } : push);
      }),
      input: (id, data) => void ask("terminal.input", { ...at, id, data }),
      resize: (id, cols, rows) => void ask("terminal.resize", { ...at, id, cols, rows }),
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
      terminals,
      preview: previewOf(spaceId, sessionId),
    } satisfies SceneIO;
  }, [spaceId, sessionId, sessionKey, ownId]);
}
