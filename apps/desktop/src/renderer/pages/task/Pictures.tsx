/**
 * The pictures of a Task, in their place in the words. Each place keeps the same height whatever comes into it, so what is being read does not
 * move. Nothing is loaded from an address written in the words; only the attachments the Task's revision fixes are shown.
 */
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ExternalLink, ImageOff, X, ZoomIn, ZoomOut } from "lucide-react";
import type { Reply, TaskPicture, TaskPictures } from "../../../shared/bridge";
import { ask, useLink, useSpace } from "../../data/hooks";
import { Link, picturesNamed, PlaceImage } from "../agent/Markdown";
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";
import type { Facts } from "./model";
import { external, pictureFor } from "./place";

type Shown = TaskPicture & { url: string | null };
interface Read { pictures: Shown[]; unread: boolean; unlisted: boolean; problem: string | null }
/** `read` null: still being read. `fixed`: the Task has documents that can carry pictures. `words`: its body. */
const Pictures = createContext<{ read: Read | null; fixed: boolean; words: string; open: (picture: Shown, called: string) => void }>(
  { read: null, fixed: false, words: "", open: () => {} });

const frame = "block h-60 w-full max-w-full overflow-hidden rounded-lg border border-line-strong bg-field";
const note = "flex size-full items-center justify-center gap-2 px-3 text-center text-label text-muted-foreground";

function Waiting({ children, lost = false }: { children: ReactNode; lost?: boolean }) {
  return <span role="status" className={note}>{lost && <ImageOff size={16} aria-hidden="true" className="shrink-0" />}{children}</span>;
}

/** One picture's place, with what it is called under it. */
function Frame({ picture, alt, label, missing }: { picture: Shown | null | undefined; alt: string; label: string; missing: string }) {
  const { open } = useContext(Pictures), called = label || alt;
  return (
    <span className="my-2 flex min-w-0 flex-col gap-1">
      {picture?.url ? <button type="button" aria-label={`放大 ${called || "图片"}`} onClick={event => { event.preventDefault(); event.stopPropagation(); open(picture, called); }}
        className={`${frame} cursor-zoom-in transition-[border-color] duration-150 hover:border-figure-rest`}>
        <img src={picture.url} alt={called || "图片"} className="appear size-full object-contain" />
      </button> : <span className={frame}><Waiting lost={picture !== undefined}>{picture === undefined ? "正在读" : picture?.problem ?? missing}</Waiting></span>}
      {called && <span className="truncate text-label text-text-secondary">{called}</span>}
    </span>
  );
}

/** What the words place: its picture, a link for an address outside, or a line saying it is not attached. */
function Placed({ src, alt }: { src: string; alt: string }) {
  const { read, fixed } = useContext(Pictures), local = !external(src);
  const found = local && read ? pictureFor(src, read.pictures) : null;
  if (!local) return <Link href={src}><span className="inline-flex items-center gap-1">图：{alt || "图片"}<ExternalLink size={16} aria-label="网址" /></span></Link>;
  // Known before anything is read: there is nothing this could be.
  if (!fixed) return <span>图：{alt || "图片"}（没有附上）</span>;
  return <Frame label="" alt={alt} picture={!read ? undefined : found} missing={read?.unlisted ? "图还没读过" : "附件里没有这张图"} />;
}
const place = (src: string, alt: string) => <Placed src={src} alt={alt} />;

const sideWord = { current: "现在", target: "目标" } as const;
const order = (picture: Shown) => picture.side === "current" ? 0 : picture.side === "target" ? 1 : 2;

/**
 * Those the Task was registered with that the words did not place. Put it after everything else on the side: it comes late and pushes nothing.
 */
export function OtherPictures() {
  const { read, words } = useContext(Pictures), pictures = read?.pictures ?? [];
  const placed = new Set(picturesNamed(words).filter(src => !external(src)).map(src => pictureFor(src, pictures)));
  const rest = pictures.filter(item => item.evidence && !placed.has(item)).sort((a, b) => order(a) - order(b));
  if (!rest.length) return null;
  return (
    <section aria-label="现在和目标" className="flex flex-col gap-1 pt-1">
      <h3 className="text-label text-muted-foreground">现在和目标</h3>
      <div className="flex flex-wrap gap-x-3">
        {rest.map(item => <div key={`${item.path} ${order(item)}`} className="min-w-0 flex-1 basis-60">
          <Frame picture={item} alt="" missing="" label={`${item.side ? sideWord[item.side] : "附图"} · ${item.path.split("/").at(-1)}`} />
        </div>)}
      </div>
    </section>
  );
}

