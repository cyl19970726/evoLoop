/**
 * 任务 (canvas boards 77 and 78): where the pull request of this Session has got to, what was found of each thing to try, and whose turn it is.
 * Nothing is pressed here to move it along. The step is the service's to say; what was seen is read from the Task.
 */
import { Check, ExternalLink, X } from "lucide-react";
import { Button } from "@evoloop/ui";
import type { OwnSession, OwnSessionWork, OwnSessionWorkStep } from "@evoloop/contracts/own-sessions";
import { acceptanceConditions, type ConsumerObservation } from "@evoloop/contracts";
import { dayOf, shortDay } from "../../../shared/day";
import { stepNames, workShown, type StepMark, type StepTone } from "../../../shared/work";
import { useLink, useResource, useResourceIf, useSpace, useZone } from "../../data/hooks";
import { Asks, useTaskAsks } from "../task/Asks";
import { deliveryOf, itemsOf, type Facts } from "../task/model";
import { resultsOf, type Mark } from "../task/results";
import { knownName } from "../task/side";
import { useSteadyRead } from "./steady";

const tones: Record<StepTone, { text: string; dot: string }> = {
  working: { text: "text-running", dot: "bg-running" }, yours: { text: "text-warning", dot: "bg-warning" },
  done: { text: "text-(--role-green)", dot: "bg-(--role-green)" }, idle: { text: "text-text-secondary", dot: "bg-idle" },
};

