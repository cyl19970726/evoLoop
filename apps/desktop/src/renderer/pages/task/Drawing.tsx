/**
 * A drawing handed in as a web-format Document (canvas board 94): its name, when it was handed in and the zoom over an empty frame, and the main
 * process's view of the Document on the frame (main/webdoc.ts). The view lies over the page and nothing of the page can cut it off: it is given
 * only what of the frame is on screen, and is away while the frame is not there, or something floats over it, or there is a failure to say.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconButton } from "@evoloop/ui";
import { Frame, Minus, Plus, TriangleAlert, WifiOff } from "lucide-react";
import type { PreviewRect, PreviewStill } from "../../../shared/preview";
import { noWebdoc, type WebdocState } from "../../../shared/webdoc";
import { ask, useLink, useSpace } from "../../data/hooks";
import { drawn, isCovered, registerView, useUnderDialogs } from "../scene/cover";
import { useEvery } from "../scene/steady";
import { Reading } from "../../shell/Reading";
import { button } from "./PieceList";

const zooms = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

/** What of the frame is on screen; null: nothing worth showing. */
function onScreen(element: HTMLElement): PreviewRect | null {
  const box = element.getBoundingClientRect();
  let top = Math.max(box.top, 0), left = Math.max(box.left, 0), right = Math.min(box.right, window.innerWidth), bottom = Math.min(box.bottom, window.innerHeight);
  // Stacked in a narrow window the columns scroll, and the frame goes partly under what is above them.
  for (let at = element.parentElement; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = at.getBoundingClientRect();
    top = Math.max(top, clip.top); left = Math.max(left, clip.left); right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
  }
  return right - left < 40 || bottom - top < 40 ? null : { x: left, y: top, width: right - left, height: bottom - top };
}

/** What the Document asked for and did not get: pictures, and other files of it. */
function lacking(missing: WebdocState["missing"]): string {
  const pictures = missing.filter(one => one.picture).length, files = missing.length - pictures;
  return `缺 ${[pictures && `${pictures} 张图`, files && `${files} 个文件`].filter(Boolean).join("、")}`;
}

/**
 * Calls `moved` when the element may have moved. In the flow of a page that takes a change of size of what stands beside it, or beside what holds
 * it, or something put in or taken out there: the column above it growing in a narrow window moves it and leaves its own size alone.
 */
function watchPlace(element: HTMLElement, moved: () => void): () => void {
  const sizes = new ResizeObserver(moved);
  const around = () => {
    sizes.disconnect();
    for (let at: Element = element; at.parentElement; at = at.parentElement) for (const each of at.parentElement.children) sizes.observe(each);
  };
  const come = new MutationObserver(() => { around(); moved(); });
  for (let at = element.parentElement; at; at = at.parentElement) come.observe(at, { childList: true });
  around();
  return () => { sizes.disconnect(); come.disconnect(); };
}

