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
  // Each try of one message carries its id: a patch cannot say by it which try it means, or in front of which one something goes.
  const twice = (id: string | null): boolean => after.findIndex(entry => entry.id === id) !== after.findLastIndex(entry => entry.id === id);
  if (patches.some(patch => patch.op === "entry" ? twice(patch.entry.id) || twice(patch.before) : patch.op === "text" && twice(patch.entryId))) return null;
  return patches;
}

const same = (before: unknown, after: unknown): boolean => before === after || JSON.stringify(before) === JSON.stringify(after);
/**
 * What turns one reading of a chat made of several stretches into the next. Null: the stretches themselves are others, so the whole is sent.
 * A patch names a Session and not a stretch, so with two stretches of one Session the whole is sent as well.
 */
export function chatPatches(before: Snapshot<ChatView>, after: Snapshot<ChatView>): ChatPatch[] | null {
  const from = before.data, to = after.data;
  if (!from || !to || from.segments.length !== to.segments.length || new Set(to.segments.map(segment => segment.sessionKey)).size !== to.segments.length) return null;
  const patches: ChatPatch[] = [];
  const { segments: _from, ...had } = from, { segments: _to, ...has } = to;
  const set = Object.fromEntries(Object.entries(has).filter(([name, value]) => !same(had[name as keyof typeof had], value))) as Partial<typeof has>;
  if (Object.keys(set).length) patches.push({ op: "view", set });
  for (const [index, now] of to.segments.entries()) {
    const old = from.segments[index]!, { sessionKey } = now;
    if (old.sessionKey !== sessionKey || old.unreadable !== now.unreadable || !same(old.handover, now.handover)) return null;
    const entries = entryPatches(sessionKey, old.entries, now.entries);
    if (!entries) return null;
    patches.push(...entries);
    const turns = new Map(old.turns.map(turn => [turn.id, turn]));
    for (const turn of now.turns) { if (turns.get(turn.id) !== turn) patches.push({ op: "turn", sessionKey, turn }); turns.delete(turn.id); }
    // A patch cannot take one away.
    if (turns.size) return null;
  }
  const { data: _had, ...was } = before, { data: _has, ...is } = after;
  if (!same(was, is)) patches.push({ op: "snapshot", set: is });
  return patches;
}
