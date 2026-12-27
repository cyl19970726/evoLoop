/**
 * Looking at one picture: the frame it is shown in (dragged, pinched, pressed twice), the buttons for its size, and those for copying and keeping
 * it. The right half of a Session's page and the chat both show pictures with these.
 */
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { Button, IconButton } from "@evoloop/ui";
import { Check, Copy, Download, Maximize, Minus, Plus, X } from "lucide-react";
import type { Keep } from "./keep";
import "./view.css";
import type { Zoom } from "./useZoom";
import { fileSize } from "./words";
import type { Point, Size } from "./zoom";
import { copiedPictureLimit } from "../../../shared/picture";

export interface StageProps {
  zoom: Zoom;
  size: Size | null;
  /** Null: not to be had yet; `children` says so. */
  url: string | null;
  alt: string;
  image?: Ref<HTMLImageElement>;
  /** What the picture itself says of its size, when it has loaded. */
  onSize?: (size: Size) => void;
  children?: ReactNode;
}

export function Stage({ zoom, size, url, alt, image, onSize, children }: StageProps) {
  const drag = useRef<{ x: number; y: number; from: Point } | null>(null), moved = useRef(false);
  const [dragging, setDragging] = useState(false);
  const down = (event: PointerEvent<HTMLDivElement>) => {
    moved.current = false;
    if (event.button === 0 && !(event.target as Element).closest("button, a")) drag.current = { x: event.clientX, y: event.clientY, from: zoom.offset };
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    if (!(event.buttons & 1)) return end();
    const dx = event.clientX - start.x, dy = event.clientY - start.y;
    if (!moved.current && Math.abs(dx) + Math.abs(dy) < 4) return;
    // Held only once it is a drag, so that a plain press still says what it was on.
    if (!moved.current) { moved.current = true; setDragging(true); event.currentTarget.setPointerCapture(event.pointerId); }
    zoom.panTo({ x: start.from.x + dx, y: start.from.y + dy });
  };
  const end = () => { drag.current = null; setDragging(false); };
  // Letting go after a drag is not a press on what lies there: the window over the chat closes on a press beside the picture.
  const press = (event: MouseEvent<HTMLDivElement>) => { if (moved.current) { moved.current = false; event.stopPropagation(); } };
  const twice = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLImageElement)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    zoom.toggle({ x: event.clientX - rect.left - rect.width / 2, y: event.clientY - rect.top - rect.height / 2 });
  };
  return (
    <div ref={zoom.frame} data-picture-stage="" onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onClick={press} onDoubleClick={twice}
      className={`relative min-h-0 flex-1 touch-none overflow-hidden ${zoom.movable ? dragging ? "cursor-grabbing" : "cursor-grab" : ""}`}>
      {/* There as soon as there is an address, out of sight until its size is known: of some pictures only the picture itself can say it. */}
      {url && <div className="absolute left-1/2 top-1/2" style={{ width: size ? size.w * zoom.scale : undefined, height: size ? size.h * zoom.scale : undefined,
        visibility: zoom.ready ? undefined : "hidden", transform: `translate(calc(-50% + ${zoom.offset.x}px), calc(-50% + ${zoom.offset.y}px))` }}>
        {/* A pixel inside the picture's edges: drawn to them, it shows as a line beside a picture that covers it. */}
        <span aria-hidden="true" className="picture-ground absolute inset-px" />
        <img ref={image} src={url} alt={alt} draggable={false} onLoad={event => { const { naturalWidth: w, naturalHeight: h } = event.currentTarget; if (w && h) onSize?.({ w, h }); }}
          className="relative block size-full max-w-none select-none" />
      </div>}
      {children}
    </div>
  );
}

export function ZoomTools({ zoom }: { zoom: Zoom }) {
  return (
    <div className="flex flex-wrap items-center justify-end">
      <IconButton compact label="缩小" icon={<Minus aria-hidden="true" />} disabled={!zoom.canOut} onClick={zoom.zoomOut} />
      <span aria-label="现在的大小" className="w-12 text-center text-label tabular-nums">{zoom.percent}%</span>
      <IconButton compact label="放大" icon={<Plus aria-hidden="true" />} disabled={!zoom.canIn} onClick={zoom.zoomIn} />
      <IconButton compact label="放到合适" icon={<Maximize aria-hidden="true" />} onClick={zoom.fit} />
    </div>
  );
}

