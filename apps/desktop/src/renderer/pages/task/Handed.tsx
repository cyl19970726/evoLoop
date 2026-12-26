/**
 * 交来的: what was handed in, and how to get at it. A Document is read here, as it was when handed in; a pull request and a web address open
 * outside; what this computer cannot open is named, with the way to it.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import type { TaskDetail } from "@evoloop/contracts";
import { ask, useLink, useResource, useSpace } from "../../data/hooks";
import { Markdown, PlaceImage } from "../agent/Markdown";
import { DocumentImages } from "./Pictures";
import { headingOf, referenceOf, type Piece } from "./pieces";
import { button, CopyButton, PieceIcon, shutWords } from "./PieceList";

type Delivery = NonNullable<TaskDetail["deliveries"]>[number];

function Outside({ url, called }: { url: string; called: string }) {
  const [shut, setShut] = useState(false);
  return <>
    <button type="button" className={button} onClick={() => void ask("external.open", { url }).then(reply => setShut(!reply.ok))}>
      <ExternalLink size={14} aria-hidden="true" />{called}</button>
    {shut && <><span role="alert" className="text-warning">{shutWords}</span><CopyButton text={url} /></>}
  </>;
}

function Named({ name, how, children }: { name?: string | undefined; how?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-card px-3.5 py-3">
      {name && <b className="select-text font-semibold [overflow-wrap:anywhere]">{name}</b>}
      {how && <p className="text-text-secondary">{how}</p>}
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

function DocumentWords({ documentId, revisionId, under }: { documentId: string; revisionId: string; /** The heading it stands under, which names it: its own title is not said again. */ under?: string }) {
  const { id: spaceId } = useSpace(), online = useLink().state === "online";
  const title = useResource("document", documentId).data?.document.title ?? "交来的文档";
  const [got, setGot] = useState<{ of: string; words: string; html: boolean; whole: boolean; problem: string | null } | null>(null);
  const of = `${documentId} ${revisionId}`, read = got?.of === of ? got : null;
  // Read once; a read that failed is tried again when the service is back.
  const again = online && !!read?.problem;
  useEffect(() => {
    if (read && !again) return undefined;
    let here = true;
    void ask("document.words", { spaceId, documentId, revisionId }).then(reply => {
      if (here) setGot(reply.ok ? { of, ...reply.value, problem: null } : { of, words: "", html: false, whole: false, problem: reply.error.message });
    });
    return () => { here = false; };
  }, [spaceId, documentId, revisionId, again]); // eslint-disable-line react-hooks/exhaustive-deps
  const own = under === undefined ? title : undefined;
  if (!read) return <Named name={own} how="正在读" />;
  if (read.problem) return <Named name={own} how={read.problem} />;
  // It is looked up by its own title, so here that is said unless the heading already says it.
  if (read.html) return <Named name={title === under ? undefined : title} how="这份是网页格式，这里看不了。在网页工作台的“文档”里按这个名字打开。" />;
  return (
    <article aria-label={under ?? title} className={`flex flex-col gap-3 ${under === undefined ? "" : "rounded-lg border border-border bg-card px-3.5 py-3"}`}>
      {own && <h3 className="select-text text-heading">{own}</h3>}
      <div className="text-body"><DocumentImages documentId={documentId} revisionId={revisionId} words={read.words}><Markdown source={read.words} /></DocumentImages></div>
      {!read.whole && <p role="status" className="text-text-secondary">后面还有。整份在网页工作台的“文档”里看。</p>}
    </article>
  );
}

type Pull = { number: number; url: string | null };

function PullRequest({ pull, called = `PR ${pull.number}` }: { pull: Pull; called?: string }) {
  return <Named name={called} how={pull.url ? undefined : "它的地址没有读到，到代码仓库里按号找。"}>
    {pull.url && <><Outside url={pull.url} called={`打开 PR ${pull.number}`} /><CopyButton text={pull.url} /></>}
  </Named>;
}

