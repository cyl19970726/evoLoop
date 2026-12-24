/** A line said about a box or a press, kept outside what draws it: left and come back, it is still there to be read. */
import { useCallback, useSyncExternalStore } from "react";

const notes = new Map<string, string>(), watchers = new Set<() => void>();
const watch = (tell: () => void) => { watchers.add(tell); return () => { watchers.delete(tell); }; };

export function writeNote(key: string, words: string | null): void {
  if ((notes.get(key) ?? null) === words) return;
  if (words === null) notes.delete(key); else notes.set(key, words);
  for (const tell of watchers) tell();
}

export function useNote(key: string): [note: string | null, say: (words: string | null) => void] {
  const note = useSyncExternalStore(watch, () => notes.get(key) ?? null);
  return [note, useCallback((words: string | null) => writeNote(key, words), [key])];
}
