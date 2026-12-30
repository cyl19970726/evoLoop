/**
 * 任务 (canvas boards 77 and 78): where the pull request of this Session has got to, what was found of each thing to try, and whose turn it is.
 * Nothing is pressed here to move it along. The step is the service's to say; what was seen is read from the Task.
 */
import { Check, ExternalLink, X } from "lucide-react";
import { Button, LoadingState } from "@evoloop/ui";
import type { OwnSession, OwnSessionWork, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import type { ConsumerObservation } from "@evoloop/contracts";
import { shortDay } from "../../../shared/day";
import { rowFor } from "../../../shared/team";
import { stepNames, workShown, type StepMark, type StepTone } from "../../../shared/work";
import { useLink, useResource, useResourceIf, useSpace, useZone } from "../../data/hooks";
import { Asks, useTaskAsks } from "../task/Asks";
import { conversationSessionOf, deliveryOf, standingOf, type Facts } from "../task/model";
import type { Mark } from "../task/results";
import { askedInChat, knownName, whoseTurn } from "../task/side";
import { triedOf } from "./tried";

const tones: Record<StepTone, { text: string; dot: string }> = {
  working: { text: "text-running", dot: "bg-running" }, yours: { text: "text-warning", dot: "bg-warning" },
  done: { text: "text-(--role-green)", dot: "bg-(--role-green)" }, idle: { text: "text-text-secondary", dot: "bg-idle" }, stopped: { text: "text-text-secondary", dot: "bg-destructive" },
};

function Dot({ mark, label }: { mark: StepMark; label: string }) {
  const ring = "flex size-[18px] flex-none items-center justify-center rounded-full border-[1.5px]";
  if (mark === "done") return <span role="img" aria-label={`${label}：完`} className={`${ring} border-(--role-green) text-(--role-green)`}><Check size={11} aria-hidden="true" /></span>;
  if (mark === "red") return <span role="img" aria-label={`${label}：没过`} className={`${ring} border-destructive bg-destructive text-background`}><X size={11} aria-hidden="true" /></span>;
  if (mark === "now") return <span role="img" aria-label={`${label}：在做`} className={`${ring} border-running`}><i className="size-[7px] rounded-full bg-running" /></span>;
  if (mark === "stop") return <span role="img" aria-label={`${label}：停在这`} className={`${ring} border-idle`}><i className="size-[7px] rounded-full bg-idle" /></span>;
  if (mark === "yours") return <span role="img" aria-label={`${label}：等你`} className={`${ring} border-warning`}><i className="size-[7px] rounded-full bg-warning" /></span>;
  return <span role="img" aria-label={`${label}：还没到`} className={`${ring} border-line-strong`} />;
}

function Seen({ mark }: { mark: Mark }) {
  if (mark === "passed") return <Dot mark="done" label="看过" />;
  if (mark === "failed") return <Dot mark="red" label="看过" />;
  return <span role="img" aria-label="还没试" className="flex size-[18px] flex-none rounded-full border-[1.5px] border-line-strong" />;
}

/** The steps at which nothing of what is there now has been handed in, or no one can say. */
const behind = new Set<OwnSessionWorkStep>(["checks_running", "checks_failed", "conflict", "leader"]);
/** The steps that come only once it is installed. */
const installed = new Set<OwnSessionWorkStep>(["owner_only", "to_use", "used_bad", "used"]);

export function Work({ own, work, port, openPreview, toChanges, open, onOpenTask, onOpenAgent }: {
  own: OwnSession; work: OwnSessionWork;
  /** Of a preview that is running, where there is one. */
  port: number | null; openPreview: (port: number) => void; toChanges: () => void; open: (url: string) => void;
  onOpenTask?: ((taskId: string) => void) | undefined; onOpenAgent?: ((memberId: string) => void) | undefined;
}) {
  const space = useSpace(), zone = useZone(), online = useLink().state === "online";
  const read = useResourceIf("task", work.taskId), detail: (Facts & { completion?: { liveUse?: { records: Array<{ actorId: string; usedAt: string }> } } | null }) | null = read.data ?? null;
  const members = useResource("team").data?.members ?? [], teamFile = useResource("teamFile").data;
  const name = (id: string) => knownName(id, space.actorId, members, teamFile);
  const tester = detail?.proposal?.consumer ?? null, who = tester ? name(tester) : null;
  const asks = useTaskAsks(work.taskId ?? "");
  // Once tried it waits for somebody. Who is asked for as the Task's own page asks, so that the two cannot name different people.
  const map = useResource("goalMap").data, decisions = useResource("decisions").data;
  const assignment = useResourceIf("taskAssignment", work.taskId).data?.assignment;
  const next = () => {
    if (work.step !== "to_merge" || !detail) return null;
    const sessionId = conversationSessionOf(assignment, detail.task.state);
    const seats = sessionId ? members.find(each => each.sessionId === sessionId)?.sessionIds ?? [sessionId] : null;
    const turn = whoseTurn(detail, space.actorId, standingOf(map, detail), id => map?.tasks.find(item => item.id === id)?.title,
      asks.state === "asked" ? "card" : seats && askedInChat(decisions, seats, detail.task.id, new Date(asks.now)) ? "chat" : null);
    // Waiting for another Task is not waiting for a person.
    return turn && !turn.taskId ? turn.who : null;
  };
  const view = workShown(work, who, detail ? detail.deliveries?.length ?? 0 : null, own.activity, next());

  const when = (at: string) => shortDay(at, zone);
  const newest = <T,>(items: readonly T[] | undefined, at: (item: T) => string) => items?.reduce<T | undefined>((best, item) => !best || at(item) >= at(best) ? item : best, undefined);
  // There is no 上线后 before it is installed: what was written after the merge and before that is still of the trial.
  const installedAt = installed.has(work.step) ? work.mergedAt : null;
  // Under 试 stands the trial of the version there is: not one of an earlier version, nor a look taken once it was installed.
  const current = detail ? deliveryOf(detail)?.id : undefined;
  const trial = newest<ConsumerObservation>(detail?.observations?.filter(item => item.deliveryId === current && !(installedAt && item.createdAt > installedAt)), item => item.createdAt);
  const used = newest(detail?.completion?.liveUse?.records, item => item.usedAt);
  const said = (actor: string | undefined, at: string | undefined) => at ? [actor ? name(actor) : null, when(at)].filter(Boolean).join("，") : "";
  const notes = ["PR", trial ? said(trial.observer, trial.createdAt) : view?.marks[1] === "now" ? who ?? "" : "",
    work.mergedAt ? `合并，${when(work.mergedAt)}` : "", used ? said(used.actorId, used.usedAt) : ""];

  // What each thing to try came to.
  const { rows, twice } = detail ? triedOf(detail, installedAt) : { rows: [], twice: false };

  const pr = own.pullRequest!;
  const member = tester ? rowFor(tester, members) : undefined;
  const watch = (work.step === "trying" || work.step === "to_use") && member && onOpenAgent;
  // Used, the Task is closed and there is nowhere left to say it was wrong.
  const wrong = work.step === "owner_only" && work.taskId && onOpenTask;
  // What was tried is of the delivery before, where what is there now has not been handed in.
  const before = behind.has(work.step) && rows.some(row => row.ofLast);

  return (
    <section aria-label="任务" className="@container flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <header className="border-b border-border px-4 pb-4 pt-3.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <div className="flex min-w-0 flex-auto items-baseline gap-3">
              <h2 className="min-w-0 text-body font-semibold wrap-anywhere">
                {work.taskId && onOpenTask ? <button type="button" className="text-left hover:underline" onClick={() => onOpenTask(work.taskId!)}>{detail?.task.title ?? own.title}</button>
                  : detail?.task.title ?? own.title}
              </h2>
              <button type="button" className="flex-none font-mono text-label text-text-secondary hover:underline" onClick={() => open(pr.url)}>PR #{pr.number}</button>
            </div>
            {view && <p role="status" className={`ml-auto flex min-w-0 items-center gap-1.5 text-small ${online ? tones[view.tone].text : "text-text-secondary"}`}>
              <i aria-hidden="true" className={`size-[7px] flex-none rounded-full ${online ? tones[view.tone].dot : "bg-idle"}`} />{online ? view.words : "离线"}
            </p>}
          </div>
          {view && work.step !== "not_registered" && <ol aria-label="走到哪" className="grid grid-cols-4 pt-4 @max-[280px]:grid-cols-1 @max-[280px]:gap-2">
            {view.marks.map((mark, at) => (
              <li key={stepNames[at]} className="relative flex min-w-0 flex-col items-center gap-1.5 text-center @max-[280px]:flex-row @max-[280px]:items-start @max-[280px]:text-left">
                {at > 0 && <i aria-hidden="true" className={`absolute right-[calc(50%+17px)] top-[9px] h-px w-[calc(100%-34px)] @max-[280px]:hidden ${mark ? "bg-(--role-green)" : "bg-line-strong"}`} />}
                <Dot mark={mark} label={stepNames[at]!} />
                <span className="text-small font-semibold">{stepNames[at]}</span>
                <span className={`min-h-[18px] max-w-full px-1 text-label wrap-anywhere @max-[280px]:min-w-0 @max-[280px]:flex-1 ${mark === "red" ? "text-destructive" : "text-text-secondary"}`}>{mark ? notes[at] : ""}</span>
              </li>
            ))}
          </ol>}
        </header>
        <div className="px-4 py-3">
          {work.why && <p className="select-text pb-3 text-small">{work.why}</p>}
          {work.step === "asks_owner" && asks.shown && <div className="pb-3">
            <Asks asks={asks} memberOf={sessionId => members.find(each => each.sessionIds.includes(sessionId))} onOpenAgent={memberId => onOpenAgent?.(memberId)} />
          </div>}
          {work.taskId && !detail && (read.error ? <p role="status" className="text-small">任务没读到</p> : <LoadingState lines={2} label="正在读任务" />)}
          {!!rows.length && <>
            {before && <p className="border-t border-border py-2 text-small">最近一次试出来的</p>}
            {twice && <div aria-hidden="true" className="flex justify-end gap-4 pb-1 text-label text-muted-foreground @max-[280px]:hidden"><span className="w-11 text-center">合并前</span><span className="w-11 text-center">上线后</span></div>}
            <ul aria-label="逐条">
              {rows.map(row => (
                <li key={row.key} className={`flex items-start gap-3 border-t border-border py-3 ${twice ? "@max-[280px]:flex-wrap" : ""}`}>
                  {!twice && <span className="pt-0.5"><Seen mark={row.marks[0]!} /></span>}
                  <span className={`min-w-0 flex-1 wrap-anywhere ${twice ? "@max-[280px]:basis-full" : ""}`}>
                    <span className="block select-text font-semibold">{row.how}</span>
                    {row.words && <span className={`block select-text whitespace-pre-wrap pt-0.5 text-small ${row.failed ? "text-destructive" : "text-text-secondary"}`}>{row.words}</span>}
                  </span>
                  {twice && row.marks.map((mark, at) => <span key={at} className="flex w-11 flex-none justify-center gap-1.5 pt-0.5 @max-[280px]:w-auto">
                    <span aria-hidden="true" className="hidden text-label text-muted-foreground @max-[280px]:inline">{at ? "上线后" : "合并前"}</span><Seen mark={mark} />
                  </span>)}
                </li>
              ))}
            </ul>
          </>}
          {/* The numbers are GitHub's, as the service last heard them. What can be read here of the branch holds what was never pushed and does not
              stand in for them: not known, nothing is said. */}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3 text-small">
            <button type="button" className="flex flex-none items-center gap-1.5 font-semibold hover:underline" onClick={() => open(pr.url)}>PR #{pr.number}<ExternalLink size={16} aria-hidden="true" /></button>
            {work.size && <>
              <span className="flex-none text-text-secondary">{work.size.files} 个文件</span>
              <span className="ml-auto flex-none font-mono text-label"><span className="text-(--role-green)">+{work.size.added}</span> <span className="text-destructive">−{work.size.removed}</span></span>
            </>}
            <button type="button" className={`flex-none text-text-secondary hover:text-foreground ${work.size ? "" : "ml-auto"}`} onClick={toChanges}>看改动</button>
          </p>
        </div>
      </div>
      {(watch || port !== null || wrong) && <div className="flex flex-none flex-wrap justify-end gap-2 border-t border-border px-4 py-3">
        {watch && <Button variant="secondary" size="compact" onClick={() => onOpenAgent!(member!.id)}>去看它试</Button>}
        {port !== null && <Button variant="secondary" size="compact" onClick={() => openPreview(port)}>打开网页</Button>}
        {wrong && <Button variant="secondary" size="compact" onClick={() => onOpenTask!(work.taskId!)}>我用着不对</Button>}
      </div>}
    </section>
  );
}
