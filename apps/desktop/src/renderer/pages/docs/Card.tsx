/** One document on 文档: its own first picture or table, else its first lines, then its title, who wrote it and when. */
import { useEffect, useRef, useState } from "react";
import { Frame } from "lucide-react";
import { ago, coverOf, dayWords, firstWords, markOf, withoutSettings, withoutTitle, type Cover, type DocRow } from "../../../shared/docs";
import { ask, useSpace, useZone } from "../../data/hooks";
import { Markdown, picturesNamed } from "../agent/Markdown";
import { external, pictureFor } from "../task/place";
import { useBody, useNameOf, useNear } from "./read";

/** The first picture the words place, cut to the size of the cover. One that cannot be shown is named. */
function CoverPicture({ documentId, revisionId, markdown }: { documentId: string; revisionId: string; markdown: string }) {
  const { id: spaceId } = useSpace();
  const [shown, setShown] = useState<{ url: string | null } | null>(null);
  const src = picturesNamed(markdown)[0] ?? "", alt = /^!\[([^\]]*)\]/.exec(markdown)?.[1] || "图";
  useEffect(() => {
    if (external(src)) { setShown({ url: null }); return undefined; }
    let here = true, url: string | null = null;
    void ask("document.pictures", { spaceId, documentId, revisionId }).then(reply => {
      const found = reply.ok ? pictureFor(src, reply.value.pictures) : null;
      if (!here) return;
      url = found?.bytes ? URL.createObjectURL(new Blob([found.bytes as Uint8Array<ArrayBuffer>], { type: found.mediaType })) : null;
      setShown({ url });
    });
    return () => { here = false; if (url) URL.revokeObjectURL(url); };
  }, [spaceId, documentId, revisionId, src]);
  if (shown?.url) return <img src={shown.url} alt={alt} className="size-full object-contain" />;
  return shown ? <p className="truncate text-text-secondary">图：{alt}</p> : null;
}

function Top({ cover, documentId, revisionId }: { cover: Cover; documentId: string; revisionId: string }) {
  if (cover.kind === "figure") return <CoverPicture documentId={documentId} revisionId={revisionId} markdown={cover.markdown} />;
  if (cover.kind === "table") return <div className="text-label"><Markdown source={cover.markdown} /></div>;
  if (cover.kind === "lines") return <div className="flex flex-col gap-1">{cover.lines.map((line, index) => <p key={index} className="truncate">{line}</p>)}</div>;
  return null;
}

/** 草稿, or 改稿未发; nothing for words that were put out. */
export function Mark({ of }: { of: Parameters<typeof markOf>[0] }) {
  const mark = markOf(of);
  return mark && <span className="flex-none rounded-sm border border-line-strong px-1.5 text-caption text-text-secondary">{mark}</span>;
}

export function DocCard({ row, rule = false, onOpen }: { row: DocRow; /** On 手册: the version that counts is the one shown. */ rule?: boolean; onOpen: () => void }) {
  const place = useRef<HTMLElement>(null), near = useNear(place), zone = useZone(), name = useNameOf(), unread = row.unread !== undefined;
  const { current, body } = useBody(row.id, near && !unread, rule);
  const cover = body === null ? null : coverOf(withoutTitle(rule ? withoutSettings(body) : body, row.title));
  // Of a rule, who wrote the version shown and when: the document may have been written since.
  const changed = rule ? current?.createdAt : row.updatedAt;
  const who = current && name(current.author), when = !unread && changed ? ago(changed, zone) : "";
  return (
    <article ref={place} className="relative flex min-w-0 flex-col overflow-hidden rounded-lg border border-border transition-colors duration-150 hover:border-line-strong has-[button:focus-visible]:shadow-[var(--focus-ring)]">
      {/* The words of the document itself: nothing on them takes a press, which opens the document. */}
      <div inert className="h-[118px] overflow-hidden border-b border-border px-[18px] py-3.5 text-text-secondary">
        {unread ? <p className="text-text-secondary">没读到</p> : current?.format === "html" ? <p className="flex items-center gap-2"><Frame size={16} aria-hidden="true" />画稿</p>
          : cover && <Top cover={cover} documentId={row.id} revisionId={current!.id} />}
      </div>
      <div className="flex flex-col gap-1 bg-card px-[18px] py-3">
        <h3 className="min-w-0 text-body font-semibold">
          <button type="button" onClick={onOpen} title={row.title} className="block w-full truncate text-left outline-none after:absolute after:inset-0">{row.title}</button>
        </h3>
        <p className="flex min-h-6 items-center gap-2 text-label text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{[who, when].filter(Boolean).join("，")}</span>
          <Mark of={row} />
        </p>
      </div>
    </article>
  );
}

/** A row of 更早的: the day and what it says, for a daily report. */
export function DayRow({ row, onOpen }: { row: DocRow; onOpen: () => void }) {
  const place = useRef<HTMLButtonElement>(null), near = useNear(place);
  const { body } = useBody(row.id, near);
  return (
    <button ref={place} type="button" onClick={onOpen} className="flex min-w-0 items-center gap-6 px-4 py-2.5 text-left hover:bg-selected">
      <b className="w-24 flex-none font-semibold">{row.reportDay ? dayWords(row.reportDay) : row.title}</b>
      <span className="min-w-0 flex-1 truncate text-text-secondary">{body === null ? "" : firstWords(withoutTitle(body, row.title))}</span>
      <Mark of={row} />
      <span aria-hidden="true" className="flex-none text-muted-foreground">›</span>
    </button>
  );
}