/** As large as the window, or as large as it is: a long or a wide one is read by scrolling. */
function Viewer({ picture, called, onClose }: { picture: Shown; called: string; onClose: () => void }) {
  const [whole, setWhole] = useState(false);
  const close = useRef<HTMLButtonElement>(null), head = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => before?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      else if (event.key === "Tab") {
        // Focus stays in the window that is on top, between its two buttons.
        const buttons = [...head.current!.querySelectorAll("button")];
        buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + 1) % buttons.length]!.focus();
      }
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const round = "flex size-8 items-center justify-center rounded-full bg-raised hover:bg-selected", turn = () => setWhole(value => !value);
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={called || "图片"} className="appear window-still fixed inset-0 z-50 flex flex-col bg-(--backdrop)">
      <div ref={head} className="flex items-center gap-3 px-5 py-3">
        <p className="min-w-0 flex-1 truncate text-label text-text-secondary">{called}</p>
        <button type="button" aria-label={whole ? "缩回适应窗口" : "看原大"} onClick={turn} className={round}>
          {whole ? <ZoomOut size={16} aria-hidden="true" /> : <ZoomIn size={16} aria-hidden="true" />}</button>
        <button ref={close} type="button" aria-label="关闭" onClick={onClose} className={round}><X size={16} aria-hidden="true" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-5 pb-5">
        {/* The picture takes a click too; from the keyboard it is the button above. */}
        <div onClick={turn} className={whole ? "mx-auto w-max cursor-zoom-out" : "flex size-full cursor-zoom-in items-center justify-center"}>
          <img src={picture.url!} alt={called || "图片"} className={whole ? "block max-w-none" : "max-h-full max-w-full object-contain"} />
        </div>
      </div>
    </div>, document.body);
}

/** Reads a set of pictures once, under `of`, and again when the service is back if some were not read. Null: still being read. */
function usePictures(of: string, wanted: boolean, fetch: () => Promise<Reply<TaskPictures>>): Read | null {
  const online = useLink().state === "online";
  const [got, setGot] = useState<{ of: string; read: Read } | null>(null);
  const [again, setAgain] = useState(0);
  const urls = useRef<string[]>([]), asking = useRef(fetch);
  asking.current = fetch;
  const unread = got?.of === of && got.read.unread;
  useEffect(() => { if (online && unread) setAgain(value => value + 1); }, [online]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wanted) return undefined;
    let here = true;
    const done = (answer: TaskPictures) => {
      const old = urls.current;
      urls.current = [];
      const pictures = answer.pictures.map(item => {
        const url = item.bytes ? URL.createObjectURL(new Blob([item.bytes as Uint8Array<ArrayBuffer>], { type: item.mediaType })) : null;
        if (url) urls.current.push(url);
        return { ...item, url };
      });
      setGot({ of, read: { pictures, unread: answer.unread, unlisted: answer.unlisted, problem: answer.problem } });
      // Kept until the new ones are on screen.
      setTimeout(() => old.forEach(url => URL.revokeObjectURL(url)), 0);
    };
    asking.current().then(reply => { if (here) done(reply.ok ? reply.value : { pictures: [], unread: true, unlisted: true, problem: reply.error.message }); },
      () => { if (here) done({ pictures: [], unread: true, unlisted: true, problem: null }); });
    return () => { here = false; };
  }, [of, wanted, again]);
  useEffect(() => () => urls.current.forEach(url => URL.revokeObjectURL(url)), []);
  return got?.of === of ? got.read : null;
}

/** Hands the pictures to the words inside it: each stands in its place, and can be looked at large. */
function Placing({ read, fixed, words, children }: { read: Read | null; fixed: boolean; words: string; children: ReactNode }) {
  const [shown, setShown] = useState<{ picture: Shown; called: string } | null>(null);
  const value = { read, fixed, words, open: (picture: Shown, called: string) => setShown({ picture, called }) };
  return (
    <Pictures.Provider value={value}>
      <PlaceImage.Provider value={place}>{children}</PlaceImage.Provider>
      {shown && <Viewer picture={shown.picture} called={shown.called} onClose={() => setShown(null)} />}
    </Pictures.Provider>
  );
}

/** Reads the Task's pictures once for the page and hands them to the words on it. */
export function TaskImages({ taskId, detail, children }: { taskId: string; detail: Facts; children: ReactNode }) {
  const { id: spaceId } = useSpace();
  const { revision, basis } = detail;
  const documents = revision.visualEvidence?.documents ?? [];
  const fixed = documents.length > 0 || basis?.id === revision.basisSetId && basis.members.some(item => item.documentId !== revision.contentDocumentId);
  // What can carry pictures changes only with these.
  const of = `${spaceId} ${taskId} ${revision.id} ${fixed ? `${revision.basisSetId} ${documents.map(item => item.revisionId).join(" ")}` : ""}`;
  const read = usePictures(of, fixed, () => ask("task.pictures", { spaceId, taskId }));
  const words = useMemo(() => stripAcceptanceBlock(revision.content), [revision.content]);
  return <Placing read={read} fixed={fixed} words={words}>{children}</Placing>;
}

/** The words of one revision of a Document, with the pictures attached to that revision: a Task's are not looked in. */
export function DocumentImages({ documentId, revisionId, words, children }: { documentId: string; revisionId: string; words: string; children: ReactNode }) {
  const { id: spaceId } = useSpace();
  // Asked for only when the words place one that is not an address outside.
  const wanted = useMemo(() => picturesNamed(words).some(src => !external(src)), [words]);
  const read = usePictures(`${spaceId} ${documentId} ${revisionId}`, wanted, () => ask("document.pictures", { spaceId, documentId, revisionId }));
  return <Placing read={read} fixed words={words}>{children}</Placing>;
}
