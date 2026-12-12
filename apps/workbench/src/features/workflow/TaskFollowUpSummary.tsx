import type { TaskAttentionFollowUp } from "@evoloop/contracts";
import { currentNames } from "../../shared/actorNames";
import { firstReportSentence } from "../../shared/readerText";
import { waitingKindLabel } from "../../shared/taskTiming";
import { pageLink, pageMuted } from "../../shared/ui/pageBlocks";
import { shortTime } from "./taskReadingPresentation";

/** The follow-up's own waiting party, independent of the person responsible for the current stage. */
export function followUpParty(waiting: TaskAttentionFollowUp["waitingOn"]): string {
  if (!waiting) return "未指定";
  const { kind, id } = waiting;
  const label = kind === "leader" ? "统筹" : waitingKindLabel[kind];
  if (kind === "task" || kind === "unknown" || !id) return label;
  const names = currentNames();
  const name = (kind === "session" && names.sessionLabels.get(id.replace(/^owned:/, ""))) || names.labels.get(id);
  return name && name !== id ? `${label} · ${name}` : label;
}

/** Only the first sentence belongs here. The explicit link opens the complete record and its history. */
export function TaskFollowUpSummary({ followUp, href, onOpen, checking }: {
  followUp: TaskAttentionFollowUp; href: string; onOpen(): void; checking?: boolean;
}) {
  const sentence = firstReportSentence(followUp.actionTaken.trim().split(/\r?\n/u, 1)[0]);
  const letters = Array.from(sentence);
  const action = letters.length > 80 ? letters.slice(0, 80).join("") + "…" : sentence;
  const next = followUp.nextCheckAt;
  return <section data-task-follow-up-summary="" aria-label="本次跟进" className="-mt-3 flex min-w-0 flex-col gap-1 text-label text-text-secondary [overflow-wrap:anywhere]">
    <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <span><span className={pageMuted}>等待方</span> {followUpParty(followUp.waitingOn)}</span>
      <span><span className={pageMuted}>下次复查</span> {next ? <time dateTime={next}>{shortTime(next)}</time> : "未定"}</span>
      <a className={pageLink} href={href} onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen();
      }}>查看跟进安排</a>
      {checking && <span role="status" className={pageMuted}>正在核对跟进安排…</span>}
    </div>
    <p className="m-0" data-follow-up-action=""><span className={pageMuted}>最近动作</span> {action || "详见跟进安排"}</p>
  </section>;
}
