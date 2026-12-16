// The reading column's state and rules (agent-chat canvas row 6, ChatReader / ReaderStates), kept apart from the page so they can be tested.
// Three ways to look (对话 / 并排 / 阅读), the tabs it holds, the width the line was dragged to, and what the agent gave in this conversation.
import { documentKey, documentLink, textKey, type ReaderItem } from "../../shared/ui/readerContext";
import { maxHtmlPage, pageTitle } from "../../shared/ui/markdownContent";

export type ReaderMode = "chat" | "split" | "read";
export interface ReaderState { mode: ReaderMode; tabs: ReaderItem[]; active: string | null }

export const closedReader: ReaderState = { mode: "chat", tabs: [], active: null };

/** Open an item: it becomes a tab (once; the same key keeps its place and takes the newer content) and the one on show. */
export function openItem(state: ReaderState, item: ReaderItem): ReaderState {
  const at = state.tabs.findIndex(tab => tab.key === item.key);
  const tabs = at < 0 ? [...state.tabs, item] : state.tabs.map((tab, index) => index === at ? item : tab);
  return { mode: state.mode === "chat" ? "split" : state.mode, tabs, active: item.key };
}

/** Close one tab; the one beside it takes its place. With none left the column stays open on 它给过你的东西. */
export function closeTab(state: ReaderState, key: string): ReaderState {
  const at = state.tabs.findIndex(tab => tab.key === key);
  if (at < 0) return state;
  const tabs = state.tabs.filter(tab => tab.key !== key);
  const active = state.active !== key ? state.active : (tabs[at] ?? tabs[at - 1])?.key ?? null;
  return { ...state, tabs, active };
}

export function withMode(state: ReaderState, mode: ReaderMode): ReaderState {
  return state.mode === mode ? state : { ...state, mode };
}

// ── the line between the conversation and the reading column ──
/** The conversation is never narrower than 420 and the reading column never narrower than 360 while both are shown; the keyboard moves 16. */
export const readerLimits = { chat: 420, reader: 360, step: 16, snap: 48 } as const;

/** The reading column's width in a row `total` wide: the dragged width, else half; kept inside both limits. */
export function readerWidth(total: number, saved: number | null): number {
  const max = Math.max(readerLimits.reader, total - readerLimits.chat);
  const wanted = saved ?? Math.round(total / 2);
  return Math.min(max, Math.max(readerLimits.reader, wanted));
}

/**
 * Where the line lands when let go at a reading width `raw` (the row minus the pointer's place). Past a limit by more than the snap
 * distance it lands at that end (阅读 or 对话, the saved width stays for 并排); otherwise at the width, held inside the limits.
 */
export function dragOutcome(total: number, raw: number): { mode: ReaderMode; width: number | null } {
  const max = total - readerLimits.chat;
  if (raw > max + readerLimits.snap) return { mode: "read", width: null };
  if (raw < readerLimits.reader - readerLimits.snap) return { mode: "chat", width: null };
  return { mode: "split", width: readerWidth(total, raw) };
}

const widthKey = "evoloop:reader-width";
export function readSavedWidth(): number | null {
  try { const value = Number(localStorage.getItem(widthKey)); return Number.isFinite(value) && value >= readerLimits.reader ? value : null; } catch { return null; }
}
export function saveWidth(width: number | null): void {
  try { if (width === null) localStorage.removeItem(widthKey); else localStorage.setItem(widthKey, String(Math.round(width))); } catch { /* memory only */ }
}

// ── what the agent gave ──
export type GivenKind = "document" | "html" | "output" | "diff";
export interface GivenItem { item: ReaderItem; at: string; kind: GivenKind }
export const givenLabel: Record<GivenKind, string> = { document: "文档", html: "报告", output: "输出", diff: "改动" };

const markdownLink = /\[([^\]\n]{1,200})\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const bareAddress = /(?:https?:\/\/[^\s)<>"']+)?\/p\/[^\s/)<>"']+\/documents\/[0-9a-f-]{36}(?:\?revision=[0-9a-f-]{36})?/gi;
const citation = /(?<![0-9a-f-])([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-f-])/gi;
const htmlFence = /^ {0,3}(`{3,}|~{3,})[ \t]*html?[ \t]*\n([\s\S]*?)\n {0,3}\1[ \t]*$/gim;

/** The documents of this project a reply links to (in order, once each) and the ```html pages it holds. */
export function replyArtifacts(body: string, projectId: string): ReaderItem[] {
  const found: ReaderItem[] = [];
  const seen = new Set<string>();
  const add = (item: ReaderItem) => { if (!seen.has(item.key)) { seen.add(item.key); found.push(item); } };
  const doc = (link: { documentId: string; revisionId: string | null }, title: string) =>
    add({ kind: "document", key: documentKey(link.documentId, link.revisionId), title, documentId: link.documentId, revisionId: link.revisionId });
  for (const match of body.matchAll(markdownLink)) {
    const link = documentLink(match[2], projectId);
    if (link) doc(link, match[1]!.trim());
  }
  for (const match of body.matchAll(bareAddress)) {
    const link = documentLink(match[0], projectId);
    if (link) doc(link, "文档");
  }
  for (const match of body.matchAll(citation)) doc({ documentId: match[1]!.toLowerCase(), revisionId: match[2]!.toLowerCase() }, "文档");
  for (const match of body.matchAll(htmlFence)) {
    const source = match[2]!;
    if (!source.trim() || source.length > maxHtmlPage) continue;
    add({ kind: "html", key: textKey("html", source), title: pageTitle(source), source });
  }
  return found;
}

/** An output is worth its own tab from this many lines (the step's own window shows its last lines). */
export const longOutputLines = 40;

/** Newest first, each thing once (the newest mention wins). */
export function newestFirst(items: readonly GivenItem[]): GivenItem[] {
  const seen = new Set<string>();
  return [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).filter(given => !seen.has(given.item.key) && !!seen.add(given.item.key));
}

/** The words for a size in bytes (38 KB). */
export function sizeText(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** A quote put above the composer by 引用着问它: where it came from and the words. */
export interface ReaderQuote { source: string; text: string }

/** The message with the quote it answers on top, as a Markdown quote the agent reads as part of the message. */
export function withQuote(text: string, quote: ReaderQuote | null): string {
  if (!quote) return text;
  const lines = quote.text.trim().split("\n").map(line => `> ${line}`).join("\n");
  return `> 引用自 ${quote.source}\n${lines}\n\n${text}`;
}
