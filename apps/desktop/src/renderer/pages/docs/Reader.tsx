/**
 * One document, opened to be read (canvas board 45): the others of its tab at the left, its current words in the middle (of one on 手册, the
 * version that counts; a web-format one in a view of its own, the task page's), and at the right the box that says something about it to the
 * one who gives the others their work. Words marked in the text go with what is said.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { ago, sameKind, takenWith, versionRead, withoutSettings, withoutTitle, type Marked } from "../../../shared/docs";
import { draftText, writeDraft } from "../../data/draft";
import { Button } from "@evoloop/ui";
import { ask, useResource, useSpace, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { Markdown } from "../agent/Markdown";
import { Drawing } from "../task/Drawing";
import { DocumentImages } from "../task/Pictures";
import { useTrack } from "../team/Track";
import { Beside } from "./Beside";
import { Mark } from "./Card";
import { useNameOf, useWords } from "./read";
import { Selected } from "./Selected";
import { Talk, talkKey } from "./Talk";

/** With less than this beside the sidebar the column of the same kind gives way, and with less than the second the box goes under the words. */
const listFrom = 1000, besideFrom = 700;
const asTask = "把这段变成任务。";

/** Esc goes back to where this was opened from, unless what is written in, or lies on top, has taken the key. */
function useEscape(back: () => void) {
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.target instanceof Element && event.target.closest("input, textarea")) return;
      if (!document.querySelector("[role=dialog],[role=alertdialog],[role=menu]")) back();
    };
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, [back]);
}

/** The words marked in each document that have not gone yet: kept while the application runs, so that looking elsewhere does not lose them. */
const markedOf = new Map<string, Marked>();
function useMarked(id: string): [Marked | null, (next: (now: Marked | null) => Marked | null) => void] {
  const [, setTurn] = useState(0);
  const set = useCallback((next: (now: Marked | null) => Marked | null) => {
    const marked = next(markedOf.get(id) ?? null);
    if (marked) markedOf.set(id, marked); else markedOf.delete(id);
    setTurn(turn => turn + 1);
  }, [id]);
  return [markedOf.get(id) ?? null, set];
}

