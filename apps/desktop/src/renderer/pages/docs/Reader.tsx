/** One document, opened to be read: its current words as they are written, a web-format one in a view of its own (the task page's). */
import { useEffect } from "react";
import { ago, withoutTitle } from "../../../shared/docs";
import { useResource, useZone } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { Markdown } from "../agent/Markdown";
import { Drawing } from "../task/Drawing";
import { DocumentImages } from "../task/Pictures";
import { Mark } from "./Card";
import { useNameOf, useWords } from "./read";

/** Esc goes back to where this was opened from, unless something that lies on top has taken the key. */
function useEscape(back: () => void) {
  useEffect(() => {
    const pressed = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && !document.querySelector("[role=dialog],[role=alertdialog],[role=menu]")) back();
    };
    window.addEventListener("keydown", pressed);
    return () => window.removeEventListener("keydown", pressed);
  }, [back]);
}

export function Reader({ id, back }: { id: string; back: () => void }) {
  const read = useResource("document", id), zone = useZone(), name = useNameOf();
  const current = read.data?.current, apart = current && current.body === null && current.format === "markdown" ? current.id : null;
  const words = useWords(apart ? id : null, apart);
  useEscape(back);
  const up = { name: "文档", go: back };
  if (!read.data || !current) return <><PageHead title="文档" back={up} /><NothingYet read={read} thing="文档" /></>;
  const { document: doc } = read.data;
  const body = current.body ?? words?.words ?? null;
  const who = name(current.author), when = ago(current.createdAt, zone);
  const marked = <Mark of={{ status: doc.status, revisionId: current.id, adoptedRevisionId: doc.adoptedRevisionId }} />;
  const head = <PageHead title={doc.title} back={up} long>{current.format === "html" && marked}<Age read={read} /></PageHead>;
  if (current.format === "html") return <>{head}<div className="flex min-h-0 flex-1 flex-col"><Drawing key={`${id} ${current.id}`} documentId={id} revisionId={current.id} name={doc.title} when={[who, when].filter(Boolean).join("，")} /></div></>;
  return (
    <>
      {head}
      <div className="min-h-0 flex-1 overflow-y-auto" tabIndex={0} aria-label="正文" role="region">
        <article className="mx-auto flex max-w-[760px] flex-col gap-4 px-7 py-6">
          <h2 className="select-text text-[22px] font-semibold leading-snug [overflow-wrap:anywhere]">{doc.title}</h2>
          <p className="flex items-center gap-2 text-label text-muted-foreground">
            <span>{[who, when].filter(Boolean).join("，")}</span>
            {marked}
          </p>
          {body !== null && <div className="text-body leading-[1.75] [&_h1]:mt-2 [&_h1]:text-[18px] [&_h2]:mt-3 [&_h2]:text-[17px] [&_h3]:mt-2 [&_h3]:text-[15.5px]">
            <DocumentImages documentId={id} revisionId={current.id} words={body}><Markdown source={withoutTitle(body, doc.title)} /></DocumentImages>
          </div>}
          {words?.problem && <p role="alert" className="text-warning">{words.problem}</p>}
          {words && !words.problem && !words.whole && <p role="status" className="text-text-secondary">后面还有。整份在网页工作台的“文档”里看。</p>}
        </article>
      </div>
    </>
  );
}
