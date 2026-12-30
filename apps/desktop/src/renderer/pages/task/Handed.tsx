/**
 * 交来的: what was handed in, and how to get at it. A Document is read here, as it was when handed in; one of web format is looked at here, in a
 * view of its own that takes the whole side (Drawing.tsx); a pull request and a web address open outside; what this computer cannot open is
 * named, with the way to it.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink, Frame } from "lucide-react";
import { pullRequestNumberOf, type PullRequestStatus } from "@evoloop/contracts/pull-requests";
import type { TaskDetail } from "@evoloop/contracts";
import { ask, useLink, useResource, useResourceIf, useSpace } from "../../data/hooks";
import { Markdown, PlaceImage } from "../agent/Markdown";
import { Reading } from "../../shell/Reading";
import { Drawing } from "./Drawing";
import { DocumentImages } from "./Pictures";
import { headingOf, readOf, referenceOf, type Piece } from "./pieces";
import { button, CopyButton, PieceIcon, PiecesHanded, shutWords, states } from "./PieceList";

type Delivery = NonNullable<TaskDetail["deliveries"]>[number];

function Outside({ url, called }: { url: string; called: string }) {
  const [shut, setShut] = useState(false);
  return <>
    <button type="button" className={button} onClick={() => void ask("external.open", { url }).then(reply => setShut(!reply.ok))}>
      <ExternalLink size={16} aria-hidden="true" />{called}</button>
    {shut && <><span role="alert">{shutWords}</span><CopyButton text={url} /></>}
  </>;
}

function Named({ name, line, how, children }: { name?: ReactNode; /** What it is, in its own words. */ line?: string | undefined; how?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3.5 py-3">
      {name && <b className="select-text font-semibold [overflow-wrap:anywhere]">{name}</b>}
      {line && <p className="select-text [overflow-wrap:anywhere]">{line}</p>}
      {how && <p className="text-text-secondary">{how}</p>}
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

interface Words { of: string; words: string; html: boolean; whole: boolean; problem: string | null; code: string | null }
type Read = Words & { /** Asks again for what failed. */ retry(): void };

/**
 * The fixed revisions found to be of web format. A revision does not change its format, so one found once is shown as such without the service
 * too: the main process may still hold it.
 */
const webOnes = new Set<string>();

/** A Document's words as they were when handed in; null while they are not here, and of none. Read once; a read that failed is tried again when the service is back. */
function useWords(documentId: string | null, revisionId: string | null): Read | null {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const [got, setGot] = useState<Words | null>(null);
  const of = `${documentId} ${revisionId}`, read = got?.of === of ? got : null;
  const again = online && !!read?.problem;
  useEffect(() => {
    if (documentId === null || revisionId === null || read && !again) return undefined;
    let here = true;
    void ask("document.words", { spaceId, documentId, revisionId }).then(reply => {
      if (reply.ok && reply.value.html) webOnes.add(`${spaceId} ${of}`);
      if (here) setGot(reply.ok ? { of, ...reply.value, problem: null, code: null } : { of, words: "", html: false, whole: false, problem: reply.error.message, code: reply.error.code });
    });
    return () => { here = false; };
  }, [spaceId, documentId, revisionId, again]); // eslint-disable-line react-hooks/exhaustive-deps
  return read && { ...read, retry: () => setGot(null) };
}

function DocumentWords({ documentId, revisionId, under, given, onLook }: { documentId: string; revisionId: string; /** The heading it stands under, which names it: its own title is not said again. */ under?: string;
  /** Its words when the side has read them already. */ given?: Read | null; /** For one of web format among several: to see it. */ onLook?: (() => void) | undefined }) {
  const online = useLink().state === "online";
  const title = useResource("document", documentId).data?.document.title ?? "交来的文档";
  const mine = useWords(given === undefined ? documentId : null, given === undefined ? revisionId : null), read = given === undefined ? mine : given;
  const own = under === undefined ? title : undefined;
  if (!read) return <Named name={own}><Reading /></Named>;
  // Why it was not read is on the words, for who rests on them.
  if (read.problem) return <Named name={own} how={<span title={read.problem}>没读到</span>}>{online && <button type="button" className={button} onClick={read.retry}>重试</button>}</Named>;
  if (read.html) return <Named name={title === under ? undefined : title}><button type="button" className={button} onClick={onLook}><Frame size={16} aria-hidden="true" />看画稿</button></Named>;
  return (
    <article aria-label={under ?? title} className={`flex flex-col gap-3 ${under === undefined ? "" : "rounded-lg border border-border bg-card px-3.5 py-3"}`}>
      {own && <h3 className="select-text text-body font-semibold">{own}</h3>}
      <div className="text-body"><DocumentImages documentId={documentId} revisionId={revisionId} words={read.words}><Markdown source={read.words} /></DocumentImages></div>
      {!read.whole && <p role="status">后面还有。整份在网页工作台的“文档”里看。</p>}
    </article>
  );
}

