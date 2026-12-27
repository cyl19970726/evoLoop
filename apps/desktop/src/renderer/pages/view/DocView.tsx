/**
 * A document laid out. Its pictures stand where it names them, read from beside it in the Session's folder, and only when they come near the
 * screen: each read has the service keep the picture. An address is written as a link and never loaded.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useIO } from "../scene/io";
import { useSteadyRead } from "../scene/steady";
import { Link, Markdown, OpenOutside, PlaceImage } from "../agent/Markdown";
import { beside, nameOf, withoutSettings } from "./paths";
import { lookedAt, remember } from "./remembered";
import { svgPicture } from "./svg";
import { usePicture } from "./usePicture";
import { unreadable } from "./words";
import { Reading } from "../../shell/Reading";

/** The box that scrolls, against which "near the screen" is judged. */
const Scroller = createContext<Element | null>(null);

/** A place for a picture, the same height until it is read, so that what is being read does not jump. */
const holder = "inline-flex h-40 w-64 max-w-full items-center justify-center rounded-lg border border-line-strong bg-field px-3 text-center align-top text-small";
const note = (children: ReactNode) => <span role="status" className={holder}>{children}</span>;

function Vector({ text, alt }: { text: string; alt: string }) {
  const drawn = useMemo(() => svgPicture(text), [text]);
  const url = useMemo(() => URL.createObjectURL(new Blob([drawn.text], { type: "image/svg+xml" })), [drawn]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <img src={url} alt={alt} width={drawn.w} height={drawn.h} className="picture-ground h-auto max-h-96 w-auto max-w-full" />;
}

function Raster({ path, mediaId, alt }: { path: string; mediaId: string; alt: string }) {
  const { media } = useIO();
  const { shown, failed } = usePicture(path, mediaId, () => media(mediaId, "original"));
  if (!shown) return failed ? note(failed.words) : <span className={holder}><Reading /></span>;
  return <img src={shown.url} alt={alt} className="picture-ground max-h-96 max-w-full" />;
}

function Read({ path, alt, choose }: { path: string; alt: string; choose(path: string): void }) {
  const session = useContext(Session), read = useSteadyRead("scene.file", { path }), data = read.data;
  const vector = data && (data.kind === "text" || data.kind === "html") && /\.svg$/i.test(path) && !data.truncated ? data.text : null;
  useEffect(() => {
    if (data?.kind === "image") remember(lookedAt(session, path), { mediaId: data.mediaId });
    else if (vector !== null) remember(lookedAt(session, path), { svg: vector });
  }, [session, path, data, vector]);
  if (!data) return read.error ? note(unreadable(read.code, read.error).words) : <span className={holder}><Reading /></span>;
  if (data.kind === "binary" && data.mediaType?.startsWith("image/")) return note(unreadable("READ_ONLY").words);
  if (data.kind !== "image" && vector === null) return note(unreadable("NOT_AN_IMAGE").words);
  const called = alt || nameOf(path);
  return (
    <button type="button" aria-label={`看大图 ${called}`} title={`看大图 ${called}`} onClick={() => choose(path)} className="inline-block max-w-full rounded-lg align-top">
      {data.kind === "image" ? <Raster path={path} mediaId={data.mediaId} alt={called} /> : <Vector text={vector!} alt={called} />}
    </button>
  );
}

/** Reads only once it has come within a little of the box that scrolls. */
function Near({ path, alt, choose }: { path: string; alt: string; choose(path: string): void }) {
  const scroller = useContext(Scroller), place = useRef<HTMLSpanElement>(null), [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !scroller || !place.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { root: scroller, rootMargin: "200px" });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [scroller, near]);
  return <span ref={place} className="inline-block max-w-full align-top">{near ? <Read path={path} alt={alt} choose={choose} /> : note(alt || nameOf(path))}</span>;
}

const Session = createContext("");

export default function DocView({ sessionId, path, text, choose }: { sessionId: string; path: string; text: string; choose(path: string): void }) {
  const { openExternal } = useIO();
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const place = useCallback((src: string, alt: string) => {
    const at = beside(path, src);
    if ("address" in at) return <Link href={src}><span>图：{alt || "图片"}（网址，不在这里打开）</span></Link>;
    if ("outside" in at) return <span className="text-text-secondary">图：{alt || "图片"}（不在这个会话的目录里）</span>;
    return <Near key={at.path} path={at.path} alt={alt} choose={choose} />;
  }, [path, choose]);
  return (
    <div ref={setScroller} role="region" aria-label="排好版" tabIndex={0} className="min-h-0 flex-1 overflow-auto px-5 py-4 text-small leading-[1.7]">
      <Session.Provider value={sessionId}><Scroller.Provider value={scroller}>
        <OpenOutside.Provider value={openExternal}><PlaceImage.Provider value={place}>
          <Markdown source={withoutSettings(text)} />
        </PlaceImage.Provider></OpenOutside.Provider>
      </Scroller.Provider></Session.Provider>
    </div>
  );
}