export function Reader({ id, back, onOpen, onOpenAgent }: { id: string; back: () => void; onOpen: (id: string) => void; onOpenAgent: (id: string) => void }) {
  const { id: spaceId } = useSpace(), read = useResource("document", id), zone = useZone(), name = useNameOf();
  const shelfRead = useResource("docShelf"), shelf = shelfRead.data, beside = shelf ? sameKind(shelf, id) : null;
  const lead = useResource("team").data?.members.find(member => member.lead), me = useResource("me").data;
  // Until the shelf has been heard of it is not known whether this is a rule; of one that cannot be read, no version is shown.
  const rule = shelf?.tabs.manual.find(row => row.id === id), unsure = !shelf && !shelfRead.error, unread = rule?.unread;
  const latest = read.data?.current, current = !read.data || unsure || unread !== undefined ? undefined : versionRead(read.data, !!rule);
  const apart = current && current.body === null && current.format === "markdown" ? current.id : null;
  const words = useWords(apart ? id : null, apart);
  const [track, width] = useTrack(), article = useRef<HTMLElement>(null), panel = useRef<HTMLElement>(null);
  const [marked, setMarked] = useMarked(id);
  useEscape(back);
  const doc = read.data?.document, title = doc?.title ?? beside?.rows.find(row => row.id === id)?.title;
  const body = current?.body ?? words?.words ?? null;
  const who = current && name(current.author), when = current && ago(current.createdAt, zone);
  // Whether this is a rule cannot be told, and what is shown was not put out: it may be one, with another version counting.
  const unheard = !rule && (shelf ? !!shelf.manualUnknown : !!shelfRead.error) && !!doc?.adoptedRevisionId && doc.adoptedRevisionId !== latest?.id;
  // By the last written: of a rule, that says there is more than what is shown.
  const mark = doc && current && latest && <Mark of={{ status: doc.status, revisionId: latest.id, adoptedRevisionId: doc.adoptedRevisionId }} />;
  const talks = !!lead?.chat && me?.mayMessage !== false, listed = !width || width >= listFrom, side = !width || width >= besideFrom;
  const toBox = () => { requestAnimationFrame(() => panel.current?.querySelector("textarea")?.focus()); };
  const say = (picked: Marked) => { setMarked(() => picked); toBox(); };
  const task = (picked: Marked) => {
    setMarked(() => picked);
    const box = `about:${talkKey(id)}`;
    void draftText(spaceId, box).then(written => { writeDraft(spaceId, box, takenWith(written, asTask)); toBox(); });
  };
  return (
    <>
      <PageHead title={title ?? "文档"} back={{ name: "文档", go: back }} long={title !== undefined}>{current?.format === "html" && mark}<Age read={read} /></PageHead>
      <div ref={track} className={`flex min-h-0 flex-1 ${side ? "flex-row" : "flex-col"}`}>
        {beside && listed && <Beside beside={beside} current={id} onOpen={onOpen} />}
        <div key={id} className="flex min-h-0 min-w-0 flex-1 flex-col">
          {unread !== undefined ? <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-7 pb-20 text-center">
            <p className="text-heading">没读到</p>
            <p className="select-text text-text-secondary [overflow-wrap:anywhere]">{unread}</p>
            <Button variant="secondary" size="compact" onClick={() => void ask("resource.refresh", { spaceId, ref: { name: "docShelf" } })}>重试</Button>
          </div> : !doc || !current ? <NothingYet read={unsure ? shelfRead : read} thing="文档" again={[{ name: "document", id }, { name: "docShelf" }]} />
            : current.format === "html" ? <Drawing key={current.id} documentId={id} revisionId={current.id} name={doc.title} when={[who, when].filter(Boolean).join("，")} />
              : <div className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} aria-label="正文" role="region">
                <article ref={article} className="relative mx-auto flex max-w-[760px] flex-col gap-4 px-7 py-6">
                  <h2 className="select-text text-[22px] font-semibold leading-snug [overflow-wrap:anywhere]">{doc.title}</h2>
                  <p className="flex items-center gap-2 text-label text-muted-foreground">
                    <span>{[who, when].filter(Boolean).join("，")}</span>
                    {mark}
                  </p>
                  {unheard && <p role="status" className="text-text-secondary">手册没读到。这里是最后写的一版。</p>}
                  {body !== null && <div className="text-body leading-[1.75] [&_h1]:mt-2 [&_h1]:text-[18px] [&_h2]:mt-3 [&_h2]:text-[17px] [&_h3]:mt-2 [&_h3]:text-[15.5px]">
                    <DocumentImages documentId={id} revisionId={current.id} words={body}><Markdown source={withoutTitle(rule ? withoutSettings(body) : body, doc.title)} /></DocumentImages>
                  </div>}
                  {words?.problem && <p role="alert" className="text-text-secondary">{words.problem}</p>}
                  {words && !words.problem && !words.whole && <p role="status" className="text-text-secondary">后面还有。整份在网页工作台的“文档”里看。</p>}
                  {talks && <Selected region={article} revisionId={current.id} onSay={say} onTask={task} />}
                </article>
              </div>}
        </div>
        {/* It stays while another of the list is read, so the words do not jump in width. */}
        {talks && unread === undefined && <aside ref={panel} aria-label={`跟${lead.name}聊这篇`} className={`flex flex-none flex-col border-border ${side ? "w-[320px] border-l" : "max-h-[55%] border-t"}`}>
          {doc && current && <Talk key={id} doc={doc} revisionId={current.id} lead={lead} marked={marked} onOpenAgent={onOpenAgent}
            onDrop={() => setMarked(() => null)} onSent={went => setMarked(now => now === went ? null : now)} />}
        </aside>}
      </div>
    </>
  );
}