function Thing({ delivery, pull, under }: { delivery: Pick<Delivery, "artifactRef" | "artifactRevision" | "projectId">; pull: Pull | null; under?: string }) {
  const ref = referenceOf(delivery), number = pullRequestNumberOf(delivery.artifactRef);
  if (ref?.kind === "document") return <DocumentWords documentId={ref.documentId} revisionId={ref.revisionId} {...under !== undefined && { under }} />;
  // The pull request is below, with its own button: the same address is not offered twice.
  if (pull && number === pull.number) return null;
  if (ref?.kind === "web") return <Named name={ref.artifactRef} {...under !== undefined && { how: `版本 ${delivery.artifactRevision}` }}><Outside url={ref.artifactRef} called="在浏览器打开" /><CopyButton text={ref.artifactRef} /></Named>;
  if (ref?.kind === "project") return <Named name={ref.artifactRef} how="这一项在网页工作台里看：打开这件任务，从交付点进去。"><CopyButton text={ref.artifactRef} /></Named>;
  return <Named name={delivery.artifactRef} how={`在代码仓库里找它，版本 ${delivery.artifactRevision}。`}><CopyButton text={delivery.artifactRef} /></Named>;
}

/** A piece of several, under its own name. */
function One({ piece }: { piece: Piece }) {
  const heading = headingOf(piece);
  return (
    <section aria-label={heading} data-piece={piece.key} tabIndex={-1} className="flex scroll-mt-4 flex-col gap-2 rounded-lg outline-none focus-visible:shadow-[var(--focus-ring)]">
      {piece.pull ? <PullRequest pull={piece.pull} called={heading} /> : <>
        <h4 className="flex items-center gap-2 font-semibold"><PieceIcon kind={piece.kind} /><span className="min-w-0 select-text [overflow-wrap:anywhere]">{heading}</span></h4>
        <Thing delivery={piece.held} pull={null} under={piece.name ?? piece.label} />
      </>}
    </section>
  );
}

/** Where the person asked to go: that piece is focused and brought to the top, and kept there while what is above it is still coming in. */
function useArrive(to: { key: string; times: number } | null) {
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
  }, [to]);
  return pieces;
}

export function Handed({ delivery, pull, linked, who, when, pieces, to }: { delivery: Delivery; /** The pull request the delivery names; no address when it was not read. */ pull: Pull | null;
  /** The Task's linked pull requests, when the delivery names none. */ linked: readonly Pull[]; who: string; when: string;
  /** Of a hand-in of several, each of them; and the one the person asked to see. */ pieces: readonly Piece[] | null; to: { key: string; times: number } | null }) {
  const arrive = useArrive(to);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-label text-muted-foreground">{who} · {when}</p>
      {pieces ? (
        <div ref={arrive} className="flex flex-col gap-4">
          <h3 className="font-semibold">这次交了 {pieces.length} 样</h3>
          {pieces.map(piece => <One key={`${piece.key} ${piece.held.artifactRef}`} piece={piece} />)}
          {pull && !pieces.some(piece => piece.pull?.number === pull.number) && <PullRequest pull={pull} />}
        </div>
      ) : <>
        {pull && <PullRequest pull={pull} />}
        <Thing delivery={delivery} pull={pull} />
      </>}
      {linked.length > 0 && <section aria-label="这件任务关联的 PR" className="flex flex-col gap-2 border-t border-border pt-3.5">
        <h3 className="font-semibold">这件任务关联的 PR</h3>
        <p className="text-text-secondary">这次交付没写明是哪个 PR。</p>
        {linked.map(item => <PullRequest key={item.number} pull={item} />)}
      </section>}
      {delivery.technicalEvidence && <section className="flex flex-col gap-1.5 border-t border-border pt-3.5">
        <h3 className="font-semibold">交的人说</h3>
        {/* No attachments of its own, and the Task's are not the hand-in's: a picture it names is only named. */}
        <div className="text-text-secondary"><PlaceImage.Provider value={null}><Markdown source={delivery.technicalEvidence} /></PlaceImage.Provider></div>
      </section>}
    </div>
  );
}
