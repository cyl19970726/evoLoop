/** The pictures of a message, over the window: looked at as on the right half, and gone through with the arrows. */
import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { TimelineMediaRef } from "@evoloop/contracts/session-media";
import type { SessionKey } from "@evoloop/contracts/session-work";
import { IconButton } from "@evoloop/ui";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { ask, useSpace } from "../../data/hooks";
import type { Loaded } from "../view/keep";
import { keepHere } from "../view/keepHere";
import { KeepTools, Measures, Stage, ZoomTools } from "../view/PictureView";
import { usePicture } from "../view/usePicture";
import { useZoom } from "../view/useZoom";
import type { Size } from "../view/zoom";
import { Button } from "../../shell/Button";

/** `sessionKey`: where this one is read from, when that is not the Session of the rest: a seat may have changed its main Session since it went up. */
export type Kept = TimelineMediaRef & { sessionKey?: SessionKey };
/** A picture is called what its author wrote for it, never by its file name; a copy kept on the computer has the name. */
export type Named = Kept & { caption: string };

export default function Viewer({ sessionKey, pictures, start, from, onClose }: { sessionKey: SessionKey; pictures: Named[]; start: number; /** What opened it. */ from: RefObject<HTMLElement | null>; onClose: () => void }) {
  const { id: spaceId } = useSpace();
  const [at, setAt] = useState(start), [natural, setNatural] = useState<{ of: string; size: Size } | null>(null);
  const item = pictures[at]!, called = item.caption || "图片";
  const load = async (): Promise<Loaded> => {
    const reply = await ask("chat.media", { spaceId, sessionKey: item.sessionKey ?? sessionKey, mediaId: item.mediaId, variant: "original" });
    return reply.ok ? { bytes: reply.value.bytes, mediaType: reply.value.mediaType } : { code: reply.error.code, message: reply.error.message };
  };
  const { shown, failed, retry } = usePicture(item.mediaId, item.mediaId, load);
  const size = natural?.of === item.mediaId ? natural.size : item.width && item.height ? { w: item.width, h: item.height } : null;
  const zoom = useZoom(item.mediaId, size), image = useRef<HTMLImageElement>(null);
  const step = useCallback((by: number) => setAt(value => (value + by + pictures.length) % pictures.length), [pictures.length]);

  const dialog = useRef<HTMLDivElement>(null), close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    return () => from.current?.focus();
  }, [from]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === "Tab") {
        // Focus stays in the window that is on top.
        const buttons = [...dialog.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], now = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(now + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, step]);
  // A press beside the picture closes; on a button, on the picture or in the line of tools it does what it says. It has to begin there too: words
  // marked in the line of tools, let go outside it, are not that press.
  const beside = (target: EventTarget) => !(target as Element).closest("button, img, [data-keep]"), began = useRef(false);
  const press = (event: MouseEvent) => { if (began.current && beside(event.target)) onClose(); };
  const arrow = "absolute top-1/2 z-10 flex size-8 -translate-y-1/2 items-center justify-center rounded-full bg-raised text-foreground hover:bg-selected";
  return createPortal(
    <div ref={dialog} role="dialog" aria-modal="true" aria-label={called} onPointerDown={event => { began.current = beside(event.target); }} onClick={press} className="appear window-still fixed inset-0 z-50 flex flex-col bg-(--backdrop)">
      <div data-keep="" className="relative flex min-h-14 flex-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2">
        <p className="min-w-0 truncate text-small">{called}</p>
        <Measures size={size} bytes={item.byteSize} />
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
          <ZoomTools zoom={zoom} />
          <span aria-hidden="true" className="h-6 border-l border-line-strong" />
          <KeepTools key={item.mediaId} keep={keepHere} name={item.name} size={size} bytes={shown?.bytes ?? null} image={() => image.current} />
          <IconButton ref={close} compact label="关闭" icon={<X aria-hidden="true" />} onClick={onClose} />
        </div>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <Stage zoom={zoom} size={size} url={shown?.url ?? null} alt={called} image={image} onSize={next => setNatural({ of: item.mediaId, size: next })}>
          {!shown && <div role="status" className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-small text-text-secondary">
            {failed ? <>{failed.words}{failed.again && <Button className="pointer-events-auto" onClick={retry}>重试</Button>}</> : "正在读…"}
          </div>}
        </Stage>
        {pictures.length > 1 && <>
          <button type="button" aria-label="上一张" title="上一张" onClick={() => step(-1)} className={`${arrow} left-5`}><ChevronLeft size={16} aria-hidden="true" /></button>
          <button type="button" aria-label="下一张" title="下一张" onClick={() => step(1)} className={`${arrow} right-5`}><ChevronRight size={16} aria-hidden="true" /></button>
        </>}
      </div>
      <p className="flex-none pb-3 text-center text-label tabular-nums text-text-secondary">{pictures.length > 1 ? `${at + 1} / ${pictures.length}` : ""}</p>
    </div>, document.body);
}
