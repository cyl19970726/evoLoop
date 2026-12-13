import type { TaskAttentionFollowUp } from "@evoloop/contracts";
import { currentNames } from "../../shared/actorNames";
import { todayText } from "../../shared/readerText";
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
  // A name the reader already knows by the label itself (the 统筹 duty reads 统筹) is said once.
  return name && name !== id && name !== label ? `${label} · ${name}` : label;
}

const graphemes = new Intl.Segmenter("zh-CN", { granularity: "grapheme" });

/** Progress may come after an introductory sentence or line. Clean the whole record before clipping IDs and links. */
function actionExcerpt(action: string): string {
  const text = todayText(action);
  let length = 0;
  for (const { index } of graphemes.segment(text)) {
    if (++length > 120) return text.slice(0, index).trimEnd() + "…";
  }
  return text;
}

export function TaskFollowUpSummary({ followUp, href, onOpen, checking }: {
  followUp: TaskAttentionFollowUp; href: string; onOpen(): void; checking?: boolean;
}) {
  const { updatedAt, nextCheckAt: next } = followUp;
  return <section data-task-follow-up-summary="" aria-label="本次跟进" className="-mt-3 flex min-w-0 flex-col gap-1 text-label text-text-secondary [overflow-wrap:anywhere]">
    <p className="m-0" data-follow-up-action="">
      <span className="font-medium text-foreground">最新跟进</span>{" "}
      <time className={pageMuted} dateTime={updatedAt}>{shortTime(updatedAt)}</time>
      {" · "}{actionExcerpt(followUp.actionTaken) || "详见跟进安排"}
    </p>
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
  </section>;
}