function Dot({ mark, label }: { mark: StepMark; label: string }) {
  const ring = "flex size-[18px] flex-none items-center justify-center rounded-full border-[1.5px]";
  if (mark === "done") return <span role="img" aria-label={`${label}：完`} className={`${ring} border-(--role-green) text-(--role-green)`}><Check size={11} aria-hidden="true" /></span>;
  if (mark === "red") return <span role="img" aria-label={`${label}：没过`} className={`${ring} border-destructive bg-destructive text-background`}><X size={11} aria-hidden="true" /></span>;
  if (mark === "now") return <span role="img" aria-label={`${label}：在做`} className={`${ring} border-running`}><i className="size-[7px] rounded-full bg-running" /></span>;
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
  const members = useResource("team").data?.members ?? [];
  const name = (id: string) => knownName(id, space.actorId, members);
  const tester = detail?.proposal?.consumer ?? null, who = tester ? name(tester) : null;
  const view = workShown(work, who, detail ? detail.deliveries?.length ?? 0 : null, own.activity);
  const branch = useSteadyRead("scene.changes", { range: "branch" }).data;
  const asks = useTaskAsks(work.taskId ?? "");

  const when = (at: string) => dayOf(at, zone) === dayOf(new Date(), zone)
    ? new Date(at).toLocaleTimeString("zh-CN", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : shortDay(at, zone);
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

  // What each thing to try came to: before the merge, and after it where somebody has looked since.
  const items = detail ? itemsOf(detail) : [], lines = detail ? acceptanceConditions(detail.revision.acceptance) : [];
  // A record keeps of a condition its whole line, as the service wrote it: matched by that, not by the short 怎么试 shown here.
  const conditions = lines.length ? lines : items.map(item => item.how);
  const records = detail?.observations ?? [];
  const later = installedAt ? records.filter(item => item.createdAt > installedAt) : [];
  const stages = !detail ? [] : (later.length ? [records.filter(item => item.createdAt <= installedAt!), later] : [records]).map(observations => {
    const results = resultsOf({ ...detail, observations }, conditions);
    return { results, standing: results.columns.findIndex(column => column.current) };
  });
  const rows = items.map((item, index) => {
    const marks = stages.map(({ results, standing }): Mark => standing < 0 ? "untried" : results.rows[index]!.cells[standing] ?? "untried");
    const last = stages.map(({ results, standing }) => ({ seen: results.rows[index]!.seen, standing })).findLast(stage => stage.seen);
    const failed = marks.includes("failed"), earlier = !!last && last.seen!.column !== last.standing;
    const words = last ? `${earlier ? "前一版：" : ""}${last.seen!.words}` : item.expect ? `应该看到：${item.expect}` : "";
    return { key: index, how: item.how, marks, words, failed, ofLast: !!last && !earlier };
  }).sort((a, b) => Number(b.failed) - Number(a.failed));

  const pr = own.pullRequest!;
  // What is read here is the branch against where it left the main line: merged, that is nothing at all, and cut short, it is not the whole.
  const counted = branch && !branch.unavailable && !branch.truncated && !work.mergedAt && pr.state !== "merged" ? branch.files : null;
  const sum = counted ? counted.reduce((all, file) => ({ added: all.added + file.added, removed: all.removed + file.removed }), { added: 0, removed: 0 }) : null;
  const member = tester ? members.find(each => each.roleId === tester || each.sessionIds.includes(tester)) : undefined;
  const watch = (work.step === "trying" || work.step === "to_use") && member && onOpenAgent;
  // Used, the Task is closed and there is nowhere left to say it was wrong.
  const wrong = work.step === "owner_only" && work.taskId && onOpenTask;
  // What was tried is of the delivery before, where what is there now has not been handed in.
  const before = behind.has(work.step) && rows.some(row => row.ofLast);

  return (
    <section aria-label="任务" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <header className="border-b border-border px-5 pb-4 pt-3.5">
          <div className="flex min-w-0 items-baseline gap-3">
            <h2 className="min-w-0 truncate text-body font-semibold">
              {work.taskId && onOpenTask ? <button type="button" className="max-w-full truncate hover:underline" onClick={() => onOpenTask(work.taskId!)}>{detail?.task.title ?? own.title}</button>
                : detail?.task.title ?? own.title}
            </h2>
            <button type="button" className="flex-none font-mono text-label text-text-secondary hover:underline" onClick={() => open(pr.url)}>PR #{pr.number}</button>
            {view && <p role="status" className={`ml-auto flex flex-none items-center gap-1.5 text-small ${online ? tones[view.tone].text : "text-text-secondary"}`}>
              <i aria-hidden="true" className={`size-[7px] rounded-full ${online ? tones[view.tone].dot : "bg-idle"}`} />{online ? view.words : "离线，没读到最新的"}
            </p>}
          </div>
          {view && work.step !== "not_registered" && <ol aria-label="走到哪" className="grid grid-cols-4 pt-4">
            {view.marks.map((mark, at) => (
              <li key={stepNames[at]} className="relative flex min-w-0 flex-col items-center gap-1.5 text-center">
                {at > 0 && <i aria-hidden="true" className={`absolute right-[calc(50%+17px)] top-[9px] h-px w-[calc(100%-34px)] ${mark ? "bg-(--role-green)" : "bg-line-strong"}`} />}
                <Dot mark={mark} label={stepNames[at]!} />
                <span className="text-small font-semibold">{stepNames[at]}</span>
                <span className={`min-h-[18px] max-w-full truncate px-1 text-label ${mark === "red" ? "text-destructive" : "text-text-secondary"}`}>{mark ? notes[at] : ""}</span>
              </li>
            ))}
          </ol>}
        </header>
        <div className="px-5 py-3">
          {work.why && <p className="select-text pb-3 text-small">{work.why}</p>}
          {work.step === "asks_owner" && asks.shown && <div className="pb-3">
            <Asks asks={asks} memberOf={sessionId => members.find(each => each.sessionIds.includes(sessionId))} onOpenAgent={memberId => onOpenAgent?.(memberId)} />
          </div>}
          {work.taskId && !detail && <p role="status" className="text-small text-text-secondary">{read.error ? "任务没读到" : "任务还没读到"}</p>}
          {!!rows.length && <>
            {before && <p className="border-t border-border py-2 text-small text-text-secondary">上次交付试出来的</p>}
            {stages.length > 1 && <div aria-hidden="true" className="flex justify-end gap-4 pb-1 text-label text-muted-foreground"><span className="w-11 text-center">合并前</span><span className="w-11 text-center">上线后</span></div>}
            <ul aria-label="逐条">
              {rows.map(row => (
                <li key={row.key} className="flex items-start gap-3 border-t border-border py-3">
                  {stages.length === 1 && <span className="pt-0.5"><Seen mark={row.marks[0]!} /></span>}
                  <span className="min-w-0 flex-1">
                    <span className="block select-text font-semibold">{row.how}</span>
                    {row.words && <span className={`block select-text whitespace-pre-wrap pt-0.5 text-small ${row.failed ? "text-destructive" : "text-text-secondary"}`}>{row.words}</span>}
                  </span>
                  {stages.length > 1 && row.marks.map((mark, at) => <span key={at} className="flex w-11 flex-none justify-center pt-0.5"><Seen mark={mark} /></span>)}
                </li>
              ))}
            </ul>
          </>}
          <p className="flex items-center gap-3 border-t border-border pt-3 text-small">
            <button type="button" className="flex flex-none items-center gap-1.5 font-semibold hover:underline" onClick={() => open(pr.url)}>PR #{pr.number}<ExternalLink size={12} aria-hidden="true" /></button>
            {counted && <span className="flex-none text-text-secondary">{counted.length} 个文件</span>}
            {sum && <span className="ml-auto flex-none font-mono text-label"><span className="text-(--role-green)">+{sum.added}</span> <span className="text-destructive">−{sum.removed}</span></span>}
            <button type="button" className={`flex-none text-text-secondary hover:text-foreground ${sum ? "" : "ml-auto"}`} onClick={toChanges}>看改动</button>
          </p>
        </div>
      </div>
      {(watch || port !== null || wrong) && <div className="flex flex-none justify-end gap-2 border-t border-border px-5 py-3">
        {watch && <Button variant="secondary" size="compact" onClick={() => onOpenAgent!(member!.id)}>去看它试</Button>}
        {port !== null && <Button variant="secondary" size="compact" onClick={() => openPreview(port)}>打开网页</Button>}
        {wrong && <Button variant="secondary" size="compact" onClick={() => onOpenTask!(work.taskId!)}>我用着不对</Button>}
      </div>}
    </section>
  );
}
