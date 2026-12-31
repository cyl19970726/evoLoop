/**
 * The right-hand side's reads and writes in the application, all through the main process: the scene's readings and its three writes
 * (shared/scene.ts), the preview's native view (shared/preview.ts), terminals (shared/terminal.ts), words half typed, links, and a command's output.
 */
import { useMemo, useRef } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { FileReadResult } from "@evoloop/contracts/session-media";
import { isLocal } from "../../../shared/local";
import type { SceneRead } from "../../../shared/scene";
import { useDraft, useResource, useSceneRead, useSpace, useZone } from "../../data/hooks";
import { ask } from "../../data/store";
import { keepHere } from "../view/keepHere";
import type { Preview, Read, Reads, Refused, SceneIO, Terminals } from "./io";

const missing = "这一版还读不到";

/** One reading under the name the side asks for it by. */
function useReading<N extends keyof Reads>(sessionId: string, name: N, input: Reads[N]["input"] | null): Read<Reads[N]["data"]> {
  const read = input && { name: name.slice("scene.".length), ...input } as SceneRead;
  const got = useSceneRead(sessionId, read);
  return { data: got.data as Reads[N]["data"] | null, error: got.error?.message ?? null, code: got.error?.code ?? null, reading: got.reading, again: got.again };
}

/** The one view of this session: the page says where it stands, the main process draws it. */
function previewOf(spaceId: string, sessionId: string, here: boolean): Preview {
  const at = { spaceId, sessionId };
  return {
    show: input => void ask("preview.show", { ...at, ...input }),
    hide: async () => { await ask("preview.hide", at); },
    go: input => void ask("preview.go", { ...at, ...input }),
    back: () => void ask("preview.back", at),
    reload: itself => void ask("preview.reload", { ...at, ...itself ? { itself } : {} }),
    live: () => void ask("preview.live", at),
    still: async () => { const reply = await ask("preview.still", at); return reply.ok ? reply.value : null; },
    at: async point => { const reply = await ask("preview.at", { ...at, x: Math.max(0, point.x), y: Math.max(0, point.y) }); return reply.ok ? reply.value : null; },
    outside: here ? async agreed => { const reply = await ask("preview.outside", { ...at, agreed }); return reply.ok ? reply.value : { message: reply.error.message }; } : null,
    watch: listener => window.evoloop.subscribe({ kind: "preview", ...at }, listener),
  };
}

export function useBridgeIO(sessionId: string, own: OwnSession | null): SceneIO {
  const { id: spaceId, origin } = useSpace(), sessionKey = own?.sessionKey, ownId = own?.id, seatId = own?.seatId;
  /** The same press again, after an answer that did not come, is the same operation: the service does it once. */
  const operations = useRef(new Map<string, string>());
  return useMemo(() => {
    const write = async <T,>(of: unknown, send: (operationId: string) => Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>): Promise<{ ok: true; value: T } | { ok: false; refused: Refused }> => {
      const key = JSON.stringify(of), operationId = operations.current.get(key) ?? crypto.randomUUID();
      operations.current.set(key, operationId);
      const reply = await send(operationId);
      if (!reply.ok) return { ok: false, refused: { message: reply.error.message, ...reply.error.code === "UNREACHABLE" ? { unanswered: true } : {} } };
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
      running: async id => { const reply = await ask("terminal.running", { ...at, id }); return reply.ok ? reply.value.items : { message: reply.error.message }; },
      close: async id => { const reply = await ask("terminal.close", { ...at, id }); return reply.ok ? null : { message: reply.error.message }; },
      watch: (id, listener) => window.evoloop.subscribe({ kind: "terminal", ...at, id }, listener),
      // What did not reach the shell is said by the `unsent` push, not by this answer.
      input: (id, data) => void ask("terminal.input", { ...at, id, data }),
      resize: (id, cols, rows) => void ask("terminal.resize", { ...at, id, cols, rows }),
    };
    return {
      useRead: (name, input) => useReading(sessionId, name, input),
      fileNow: async path => {
        const reply = await ask("scene.read", { spaceId, sessionId, read: { name: "file", path } });
        return reply.ok ? reply.value as FileReadResult : null;
      },
      command: async (turnId, nativeItemId) => {
        if (!sessionKey) return { message: missing };
        const reply = await ask("chat.entry", { spaceId, sessionKey, turnId, nativeItemId });
        if (!reply.ok) return { message: reply.error.message };
        const detail = reply.value.kind === "tool" ? reply.value.detail : undefined;
        return detail ? { output: detail.output ?? detail.error ?? "", cut: reply.value.truncated === true } : { message: "服务没有给出这条命令的输出。" };
      },
      undo: async input => {
        let unknown = false;
        const done = await write(["undo", sessionId, input], async operationId => {
          const reply = await ask("scene.undo", { spaceId, sessionId, operationId, ...input });
          // The only thing sent that a service may not know the shape of: it says so as a whole request it cannot read.
          unknown = !reply.ok && !!input.exclude && reply.error.code === "INVALID_INPUT";
          return reply;
        });
        return done.ok ? { undoId: done.value.undoId, tree: done.value.tree, files: done.value.undone.length } : { ...done.refused, ...unknown ? { noExclude: true } : {} };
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
      // Not kept by the service: asked twice, it asks twice.
      checks: async () => {
        if (!ownId) return { message: missing };
        const reply = await ask("own.checks", { spaceId, id: ownId, operationId: crypto.randomUUID() });
        return reply.ok ? null : { message: reply.error.message, ...reply.error.code === "UNREACHABLE" ? { unanswered: true } : {} };
      },
      useZone,
      openExternal: url => { void ask("external.open", { url }); },
      // The Session's own key, whether or not it is one's own: a team member's is looked at too.
      media: async (mediaId, variant) => {
        const reply = await ask("chat.media", { spaceId, sessionKey: `owned:${sessionId}`, mediaId, variant });
        return reply.ok ? { bytes: reply.value.bytes, mediaType: reply.value.mediaType } : { code: reply.error.code, message: reply.error.message };
      },
      keep: keepHere,
      useKept: useDraft,
      useWorking: () => {
        const sessions = useResource("ownSessions").data, team = useResource("team").data;
        return ownId ? sessions?.find(item => item.id === ownId)?.activity === "working" : !!team?.members.some(member => member.sessionId === sessionId && member.state === "working");
      },
      useTell: () => {
        const team = useResource("team").data;
        return async words => {
          const target = seatId ? { seatId } : team?.members.find(member => member.sessionId === sessionId)?.chat;
          if (!target) return "现在还聊不了";
          // Queued: a request of its own, it does not cut into what is being done.
          const reply = await ask("chat.send", { spaceId, target, content: words, whenBusy: "queue" });
          return reply.ok ? null : reply.error.message;
        };
      },
      terminals,
      preview: previewOf(spaceId, sessionId, isLocal(origin)),
    } satisfies SceneIO;
  }, [spaceId, origin, sessionId, sessionKey, ownId, seatId]);
}
