/** Pictures and files a message carries. A picture is small in the conversation; pressed, it fills the window, and the arrows go through them. */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { TimelineMediaRef } from "@evoloop/contracts/session-media";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { ChevronLeft, ChevronRight, FileText, ImageOff, X } from "lucide-react";
import { useMediaUrl } from "./bytes";
import { captionsOf } from "./Markdown";

/** A picture is called what its author wrote for it, never by its file name. */
type Named = Kept & { caption: string };
/** `sessionKey`: where this one is read from, when that is not the Session of the rest: a seat may have changed its main Session since it went up. */
type Kept = TimelineMediaRef & { sessionKey?: SessionKey };

export function Media({ sessionKey, media: kept, words = "", align = "start" }: { sessionKey: SessionKey; media: Kept[]; /** The words they came with. */ words?: string; align?: "start" | "end" }) {
  const captions = captionsOf(words), media: Named[] = kept.map(item => ({ ...item, caption: captions.get(item.name) ?? "" }));
  const pictures = media.filter(item => item.kind === "image" && item.state === "stored");
  const [shown, setShown] = useState<number | null>(null);
  return (
    <ul className={`flex flex-wrap gap-3 py-2 ${align === "end" ? "justify-end" : ""}`}>
      {media.map(item => item.kind === "image" && item.state === "stored"
        ? <li key={item.mediaId}><Thumb sessionKey={sessionKey} item={item} onOpen={() => setShown(pictures.indexOf(item))} /></li>
        : <li key={item.mediaId} className="flex h-12 items-center gap-2.5 rounded-lg border border-border px-3">
          {item.kind === "image" ? <ImageOff size={14} aria-hidden="true" className="text-muted-foreground" /> : <FileText size={14} aria-hidden="true" className="text-muted-foreground" />}
          {item.kind === "image" ? <span className="max-w-[260px] truncate text-label">{item.caption || "图片"}</span> : <span className="max-w-[260px] truncate font-mono text-label">{item.name}</span>}
          {item.state === "skipped" && <span role="status" className="max-w-[280px] truncate text-label text-warning">{item.reason ?? "没有保存"}</span>}
        </li>)}
      {shown !== null && <Viewer sessionKey={sessionKey} pictures={pictures} start={shown} onClose={() => setShown(null)} />}
    </ul>
  );
}

function Thumb({ sessionKey, item, onOpen }: { sessionKey: SessionKey; item: Named; onOpen: () => void }) {
  const picture = useMediaUrl(item.sessionKey ?? sessionKey, item.mediaId, "thumb");
  // The space it takes is known before it arrives, so nothing moves when it does.
  const height = 176, width = item.width && item.height ? Math.max(96, Math.min(320, Math.round(height * item.width / item.height))) : 240;
  const frame = "overflow-hidden rounded-lg border border-line-strong bg-field";
  return (
    <figure className="flex flex-col gap-1.5">
      {picture.failed ? <Lost why={picture.why} retry={picture.retry} style={{ width, height }} className={frame} />
        : <button type="button" onClick={onOpen} aria-label={`放大${item.caption ? ` ${item.caption}` : "图片"}`} disabled={!picture.url}
          style={{ width, height }} className={`${frame} transition-[border-color] duration-150 hover:border-figure-rest disabled:cursor-default`}>
          {picture.url ? <img src={picture.url} alt={item.caption || "图片"} className="appear size-full object-contain" />
            : <span role="status" className="flex size-full items-center justify-center text-label text-muted-foreground">正在读</span>}
        </button>}
      {item.caption && <figcaption className="truncate text-label text-text-secondary" style={{ maxWidth: width }}>{item.caption}</figcaption>}
    </figure>
  );
}

/** Where a picture should be and is not. */
function Lost({ why, retry, style, className = "" }: { why: string | null; retry: () => void; style?: CSSProperties; className?: string }) {
  return (
    <div role="status" style={style} className={`flex flex-col items-center justify-center gap-2.5 text-label text-muted-foreground ${className}`}>
      <span className="flex items-center gap-2"><ImageOff size={14} aria-hidden="true" />图片没读到</span>
      {why ? <span className="px-2 text-center">{why}</span>
        : <button type="button" onClick={event => { event.stopPropagation(); retry(); }} className="h-7 rounded-md border border-line-strong px-2.5 text-text-secondary hover:bg-selected hover:text-foreground">再试</button>}
    </div>
  );
}

function Viewer({ sessionKey, pictures, start, onClose }: { sessionKey: SessionKey; pictures: Named[]; start: number; onClose: () => void }) {
  const [at, setAt] = useState(start);
  const item = pictures[at]!, picture = useMediaUrl(item.sessionKey ?? sessionKey, item.mediaId, "original"), close = useRef<HTMLButtonElement>(null);
  const step = useCallback((by: number) => setAt(value => (value + by + pictures.length) % pictures.length), [pictures.length]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => before?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === "Tab") {
        // Focus stays in the window that is on top.
        const buttons = [...close.current!.parentElement!.querySelectorAll("button")], now = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(now + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, step]);
  const arrow = "absolute top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-full bg-raised text-foreground hover:bg-selected";
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={item.caption || "图片"} onClick={onClose} className="appear window-still fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 px-20 py-12">
      <button ref={close} type="button" aria-label="关闭" onClick={onClose} className="absolute right-5 top-5 flex size-9 items-center justify-center rounded-full bg-raised hover:bg-selected"><X size={18} aria-hidden="true" /></button>
      {picture.url ? <img src={picture.url} alt={item.caption || "图片"} onClick={event => event.stopPropagation()} className="max-h-full min-h-0 max-w-full object-contain" />
        : picture.failed ? <Lost why={picture.why} retry={picture.retry} /> : <p role="status" className="text-text-secondary">正在读</p>}
      <p className="pt-3 text-label text-text-secondary">{[item.caption, pictures.length > 1 ? `${at + 1} / ${pictures.length}` : ""].filter(Boolean).join("　")}</p>
      {pictures.length > 1 && <>
        <button type="button" aria-label="上一张" onClick={event => { event.stopPropagation(); step(-1); }} className={`${arrow} left-5`}><ChevronLeft size={20} aria-hidden="true" /></button>
        <button type="button" aria-label="下一张" onClick={event => { event.stopPropagation(); step(1); }} className={`${arrow} right-5`}><ChevronRight size={20} aria-hidden="true" /></button>
      </>}
    </div>, document.body);
}
