// What you have seen of each agent, on this device (canvas ChatFlow rule 6: 不在这一页也知道). For each agent, the last progress time you were on
// its page for. An agent whose latest progress is later, and whose round is over, has something you have not seen: its sidebar row says so.
// The first time an agent is listed, what it has is taken as seen: only what comes after marks the row.

const keyOf = (projectId: string) => `evoloop.seen-agents.${projectId}`;
const changed = "evoloop:seen-agents";

type Seen = Record<string, string>;

function read(projectId: string): Seen {
  try {
    const raw = window.localStorage.getItem(keyOf(projectId));
    const parsed = raw ? JSON.parse(raw) as unknown : null;
    return parsed && typeof parsed === "object" ? parsed as Seen : {};
  } catch { return {}; }
}

function write(projectId: string, seen: Seen): void {
  try { window.localStorage.setItem(keyOf(projectId), JSON.stringify(seen)); } catch { /* storage full or refused: the marks only last this visit */ }
  window.dispatchEvent(new CustomEvent(changed, { detail: projectId }));
}

/** Marks an agent's progress up to `at` as seen. Never moves back. */
export function markSeen(projectId: string, key: string, at: string | null): void {
  if (!at) return;
  const seen = read(projectId);
  if (seen[key] && seen[key] >= at) return;
  write(projectId, { ...seen, [key]: at });
}

/**
 * Which listed agents have news you have not seen: progress after what you saw, and no round running (a running round is shown as working, not
 * as news). Agents seen for the first time are recorded as seen.
 */
export function unseen(projectId: string, sessions: ReadonlyArray<{ key: string; lastProgressAt: string | null; busy: boolean | null }>, selected: string | null): Set<string> {
  const seen = read(projectId);
  const first: Seen = {};
  const news = new Set<string>();
  for (const session of sessions) {
    if (!session.lastProgressAt) continue;
    const at = seen[session.key];
    if (!at) { first[session.key] = session.lastProgressAt; continue; }
    if (session.key !== selected && session.lastProgressAt > at && session.busy !== true) news.add(session.key);
  }
  if (Object.keys(first).length) {
    try { window.localStorage.setItem(keyOf(projectId), JSON.stringify({ ...seen, ...first })); } catch { /* as above */ }
  }
  return news;
}

/** Calls back when another part of the page marks something seen. */
export function onSeenChange(projectId: string, callback: () => void): () => void {
  const listen = (event: Event) => { if ((event as CustomEvent<string>).detail === projectId) callback(); };
  const storage = (event: StorageEvent) => { if (event.key === keyOf(projectId)) callback(); };
  window.addEventListener(changed, listen);
  window.addEventListener("storage", storage);
  return () => { window.removeEventListener(changed, listen); window.removeEventListener("storage", storage); };
}

// The last thing you saw in one agent's conversation (ChatFlow 2: 你上次看到这里), kept per agent on this device: the conversation draws the line under
// it on the next visit, and opens there when something came after it.
const entryKey = (projectId: string, sessionKey: string) => `evoloop.seen-entry.${projectId}.${sessionKey}`;

export function readSeenEntry(projectId: string, sessionKey: string): string | null {
  try { return window.localStorage.getItem(entryKey(projectId, sessionKey)); } catch { return null; }
}

export function saveSeenEntry(projectId: string, sessionKey: string, entryId: string): void {
  try { window.localStorage.setItem(entryKey(projectId, sessionKey), entryId); } catch { /* the line only lasts this visit */ }
}