/** The picture's measure, and its size in bytes where that is known. */
export function Measures({ size, bytes }: { size: Size | null; bytes: number | null }) {
  return <>
    {size && <span className="flex-none text-label tabular-nums text-text-secondary">{size.w} × {size.h}</span>}
    {bytes !== null && <span className="flex-none text-label tabular-nums text-text-secondary">{fileSize(bytes)}</span>}
  </>;
}

/** Draws what is on show at its own size, as PNG: a GIF gives the frame it is at. Null where it is too large to be drawn. */
async function asPng(image: HTMLImageElement, size: Size): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(size.w));
  canvas.height = Math.max(1, Math.round(size.h));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise<Blob | null>(done => canvas.toBlob(done, "image/png"));
}

/** All there is to say when nothing more is known. Anything longer says why, or what to do instead. */
const notCopied = "没复制成", notSaved = "没存成";

type Told = { kind: "copied" } | { kind: "saved"; id: string } | { kind: "failed"; of: "copy" | "save"; words: string; crossed: boolean } | null;
/** Copy and keep, and what came of it. Give it a `key` of the picture: what was said of one is not said of the next. The line of tools it stands in
 * is positioned (`relative`): what came of a press hangs from it. */
export function KeepTools({ keep, name, size, bytes, image, drawn = true }: { keep: Keep; name: string; size: Size | null; bytes: Uint8Array | null; image: () => HTMLImageElement | null; /** Whether there is a picture to copy. */ drawn?: boolean }) {
  const [told, setTold] = useState<Told>(null);
  const clear = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(clear.current), []);
  /** `later`: what it comes to after two seconds; left out, it stays. */
  const say = (next: Told, later?: Told) => {
    clearTimeout(clear.current);
    setTold(next);
    if (later !== undefined) clear.current = setTimeout(() => setTold(later), 2000);
  };
  // A cross on the button that did not do it. Bare words go with the cross; the others stay until the next press.
  const fail = (of: "copy" | "save", words: string) => {
    const next = { kind: "failed" as const, of, words, crossed: true };
    say(next, words === notCopied || words === notSaved ? null : { ...next, crossed: false });
  };
  const copy = async () => {
    const element = image();
    if (!element || !size) return;
    let failed: string | null;
    try {
      const png = await asPng(element, size);
      failed = !png || png.size > copiedPictureLimit ? "太大，存一份" : await keep.copy(new Uint8Array(await png.arrayBuffer()));
    } catch { failed = notCopied; }
    if (failed) fail("copy", failed); else say({ kind: "copied" }, null);
  };
  const save = async () => {
    if (!bytes) return;
    const done = await keep.save(name, bytes).catch(() => ({ message: notSaved }));
    if ("id" in done) say({ kind: "saved", id: done.id }); else fail("save", done.message);
  };
  const crossed = told?.kind === "failed" && told.crossed ? told.of : null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-2">
      <div className="flex flex-wrap items-center justify-end">
        {drawn && <IconButton compact label="复制" icon={told?.kind === "copied" ? <Check aria-hidden="true" /> : crossed === "copy" ? <X aria-hidden="true" /> : <Copy aria-hidden="true" />} disabled={!bytes || !size} onClick={() => void copy()} />}
        <IconButton compact label="存一份" icon={crossed === "save" ? <X aria-hidden="true" /> : <Download aria-hidden="true" />} disabled={!bytes} onClick={() => void save()} />
      </div>
      {/* Over the picture's corner, from the line of tools: beside the buttons it took a line of its own, and the picture moved under the pointer. */}
      <span role="status" className="absolute right-2.5 top-full z-20 mt-2 flex max-w-[calc(100%-1.25rem)] flex-wrap items-center justify-end gap-2 rounded-md border border-line-strong bg-raised px-2.5 py-1 text-small shadow-lg empty:hidden">
        {told?.kind === "copied" && "已复制"}
        {told?.kind === "saved" && <>存到下载了<Button variant="link" onClick={() => keep.reveal(told.id)}>在访达里看</Button></>}
        {told?.kind === "failed" && <span className="text-text-secondary">{told.words}</span>}
      </span>
    </div>
  );
}