type Pull = { number: number; url: string | null };

function PullRequest({ pull, stands, line, called = `PR ${pull.number}` }: { pull: Pull; /** How it stands, where that was read. */ stands: keyof typeof states | null | undefined;
  /** Its title, where the name does not already say it. */ line?: string | null | undefined; called?: string }) {
  const state = stands && states[stands];
  return <Named name={state ? <>{called}<span className={`ml-2 text-label ${state[1]}`}>{state[0]}</span></> : called}
    {...line && { line }} {...!pull.url && { how: "没读到地址" }}>
    {pull.url && <><Outside url={pull.url} called={`打开 PR ${pull.number}`} /><CopyButton text={pull.url} /></>}
  </Named>;
}

/** The same, with its title and how it stands as last read. */
function Read({ pull, pulls }: { pull: Pull; pulls: readonly PullRequestStatus[] }) {
  const read = readOf(pulls, pull);
  return <PullRequest pull={pull} stands={read?.state} line={read?.title} />;
}

function Thing({ delivery, pull, under, given, onLook }: { delivery: Pick<Delivery, "artifactRef" | "artifactRevision" | "projectId">; pull: Pull | null; under?: string; given?: Read | null | undefined; onLook?: () => void }) {
  const ref = referenceOf(delivery), number = pullRequestNumberOf(delivery.artifactRef);
  if (ref?.kind === "document") return <DocumentWords documentId={ref.documentId} revisionId={ref.revisionId} onLook={onLook} {...under !== undefined && { under }} {...given !== undefined && { given }} />;
  // The pull request is below, with its own button: the same address is not offered twice.
  if (pull && number === pull.number) return null;
  if (ref?.kind === "web") return <Named name={ref.artifactRef} {...under !== undefined && { how: `版本 ${delivery.artifactRevision}` }}><Outside url={ref.artifactRef} called="在浏览器打开" /><CopyButton text={ref.artifactRef} /></Named>;
  if (ref?.kind === "project") return <Named name={ref.artifactRef} how="在网页工作台看"><CopyButton text={ref.artifactRef} /></Named>;
  return <Named name={delivery.artifactRef} how={`版本 ${delivery.artifactRevision}`}><CopyButton text={delivery.artifactRef} /></Named>;
}

/** A piece of several, under its own name. */
function One({ piece, given, onLook }: { piece: Piece; given: Read | null | undefined; onLook: () => void }) {
  const heading = headingOf(piece);
  return (
    <section aria-label={heading} data-piece={piece.key} tabIndex={-1} className="flex scroll-mt-4 flex-col gap-2 rounded-lg outline-none focus-visible:shadow-[var(--focus-ring)]">
      {piece.pull ? <PullRequest pull={piece.pull} stands={piece.pull.state} called={heading} /> : <>
        <h4 className="flex items-center gap-2 font-semibold"><PieceIcon kind={piece.kind} /><span className="min-w-0 select-text [overflow-wrap:anywhere]">{heading}</span></h4>
        <Thing delivery={piece.held} pull={null} under={piece.name ?? piece.label} given={given} onLook={onLook} />
      </>}
    </section>
  );
}

/**
 * Where the person asked to go: that piece is focused and brought to the top, and kept there while what is above it is still coming in. `drawn`:
 * whether it is shown as a drawing, which takes the place of the list.
 */
function useArrive(to: { key: string; times: number } | null, drawn: boolean) {
  const pieces = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = to && [...pieces.current?.querySelectorAll<HTMLElement>("[data-piece]") ?? []].find(each => each.dataset.piece === to.key);
    if (!target) return undefined;
    const bring = () => target.scrollIntoView({ block: "start" });
    target.focus({ preventScroll: true });
    bring();
    const grown = new ResizeObserver(bring), moves = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
    grown.observe(pieces.current!);
    // Once the person moves, the page is theirs.
    const stop = () => grown.disconnect();
    for (const move of moves) window.addEventListener(move, stop, { capture: true });
    return () => { stop(); for (const move of moves) window.removeEventListener(move, stop, { capture: true }); };
  }, [to, drawn]);
  return pieces;
}

const documentOf = (held: Pick<Delivery, "artifactRef" | "artifactRevision" | "projectId">) => { const ref = referenceOf(held); return ref?.kind === "document" ? ref : null; };

