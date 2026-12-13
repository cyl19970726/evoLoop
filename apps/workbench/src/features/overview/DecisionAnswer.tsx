import { useEffect, useId, useRef, useState } from "react";
import { hasDecisionAuthority } from "@evoloop/contracts";
import type { DecisionItem } from "@evoloop/contracts/decision-requests";
import { Button, Icon, cn, toneColor } from "@evoloop/ui";
import { dutyName, plainNames } from "../../shared/actorNames";
import { useCommand, type MutationContext } from "../../shared/command";
import { decisionRequestAnchor } from "../../shared/decisionRequestLink";
import { date } from "../../shared/ui/shared";
import { MarkdownBody } from "../../shared/ui/MarkdownBody";
import { DecisionEvidence } from "./decisionEvidence";
import { splitAdvice, suggestedAnswer } from "./todayWork";

export type InlineDecision = Extract<DecisionItem, { kind: "decision_request" }>;

const label = "text-label text-muted-foreground";
const field = "min-w-0 rounded-md border border-border bg-field px-2.5 py-2 text-label text-foreground outline-none focus-visible:shadow-[var(--focus-ring)]";

export default function DecisionAnswer({ context, item, targeted, answered, readFailed, busyReading, onAnswered, onReread }: {
  context: MutationContext;
  item: InlineDecision;
  targeted: boolean;
  answered: string | undefined;
  onAnswered(answer: string): void;
  readFailed: boolean;
  busyReading: boolean;
  onReread(): void;
}) {
  const panel = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const receipt = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(targeted);
  const [selection, setSelection] = useState("");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState("");
  const { facts, advice } = splitAdvice(item.readerBrief?.facts ?? [], item.detail);
  const suggestion = suggestedAnswer(advice, item.options);
  const question = plainNames(item.readerBrief?.question ?? "决定问题待发起人补充");
  const command = useCommand(context, String(item.version), { onStale: onReread });
  const writable = hasDecisionAuthority(context.principal, context.projectId, "task");
  const disabled = !writable || context.blocked || readFailed || command.busy || command.unconfirmed || command.stale || command.baselineChanged;
  const asker = dutyName(item.proposedBy, context.principal.actorId) ?? "未登记名称的身份";

  useEffect(() => {
    if (!targeted) return;
    setOpen(true);
    const frame = requestAnimationFrame(() => {
      trigger.current?.closest("article")?.scrollIntoView({ block: "start" });
      trigger.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [targeted]);

  useEffect(() => { receipt.current?.focus({ preventScroll: true }); }, [answered]);

  function answer(value: string) {
    const valid = item.options.length ? item.options.includes(value) : !!value.trim();
    if (!valid) {
      setProblem(item.options.length ? "先选一个" : "先填写答复");
      return;
    }
    setProblem("");
    void command.submit(version => ({
      type: "decision.request.answer",
      requestId: item.id,
      expectedVersion: Number(version),
      answer: value,
      // The existing command needs a nonempty reason. A blank field records the absence of a reason.
      reason: reason.trim() || "未填写理由",
    }), () => onAnswered(value.trim()));
  }

  return <article id={decisionRequestAnchor(item.id)} data-daily-decision={item.id}
    className="min-w-0 scroll-mt-16 border-t border-border first:border-t-0 [overflow-wrap:anywhere]">
    {answered !== undefined ? <div className="flex min-w-0 flex-col gap-1 py-3">
      <h3 className="m-0 text-figure font-medium">{question}</h3>
      <p ref={receipt} tabIndex={-1} className="m-0 text-label text-text-secondary" role="status">已答复：{answered}</p>
    </div> : <>
      <div className="flex min-w-0 items-start gap-2 py-2 compact:gap-4">
        <h3 className="m-0 min-w-0 flex-1">
          <Button ref={trigger} variant="row" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(value => !value)}
            className="min-w-0 items-start gap-2 py-1.5 compact:gap-3">
            <Icon name="chevron-right" size={16} className={cn("mt-0.5 shrink-0 text-muted-foreground", open && "rotate-90")} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-figure font-semibold text-foreground">{question}</span>
              {advice && <span data-daily-advice="" className="text-label font-normal" style={{ color: toneColor("waiting") }}>建议：{plainNames(advice)}</span>}
            </span>
          </Button>
        </h3>
        {suggestion !== null && writable && <Button size="compact" className="mt-1 border border-primary text-primary" disabled={disabled} onClick={() => answer(suggestion)}>按建议</Button>}
      </div>
      <div id={panel} hidden={!open}>
        {open && <div className="flex min-w-0 flex-col gap-2.5 pb-3 pt-1 compact:pl-7">
          {facts.length > 0 && <div>
            <p className={cn(label, "m-0")}>要点</p>
            <ul className="m-0 list-disc space-y-0.5 ps-4 text-label text-text-secondary">{facts.map((fact, index) => <li key={index}>{plainNames(fact)}</li>)}</ul>
          </div>}
          <details className="group">
            <summary className="w-fit cursor-pointer text-label text-primary hover:underline">
              <span className="group-open:hidden">看完整说明</span><span className="hidden group-open:inline">收起完整说明</span>
            </summary>
            <div className="mt-2 min-w-0 rounded-md border border-border bg-field p-2.5">
              <MarkdownBody source={item.detail} projectId={context.projectId} identity={item.id} topHeading={4} linkify className="text-label" />
              <p className={cn(label, "mb-0 mt-1")}>{asker}于 <time dateTime={item.at}>{date(item.at)}</time> 提出 · 来源与完整标识：{item.id}</p>
            </div>
          </details>
          <DecisionEvidence projectId={context.projectId} taskId={item.taskId} source={item.detail} />
          {writable && <form data-decision-answer="" noValidate onSubmit={event => { event.preventDefault(); answer(selection); }} className="flex min-w-0 flex-col gap-2">
            <div role="group" aria-label="你的决定" className="flex min-w-0 flex-col gap-1">
              <span className={label}>你的决定</span>
              {item.options.length > 0 ? <div className="flex min-w-0 flex-wrap gap-2">
                {[...new Set(item.options)].map(option => <Button key={option} size="compact" aria-pressed={option === selection}
                  variant={option === selection ? "primary" : "secondary"} disabled={command.busy || command.unconfirmed}
                  className="h-auto min-h-(--control-height-compact) max-w-full whitespace-normal py-1 text-left"
                  onClick={() => { setSelection(option); setProblem(""); }}>{option}{option === suggestion && <span className="text-caption text-primary">建议</span>}</Button>)}
              </div> : <textarea aria-label="你的决定" value={selection} maxLength={4000} rows={2} className={field}
                disabled={command.busy || command.unconfirmed} onChange={event => { setSelection(event.target.value); setProblem(""); }} />}
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <input aria-label="理由（选填）" placeholder="补一句理由，可不填" value={reason} maxLength={4000}
                disabled={command.busy || command.unconfirmed} className={cn(field, "flex-1")} onChange={event => setReason(event.target.value)} />
              <Button type="submit" size="compact" disabled={disabled}>答复</Button>
            </div>
            {problem && <p className="m-0 text-label text-destructive" role="alert">{problem}</p>}
          </form>}
        </div>}
      </div>
      {command.outcome && !command.outcome.applied && <p className="m-0 pb-2 text-label text-destructive compact:pl-7" role="alert">{command.outcome.message}</p>}
      {readFailed && <div className={cn(label, "flex flex-wrap items-center gap-x-2 pb-2 compact:pl-7")}>
        <span role="status">暂未读到当前请求，已保留你的输入。</span>
        <Button variant="link" disabled={busyReading} onClick={onReread}>重试读取请求</Button>
      </div>}
      {!readFailed && command.awaitingReread && <p className={cn(label, "m-0 pb-2 compact:pl-7")}>正在核对请求的新版本，已保留你的输入。</p>}
      {!readFailed && command.baselineChanged && !command.awaitingReread && <Button variant="link" className="mb-2 compact:ml-7"
        onClick={() => { command.rebase(); setOpen(true); }}>查看新版并继续答复</Button>}
      {command.unconfirmed && <Button variant="link" className="mb-2 compact:ml-7" disabled={command.checking}
        onClick={() => void command.readBack()}>核对原操作</Button>}
    </>}
  </article>;
}
