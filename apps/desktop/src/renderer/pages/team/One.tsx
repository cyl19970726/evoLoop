/**
 * One piece of work that was handed on (canvas board 56): from whom to whom and how long it waits, how it came to stand where it stands, what they
 * said with it and what was handed over, and a box for what is to be done about it. A part there is nothing for is not drawn. It is there to be
 * looked at: what is said goes to the one who gives the others their work, and what waits for the person is done on 今天.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, ExternalLink, LoaderCircle, Minus, X } from "lucide-react";
import type { DeliveryPart } from "@evoloop/contracts/task-parts";
import { pullRequestNumberOf } from "@evoloop/contracts/pull-requests";
import type { TaskDetail } from "@evoloop/contracts";
import type { Snapshot } from "../../../shared/bridge";
import { clockTime, dayOf, readTime, shortDay, type Zone } from "../../../shared/day";
import type { Item } from "../../../shared/steps";
import { seenTo } from "../../../shared/team-day";
import type { TeamMember } from "../../../shared/team";
import { ask, useLink, useResource, useResourceIf, useSpace, useZone } from "../../data/hooks";
import { PlaceImage } from "../agent/Markdown";
import { Age, whyNothing } from "../ReadState";
import { deliveryOf } from "../task/model";
import { CopyButton, PieceIcon, shutWords, states } from "../task/PieceList";
import { piecesOf, referenceOf, type Piece } from "../task/pieces";
import { usePulls } from "../task/usePulls";
import { addressIn, linkedOf, repository } from "../task/side";
import type { Stop } from "../today/useStops";
import { notThere, useTrust } from "../trust";
import { Face, Named, type Who } from "./Face";
import { GoOn } from "./GoOn";
import { followWords, longWords, sentBack } from "./handed";
import { StopWords } from "./StopWords";
import { Tell } from "./Tell";
import { beganAt, byHand, checksOf, marksOf, saidOf, type Known, type Look, type Mark } from "./timeline";
import { useSigners } from "./useSigners";
import { Words } from "./Words";

const Part = ({ name, beside, children }: { name: string; beside?: ReactNode; children: ReactNode }) => (
  <section aria-label={name} className="flex flex-col gap-2"><h3 className="flex items-baseline gap-2.5 text-label font-semibold text-text-secondary">{name}{beside}</h3>{children}</section>
);

const dots: Record<Look, string> = { done: "bg-(--role-green)", now: "bg-running", quiet: "bg-text-secondary", yours: "bg-warning", bad: "bg-destructive", late: "bg-destructive" };
/** One line of what happened, tied to the one before and the one after. */
function Step({ at, look, zone, now, title, children }: { /** Null: as it is now. */ at: string | null; look: Look; zone: Zone; now: number; /** Said on the way over the line. */ title?: string | undefined; children: ReactNode }) {
  const time = at === null || !zone ? null : dayOf(at, zone) === dayOf(now, zone) ? clockTime(at, zone) : `${shortDay(at, zone, now)} ${clockTime(at, zone)}`;
  return (
    <li className="group contents">
      <span title={time === null ? undefined : readTime(at!, zone, now)} className="py-1.5 text-label tabular-nums leading-5 text-text-secondary">{time ?? (at === null ? "现在" : "")}</span>
      <span aria-hidden="true" className="relative">
        <span className="absolute inset-y-0 left-1 w-px bg-line-strong group-first:top-4 group-last:bottom-auto group-last:h-4" />
        <span className={`absolute left-0 top-[11.5px] size-[9px] rounded-full ${dots[look]}`} />
      </span>
      <span title={title} className={`min-w-0 select-text py-1.5 leading-5 [overflow-wrap:anywhere] ${look === "late" ? "font-semibold text-destructive" : ""}`}>{children}</span>
    </li>
  );
}

