// The reading column beside a conversation (agent-chat canvas row 6, ChatReader / ReaderStates): what can be opened in it and the
// door a page gives the things inside it. A reply's document link, a ```html page, a step's whole output or its diff call `open`;
// nothing opens by itself. Pages without a reading column provide no door, and the same parts keep their own ways (放大, 展开).
import { createContext, useContext } from "react";

export type ReaderItem =
  | { kind: "document"; key: string; title: string; documentId: string; revisionId: string | null }
  | { kind: "html"; key: string; title: string; source: string }
  | { kind: "output"; key: string; title: string; text: string }
  | { kind: "diff"; key: string; title: string; files: ReadonlyArray<{ path: string; diff: string }> }
  /** Images of one group (what it saw, what it made, what was attached), opened at `index`; ←/→ move through the group. */
  | { kind: "image"; key: string; title: string; projectId: string; sessionId: string; index: number;
    images: ReadonlyArray<{ mediaId: string; name: string; width: number | null; height: number | null; byteSize: number | null }> }
  /** A page the agent published (ChatFigure), shown from its own origin through a short-lived link. */
  | { kind: "page"; key: string; title: string; projectId: string; sessionId: string; pageId: string; height: number };

export interface ReaderDoor {
  /** Open the item as a tab, beside the conversation (or over it on a narrow window), and show it. */
  open(item: ReaderItem): void;
  /** The item is the tab on show in an open reading column (the card then says 在右边开着). */
  showing(key: string): boolean;
  /** Puts words above the composer with where they came from (引用着问它; a few lines of a diff with 就这几行说一句). */
  quote?(quote: { source: string; text: string }): void;
}

export const ReaderContext = createContext<ReaderDoor | null>(null);

/** The reading column of the page, or null where there is none. */
export function useReader(): ReaderDoor | null {
  return useContext(ReaderContext);
}

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const documentAddress = new RegExp(`/p/([^/?#\\s)]+)/documents/(${uuid})(?:\\?revision=(${uuid}))?`, "i");

/** A link to a document of this project (`/p/{project}/documents/{id}[?revision=…]`, also as a full address), or null. */
export function documentLink(href: string | null | undefined, projectId: string): { documentId: string; revisionId: string | null } | null {
  if (!href) return null;
  const found = documentAddress.exec(href);
  if (!found || decodeURIComponent(found[1]!) !== projectId) return null;
  return { documentId: found[2]!.toLowerCase(), revisionId: found[3]?.toLowerCase() ?? null };
}

export function documentKey(documentId: string, revisionId: string | null): string {
  return `document:${documentId}${revisionId ? `@${revisionId}` : ""}`;
}

/** A short stable key for a text (an html page or an output) so the same thing opened twice is one tab. */
export function textKey(kind: string, text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index++) hash = (hash * 33 + text.charCodeAt(index)) >>> 0;
  return `${kind}:${text.length}:${hash.toString(36)}`;
}

/** How big a text is, as the reading column and the cards in a reply write it: 507 B, 38 KB, 1.2 MB. */
export function sizeText(text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
