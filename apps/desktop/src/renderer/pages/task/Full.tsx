/**
 * A Task spread over the window (canvas boards 31, 32): what it is and how it is to be judged, read from the top; beside it where it stands,
 * whose turn it is and what came of it. What is done about it stays in the two columns, which this goes back to.
 */
import { useCallback, useRef, useState, type ReactNode, type UIEvent } from "react";
import type { PullRequestsView } from "@evoloop/contracts/pull-requests";
import type { TaskDetail } from "@evoloop/contracts";
import { ChevronRight, FileText, GitBranch, History } from "lucide-react";
import type { GoalMapTask } from "../../../shared/goal-map";
import type { OfRow } from "../../../shared/steps";
import { ask, useResource, useSpace } from "../../data/hooks";
import { ink, mark, placeOf } from "../goals/look";
import { repository, type Neighbours, type Turn } from "./side";
import { referenceOf, type Piece } from "./pieces";
import { PieceList, states } from "./PieceList";
import { reworkWords, type Step } from "./model";
import { OtherPictures } from "./Pictures";
import { Acceptance, Story } from "./Spec";
import { Track } from "./Track";

type Delivery = NonNullable<TaskDetail["deliveries"]>[number];
type Pull = { number: number; url: string | null };

/** Where the spread page was read to, Task by Task: gone to another and back, it is there again. In this window only. */
const readTo = new Map<string, number>();
/** Asked for anew, the spread page of a Task is read from the top, wide or narrow. */
export const readAnew = (at: string): void => { readTo.delete(`${at}:narrow`); readTo.delete(`${at}:wide`); };
/** What stands above the place may come late (pictures), so it is put back there as the page grows, until the reader does something. */
function useKeptScroll(key: string) {
  const held = useRef(false);
  return {
    ref: useCallback((element: HTMLElement | null) => {
      const to = readTo.get(key) ?? 0;
      held.current = !!element && to > 0;
      if (!element) return undefined;
      element.scrollTop = to;
      if (!to) return undefined;
      const grown = new ResizeObserver(() => { if (held.current) element.scrollTop = to; });
      for (const child of element.children) grown.observe(child);
      // The browser's own keeping of what is in sight would move the place as things come in above it.
      element.style.overflowAnchor = "none";
      const theirs = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
      const release = () => {
        held.current = false;
        element.style.overflowAnchor = "";
        grown.disconnect();
        for (const name of theirs) window.removeEventListener(name, release, true);
      };
      for (const name of theirs) window.addEventListener(name, release, true);
      return release;
    }, [key]),
    onScroll: (event: UIEvent<HTMLElement>) => { if (!held.current && event.target === event.currentTarget) readTo.set(key, event.currentTarget.scrollTop); },
  };
}

