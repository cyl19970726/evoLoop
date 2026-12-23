import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";
import type { ChatPatch, ChatPush, ChatSegment, ChatView, Snapshot } from "./bridge";

function withEntry(entries: WorkspaceEntry[], entry: WorkspaceEntry, before: string | null): WorkspaceEntry[] {
  const at = entries.findLastIndex(item => item.id === entry.id);
  if (at >= 0) return entries.with(at, entry);
  const next = before === null ? -1 : entries.findLastIndex(item => item.id === before);
  return next < 0 ? [...entries, entry] : entries.toSpliced(next, 0, entry);
}
function withText(entries: WorkspaceEntry[], id: string, text: string): WorkspaceEntry[] {
  // What is being written is at the end.
  const at = entries.findLastIndex(item => item.id === id), entry = entries[at];
  return entry && (entry.kind === "message" || entry.kind === "reasoning") ? entries.with(at, { ...entry, body: entry.body + text }) : entries;
}
function patched(snapshot: Snapshot<ChatView>, patch: ChatPatch): Snapshot<ChatView> {
  if (patch.op === "snapshot") return { ...snapshot, ...patch.set };
  const view = snapshot.data;
  if (!view) return snapshot;
  if (patch.op === "view") return { ...snapshot, data: { ...view, ...patch.set } };
  const change = (segment: ChatSegment): ChatSegment => {
    if (patch.op === "entry") return { ...segment, entries: withEntry(segment.entries, patch.entry, patch.before) };
    if (patch.op === "text") return { ...segment, entries: withText(segment.entries, patch.entryId, patch.text) };
    if (patch.op === "older") return { ...segment, entries: [...patch.entries, ...segment.entries] };
    const at = segment.turns.findLastIndex(turn => turn.id === patch.turn.id);
    return { ...segment, turns: at < 0 ? [...segment.turns, patch.turn] : segment.turns.with(at, patch.turn) };
  };
  return { ...snapshot, data: { ...view, segments: view.segments.map(segment => segment.sessionKey === patch.sessionKey ? change(segment) : segment) } };
}
/** The chat after one push. Entries that did not change keep their identity, so a list only redraws the one being written. */
export function applyChat(before: Snapshot<ChatView> | undefined, push: ChatPush): Snapshot<ChatView> | undefined {
  return push.kind === "snapshot" ? push.snapshot : before && push.patches.reduce(patched, before);
}

/** Whether two values of one thing are the same but for its text, which got longer: then only the new text has to travel. */
function grown(before: WorkspaceEntry, after: WorkspaceEntry): string | null {
  if (!("body" in before) || !("body" in after) || after.body.length <= before.body.length || !after.body.startsWith(before.body)) return null;
  const names = Object.keys(after) as Array<keyof WorkspaceEntry>;
  return names.length === Object.keys(before).length && names.every(name => (name as string) === "body" || before[name] === after[name]) ? after.body.slice(before.body.length) : null;
}
/** More new entries than this in one place, other than above: the whole view is sent again. */
const mostInserted = 40;
/** What turns one list into the other, by identity: an entry that is the same object did not change. Null: too different, send the whole. */
export function entryPatches(sessionKey: ChatSegment["sessionKey"], before: readonly WorkspaceEntry[], after: readonly WorkspaceEntry[]): ChatPatch[] | null {
  const added = after.length - before.length;
  if (added < 0) return null;
  let at = 0;
  while (at < before.length && before[at]!.id === after[at]!.id) at += 1;
  // What follows the new ones has to be what followed before.
  for (let index = at; index < before.length; index += 1) if (before[index]!.id !== after[index + added]!.id) return null;
  const patches: ChatPatch[] = [], inserted = after.slice(at, at + added);
  if (added && at === 0 && before.length) patches.push({ op: "older", sessionKey, entries: inserted });
  else if (added > mostInserted) return null;
  else for (const entry of inserted) patches.push({ op: "entry", sessionKey, entry, before: before[at]?.id ?? null });
  for (let index = 0; index < before.length; index += 1) {
    const old = before[index]!, now = after[index < at ? index : index + added]!;
    if (old === now) continue;
    const text = grown(old, now);
    patches.push(text === null ? { op: "entry", sessionKey, entry: now, before: null } : { op: "text", sessionKey, entryId: now.id, text });
  }
  return patches;
}
