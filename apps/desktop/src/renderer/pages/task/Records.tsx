/** 记录: what happened, in the order it happened. */
import type { LiveUseRecord, TaskRevision } from "@evoloop/contracts";
import { personsWords, toldByService, wordsOf, type Facts } from "./model";
import { UseRecord } from "./Use";
import { byHand, givenHistory, handoffSaid, putBack } from "../team/timeline";
import { useResource } from "../../data/hooks";

const result = { used: "试过，通过", failed: "试过，没通过", notUsed: "试过，还有没核到的" } as const;

/** One that passed with a condition not looked at does not read as though all had been. */
const triedAs = (record: NonNullable<Facts["observations"]>[number]) => {
  const unseen = record.result === "used" ? record.conditionReview?.results.filter(one => one.result === "notChecked").length : 0;
  return unseen ? `试过，有 ${unseen} 条没看成` : result[record.result];
};

/** What a wording did to the Task, by the one before it. Null: it is told elsewhere (办完了). */
const written = (item: TaskRevision, before: TaskRevision | undefined): string | null =>
  item.state === "done" && before?.state !== "done" ? null : item.state === "cancelled" ? "取消了"
    : !before ? "写下任务" : before.state === "todo" && item.state === "in_progress" ? "开工" : putBack(item.state, before.state) ?? "改了任务";

/** What a line of a wording says. A reason the service wrote says what was done, so it stands for that and is not said again under it. */
function wording(item: Pick<TaskRevision, "actorId" | "reason">, what: string, name: (id: string) => string) {
  const told = what === "取消了" ? null : toldByService(item.reason);
  // A schedule writes under an identifier of its own.
  return { who: item.actorId.startsWith("schedule:") ? "日程" : name(item.actorId), what: told ?? what, why: told ? "" : personsWords(item.reason) };
}

export function Records({ detail, revisions, unread, name, day }: { detail: Facts; revisions: readonly TaskRevision[] | null; /** The wordings could not be read; not so while they are being read. */ unread: boolean;
  name: (id: string) => string; day: (at: string) => string }) {
  // Who it was handed to and who took it back, by hand or to a Session, in the words 协作 has for them.
  const handoffs = useResource("taskHandoffs", detail.task.id).data?.items ?? [], seats = useResource("taskAssignmentHistory", detail.task.id);
  const short = unread || !seats.data && seats.freshness !== "checking" || !!seats.data?.nextCursor;
  const lines: Array<{ id: string; at: string; use?: LiveUseRecord; who?: string; what?: string; why?: string }> = [
    // Every wording when they are read; until then the current one, which is in the detail.
    ...revisions?.length ? revisions.flatMap((item, index) => {
      const what = written(item, revisions[index - 1]);
      return what ? [{ id: item.id, at: item.createdAt, ...wording(item, what, name) }] : [];
    }) : [{ id: detail.revision.id, at: detail.revision.createdAt, ...wording(detail.revision, "改成现在这样", name) }],
    // Handed back by hand, the steps of that say it; the words that came with it stand under the one that looked at it.
    ...(detail.deliveries ?? []).filter(item => !byHand(handoffs, item.id)).map(item => ({ id: item.id, at: item.createdAt, who: name(item.actorId), what: item.technicalResult === "passed" ? "交付了" : "交付了，检查没过", why: item.technicalEvidence })),
    ...(detail.observations ?? []).map(item => ({ id: item.id, at: item.createdAt, who: name(item.observer), what: triedAs(item), why: wordsOf(item) })),
    ...(detail.closures ?? []).map(item => ({ id: item.id, at: item.createdAt, who: name(item.actorId), what: "办完了", why: item.reason })),
    ...handoffs.map(step => { const [who, what] = handoffSaid[step.state](step, name), came = step.state === "reviewed" ? detail.deliveries?.find(item => item.id === step.deliveryId) : undefined;
      return { id: `handoff ${step.version}`, at: step.at, who, what, why: came?.technicalEvidence }; }),
    ...givenHistory(seats.data?.items ?? [], name).map(item => ({ id: item.key, at: item.at, who: item.by, what: item.did, why: item.why })),
    ...(detail.completion?.liveUse?.records ?? []).map(item => ({ id: item.id, at: item.createdAt, use: item })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <>
    {short && <p role="status" title="有些记录还没读到" className="flex items-center gap-1.5 pb-2 text-label"><span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-warning" />记录不全</p>}
    <ol aria-label="记录" className="flex flex-col">
      {lines.map(line => line.use ? <li key={line.id} className="border-t border-border py-3 first:border-t-0"><UseRecord record={line.use} name={name} day={day} /></li> : (
        <li key={line.id} className="flex flex-col gap-1 border-t border-border py-3 first:border-t-0">
          <span className="flex items-baseline gap-2"><b className="font-semibold">{line.who}</b><span>{line.what}</span><span className="ml-auto flex-none text-label text-muted-foreground">{day(line.at)}</span></span>
          {line.why && <p className="select-text whitespace-pre-wrap text-text-secondary">{line.why}</p>}
        </li>
      ))}
    </ol>
    </>
  );
}
