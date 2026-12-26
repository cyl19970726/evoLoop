/** Pictures and files a message carries. A picture is small in the conversation; pressed, it fills the window, and the arrows go through them. */
import { lazy, Suspense, useRef, useState, type CSSProperties } from "react";
import type { TimelineMediaRef } from "@evoloop/contracts/session-media";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { FileText, ImageOff } from "lucide-react";
import { useMediaUrl } from "./bytes";
import { captionsOf } from "./Markdown";
import type { Named } from "./Viewer";

/** Loaded when a picture is first opened. */
const Viewer = lazy(() => import("./Viewer"));

export function Media({ sessionKey, media: kept, words = "", align = "start" }: { sessionKey: SessionKey; media: TimelineMediaRef[]; /** The words they came with. */ words?: string; align?: "start" | "end" }) {
  const captions = captionsOf(words), media: Named[] = kept.map(item => ({ ...item, caption: captions.get(item.name) ?? "" }));
  const pictures = media.filter(item => item.kind === "image" && item.state === "stored");
  const [shown, setShown] = useState<number | null>(null);
  // What was pressed, for the focus to go back to. It is noted here because the large view is not on the page yet when the press is over, and the
  // chat's box takes the focus in between.
  const from = useRef<HTMLElement | null>(null);
  return (
    <ul className={`flex flex-wrap gap-3 py-2 ${align === "end" ? "justify-end" : ""}`}>
      {media.map(item => item.kind === "image" && item.state === "stored"
        ? <li key={item.mediaId}><Thumb sessionKey={sessionKey} item={item} onOpen={pressed => { from.current = pressed; setShown(pictures.indexOf(item)); }} /></li>
        : <li key={item.mediaId} className="flex h-12 items-center gap-2.5 rounded-lg border border-border px-3">
          {item.kind === "image" ? <ImageOff size={14} aria-hidden="true" className="text-muted-foreground" /> : <FileText size={14} aria-hidden="true" className="text-muted-foreground" />}
          {item.kind === "image" ? <span className="max-w-[260px] truncate text-label">{item.caption || "图片"}</span> : <span className="max-w-[260px] truncate font-mono text-label">{item.name}</span>}
          {item.state === "skipped" && <span role="status" className="max-w-[280px] truncate text-label text-warning">{item.reason ?? "没有保存"}</span>}
        </li>)}
      {shown !== null && <Suspense fallback={null}><Viewer sessionKey={sessionKey} pictures={pictures} start={shown} from={from} onClose={() => setShown(null)} /></Suspense>}
    </ul>
  );
}

function Thumb({ sessionKey, item, onOpen }: { sessionKey: SessionKey; item: Named; onOpen: (pressed: HTMLElement) => void }) {
  const picture = useMediaUrl(sessionKey, item.mediaId, "thumb");
  // The space it takes is known before it arrives, so nothing moves when it does.
  const height = 176, width = item.width && item.height ? Math.max(96, Math.min(320, Math.round(height * item.width / item.height))) : 240;
  const frame = "overflow-hidden rounded-lg border border-line-strong bg-field";
  return (
    <figure className="flex flex-col gap-1.5">
      {picture.failed ? <Lost why={picture.why} retry={picture.retry} style={{ width, height }} className={frame} />
        : <button type="button" onClick={event => onOpen(event.currentTarget)} aria-label={`放大${item.caption ? ` ${item.caption}` : "图片"}`} disabled={!picture.url}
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