const row = "flex min-h-[43px] w-full items-center gap-2.5 px-3.5 py-2 text-left";
/** One thing that was handed over: a pull request or a link opens outside, the rest is read on the Task's page. */
function Thing({ piece, onOpen }: { piece: Piece; onOpen: () => void }) {
  const [shut, setShut] = useState(false), ref = referenceOf(piece.held);
  // By itself it is called by nobody: a Document has a title.
  const title = useResourceIf("document", !piece.name && ref?.kind === "document" ? ref.documentId : null).data?.document.title, name = piece.name ?? title;
  const url = piece.kind === "pull_request" ? piece.pull?.url ?? null : piece.kind === "link" ? piece.held.artifactRef : null, To = url ? ExternalLink : ChevronRight, state = piece.pull?.state && states[piece.pull.state];
  return (
    <li className="border-t border-border first:border-t-0">
      <button type="button" onClick={() => url ? void ask("external.open", { url }).then(reply => setShut(!reply.ok)) : onOpen()} className={`${row} transition-colors duration-150 hover:bg-selected`}>
        <PieceIcon kind={piece.kind} /><span className="flex-none">{piece.label}</span>
        <span className="min-w-0 flex-1 truncate text-text-secondary" title={name ?? undefined}>{name}</span>
        {state && <span className={`flex-none text-label ${state[1]}`}>{state[0]}</span>}
        <To size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
      </button>
      {shut && url && <span className="flex flex-wrap items-center gap-2 px-3.5 pb-2.5"><span role="alert">{shutWords}</span><CopyButton text={url} /></span>}
    </li>
  );
}
const looks = { good: [Check, "text-(--role-green)"], bad: [X, "text-destructive"], going: [LoaderCircle, "text-running"], unread: [Minus, "text-muted-foreground"] } as const;
function Checked({ look, children }: { look: keyof typeof looks; children: ReactNode }) {
  const [Icon, ink] = looks[look];
  return <li className={`${row} border-t border-border first:border-t-0`}><Icon size={14} aria-hidden="true" className={`flex-none ${ink}`} /><span className="min-w-0">{children}</span></li>;
}

/** Beside the main piece there is always one, so that this one is told by the same rule as one of several. */
const besides: DeliveryPart = { kind: "link", name: "", artifactRef: "", artifactRevision: "" };

function HandedOver({ detail, checked, now, onOpen }: { detail: TaskDetail; /** Whoever handed it over looked at it first, and said how that went. */ checked: boolean; now: number; onOpen: () => void }) {
  const handed = deliveryOf(detail)!;
  const number = pullRequestNumberOf(handed.artifactRef) ?? detail.completion?.pullRequest ?? null;
  const { read, pulls } = usePulls(number === null ? null : detail, now), items = pulls?.items ?? [];
  // As the hand-in wrote the address, which may be in another repository than the number alone would find; else as the service read it.
  const written = addressIn(handed.artifactRef), url = written && pullRequestNumberOf(written) === number ? written : linkedOf(items, detail.deliveries ?? []).find(item => item.number === number)?.url ?? null;
  const pull = number === null ? null : { number, url }, wanted = detail.proposal?.parts, pieces = piecesOf(handed, wanted, items, pull) ?? piecesOf({ ...handed, parts: [besides] }, wanted, items, pull)!.slice(0, 1);
  const unlisted = pull && !pieces.some(piece => piece.pull) ? piecesOf({ ...handed, artifactRef: pull.url ?? `#${pull.number}`, parts: [besides] }, undefined, items, pull)!.slice(0, 1) : [];
  const status = items.find(item => item.number === number), elsewhere = !!url && !!status?.snapshot && repository(url) !== repository(status.snapshot.url);
  const checks = number === null || elsewhere ? null : status ? checksOf(status, handed.artifactRevision) : read.data ? checksOf({ stale: true, snapshot: null }, "") : null;
  return (
    <Part name="交了什么">
      <ul className="overflow-hidden rounded-lg border border-line-strong bg-card">
        {[...pieces, ...unlisted].map(piece => <Thing key={`${piece.key} ${piece.held.artifactRef}`} piece={piece} onOpen={onOpen} />)}
        {checked && <Checked look={handed.technicalResult === "passed" ? "good" : "bad"}>{handed.technicalResult === "passed" ? "交以前自己检查过，通过" : "交以前自己检查过，没通过"}</Checked>}
        {checks && <Checked look={checks.look}>{checks.text}</Checked>}
      </ul>
    </Part>
  );
}

