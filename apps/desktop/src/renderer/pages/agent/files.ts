/** The files changed in a conversation, as its steps name them, and the one that some words in an answer name. */
import type { WorkspaceEntry } from "@evoloop/contracts/session-timeline";

export function changedIn(segments: readonly { entries: readonly WorkspaceEntry[] }[]): ReadonlySet<string> {
  return new Set(segments.flatMap(segment => segment.entries.flatMap(entry => entry.kind === "tool" ? (entry.files ?? []).flatMap(file => file.movedTo ?? file.path ?? []) : [])));
}

/** The whole path, or a bare name that only one of them has. A line number after it is not part of the name. Anything else is only words. */
export function namedFile(words: string, changed: ReadonlySet<string>): string | null {
  const name = words.replace(/(:\d+)+$/, "");
  if (changed.has(name)) return name;
  if (!name || name.includes("/")) return null;
  const found = [...changed].filter(path => path.slice(path.lastIndexOf("/") + 1) === name);
  return found.length === 1 ? found[0]! : null;
}

/** What a link that is no address points at, as a file's name. */
export function linkedFile(href: string, changed: ReadonlySet<string>): string | null {
  const bare = href.replace(/#.*$/, "").replace(/^\.\//, "");
  try { return namedFile(decodeURIComponent(bare), changed); } catch { return namedFile(bare, changed); }
}

/** A path with its "." and ".." taken out. */
const flat = (path: string): string => "/" + path.split("/").reduce<string[]>((out, part) => { if (part === "..") out.pop(); else if (part && part !== ".") out.push(part); return out; }, []).join("/");

/**
 * A link to a full path inside the directory a session works in (`root`, as the service gives it), as the path from there. Told apart by whole
 * directories; one that leads out of it, or is the directory itself, is null. A line number after it is not part of the name.
 */
export function fromRoot(href: string, root: string | null): string | null {
  if (!root || !href.startsWith("/") || href.startsWith("//")) return null;
  let bare = href.replace(/#.*$/, "");
  try { bare = decodeURIComponent(bare); } catch { /* taken as it is written */ }
  bare = bare.replace(/(:\d+)+$/, "");
  const from = flat(root).replace(/\/$/, "") + "/", to = flat(bare);
  return !bare.endsWith("/") && to.startsWith(from) ? to.slice(from.length) : null;
}