export function Drawing({ documentId, revisionId, name, when }: { documentId: string; revisionId: string; name: string; /** When it was handed in. */ when: string }) {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const [state, setState] = useState<WebdocState>(noWebdoc);
  const [zoom, setZoom] = useState(1);
  /** While a picture stands in for the view, and where in the frame it stands. */
  const [still, setStill] = useState<(PreviewStill & { left: number; top: number }) | null>(null);
  const frame = useRef<HTMLDivElement>(null), last = useRef<PreviewRect | null>(null);
  const failed = state.state === "failed";
  const at = useMemo(() => ({ spaceId, documentId, revisionId }), [spaceId, documentId, revisionId]);
  /** Read inside callbacks that outlive a drawing. */
  const now = useRef({ zoom, failed });
  now.current = { zoom, failed };

  useEffect(() => window.evoloop.subscribe({ kind: "webdoc", ...at }, setState), [at]);
  const show = useCallback(() => {
    const element = frame.current;
    if (!element || isCovered()) return;
    // The view of what failed would lie over the words saying so.
    const rect = now.current.failed ? null : onScreen(element);
    last.current = rect;
    if (rect) void ask("webdoc.show", { ...at, rect, zoom: now.current.zoom });
    else void ask("webdoc.hide", at);
  }, [at]);
  /** The view out of the way, its picture in its place before anything else is drawn over. */
  const away = useCallback(async () => {
    const reply = await ask("webdoc.still", at), taken = reply.ok ? reply.value : null, stood = last.current, box = frame.current?.getBoundingClientRect();
    if (!isCovered()) return;
    if (taken && stood && box) {
      const picture = new Image();
      picture.src = taken.image;
      await picture.decode().catch(() => undefined);
      setStill({ ...taken, left: stood.x - box.x, top: stood.y - box.y });
      await drawn();
      if (!isCovered()) { setStill(null); return; }
    }
    await ask("webdoc.hide", at);
  }, [at]);
  const back = useCallback(() => {
    if (isCovered()) return;
    show();
    // The view first, over its picture; then the picture goes from under it.
    void drawn().then(() => { if (!isCovered()) setStill(null); });
  }, [show]);
  useEffect(() => registerView({ away, back }), [away, back]);
  useUnderDialogs();
  useEffect(() => {
    show();
    const unwatch = watchPlace(frame.current!, show);
    window.addEventListener("resize", show);
    // Scrolled, or slid into place: no size changes.
    document.addEventListener("scroll", show, true);
    document.addEventListener("animationend", show, true);
    return () => { unwatch(); window.removeEventListener("resize", show); document.removeEventListener("scroll", show, true); document.removeEventListener("animationend", show, true); };
  }, [show, zoom, failed]);
  // Leaving the side or the Task takes the view with it.
  useEffect(() => () => { void ask("webdoc.hide", at); }, [at]);

  // Only what failed for want of the service is read again by itself: as soon as the service is there and the view says so (it came back, or the
  // view just put up still tells of the time before), and then by the clock while the read does not come through.
  const again = () => void ask("webdoc.retry", at);
  const wanting = online && failed && state.offline, hurried = useRef(false);
  useEffect(() => {
    if (!online) hurried.current = false;
    else if (wanting && !hurried.current) { hurried.current = true; again(); }
  }, [online, wanting]); // eslint-disable-line react-hooks/exhaustive-deps
  useEvery(wanting, again);

  const step = (by: number) => setZoom(was => zooms[Math.min(zooms.length - 1, Math.max(0, zooms.indexOf(was) + by))]!);
  return (
    <div className="flex min-h-[320px] min-w-0 flex-1 flex-col">
      <div className="flex h-11 flex-none items-center gap-2 border-b border-border px-3.5">
        <Frame size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
        <b className="min-w-0 truncate font-semibold">{name}</b>
        <span className="flex-none text-label text-text-secondary">{when} 交的</span>
        {!failed && (
          <span className="ml-auto flex flex-none items-center gap-2">
            {state.missing.length > 0 && <span role="status" className="flex items-center gap-1.5 text-label"><TriangleAlert size={14} aria-hidden="true" className="text-text-secondary" />{lacking(state.missing)}</span>}
            <IconButton compact label="缩小" icon={<Minus aria-hidden="true" />} disabled={zoom <= zooms[0]!} onClick={() => step(-1)} />
            <span className="w-11 text-center text-label tabular-nums">{Math.round(zoom * 100)}%</span>
            <IconButton compact label="放大" icon={<Plus aria-hidden="true" />} disabled={zoom >= zooms.at(-1)!} onClick={() => step(1)} />
          </span>
        )}
      </div>
      <div ref={frame} role="region" aria-label="画稿画面" className="relative min-h-0 flex-1 overflow-hidden">
        {still ? <img src={still.image} alt="定住的画面" draggable={false} className="absolute" style={{ left: still.left, top: still.top, width: still.width, height: still.height }} />
          : failed ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-5 text-center">
              {state.offline ? <>
                <WifiOff size={24} aria-hidden="true" className="text-muted-foreground" />
                <p role="status">离线</p>
              </> : <>
                <p role="alert">{state.message ?? "这份文档没有开起来。"}</p>
                <button type="button" className={button} onClick={again}>重试</button>
              </>}
            </div>
          ) : state.state === "loading" && <div className="px-5 py-5"><Reading /></div>}
      </div>
    </div>
  );
}
