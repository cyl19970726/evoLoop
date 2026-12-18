// What you have seen of each agent, on this device (canvas ChatFlow rule 6: 不在这一页也知道). For each agent, the last progress time you were on
// its page for. An agent whose latest progress is later, and whose round is over, has something you have not seen: its sidebar row says so.
// The first time an agent is listed, what it has is taken as seen: only what comes after marks the row.

// Kept per person and project (as chat drafts are): `scope` is seenScope(actorId, projectId). Signing out removes them all (clearSeen).
const prefix = "evoloop.seen.v1:";
export const seenScope = (actorId: string, projectId: string) => `${actorId}:${projectId}`;
const keyOf = (scope: string) => `${prefix}agents:${scope}`;
const changed = "evoloop:seen-agents";

type Seen = Record<string, string>;

function read(scope: string): Seen {
  try {
    const raw = window.localStorage.getItem(keyOf(scope));
    const parsed = raw ? JSON.parse(raw) as unknown : null;
    return parsed && typeof parsed === "object" ? parsed as Seen : {};
  } catch { return {}; }
}

function write(scope: string, seen: Seen): void {
  try { window.localStorage.setItem(keyOf(scope), JSON.stringify(seen)); } catch { /* storage full or refused: the marks only last this visit */ }
  window.dispatchEvent(new CustomEvent(changed, { detail: scope }));
}

/** Marks an agent's progress up to `at` as seen. Never moves back. */
export function markSeen(scope: string, key: string, at: string | null): void {
  if (!at) return;
  const seen = read(scope);
  if (seen[key] && seen[key] >= at) return;
  write(scope, { ...seen, [key]: at });
}

/**
 * Which listed agents have news you have not seen: progress after what you saw, and no round running (a running round is shown as working, not
 * as news). Agents seen for the first time are recorded as seen.
 */
export function unseen(scope: string, sessions: ReadonlyArray<{ key: string; lastProgressAt: string | null; busy: boolean | null }>, selected: string | null): Set<string> {
  const seen = read(scope);
  const first: Seen = {};
  const news = new Set<string>();
  for (const session of sessions) {
    if (!session.lastProgressAt) continue;
    const at = seen[session.key];
    if (!at) { first[session.key] = session.lastProgressAt; continue; }
    if (session.key !== selected && session.lastProgressAt > at && session.busy !== true) news.add(session.key);
  }
  if (Object.keys(first).length) {
    try { window.localStorage.setItem(keyOf(scope), JSON.stringify({ ...seen, ...first })); } catch { /* as above */ }
  }
  return news;
}

/** Calls back when another part of the page marks something seen. */
export function onSeenChange(scope: string, callback: () => void): () => void {
  const listen = (event: Event) => { if ((event as CustomEvent<string>).detail === scope) callback(); };
  const storage = (event: StorageEvent) => { if (event.key === keyOf(scope)) callback(); };
  window.addEventListener(changed, listen);
  window.addEventListener("storage", storage);
  return () => { window.removeEventListener(changed, listen); window.removeEventListener("storage", storage); };
}

// The last thing you saw in one agent's conversation (ChatFlow 2: 你上次看到这里), kept per agent on this device: the conversation draws the line under
// it on the next visit, and opens there when something came after it.
const entryKey = (scope: string, sessionKey: string) => `${prefix}entry:${scope}:${sessionKey}`;

export function readSeenEntry(scope: string, sessionKey: string): string | null {
  try { return window.localStorage.getItem(entryKey(scope, sessionKey)); } catch { return null; }
}

export function saveSeenEntry(scope: string, sessionKey: string, entryId: string): void {
  try { window.localStorage.setItem(entryKey(scope, sessionKey), entryId); } catch { /* the line only lasts this visit */ }
}

/** Signing out takes what this browser kept of who was seen where, for every person. */
export function clearSeen(): void {
  try {
    const names: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) { const name = window.localStorage.key(index); if (name?.startsWith(prefix)) names.push(name); }
    for (const name of names) window.localStorage.removeItem(name);
  } catch { /* nothing kept */ }
}
