// One decision request as a card (对话与确认 drawing of 2026-12-15, boards Main, TodayStates, ChatAsk, PhoneToday, PhoneChat): who asks,
// one question, its facts (标签：值 as tiles), the options as buttons with their number key (the advised one is the main button), and
// 加一句话 for a reason. The same card is on 今天 and pinned above the composer of the agent that asked.
//
// Its states (TodayStates): new (fades in once), keyboard focus (J / K, a focus ring that moves), answered (5 seconds to undo; nothing is
// sent in those 5 seconds), sending (the chosen button says 正在告诉它…, the rest fade), done (one line), failed (buttons back, the reason
// under them), and answered elsewhere (one line, no error: the first answer counts). With 减少动态效果 every change is a plain switch.
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { hasDecisionAuthority } from "@evoloop/contracts";
import type { DecisionItem } from "@evoloop/contracts/decision-requests";
import { Button, Icon, cn, toneColor, type IconName } from "@evoloop/ui";
import { dutyName, plainNames } from "../actorNames";
import { useCommand, type MutationContext } from "../command";
import { decisionRequestAnchor } from "../decisionRequestLink";
import { agoText, shortTime } from "../shanghaiTime";
import { date } from "../ui/shared";
import { MarkdownBody } from "../ui/MarkdownBody";
import { DecisionEvidence } from "./DecisionEvidence";
import { labelledFacts, splitAdvice, suggestedAnswer } from "./advice";

export type InlineDecision = Extract<DecisionItem, { kind: "decision_request" }>;
export const UNDO_MS = 5000;

const label = "text-label text-muted-foreground";
const field = "min-w-0 rounded-md border border-border bg-field px-2.5 py-2 text-label text-foreground outline-none focus-visible:shadow-[var(--focus-ring)]";
const kbd = "ml-1.5 inline-grid min-w-[18px] place-items-center rounded-sm border border-current/30 px-1 text-caption font-normal tabular-nums opacity-80 max-compact:hidden";

function tileIcon(name: string): IconName {
  if (/对象|谁|账号|群|人/u.test(name)) return "person";
  if (/金额|钱|花|费用|价/u.test(name)) return "receipt";
  if (/撤回|撤销|回退/u.test(name)) return "replay";
  if (/时间|到期|期限|几点/u.test(name)) return "clock";
  if (/影响|风险/u.test(name)) return "warning";
  return "tag";
}

export interface DecisionCardProps {
  context: MutationContext;
  item: InlineDecision;
  /** Where it is read: 今天 (a card in the list) or the agent's conversation (pinned above the composer). */
  place: "today" | "chat";
  /** Answered from this page: the card is one line. */
  answered: string | undefined;
  /** Left the open list after this reader answered it: someone answered first (another tab, the phone, the Mac menu). */
  elsewhere?: boolean;
  onAnswered(answer: string): void;
  /** The reader picked an answer: the page keeps the card even if the request leaves the list while it is being sent. */
  onTouched?(): void;
  readFailed: boolean;
  busyReading: boolean;
  onReread(): void;
  targeted?: boolean;
  /** Arrived after the first reading: it fades in once. */
  fresh?: boolean;
  /** 看上下文 on 今天: the conversation of the agent that asked (step 1 opens the page; the exact place needs the service). */
  contextHref?: string | null;
  /** 也在今天页 in the conversation. */
  todayHref?: string;
}

type Phase = { kind: "idle" } | { kind: "undo"; answer: string; until: number } | { kind: "sending"; answer: string };