export function Full({ detail, standing, listed, steps, now, day, name, turn, people, handed, pull, pieces, linked, pulls, complaint, around, mapAge, onTwo, onOpenTask }: {
  detail: TaskDetail; standing: GoalMapTask | null; /** What its row in the list says. */ listed: OfRow | null; steps: Step[]; now: number; day: (at: string) => string; name: (id: string) => string;
  turn: Turn | null; people: ReadonlyArray<readonly [string, string]>; handed: Delivery | null;
  /** The pull request the hand-in names, the Task's linked ones where it names none, and how each stands where that was read. */
  pull: Pull | null; linked: readonly Pull[]; pulls: PullRequestsView | null | undefined;
  /** Of a hand-in of several, each of them. */ pieces: readonly Piece[] | null;
  complaint: ReactNode;
  /** What comes before and after it; null: nothing to show. */ around: Neighbours | null;
  /** As of when the goal map they are from is, where it could not be read again. */ mapAge: ReactNode;
  /** Back to the two columns, at a side of the right one when one is named, and at a piece of what was handed in. */ onTwo: (side?: "handed" | "records" | "chat", piece?: string) => void;
  onOpenTask: (taskId: string) => void;
}) {
  // Narrow, the whole of it scrolls; wide, the words do.
  const at = `${useSpace().id}:${detail.task.id}`, all = useKeptScroll(`${at}:narrow`), words = useKeptScroll(`${at}:wide`);
  return (
    <section aria-label="铺开" {...all} className="flex min-h-0 flex-1 overflow-hidden @max-[860px]:flex-col @max-[860px]:overflow-y-auto">
      <div {...words} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-8 py-6 @max-[860px]:flex-none @max-[860px]:overflow-visible @max-[860px]:px-5">
        <article className="mx-auto flex max-w-[860px] flex-col gap-5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="select-text text-[22px] font-semibold [overflow-wrap:anywhere]">{detail.task.title}</h2>
            {standing && <span className={`flex items-center gap-1.5 text-label ${ink[standing.place]}`}>
              <span aria-hidden="true" className={`size-2 rounded-full border ${mark[standing.place]}`} />{standing.place === "rework" ? reworkWords(detail, listed) : placeOf(standing)}</span>}
          </div>
          {complaint}
          <Story detail={detail} big />
          <OtherPictures />
          <h3 className="text-heading">怎样算完成</h3>
          <Acceptance detail={detail} name={name} onRecords={() => onTwo("records")} />
        </article>
      </div>
      <aside aria-label="这件任务" className="flex w-[276px] flex-none flex-col gap-6 overflow-y-auto border-l border-border px-[18px] py-6 @max-[860px]:w-auto @max-[860px]:overflow-visible @max-[860px]:border-l-0 @max-[860px]:border-t @max-[860px]:px-5">
        {/* Narrow, the bar at the head says it. */}
        <Part name="走到哪" className="@max-[860px]:hidden"><Track steps={steps} now={now} day={day} down /></Part>
        {turn && <Part name="轮到谁">
          {turn.mine || turn.taskId
            ? <button type="button" onClick={() => turn.taskId ? onOpenTask(turn.taskId) : onTwo(turn.side)} className="-mx-2 flex items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-selected">
              <span className="min-w-0 flex-1"><b className="font-semibold">{turn.who}</b>{turn.what && `，${turn.what}`}</span>
              <ChevronRight size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
            </button>
            : <span><b className="font-semibold">{turn.who}</b></span>}
        </Part>}
        {around && <Around key={detail.task.id} around={around} here={standing} title={detail.task.title} age={mapAge} onOpenTask={onOpenTask} />}
        {people.length > 0 && <Part name="谁">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            {people.map(([label, who]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="truncate font-medium">{who}</dd></div>)}
          </dl>
        </Part>}
        {(handed || linked.length > 0) && <Part name={pieces ? `成果 ${pieces.length} 样` : "成果"}>
          {pieces ? <>
            <PieceList pieces={pieces} stacked onShow={key => onTwo("handed", key)} />
            {pull && !pieces.some(piece => piece.pull?.number === pull.number) && <PullRow pull={pull} pulls={pulls} onNoAddress={() => onTwo("handed")} />}
          </> : pull ? <PullRow pull={pull} pulls={pulls} onNoAddress={() => onTwo("handed")} /> : handed && <HandedRow handed={handed} onPress={() => onTwo("handed")} />}
          {linked.map(each => <PullRow key={each.number} pull={each} pulls={pulls} />)}
        </Part>}
        <Part name="更多">
          <button type="button" onClick={() => onTwo("records")} className={row}><History size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">全部记录</span><ChevronRight size={14} aria-hidden="true" className="flex-none text-muted-foreground" /></button>
        </Part>
      </aside>
    </section>
  );
}

const plain = "flex w-full items-center gap-2 rounded-md border border-border px-3 py-2 text-left", row = `${plain} hover:bg-selected`;

function Part({ name, className = "", children }: { name: string; className?: string; children: ReactNode }) {
  return (
    <section aria-label={name} className={`flex flex-col gap-2 ${className}`}>
      <h3 className="text-label font-semibold text-muted-foreground">{name}</h3>
      {children}
    </section>
  );
}

/** What it waits for, then itself, then what waits for it. Those on one side stand side by side: nothing runs between them. */
function Around({ around, here, title, age, onOpenTask }: { around: Neighbours; /** What the map says of this one; null: from before what happened to it. */ here: GoalMapTask | null;
  title: string; age: ReactNode; onOpenTask: (taskId: string) => void }) {
  const { before, unread, after, more } = around;
  const link = <span aria-hidden="true" className="my-1 ml-[3.5px] h-3 w-px bg-line-strong" />;
  return (
    <Part name="前后任务">
      <div className="flex flex-col">
        {(before.length > 0 || unread > 0) && <><Side tasks={before} note={unread > 0 ? `${unread} 件没读到` : null} onOpenTask={onOpenTask} />{link}</>}
        <div className="flex items-start gap-2 py-1"><Dot task={here} /><Named task={here} title={title} strong /></div>
        {(after.length > 0 || more) && <>{link}<Side tasks={after} note={more ? "可能还有没读到的" : null} onOpenTask={onOpenTask} /></>}
      </div>
      {age}
    </Part>
  );
}

/** One side: five, and the rest when asked for. */
function Side({ tasks, note, onOpenTask }: { tasks: GoalMapTask[]; note: string | null; onOpenTask: (taskId: string) => void }) {
  const [whole, setWhole] = useState(false);
  const shown = whole ? tasks : tasks.slice(0, 5);
  return (
    <ul className="flex flex-col">
      {shown.map(task => <li key={task.id}>
        <button type="button" onClick={() => onOpenTask(task.id)} className="-mx-2 flex w-[calc(100%+16px)] items-start gap-2 rounded-md px-2 py-1 text-left hover:bg-selected"><Dot task={task} /><Named task={task} title={task.title} /></button>
      </li>)}
      {tasks.length > shown.length && <li><button type="button" onClick={() => setWhole(true)} className="ml-4 rounded-sm py-1 text-label underline underline-offset-2 hover:text-foreground">还有 {tasks.length - shown.length} 件</button></li>}
      {note && <li className="ml-4 py-1 text-label text-warning">{note}</li>}
    </ul>
  );
}

const Dot = ({ task }: { task: GoalMapTask | null }) => <span aria-hidden="true" className={`mt-[7px] size-2 flex-none rounded-full border ${task ? mark[task.place] : "border-dashed border-muted-foreground"}`} />;

const Named = ({ task, title, strong = false }: { task: GoalMapTask | null; title: string; strong?: boolean }) => (
  <span className="flex min-w-0 flex-col">
    <span className={`truncate ${strong ? "font-semibold" : ""}`}>{title}</span>
    {task && <span className={`text-label ${ink[task.place]}`}>{placeOf(task)}</span>}
  </span>
);

/**
 * A pull request, and how it stands where that was read of this very one: the service reads by number in this Project's repository, and the
 * hand-in may name another's. An address that cannot be opened goes to what was handed in, which says so.
 */
function PullRow({ pull, pulls, onNoAddress }: { pull: Pull; pulls: PullRequestsView | null | undefined; onNoAddress?: () => void }) {
  const read = pulls?.items.find(item => item.number === pull.number)?.snapshot, url = pull.url?.startsWith("https://") ? pull.url : null;
  const state = read && (!pull.url || repository(pull.url) === repository(read.url)) ? read.state : null;
  const open = url ? () => void ask("external.open", { url }) : onNoAddress;
  const words = <>
    <GitBranch size={14} aria-hidden="true" className="flex-none text-muted-foreground" /><span className="min-w-0 flex-1 truncate font-medium">PR {pull.number}</span>
    {state && <span className={`flex-none text-label ${states[state][1]}`}>{states[state][0]}</span>}
  </>;
  return open ? <button type="button" onClick={open} className={row}>{words}</button> : <div className={plain}>{words}</div>;
}

/** What was handed in that is no pull request, by its name. */
function HandedRow({ handed, onPress }: { handed: Delivery; onPress: () => void }) {
  const ref = referenceOf(handed);
  return (
    <button type="button" onClick={onPress} className={row}>
      <FileText size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
      {/* An address made of identifiers says nothing to a person. */}
      <span className="min-w-0 flex-1 truncate">{ref?.kind === "document" ? <DocumentName documentId={ref.documentId} /> : /[0-9a-f]{8}-[0-9a-f]{4}-/i.test(handed.artifactRef) ? "交来的东西" : handed.artifactRef}</span>
      <ChevronRight size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
    </button>
  );
}

function DocumentName({ documentId }: { documentId: string }) {
  return <>{useResource("document", documentId).data?.document.title ?? "交来的文档"}</>;
}
