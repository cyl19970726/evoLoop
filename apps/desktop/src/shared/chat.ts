import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { ChatPatch, ChatPush, ChatView, Snapshot } from "./bridge";

const replaced = <T extends { id: string }>(list: T[], next: T): T[] => {
  const at = list.findIndex(item => item.id === next.id);
  return at < 0 ? [...list, next] : list.map((item, index) => index === at ? next : item);
};
function patched(view: ChatView, patch: ChatPatch): ChatView {
  return { ...view, segments: view.segments.map(segment => {
    if (segment.sessionKey !== patch.sessionKey) return segment;
    if (patch.op === "entry") return { ...segment, entries: replaced(segment.entries, patch.entry) };
    if (patch.op === "turn") return { ...segment, turns: replaced(segment.turns, patch.turn) };
    return { ...segment, entries: segment.entries.map((entry): WorkspaceEntry =>
      entry.id === patch.entryId && (entry.kind === "message" || entry.kind === "reasoning") ? { ...entry, body: entry.body + patch.text } : entry) };
  }) };
}
/** The chat after one push. Entries that did not change keep their identity, so a list only redraws the one being written. */
export function applyChat(before: Snapshot<ChatView> | undefined, push: ChatPush): Snapshot<ChatView> | undefined {
  if (push.kind === "snapshot") return push.snapshot;
  return before?.data ? { ...before, data: push.patches.reduce(patched, before.data) } : before;
}