export function DecisionCard({ context, item, place, answered, elsewhere, onAnswered, onTouched, readFailed, busyReading, onReread, targeted, fresh,
  contextHref, todayHref }: DecisionCardProps) {
  const panel = useId();
  const root = useRef<HTMLElement>(null);
  const receipt = useRef<HTMLParagraphElement>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [arriving, setArriving] = useState(!!fresh);
  const [reasonOpen, setReasonOpen] = useState(false);
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState("");
  const { facts, advice } = splitAdvice(item.readerBrief?.facts ?? [], item.detail);
  const { tiles, lines } = labelledFacts(facts);
  const options = [...new Set(item.options)];
  const suggestion = suggestedAnswer(advice, item.options);
  const question = plainNames(item.readerBrief?.question ?? "决定问题待发起人补充");
  const command = useCommand(context, String(item.version), { onStale: onReread });
  const writable = hasDecisionAuthority(context.principal, context.projectId, "task");
  const locked = !writable || context.blocked || readFailed || command.busy || command.unconfirmed || command.stale || command.baselineChanged;
  const asker = dutyName(item.proposedBy, context.principal.actorId) ?? "未登记名称的身份";
  const waited = Date.now() - Date.parse(item.at);
  const sendRef = useRef<(answer: string) => void>(() => {});
  const doneAt = useRef<string | null>(null);
  if (answered !== undefined && doneAt.current === null) doneAt.current = new Date().toISOString();

  useEffect(() => {
    if (!targeted) return;
    const frame = requestAnimationFrame(() => { root.current?.scrollIntoView({ block: "start" }); root.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [targeted]);
  useEffect(() => { if (answered !== undefined || elsewhere) receipt.current?.focus({ preventScroll: true }); }, [answered, elsewhere]);

  function send(value: string) {
    setPhase({ kind: "sending", answer: value });
    void command.submit(version => ({
      type: "decision.request.answer", requestId: item.id, expectedVersion: Number(version), answer: value,
      // The existing command needs a nonempty reason. A blank field records the absence of a reason.
      reason: reason.trim() || "未填写理由",
    }), () => onAnswered(value.trim())).then(applied => {
      // Not applied: the buttons come back with the reason under them, and the request is read again — if it was answered elsewhere first,
      // it has left the list and the card says so instead of an error.
      if (!applied) { setPhase({ kind: "idle" }); onReread(); }
    });
  }
  sendRef.current = send;

  // The undo window: nothing is sent until it ends. Leaving the page inside it sends the answer then, as chosen.
  const pending = phase.kind === "undo" ? phase : null;
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => sendRef.current(pending.answer), Math.max(0, pending.until - Date.now()));
    return () => clearTimeout(timer);
  }, [pending]);
  const flush = useRef<string | null>(null);
  flush.current = pending?.answer ?? null;
  useEffect(() => () => { if (flush.current !== null) sendRef.current(flush.current); }, []);

  function choose(value: string) {
    if (locked || phase.kind !== "idle") return;
    const valid = options.length ? options.includes(value) : !!value.trim();
    if (!valid) { setProblem(options.length ? "先选一个" : "先写下你的决定"); return; }
    setProblem("");
    onTouched?.();
    setPhase({ kind: "undo", answer: value.trim(), until: Date.now() + UNDO_MS });
  }
  function undo() { setPhase({ kind: "idle" }); requestAnimationFrame(() => root.current?.focus({ preventScroll: true })); }

  function onKey(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable=true]");
    if (typing) return;
    if (event.key === "Escape" && phase.kind === "undo") { event.preventDefault(); undo(); return; }
    const number = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
    if (number && options[number - 1] !== undefined && phase.kind === "idle") { event.preventDefault(); choose(options[number - 1]!); }
  }

  const frame = cn("min-w-0 scroll-mt-16 rounded-lg border outline-none transition-[border-color,box-shadow] duration-(--duration-fast) [overflow-wrap:anywhere]",
    "focus-visible:border-primary focus-visible:shadow-[var(--focus-ring)]", arriving && "card-arrive");
  const common = { id: decisionRequestAnchor(item.id), "data-daily-decision": item.id, "data-decision-card": "", tabIndex: -1, ref: root,
    onAnimationEnd: () => setArriving(false), onKeyDown: onKey } as const;

  // Done here, or answered elsewhere first: one line (TodayStates 6 and 别处已经答了).
  if (answered !== undefined || elsewhere) return <article {...common} data-decision-state={elsewhere && answered === undefined ? "elsewhere" : "done"}
    className={cn(frame, "card-arrive flex items-center gap-2.5 border-border bg-raised px-4 py-3")}>
    <Icon name="check" size={16} className="shrink-0 text-success" />
    <span className="min-w-0 flex-1 truncate text-small text-text-secondary">{question}</span>
    <p ref={receipt} tabIndex={-1} role="status" className="m-0 shrink-0 text-small font-medium text-foreground outline-none">
      {answered !== undefined ? <>已答复：{answered} · {shortTime(doneAt.current)}</> : "这件已经在别处答过了，先到的答案算数"}
    </p>
  </article>;

  const chosen = phase.kind === "idle" ? null : phase.answer;
  const optionButtons = options.map((option, index) => {
    const main = option === suggestion;
    const isChosen = option === chosen;
    return <Button key={option} data-decision-option={index + 1} variant={main ? "primary" : "secondary"}
      aria-keyshortcuts={index < 9 ? String(index + 1) : undefined} disabled={locked || phase.kind !== "idle"}
      className={cn("h-auto min-h-(--control-height-compact) max-w-full whitespace-normal py-1.5 text-left transition-opacity duration-(--duration-fast)",
        main && "bg-warning text-background hover:bg-warning/90 active:bg-warning/80",
        phase.kind === "sending" && !isChosen && "opacity-35", phase.kind === "sending" && isChosen && "disabled:opacity-100",
        // 390: the advised option is one full-width 48px row; the others share the next row (PhoneToday, PhoneChat).
        "max-compact:min-h-12 max-compact:justify-center max-compact:text-body", main ? "max-compact:col-span-2" : "")}
      onClick={() => choose(option)}>
      {phase.kind === "sending" && isChosen ? "正在告诉它…" : option}
      {!(phase.kind === "sending" && isChosen) && index < 9 && <kbd aria-hidden="true" className={kbd}>{index + 1}</kbd>}
    </Button>;
  });

  const head = place === "chat"
    ? <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-semibold tone-chip" style={{ "--tone": toneColor("waiting") } as React.CSSProperties}>
        <Icon name="shield" size={12} />等你点头</span>
      <h3 className="m-0 min-w-0 flex-1 text-figure font-semibold text-foreground">{question}</h3>
    </div>
    : <>
      <div className="flex min-w-0 items-center gap-2 text-label text-text-secondary">
        <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-md tone-tile" style={{ "--tone": toneColor("running") } as React.CSSProperties}><Icon name="message" size={13} /></span>
        <span className="font-medium text-foreground">{asker}</span>
        {Number.isFinite(waited) && waited > 60_000 && <span>已等 {agoText(waited).replace(/前$/u, "")}</span>}
      </div>
      <h3 className="m-0 text-heading font-semibold text-foreground">{question}</h3>
    </>;

  return <article {...common} data-decision-state={phase.kind} aria-describedby={problem || command.outcome ? `${panel}-note` : undefined}
    className={cn(frame, "flex flex-col", place === "chat" ? "gap-2.5 px-4 py-3" : "gap-3 px-5 py-4 max-compact:px-4", place === "chat" ? "border-warning/40 bg-raised tone-wash" : "border-border bg-raised")}
    style={place === "chat" ? { "--tone": toneColor("waiting") } as React.CSSProperties : undefined}>
    {head}
    {/* In the conversation the card sits above the composer, so its facts are one line (ChatAsk); on 今天 they are tiles. */}
    {place === "chat" && tiles.length + lines.length > 0 && <p className="m-0 text-small text-text-secondary" data-decision-facts="">
      {tiles.map((tile, index) => <span key={tile.label}>{index > 0 && " · "}<span className="text-muted-foreground">{tile.label}：</span><span className="font-medium text-foreground">{plainNames(tile.value)}</span></span>)}
      {lines.length > 0 && <>{tiles.length > 0 && " · "}{lines.map(line => plainNames(line)).join("；")}</>}
    </p>}
    {place === "today" && tiles.length > 0 && <dl className="m-0 grid min-w-0 grid-cols-1 gap-2 compact:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]" data-decision-facts="">
      {tiles.map(tile => <div key={tile.label} className="flex min-w-0 items-start gap-2.5 rounded-md border border-border bg-field px-3 py-2 max-compact:border-x-0 max-compact:border-t-0 max-compact:rounded-none max-compact:bg-transparent max-compact:px-0">
        <span aria-hidden="true" className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-raised text-text-secondary"><Icon name={tileIcon(tile.label)} size={13} /></span>
        <span className="flex min-w-0 flex-col"><dt className="text-caption text-muted-foreground">{tile.label}</dt><dd className="m-0 text-small font-semibold text-foreground">{plainNames(tile.value)}</dd></span>
      </div>)}
    </dl>}
    {place === "today" && lines.length > 0 && <p className="m-0 text-small text-text-secondary">{lines.map(line => plainNames(line)).join("；")}</p>}
    {advice && suggestion === null && <p data-daily-advice="" className="m-0 text-label" style={{ color: toneColor("waiting") }}>建议：{plainNames(advice)}</p>}

    {pending ? <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2" data-decision-undo="">
      <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-small font-semibold tone-chip" style={{ "--tone": toneColor("idle"), "--tone-text": "var(--success)" } as React.CSSProperties}>
        <Icon name="check" size={14} />你答了：{pending.answer}</span>
      <span className="ml-auto inline-flex items-center gap-2">
        <Button variant="link" className="text-small font-medium" onClick={undo} aria-keyshortcuts="Escape"><Icon name="replay" size={14} />撤销</Button>
        <span aria-hidden="true" className="block h-1 w-16 overflow-hidden rounded-full bg-border"><span className="undo-drain block h-full w-full rounded-full bg-primary" /></span>
        <span className="sr-only">5 秒内可以撤销，之后才告诉它</span>
      </span>
    </div> : writable && <div className="flex min-w-0 flex-col gap-2">
      {options.length > 0 ? <div role="group" aria-label="你的决定" className="flex min-w-0 flex-wrap items-center gap-2 max-compact:grid max-compact:grid-cols-2">
        {optionButtons}
        {!reasonOpen && <Button variant="ghost" size="compact" className="ml-auto max-compact:col-span-2 max-compact:ml-0" aria-expanded={false}
          onClick={() => setReasonOpen(true)} disabled={phase.kind !== "idle"}><Icon name="pencil" size={14} />加一句话</Button>}
      </div> : <form data-decision-answer="" noValidate className="flex min-w-0 flex-col gap-2" onSubmit={event => { event.preventDefault(); choose(text); }}>
        <textarea aria-label="你的决定" value={text} maxLength={4000} rows={2} className={field} disabled={phase.kind !== "idle"}
          onChange={event => { setText(event.target.value); setProblem(""); }} />
        <span className="flex items-center justify-end gap-2">
          {!reasonOpen && <Button type="button" variant="ghost" size="compact" aria-expanded={false} onClick={() => setReasonOpen(true)} disabled={phase.kind !== "idle"}><Icon name="pencil" size={14} />加一句话</Button>}
          <Button type="submit" size="compact" disabled={locked || phase.kind !== "idle"}>答复</Button>
        </span>
      </form>}
      {reasonOpen && <input aria-label="理由（选填）" placeholder="加一句话，可不填" value={reason} maxLength={4000}
        disabled={phase.kind !== "idle"} className={field} autoFocus={reasonOpen} onChange={event => setReason(event.target.value)} />}
    </div>}

    <div id={`${panel}-note`}>
      {problem && <p className="m-0 text-label text-destructive" role="alert">{problem}</p>}
      {command.outcome && !command.outcome.applied && phase.kind === "idle" && <p className="m-0 text-label text-destructive" role="alert">没告诉它：{command.outcome.message}</p>}
      {readFailed && <div className={cn(label, "flex flex-wrap items-center gap-x-2")}>
        <span role="status">暂未读到当前请求，已保留你的输入。</span>
        <Button variant="link" disabled={busyReading} onClick={onReread}>重试读取请求</Button>
      </div>}
      {!readFailed && command.awaitingReread && <p className={cn(label, "m-0")}>正在核对请求的新版本，已保留你的输入。</p>}
      {!readFailed && command.baselineChanged && !command.awaitingReread && <Button variant="link" onClick={() => command.rebase()}>查看新版并继续答复</Button>}
      {command.unconfirmed && <Button variant="link" disabled={command.checking} onClick={() => void command.readBack()}>核对原操作</Button>}
    </div>

    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-2.5 text-label text-text-secondary">
      <details className="group min-w-0">
        <summary className="w-fit cursor-pointer text-primary hover:underline"><span className="group-open:hidden">看完整说明</span><span className="hidden group-open:inline">收起完整说明</span></summary>
        <div className="mt-2 min-w-0 rounded-md border border-border bg-field p-2.5">
          <MarkdownBody source={item.detail} projectId={context.projectId} identity={item.id} topHeading={4} linkify className="text-label" />
          <p className={cn(label, "mb-0 mt-1")}>{asker}于 <time dateTime={item.at}>{date(item.at)}</time> 提出 · 来源与完整标识：{item.id}</p>
        </div>
      </details>
      <DecisionEvidence projectId={context.projectId} taskId={item.taskId} source={item.detail} />
      {place === "today" && contextHref && <a href={contextHref} className="ml-auto inline-flex items-center gap-1 rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]">看上下文<Icon name="arrow-right" size={13} /></a>}
      {place === "chat" && todayHref && <a href={todayHref} className="ml-auto inline-flex items-center gap-1 rounded-sm text-primary outline-none hover:underline focus-visible:shadow-[var(--focus-ring)]">也在今天页<Icon name="arrow-right" size={13} /></a>}
    </div>
  </article>;
}