/** It could not be read, or not again: what it would have told is missing. Without a connection the head of the page says so. */
function useLost(read: Snapshot<unknown>, offline: boolean): boolean {
  const old = useTrust(read) === "old";
  return old && !notThere(read) && (!read.data || !offline);
}

export interface OneProps {
  taskId: string;
  /** Its line in the list, and what that says. Null: it is not in it any more. */
  item: Item | null;
  /** Null: neither the list nor the map has it any more. */ title: string | null; from: Who | null; to: Who | null; words: string; ms: number | null; long: boolean;
  /** Those that stand still in it, the longest first. */
  stops: readonly Stop[];
  /** Whom it waits for, where that is one of the team. */
  awaited: TeamMember | null;
  /** What the team was at today, whatever there is of it, and until when that is known. */
  day: Known["day"]; dayAt: number; dayMissed: boolean;
  members: readonly TeamMember[];
  who: (id: string) => Who | null;
  /** The Session of the Run that what was handed over last came out of. */
  ranBy: string | null;
  now: number;
  onClose: () => void; onOpenAgent: (id: string) => void; onOpenTask: (id: string) => void; onToday: () => void;
}

export function One({ taskId, item, title: listed, from, to, words, ms, long, stops, awaited, day, dayAt, dayMissed, members, who, ranBy, now, onClose, onOpenAgent, onOpenTask, onToday }: OneProps) {
  const { actorId } = useSpace(), zone = useZone(), link = useLink().state, offline = link === "offline" || link === "stopped", me = useResource("me").data;
  const read = useResource("task", taskId), detail = read.data, handed = detail && deliveryOf(detail);
  // Each only where it can say something: its wordings until it was handed over, its hand-offs to a person where it had any.
  const givenRead = useResourceIf("taskAssignment", detail ? taskId : null), wordings = useResourceIf("taskRevisions", detail && !handed ? taskId : null);
  const stepsRead = useResourceIf("taskHandoffs", detail?.personalHandoff ? taskId : null), followRead = useResourceIf("taskFollowUp", taskId);
  const partial = [useLost(givenRead, offline), useLost(wordings, offline), useLost(stepsRead, offline), useLost(followRead, offline) && !stops.length, dayMissed].some(Boolean);
  const called = listed ?? detail?.task.title, title = called ?? "任务", close = useRef<HTMLButtonElement>(null);
  // Opened over what was pressed: the keyboard would be nowhere.
  useEffect(() => { if (document.activeElement === document.body) close.current?.focus({ preventScroll: true }); }, []);

  const handoffs = stepsRead.data?.items ?? (detail?.personalHandoff ? [detail.personalHandoff] : []), assignment = givenRead.data?.assignment ?? null;
  // What an agent hands in is signed with an identity the team does not list: it is the one whose Session it came out of, or that was given the work under it.
  const whoever = (id: string): Who | null => {
    const plain = who(id), session = handed?.runId && handed.submittedByActorId === id && ranBy ? ranBy : assignment?.target.kind === "owned" && assignment.recipientActorId === id ? assignment.target.sessionId : null;
    if (!session || plain && plain.it !== "对方") return plain;
    const seat = who(session); return seat && seat.it !== "对方" ? seat : plain;
  };
  // What somebody wrote on it is told by what they sign with alone: that they were given the work under it as well says nothing of who wrote.
  const { nameOf } = useSigners(members), began = detail && beganAt(detail, handoffs, assignment), follow = began ? followRead.data?.followUp : undefined, seen = began ? seenTo(follow, stops.length ? stops[0]!.since : began) : null;
  const marks = !detail || !began ? [] : marksOf({ detail, handoffs, assignment, revisions: wordings.data?.map(each => each.revision) ?? null, began, item, late: long, words, day, members, awaited, offline, stops: stops.length, now: dayAt, who: whoever, me: actorId,
    followUp: seen && follow && !stops.length ? { at: follow.updatedAt, text: followWords(seen, nameOf(seen.by), zone, now, followRead.freshness === "current"), ...seen.noted && { noted: true as const } } : null, clock: at => clockTime(at, zone) });
  const said = detail && began ? saidOf(detail, handoffs, began, seen?.whole && !seen.noted && follow ? { by: seen.by, at: follow.updatedAt, words: seen.whole } : null) : [], open = () => onOpenTask(taskId), lead = members.find(member => member.lead);
  const spent = item ? longWords(item, words, ms, day) : "", none = !detail && (whyNothing(read, "任务")?.title ?? "正在读");
  const line = (mark: Mark) => <Step key={mark.key} at={mark.at} look={mark.look} zone={zone} now={now} title={mark.title}>{mark.look === "yours"
    ? <button type="button" onClick={onToday} className="flex items-center gap-1 rounded-sm text-warning hover:underline">{mark.text}<ChevronRight size={14} aria-hidden="true" /></button> : mark.text}</Step>;
  return (
    <section aria-label={`${title}这件活`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4">
        <header className="flex flex-col gap-2.5">
          <div className="flex items-start gap-2">
            <h2 className="line-clamp-3 min-w-0 flex-1 select-text py-1 text-[15px] font-semibold leading-[1.45] [overflow-wrap:anywhere]">{title}</h2>
            <button type="button" onClick={open} className="h-[30px] flex-none rounded-md border border-line-strong px-3 text-label transition-colors duration-150 hover:bg-selected">看这件活</button>
            <button ref={close} type="button" aria-label="关上" onClick={onClose} className="-mr-1.5 flex size-[30px] flex-none items-center justify-center rounded-md text-text-secondary transition-colors duration-150 hover:bg-selected"><X size={15} aria-hidden="true" /></button>
          </div>
          {item && (from || to || spent) && <p className="flex min-w-0 items-center gap-2.5">
            {from && <Named who={from} />}{from && to && <ChevronRight size={14} aria-label="交给" className="flex-none text-muted-foreground" />}{to && <Named who={to} />}
            {spent && <span className={`ml-auto flex-none whitespace-nowrap pl-2 tabular-nums ${item.halted ? "text-destructive" : spent.startsWith(sentBack) ? item.going ? "text-running" : "text-destructive" : !long ? "text-text-secondary" : item.yours ? "text-warning" : "text-destructive"}`}>{spent}</span>}
          </p>}
          <Age read={read} />
        </header>
        {none ? <p role="status">{none}</p> : (marks.length > 0 || stops.length > 0) && (
          <Part name="走到哪一步" beside={partial && <span role="status" className="font-normal">没读全</span>}>
            <ol className="grid grid-cols-[auto_9px_minmax(0,1fr)] gap-x-3">
              {marks.filter(mark => mark.at !== null).map(line)}
              {stops.map(stop => <Step key={stop.id} at={stop.since} look="bad" zone={zone} now={now}><div className="flex flex-col items-start gap-2"><p><StopWords loud stop={stop} members={members} zone={zone} now={now} /></p><GoOn stop={stop} /></div></Step>)}
              {marks.filter(mark => mark.at === null).map(line)}
            </ol>
          </Part>
        )}
        {said.length > 0 && <Part name="他们说了什么">
          <ul className="flex flex-col gap-3.5">{said.map(({ key, by, at, words, signed }) => {
            const speaker = by === null ? null : signed ? { id: who(by)?.id ?? by, name: nameOf(by) } : whoever(by);
            return (
              <li key={key} className="flex gap-2.5">
                {speaker?.name ? <Face id={speaker.id} name={speaker.name} /> : <span aria-hidden="true" className="size-[26px] flex-none" />}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <p className="flex items-baseline gap-2"><b className="truncate font-semibold">{speaker?.name ?? "没认出是谁"}</b><span className="flex-none text-label tabular-nums text-text-secondary">{zone && readTime(at, zone, now)}</span></p>
                  {/* A picture it names is not among what was handed over: it is only named. */}
                  <PlaceImage.Provider value={null}><Words marked>{words}</Words></PlaceImage.Provider>
                </div>
              </li>
            );
          })}</ul>
        </Part>}
        {handed && detail && <HandedOver detail={detail} checked={!byHand(handoffs, handed.id)} now={now} onOpen={open} />}
      </div>
      {called && lead?.chat && me?.mayMessage !== false && <Tell about={{ key: `task:${taskId}`, name: called, label: `关于${title}要怎么办`, asks: "要怎么办，直接说" }} lead={lead} onOpenAgent={onOpenAgent} />}
    </section>
  );
}