export function Handed({ delivery, pull, linked, read: pullsRead, who, when, pieces, to, listed, onShow }: { delivery: Delivery; /** The pull request the delivery names; no address when it was not read. */ pull: Pull | null;
  /** The Task's linked pull requests, when the delivery names none. */ linked: readonly Pull[]; /** How each stands, as last read. */ read: readonly PullRequestStatus[]; who: string; when: string;
  /** Of a hand-in of several, each of them; and the one the person asked to see. */ pieces: readonly Piece[] | null; to: { key: string; times: number } | null;
  /** Whether the list of them stands beside this side; and to see one of them here. */ listed: boolean; onShow: (key: string) => void }) {
  const { id: spaceId } = useSpace();
  // What this side would show whole, if it is of web format: the piece asked for, else the first drawing, else the first Document; of a hand-in
  // of one thing, that.
  const first = pieces ? (to && pieces.find(piece => piece.key === to.key)) || pieces.find(piece => piece.kind === "prototype" && documentOf(piece.held)) || pieces.find(piece => documentOf(piece.held)) || null : null;
  const held = pieces ? first?.held ?? null : delivery, ref = held && documentOf(held);
  const read = useWords(ref?.documentId ?? null, ref?.revisionId ?? null);
  const title = useResourceIf("document", ref?.documentId ?? null).data?.document.title ?? "交来的文档";
  // A piece called a drawing is taken for one while its words cannot be had for want of the service: its view says that, and reads it once it can
  // be. The words' own failure holds while they are asked anew, so the view is not taken down in between.
  const offline = read?.code === "OFFLINE" || read?.code === "UNREACHABLE";
  const drawing = ref && (webOnes.has(`${spaceId} ${ref.documentId} ${ref.revisionId}`) || read?.html || first?.kind === "prototype" && offline) ? ref : null;
  const arrive = useArrive(to, !!drawing);

  const pulls = linked.length > 0 && <section aria-label="这件任务关联的 PR" className="flex flex-col gap-2 border-t border-border pt-3.5">
    <h3 className="text-body font-semibold">这件任务关联的 PR</h3>
    {linked.map(item => <Read key={item.number} pull={item} pulls={pullsRead} />)}
  </section>;
  // One not among the pieces, as one whose address was not read: said here as in the list.
  const unlisted = pull && !pieces?.some(piece => piece.pull?.number === pull.number) ? <Read pull={pull} pulls={pullsRead} /> : null;
  const said = delivery.technicalEvidence && <section className="flex flex-col gap-1.5 border-t border-border pt-3.5">
    <h3 className="text-body font-semibold">交的人说</h3>
    {/* No attachments of its own, and the Task's are not the hand-in's: a picture it names is only named. */}
    <div className="text-text-secondary"><PlaceImage.Provider value={null}><Markdown source={delivery.technicalEvidence} /></PlaceImage.Provider></div>
  </section>;

  if (drawing) {
    const others = !listed && pieces;
    return (
      <div ref={arrive} className="flex min-h-0 flex-1 flex-col">
        <div {...first && { "data-piece": first.key }} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
          <Drawing key={`${drawing.documentId} ${drawing.revisionId}`} documentId={drawing.documentId} revisionId={drawing.revisionId} name={first ? headingOf(first) : `画稿「${title}」`} when={when} />
          {/* Under the view, never behind it: what else there is of this hand-in. */}
          {/* The strip has its own line above: the first thing in it draws none. */}
          {(others || unlisted || pulls || said) && <div className="task-read flex max-h-[35%] flex-none flex-col gap-3 overflow-y-auto border-t border-border px-5 py-3 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0">
            {others && <PiecesHanded pieces={others} onShow={onShow} />}{unlisted}{pulls}{said}
          </div>}
        </div>
      </div>
    );
  }
  return (
    <div className="task-read min-h-0 flex-1 overflow-y-auto px-5 py-5">
      <div className="flex flex-col gap-4">
        <p className="text-label text-muted-foreground">{who} · {when}</p>
        {pieces ? (
          <div ref={arrive} className="flex flex-col gap-4">
            <h3 className="text-body font-semibold">这次交了 {pieces.length} 样</h3>
            {pieces.map(piece => <One key={`${piece.key} ${piece.held.artifactRef}`} piece={piece} given={piece.key === first?.key && ref ? read : undefined} onLook={() => onShow(piece.key)} />)}
            {unlisted}
          </div>
        ) : <>
          {unlisted}
          <Thing delivery={delivery} pull={pull} given={ref ? read : undefined} />
        </>}
        {pulls}
        {said}
      </div>
    </div>
  );
}
