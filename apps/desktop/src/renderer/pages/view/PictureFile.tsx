/** A picture among the files: its name and measures, the tools, and the picture. One from the service's store, or an SVG file's own words. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@evoloop/ui";
import { useIO } from "../scene/io";
import { nameOf } from "./paths";
import { KeepTools, Measures, Stage, ZoomTools } from "./PictureView";
import { svgPicture } from "./svg";
import { usePicture } from "./usePicture";
import { useZoom } from "./useZoom";
import type { Size } from "./zoom";

export type Source = { kind: "raster"; mediaId: string; width: number | null; height: number | null } | { kind: "vector"; text: string };

interface Ready { url: string | null; bytes: Uint8Array | null; size: Size | null; onSize?: (size: Size) => void; failed: ReactNode }

/** The frame shared by both kinds. `extra`: what stands at the right of the line of tools. */
function Frame({ path, byteSize, extra, picture }: { path: string; byteSize: number; extra: ReactNode; picture: Ready }) {
  const { keep } = useIO();
  const zoom = useZoom(path, picture.size), image = useRef<HTMLImageElement>(null);
  return (
    <section aria-label={path} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="relative flex min-h-11 flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-border py-1 pl-4 pr-2.5">
        <h3 className="min-w-0 truncate text-small font-semibold" title={path}>{nameOf(path)}</h3>
        <Measures size={picture.size} bytes={byteSize} />
        {/* Where there is no room the tools take a line of their own, all together. */}
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <ZoomTools zoom={zoom} />
          <span aria-hidden="true" className="h-5 border-l border-line-strong" />
          <KeepTools key={picture.url ?? ""} keep={keep} name={nameOf(path)} size={picture.size} bytes={picture.bytes} image={() => image.current} />
          {extra}
        </div>
      </div>
      <Stage zoom={zoom} size={picture.size} url={picture.url} alt={nameOf(path)} image={image} onSize={picture.onSize}>{picture.failed}</Stage>
    </section>
  );
}

function Raster({ path, byteSize, mediaId, width, height, extra }: { path: string; byteSize: number; mediaId: string; width: number | null; height: number | null; extra: ReactNode }) {
  const { media } = useIO();
  const { shown, failed, retry } = usePicture(path, mediaId, () => media(mediaId, "original"));
  const [natural, setNatural] = useState<{ of: string; size: Size } | null>(null);
  // What the picture itself says, once loaded; until then what the service said of it.
  const size = natural?.of === shown?.url && natural ? natural.size : width && height ? { w: width, h: height } : null;
  const state = !shown && <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center text-small">
    {failed ? <>{failed.words}{failed.again && <Button variant="secondary" size="compact" onClick={retry}>再试</Button>}</> : <span className="text-text-secondary">正在读…</span>}
  </div>;
  return <Frame path={path} byteSize={byteSize} extra={extra} picture={{ url: shown?.url ?? null, bytes: shown?.bytes ?? null, size,
    onSize: next => { if (shown) setNatural({ of: shown.url, size: next }); }, failed: state }} />;
}

function Vector({ path, byteSize, text, extra }: { path: string; byteSize: number; text: string; extra: ReactNode }) {
  const drawn = useMemo(() => svgPicture(text), [text]);
  const url = useMemo(() => URL.createObjectURL(new Blob([drawn.text], { type: "image/svg+xml" })), [drawn]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  const bytes = useMemo(() => new TextEncoder().encode(text), [text]);
  const [broken, setBroken] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    const test = new Image();
    test.onerror = () => { if (here) setBroken(url); };
    test.src = url;
    return () => { here = false; };
  }, [url]);
  const failed = broken === url ? <div role="status" className="absolute inset-0 flex items-center justify-center px-4 text-center text-small">这张矢量图画不出来，看代码吧。</div> : false;
  return <Frame path={path} byteSize={byteSize} extra={extra} picture={{ url: broken === url ? null : url, bytes, size: { w: drawn.w, h: drawn.h }, failed }} />;
}

export default function PictureFile({ path, byteSize, source, extra }: { path: string; byteSize: number; source: Source; extra: ReactNode }) {
  return source.kind === "raster" ? <Raster path={path} byteSize={byteSize} mediaId={source.mediaId} width={source.width} height={source.height} extra={extra} />
    : <Vector path={path} byteSize={byteSize} text={source.text} extra={extra} />;
}
