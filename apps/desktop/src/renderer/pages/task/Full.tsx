/**
 * A Task spread over the window (canvas boards 31, 32): what it is and how it is to be judged, read from the top; beside it where it stands,
 * whose turn it is and what came of it. What is done about it stays in the two columns, which this goes back to.
 */
import type { ReactNode } from "react";
import type { PullRequestsView } from "@evoloop/contracts/pull-requests";
import type { TaskDetail } from "@evoloop/contracts";
import { ChevronRight, FileText, GitBranch, History } from "lucide-react";
import type { GoalMapTask } from "../../../shared/goal-map";
import { ask, useResource } from "../../data/hooks";
import { ink, mark, placeOf } from "../goals/look";
import type { Turn } from "./side";
import { referenceOf } from "./Handed";
import type { Step } from "./model";
import { OtherPictures } from "./Pictures";
import { Acceptance, Story } from "./Spec";
import { Track } from "./Track";

type Delivery = NonNullable<TaskDetail["deliveries"]>[number];
type Pull = { number: number; url: string | null };

export function Full({ detail, standing, steps, now, day, name, turn, people, handed, pull, linked, pulls, complaint, onTwo, onOpenTask }: {
  detail: TaskDetail; standing: GoalMapTask | null; steps: Step[]; now: number; day: (at: string) => string; name: (id: string) => string;
  turn: Turn | null; people: ReadonlyArray<readonly [string, string]>; handed: Delivery | null;
  /** The pull request the hand-in names, the Task's linked ones where it names none, and how each stands where that was read. */
  pull: Pull | null; linked: readonly Pull[]; pulls: PullRequestsView | null | undefined;
  complaint: ReactNode;
  /** Back to the two columns, at a side of the right one when one is named. */ onTwo: (side?: "handed" | "records") => void;
  onOpenTask: (taskId: string) => void;
}) {
  return (
    <section aria-label="铺开" className="flex min-h-0 flex-1 overflow-hidden @max-[860px]:flex-col @max-[860px]:overflow-y-auto">
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-8 py-6 @max-[860px]:flex-none @max-[860px]:overflow-visible @max-[860px]:px-5">
        <article className="mx-auto flex max-w-[860px] flex-col gap-5">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="select-text text-[22px] font-semibold [overflow-wrap:anywhere]">{detail.task.title}</h2>
            {standing && <span className={`flex items-center gap-1.5 text-label ${ink[standing.place]}`}>
              <span aria-hidden="true" className={`size-2 rounded-full border ${mark[standing.place]}`} />{placeOf(standing)}</span>}
          </div>
          {complaint}
          <Story detail={detail} big />
          <OtherPictures />
          <h3 className="text-heading">怎样算完成</h3>
          <Acceptance detail={detail} name={name} />
        </article>
      </div>
      <aside aria-label="这件任务" className="flex w-[276px] flex-none flex-col gap-6 overflow-y-auto border-l border-border px-[18px] py-6 @max-[860px]:w-auto @max-[860px]:overflow-visible @max-[860px]:border-l-0 @max-[860px]:border-t @max-[860px]:px-5">
        {/* Narrow, the bar at the head says it. */}
        <Part name="走到哪" className="@max-[860px]:hidden"><Track steps={steps} now={now} day={day} down /></Part>
        {turn && <Part name="轮到谁">
          {turn.mine || turn.taskId
            ? <button type="button" onClick={() => turn.taskId ? onOpenTask(turn.taskId) : onTwo()} className="-mx-2 flex items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-selected">
              <span className="min-w-0 flex-1"><b className="font-semibold">{turn.who}</b>{turn.what && `，${turn.what}`}</span>
              <ChevronRight size={14} aria-hidden="true" className="flex-none text-muted-foreground" />
            </button>
            : <span><b className="font-semibold">{turn.who}</b></span>}
        </Part>}
        {people.length > 0 && <Part name="谁">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            {people.map(([label, who]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="truncate font-medium">{who}</dd></div>)}
          </dl>
        </Part>}
        {(handed || linked.length > 0) && <Part name="成果">
          {pull ? <PullRow pull={pull} pulls={pulls} onNoAddress={() => onTwo("handed")} /> : handed && <HandedRow handed={handed} onPress={() => onTwo("handed")} />}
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

const states = { open: ["开着", "text-running"], merged: ["已合并", "text-(--role-green)"], closed: ["已关闭", "text-text-secondary"] } as const;
const repository = (address: string) => address.replace(/^https?:\/\//, "").split("/").slice(0, 3).join("/").toLowerCase();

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
