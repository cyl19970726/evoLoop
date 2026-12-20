// Images in the conversation (agent-chat canvas row 4, ChatImages): what it looked at or made and what the reader attached, as a row of
// thumbnails that hold their place while they load and fade in; four at most, the rest behind +N. A press opens the image in the reading
// column (the owner, 12-15: images open on the right like documents), where ←/→ move through the group. An image the service did not keep
// says why, in its own tile, never as a broken picture.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, Download, ImageOff, Maximize2, Minimize2 } from "lucide-react";
import { Button, IconButton, cn } from "@evoloop/ui";
import type { TimelineMediaRef } from "@evoloop/contracts/session-media";
import { useReader, type ReaderItem } from "../../shared/ui/readerContext";
import { byteText, mediaAddress } from "./chatMediaClient";
import { SubHead } from "./readerParts";

type ImageItem = Extract<ReaderItem, { kind: "image" }>;

/** A local address for a stored image, or the reason it could not be read. */
export function useMediaAddress(projectId: string, sessionId: string, mediaId: string | null, variant: "thumb" | "original") {
  const [state, setState] = useState<{ key: string; url: string | null; error: string | null }>({ key: "", url: null, error: null });
  const key = mediaId ? `${projectId}\0${sessionId}\0${mediaId}\0${variant}` : "";
  useEffect(() => {
    if (!mediaId) return;
    let live = true;
    mediaAddress(projectId, sessionId, mediaId, variant).then(url => { if (live) setState({ key, url, error: null }); },
      (cause: Error) => { if (live) setState({ key, url: null, error: cause.message || "读不到这张图" }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return state.key === key ? state : { key, url: null, error: null };
}

// 96px high: three screenshots and a fourth tile fit on one line of the 720px column, as the drawing has them (review #763).
const tileHeight = 96;
const tileWidth = (image: { width: number | null; height: number | null }) =>
  image.width && image.height ? Math.round(Math.min(180, Math.max(72, tileHeight * image.width / image.height))) : 140;

/**
 * The thumbnails of one entry. `align` puts them on the reader's side for an attached image. Nothing at all when no entry carries media,
 * or when the page has no session to read them from.
 */
export function MediaThumbs({ media, projectId, sessionId, title, align = "start", className }: {
  media: readonly TimelineMediaRef[] | undefined; projectId: string; sessionId: string | null; title: string; align?: "start" | "end"; className?: string;
}) {
  const reader = useReader();
  const images = useMemo(() => (media ?? []).filter(item => item.kind === "image"), [media]);
  const files = useMemo(() => (media ?? []).filter(item => item.kind === "file"), [media]);
  if (!sessionId || (!images.length && !files.length)) return null;
  const stored = images.filter(item => item.state === "stored");
  const group: ImageItem["images"] = stored.map(item => ({ mediaId: item.mediaId, name: item.name, width: item.width, height: item.height, byteSize: item.byteSize }));
  const open = (mediaId: string) => {
    const index = Math.max(0, group.findIndex(item => item.mediaId === mediaId));
    const item: ImageItem = { kind: "image", key: `image:${group.map(entry => entry.mediaId).join(",")}`, title, projectId, sessionId, index, images: group };
    if (reader) reader.open(item);
    else void mediaAddress(projectId, sessionId, mediaId, "original").then(url => window.open(url, "_blank", "noopener"));
  };
  const shown = images.slice(0, images.length > 4 ? 3 : 4);
  const more = images.length - shown.length;
  return <div className={cn("flex min-w-0 flex-col gap-1.5", align === "end" && "items-end", className)} data-media-thumbs="">
    {images.length > 0 && <ul className={cn("m-0 flex min-w-0 list-none flex-wrap gap-2 p-0", align === "end" && "justify-end")} aria-label={`${images.length} 张图`}>
      {shown.map(item => <li key={item.mediaId}>
        {item.state === "stored" ? <Thumb item={item} projectId={projectId} sessionId={sessionId} onOpen={() => open(item.mediaId)} />
          : <SkippedTile item={item} />}
      </li>)}
      {more > 0 && <li><Button variant="ghost" onClick={() => open(stored[shown.filter(item => item.state === "stored").length]?.mediaId ?? stored[0]?.mediaId ?? "")}
        disabled={!stored.length} data-media-more={more}
        className="flex flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-line-strong text-text-secondary hover:border-primary hover:text-foreground"
        style={{ width: 120, height: tileHeight }}>
        <span className="text-heading font-semibold tabular-nums text-foreground">+{more}</span><span className="text-caption">还有 {more} 张</span></Button></li>}
    </ul>}
    {files.length > 0 && <ul className={cn("m-0 flex list-none flex-wrap gap-1.5 p-0", align === "end" && "justify-end")}>
      {files.map(item => <li key={item.mediaId}><FileChip item={item} projectId={projectId} sessionId={sessionId} /></li>)}
    </ul>}
  </div>;
}

function Thumb({ item, projectId, sessionId, onOpen }: { item: TimelineMediaRef; projectId: string; sessionId: string; onOpen(): void }) {
  const { url, error } = useMediaAddress(projectId, sessionId, item.mediaId, "thumb");
  const [loaded, setLoaded] = useState(false);
  const width = tileWidth(item);
  if (error) return <SkippedTile item={{ ...item, reason: error }} />;
  return <Button variant="ghost" onClick={onOpen} aria-label={`看大图：${item.name}`} title={item.name} data-media-thumb={item.mediaId}
    className="group/thumb relative block max-w-[calc(50vw-40px)] overflow-hidden rounded-lg border border-border bg-field p-0 transition-[border-color,transform] duration-(--duration-fast) hover:border-line-strong active:scale-[0.98]"
    style={{ width, height: tileHeight }}>
    {!loaded && <span aria-hidden="true" className="absolute inset-0 animate-pulse bg-raised motion-reduce:animate-none" />}
    {url && <img src={url} alt="" draggable={false} onLoad={() => setLoaded(true)}
      className={cn("block size-full object-cover transition-opacity duration-(--duration-fast) motion-reduce:transition-none", loaded ? "opacity-100" : "opacity-0")} />}
    <span className="absolute bottom-1.5 left-1.5 max-w-[calc(100%-12px)] truncate rounded-sm bg-black/60 px-1.5 py-0.5 text-caption text-white">{item.name}</span>
  </Button>;
}

function SkippedTile({ item }: { item: TimelineMediaRef }) {
  return <div role="img" aria-label={`没有留下的图：${item.name}`} data-media-skipped={item.mediaId}
    className="flex max-w-[calc(50vw-40px)] flex-col justify-center gap-1 rounded-lg border border-dashed border-line-strong px-3 text-small text-text-secondary" style={{ width: 150, height: tileHeight }}>
    <span className="flex items-center gap-1.5 text-foreground"><ImageOff size={14} aria-hidden="true" /><span className="truncate">{item.name}</span></span>
    <span className="line-clamp-2" title={item.reason ?? undefined}>{item.reason ?? "这张图没有留下"}</span>
  </div>;
}

function FileChip({ item, projectId, sessionId }: { item: TimelineMediaRef; projectId: string; sessionId: string }) {
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try { const url = await mediaAddress(projectId, sessionId, item.mediaId, "original"); const link = document.createElement("a"); link.href = url; link.download = item.name; link.click(); }
    finally { setBusy(false); }
  };
  return item.state === "stored"
    ? <Button variant="ghost" size="compact" onClick={() => void save()} disabled={busy} data-media-file={item.mediaId} className="rounded-md border border-border bg-raised">
      <Download aria-hidden="true" /><span className="max-w-56 truncate">{item.name}</span><span className="tabular-nums text-muted-foreground">{byteText(item.byteSize)}</span></Button>
    : <span className="inline-flex h-(--control-height-compact) items-center gap-1.5 rounded-md border border-dashed border-line-strong px-3 text-label text-text-secondary" data-media-skipped={item.mediaId}>
      <ImageOff size={14} aria-hidden="true" />{item.name} · {item.reason ?? "没有留下"}</span>;
}

/** The reading column's image tab: one image at a time, fitted or at full size, ←/→ through the group, saved with one press. */
export function ImageTab({ item }: { item: ImageItem }) {
  const [index, setIndex] = useState(item.index);
  useEffect(() => setIndex(item.index), [item.index, item.key]);
  // Opened from a thumbnail, the focus is still on that thumbnail: hand it to the stage so ←/→ work at once (review #763 item 1).
  const stage = useRef<HTMLDivElement | null>(null);
  useEffect(() => { stage.current?.focus({ preventScroll: true }); }, [item.key, item.index]);
  const [full, setFull] = useState(false);
  const current = item.images[Math.min(index, item.images.length - 1)];
  const { url, error } = useMediaAddress(item.projectId, item.sessionId, current?.mediaId ?? null, "original");
  const [loaded, setLoaded] = useState<string | null>(null);
  const many = item.images.length > 1;
  const go = (step: number) => { setIndex(old => (old + step + item.images.length) % item.images.length); setFull(false); };
  const keys = (event: KeyboardEvent) => {
    if (event.key === "ArrowLeft" && many) { event.preventDefault(); go(-1); }
    else if (event.key === "ArrowRight" && many) { event.preventDefault(); go(1); }
    else if (event.key === "+" || event.key === "=") setFull(true);
    else if (event.key === "-") setFull(false);
  };
  if (!current) return null;
  return <>
    <SubHead>
      <span className="min-w-0 truncate font-medium text-foreground" data-image-name="">{current.name}</span>
      <span className="shrink-0 tabular-nums text-muted-foreground">{many ? `${index + 1} / ${item.images.length}` : ""}{current.width && current.height ? `${many ? " · " : ""}${current.width} × ${current.height}` : ""}{current.byteSize ? ` · ${byteText(current.byteSize)}` : ""}</span>
      <span className="ml-auto flex items-center gap-0.5">
        <IconButton label={full ? "缩回窗口大小" : "看原尺寸"} compact icon={full ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />} onClick={() => setFull(old => !old)} data-image-zoom="" />
        {url && <Button asChild variant="ghost" size="icon-compact"><a href={url} download={current.name} aria-label="存下这张图" title="存下这张图"><Download aria-hidden="true" /></a></Button>}
      </span>
    </SubHead>
    {/* The stage takes the keys while it has the focus; it gets it when the tab opens, so ←/→ work at once. */}
    <div tabIndex={0} onKeyDown={keys} ref={stage} aria-label="看图，左右键换一张"
      className={cn("relative flex min-h-0 flex-1 bg-background outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--primary)]", full ? "overflow-auto" : "items-center justify-center overflow-hidden p-6")} data-image-stage="">
      {error ? <p className="m-auto flex items-center gap-2 text-small text-text-secondary"><ImageOff size={16} aria-hidden="true" />{error}</p>
        : url ? <img key={current.mediaId} src={url} alt={current.name} onLoad={() => setLoaded(current.mediaId)} onClick={() => setFull(old => !old)}
          className={cn("transition-opacity duration-(--duration-fast) motion-reduce:transition-none", loaded === current.mediaId ? "opacity-100" : "opacity-0",
            full ? "max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain")} data-image-original={current.mediaId} />
          : <span role="status" aria-label="正在读图" className="m-auto size-10 animate-pulse rounded-lg bg-raised motion-reduce:animate-none" />}
      {many && <>
        <IconButton label="上一张" icon={<ChevronLeft aria-hidden="true" />} onClick={() => go(-1)} className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-raised/90 shadow-(--shadow-popover)" data-image-prev="" />
        <IconButton label="下一张" icon={<ChevronRight aria-hidden="true" />} onClick={() => go(1)} className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-raised/90 shadow-(--shadow-popover)" data-image-next="" />
      </>}
    </div>
  </>;
}
