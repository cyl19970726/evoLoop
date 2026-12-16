// The words not sent yet, kept on this device per agent (canvas ChatFlow 5, list item 7 and 43): the text, the skill chosen with /, the agents named
// with @, and whether the agent's current Task is linked. Refreshing the page, signing in again or switching to another agent and back brings them
// back. Unlike the command forms' drafts (memory only), a chat draft lives in localStorage: it is a few lines of the owner's own writing, and
// losing it on every refresh was the complaint. It is keyed by who wrote it, the project and the agent, and an explicit sign-out removes them.
export interface ChatDraft {
  text: string;
  skill: { id: string; name: string; slug: string } | null;
  picked: Array<{ id: string; name: string }>;
  taskAttached: boolean;
  /** When this was last written (ms since the epoch), for "恢复了 14:02 没发的话". */
  savedAt: number;
}

const prefix = "evoloop.chat-draft.v1:";
export const chatDraftKey = (actorId: string, projectId: string, sessionKey: string) => `${prefix}${actorId}:${projectId}:${sessionKey}`;

const store = {
  get: (key: string): string | null => { try { return window.localStorage.getItem(key); } catch { return null; } },
  set: (key: string, value: string) => { try { window.localStorage.setItem(key, value); return true; } catch { return false; } },
  remove: (key: string) => { try { window.localStorage.removeItem(key); } catch { /* nothing kept */ } },
};

function parse(raw: string | null): ChatDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<ChatDraft> | null;
    if (!value || typeof value.text !== "string" || typeof value.savedAt !== "number") return null;
    const skill = value.skill && typeof value.skill.id === "string" && typeof value.skill.name === "string" && typeof value.skill.slug === "string" ? value.skill : null;
    const picked = Array.isArray(value.picked) ? value.picked.filter(item => item && typeof item.id === "string" && typeof item.name === "string") : [];
    return { text: value.text, skill, picked, taskAttached: value.taskAttached !== false, savedAt: value.savedAt };
  } catch { return null; }
}

/** Nothing worth keeping: no text, no skill, no @ names (the Task link alone is a default, not a draft). */
export const isEmptyDraft = (draft: Pick<ChatDraft, "text" | "skill" | "picked">) => !draft.text.trim() && !draft.skill && draft.picked.length === 0;

export function readChatDraft(key: string): ChatDraft | null { return parse(store.get(key)); }
export function writeChatDraft(key: string, draft: Omit<ChatDraft, "savedAt">, now = Date.now()): ChatDraft | null {
  if (isEmptyDraft(draft)) { store.remove(key); return null; }
  const saved = { ...draft, savedAt: now };
  return store.set(key, JSON.stringify(saved)) ? saved : null;
}
/** Removes the draft; with `onlyText`, only when it is still that text (the message just delivered), so words typed since are not lost. */
export function dropChatDraft(key: string, onlyText?: string) {
  if (onlyText !== undefined) { const kept = readChatDraft(key); if (kept && kept.text.trim() !== onlyText.trim()) return; }
  store.remove(key);
}

/** Signing out takes every chat draft of this browser with it. */
export function clearChatDrafts() {
  try {
    const names: string[] = [];
    for (let index = 0; index < window.localStorage.length; index++) { const name = window.localStorage.key(index); if (name?.startsWith(prefix)) names.push(name); }
    for (const name of names) window.localStorage.removeItem(name);
  } catch { /* nothing kept */ }
}
