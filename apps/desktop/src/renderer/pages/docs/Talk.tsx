/** 跟统筹聊这篇 (canvas board 45): the words marked in the document, and the box that sends to the one who gives the others their work. The box is the team page's. */
import { X } from "lucide-react";
import { aboutDocument, type Marked } from "../../../shared/docs";
import { writePointed } from "../../../shared/pointed";
import type { TeamMember } from "../../../shared/team";
import { Tell } from "../team/Tell";

export const talkKey = (documentId: string): string => `document:${documentId}`;
/** The marked words that went with what is on its way, by document: they stay with the box until the service has the message. */
const sentWith = new Map<string, Marked | null>();

export function Talk({ doc, revisionId, lead, marked, onDrop, onSent, onOpenAgent }: { doc: { id: string; title: string }; revisionId: string; lead: TeamMember;
  /** The words of the document that go with what is said; null: it is about the whole of it. */
  marked: Marked | null; onDrop: () => void; onSent: (went: Marked | null) => void; onOpenAgent: (id: string) => void }) {
  return (
    <>
      <h2 className="flex-none px-5 pt-3.5 font-semibold">跟{lead.name}聊这篇</h2>
      <div className="min-h-0 flex-auto overflow-y-auto px-5 pt-3">
        {marked && <div className="flex items-start gap-1.5 border-l-2 border-brand pl-3">
          <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
            {marked.revisionId !== revisionId && <span className="rounded-sm border border-line-strong px-1.5 text-caption text-text-secondary">上一版里的字</span>}
            <blockquote aria-label="带上的这段" className="line-clamp-6 max-w-full select-text whitespace-pre-wrap text-text-secondary [overflow-wrap:anywhere]">{marked.words}</blockquote>
          </div>
          <button type="button" aria-label="不带这段" title="不带这段" onClick={onDrop} className="flex size-6 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-selected hover:text-foreground"><X size={13} aria-hidden="true" /></button>
        </div>}
      </div>
      <Tell about={{ key: talkKey(doc.id), name: doc.title, label: "说说这篇", asks: "说说这篇" }} lead={lead} onOpenAgent={onOpenAgent}
        compose={words => { sentWith.set(doc.id, marked); return writePointed(aboutDocument(doc, revisionId, marked), words); }}
        onSent={() => onSent(sentWith.get(doc.id) ?? null)} />
    </>
  );
}
