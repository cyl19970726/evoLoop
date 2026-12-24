/**
 * The right-hand side's reads and writes in the application. Only what the bridge to the main process has so far is wired: words half typed, links,
 * and a command's output. The rest of the scene says it cannot be read; each gets wired here when the bridge takes it up.
 */
import { useMemo } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { useDraft, useSpace } from "../../data/hooks";
import { ask } from "../../data/store";
import type { Read, SceneIO } from "./io";

const missing = "这一版还读不到";
const nothing: Read<never> = { data: null, error: null, reading: false }, unread: Read<never> = { data: null, error: missing, reading: false };

export function useBridgeIO(own: OwnSession | null): SceneIO {
  const { id: spaceId } = useSpace(), sessionKey = own?.sessionKey;
  return useMemo(() => ({
    useRead: (_name, input) => input === null ? nothing : unread,
    command: async (turnId, nativeItemId) => {
      if (!sessionKey) return { message: missing };
      const reply = await ask("chat.entry", { spaceId, sessionKey, turnId, nativeItemId });
      if (!reply.ok) return { message: reply.error.message };
      const detail = reply.value.kind === "tool" ? reply.value.detail : undefined;
      return detail ? { output: detail.output ?? detail.error ?? "", cut: reply.value.truncated === true } : { message: "服务没有给出这条命令的输出。" };
    },
    undo: async () => ({ message: missing }),
    restore: async () => ({ message: missing }),
    pullRequest: async () => ({ message: missing }),
    openExternal: url => { void ask("external.open", { url }); },
    useKept: useDraft,
    terminals: null,
    preview: null,
  }), [spaceId, sessionKey]);
}
