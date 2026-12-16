import * as React from "react";
import { Check, ChevronRight, Circle, CircleHelp, Clock, CornerDownRight, LoaderCircle, X } from "lucide-react";
import { cn } from "../lib/cn";
import { Button } from "./button";
import { Icon, type IconName } from "./icon";
import { CollapsibleRow } from "./list";

/* The conversation flow of an agent page. Tasks and documents reuse these rows for their progress timelines. */

/** An agent mentioned inside a message, shown as an inline mark. */
export function Mention({ name, className }: { name: string; className?: string | undefined }) {
  return <span className={cn("rounded-md bg-[color-mix(in_srgb,var(--accent)_26%,transparent)] px-1.5 py-px font-medium", className)}>@{name}</span>;
}

export interface MessageBubbleProps {
  children: React.ReactNode;
  /** Shown under the bubble, for example 已转给架构 · 已送达. */
  footer?: React.ReactNode | undefined;
  /**
   * The footer is a quiet line the drawing does not have (who sent it, when, 消息详情): on a screen with hover it is laid over the gap under the
   * bubble and shows while the message is hovered or holds the focus, so the bubbles keep the drawing's rhythm; on a touch screen it is always there.
   * Leave it false when the footer says something the reader must see (a failure, a message still queued).
   */
  quietFooter?: boolean | undefined;
  /**
   * How the bubble stands (the drawings ChatFlow 3-4 and ChatSend 5, 7): `sending` is the copy shown at once, half see-through until the service has the message;
   * `queued` is a message that waits its turn, a dashed outline; `failed` is one that did not go out, a red outline. Without it the bubble is a sent message.
   */
  tone?: "sending" | "queued" | "failed" | undefined;
  className?: string | undefined;
}

/** What a person sent (the drawing's .bubble): a bubble on the right (light grey; dark grey in the dark theme, 12-15), 16px text, 12px above and below and 14px at the sides, the corner under it cut. */
export function MessageBubble({ children, footer, quietFooter = false, tone, className }: MessageBubbleProps) {
  return (
    <div data-bubble-tone={tone} className={cn("group/bubble relative flex min-w-0 max-w-[80%] flex-col items-end gap-1.5 self-end", className)}>
      <div className={cn("min-w-0 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl rounded-br-(--radius-bar) px-3.5 py-3 text-body leading-(--leading-reading) transition-[opacity,background-color,border-color] duration-150 motion-reduce:transition-none",
        tone === "queued" ? "border border-dashed border-primary bg-transparent text-foreground"
          : tone === "failed" ? "border border-destructive bg-danger-soft text-foreground"
            : cn("bg-user-bubble text-on-user-bubble", tone === "sending" && "opacity-70"))}>{children}</div>
      {footer && <div data-bubble-footer={quietFooter ? "quiet" : ""} className={cn("flex items-center gap-1.5 text-caption text-muted-foreground", quietFooter && quietLine)}>{footer}</div>}
    </div>
  );
}

/**
 * A quiet line under an entry of the conversation (a message's or reply's time, 消息详情, 查看来源): with hover, laid over the gap below the entry and
 * shown while the bubble is hovered or holds the focus; without hover (a touch screen), always in its place. The bubble carries `group/bubble`. It is 16px
 * high on the tight line height, so it ends above the next entry of a conversation that keeps 18px between entries. Laid over, it stays one row: what the
 * caller puts in it (a wrapping row of parts) does not wrap, even when a wider fallback font (no CJK glyphs) makes it longer than the bubble; it then
 * reaches further left under the bubble instead of folding a second row, centred on the 16px, down onto the next entry. While faded it lets the pointer
 * through: a pointer resting in the gap between two entries does not bring it up; the bubble hovered or focused does, and then it takes the pointer.
 */
const quietLine = "[@media(hover:hover)]:absolute [@media(hover:hover)]:right-0 [@media(hover:hover)]:top-full [@media(hover:hover)]:z-10 [@media(hover:hover)]:h-4 [@media(hover:hover)]:whitespace-nowrap [@media(hover:hover)]:*:flex-nowrap [@media(hover:hover)]:leading-(--leading-tight) [@media(hover:hover)]:[&_button]:h-auto [@media(hover:hover)]:[&_button]:leading-(--leading-tight) [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:duration-150 [@media(hover:hover)]:group-hover/bubble:opacity-100 [@media(hover:hover)]:group-focus-within/bubble:opacity-100 [@media(hover:hover)]:pointer-events-none [@media(hover:hover)]:group-hover/bubble:pointer-events-auto [@media(hover:hover)]:group-focus-within/bubble:pointer-events-auto";

/** What an agent wrote: plain prose, no bubble. Pass rendered Markdown as children. */
export function AgentMessage({ children, className }: { children: React.ReactNode; className?: string | undefined }) {
  return <div className={cn("text-body leading-(--leading-reading) text-foreground [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-label [&_p+p]:mt-3", className)}>{children}</div>;
}

export type ToolStepState = "completed" | "failed" | "running" | "unknown" | "pending" | "stale";
/** The one place that decides how a step looks: its icon, tone and spoken name. Every tool row of every page goes through it. */
export function toolStepVisual(step: Pick<ToolStep, "failed" | "running" | "state">): { state: ToolStepState; label: string; icon: "check" | "x" | "spinner" | "help" | "circle" | "clock"; tone: string } {
  const state = step.state ?? (step.failed ? "failed" : step.running ? "running" : "completed");
  switch (state) {
    case "failed": return { state, label: "失败", icon: "x", tone: "text-destructive" };
    case "running": return { state, label: "进行中", icon: "spinner", tone: "text-running" };
    case "unknown": return { state, label: "结果未确认", icon: "help", tone: "text-warning" };
    case "pending": return { state, label: "待处理", icon: "circle", tone: "text-muted-foreground" };
    case "stale": return { state, label: "上次进行中，当前待核对", icon: "clock", tone: "text-warning" };
    default: return { state: "completed", label: "已完成", icon: "check", tone: "text-muted-foreground" };
  }
}

export interface ToolStep {
  text: string;
  /** Right-aligned detail such as a duration or +12 −3. */
  meta?: string | undefined;
  failed?: boolean | undefined;
  /** Still running: a spinner instead of a check. */
  running?: boolean | undefined;
  /**
   * What the step's state is, when it is more than failed / running / completed. Wins over `failed` and `running`. Only completed gets the check:
   * unknown (the result was never recorded), pending (not started) and stale (running when last read, not confirmed now) each have their own
   * icon, colour and spoken name, so a step that was not confirmed is never read as a success.
   */
  state?: ToolStepState | undefined;
  /** Commands and paths read better in monospace. */
  code?: boolean | undefined;
  /** Stable key, for steps that change while shown. */
  id?: string | undefined;
  /** Stays in sight under the summary while the list is folded: a failure, the step running now. */
  pinned?: boolean | undefined;
  /** A small control at the end of the row, such as 查看详情. */
  action?: React.ReactNode | undefined;
  /** Shown under the row when set, for example the step's input and output opened by its action. */
  detail?: React.ReactNode | undefined;
  /** Attributes for the row itself, such as data hooks the page uses to keep the reading position. */
  rowProps?: (React.HTMLAttributes<HTMLLIElement> & Record<`data-${string}`, string | undefined>) | undefined;
  /** In the card: the kind of step as an icon at the front of the row (the file for reading, the pencil for editing …). */
  icon?: React.ReactNode | undefined;
  /** In the card: what was done (读取、修改、执行命令). With `target` the row reads the verb, then the target in monospace; without both, `text`. */
  verb?: string | undefined;
  /** In the card: the path or command the step worked on, as the record gives it. */
  target?: string | undefined;
  /** In the card: the step ran this many times in a row and is shown once (×18). */
  count?: number | undefined;
  /** In the card: what an edit added and removed, green and red, before the time. */
  delta?: { added: number; removed: number } | undefined;
  /** In the card: a thought between the steps: one quiet line, no state mark at its end. */
  thought?: boolean | undefined;
  /** In the card: the row itself opens and closes the step's detail (a click, Enter or Space on it); `expanded` says whether it is open. */
  onToggle?: (() => void) | undefined;
  expanded?: boolean | undefined;
}

export interface ToolSummaryProps {
  /** For example 执行了 5 个指令、读了 3 个文件. */
  summary: React.ReactNode;
  steps: ToolStep[];
  defaultOpen?: boolean | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Replaces the failure count after the summary, for example ，正在进行，1 次失败. */
  status?: React.ReactNode | undefined;
  className?: string | undefined;
  triggerClassName?: string | undefined;
  listClassName?: string | undefined;
  /**
   * Opened, the steps are the drawing's activity card (AgentE .acts): one row per step with its kind icon, the verb, the path in
   * monospace, and at the end a grey check when done or the turning blue arc while it runs. Folded, the pinned steps keep the same rows.
   */
  card?: boolean | undefined;
  /** In the card, how many of the latest steps show before the earlier ones fold behind one line; failures and the running step always show. */
  limit?: number | undefined;
}

const stepIcon = { check: Check, x: X, help: CircleHelp, circle: Circle, clock: Clock } as const;

function StepRow({ step }: { step: ToolStep }) {
  const { className, ...rowProps } = step.rowProps ?? {};
  const visual = toolStepVisual(step);
  const Icon = visual.icon === "spinner" ? null : stepIcon[visual.icon];
  return (
    <li {...rowProps} className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <div className="flex min-w-0 items-center gap-2.5">
        <span aria-hidden="true" data-step-state={visual.state} className={cn("flex w-4 shrink-0 justify-center", visual.tone)}>
          {Icon ? <Icon className="size-3.5" /> : <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" />}
        </span>
        <span className="sr-only">{visual.label}：</span>
        <span className={cn("min-w-0 flex-1 truncate", step.code && "font-mono text-caption", visual.state === "failed" && "text-destructive")}>{step.text}</span>
        {step.meta && <span className={cn("shrink-0 text-caption tabular-nums", visual.state === "unknown" || visual.state === "stale" ? "text-warning" : "text-muted-foreground")}>{step.meta}</span>}
        {step.action}
      </div>
      {step.detail}
    </li>
  );
}

const stepList = "m-0 flex list-none flex-col gap-2 rounded-md bg-muted px-3.5 py-2.5 text-label text-text-secondary";

const markIcon: Record<ReturnType<typeof toolStepVisual>["icon"], IconName> = { check: "check", x: "x", spinner: "progress", help: "help", circle: "circle", clock: "clock" };

/**
 * What the drawing's row does not show (how long a step took, its 详情 control): with hover, shown while the row is hovered or holds the focus, or while
 * its detail is open; on a touch screen always. A meta that says something about the state (not confirmed, earlier read) is never quiet.
 */
const quietStep = "[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:transition-opacity [@media(hover:hover)]:duration-150 [@media(hover:hover)]:group-hover/step:opacity-100 [@media(hover:hover)]:group-focus-within/step:opacity-100";

/** One row of the activity card: kind icon, verb, monospace target, then the step's own detail control and its state mark at the end. */
function CardRow({ step }: { step: ToolStep }) {
  const { className, ...rowProps } = step.rowProps ?? {};
  const visual = toolStepVisual(step);
  const running = visual.state === "running";
  const failed = visual.state === "failed";
  const words = step.verb ?? step.text;
  // Only the 详情 control waits for hover; the row's own point (exit code and time, ×N 全过, +added −removed) is what the row says, so it always shows
  // (drawing ChatSteps 1). A failed step's 看报错 always shows too.
  const quiet = !step.detail && !failed;
  const stateMeta = visual.state === "unknown" || visual.state === "stale";
  // The row is a control when it has a detail to open: a click anywhere on it (not on a link or button inside, not while text is selected) opens it; the words
  // of the step are the keyboard's way in (Enter or Space), so the button inside the row (详情) is not nested in another button.
  const toggle = step.onToggle;
  const mouse = toggle ? {
    onClick: (event: React.MouseEvent<HTMLDivElement>) => {
      const target = event.target;
      if (target instanceof Element && target.closest("button,a,summary,pre") === null && window.getSelection()?.isCollapsed !== false) toggle();
    },
  } : {};
  const key = toggle ? {
    role: "button" as const, tabIndex: 0, "aria-expanded": step.expanded ?? false,
    onKeyDown: (event: React.KeyboardEvent<HTMLSpanElement>) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
    },
  } : {};
  return (
    <li {...rowProps} className={cn("group/step flex min-w-0 flex-col border-t border-border first:border-t-0", failed && "relative bg-danger-soft shadow-[inset_0_0_0_1px_var(--danger)]", running && "relative shadow-[inset_0_0_0_1px_var(--running)]", className)}>
      <div {...mouse} className={cn("flex min-h-[42px] min-w-0 items-center gap-2.5 px-3 py-1.5", toggle && "cursor-pointer", step.thought && "min-h-9 py-1")}>
        {step.icon && <span aria-hidden="true" data-step-kind="" className={cn("flex shrink-0", running ? "text-running" : failed ? "text-destructive" : "text-muted-foreground")}>{step.icon}</span>}
        <span className="sr-only">{visual.label}：</span>
        <span {...key} className={cn("flex min-w-0 flex-1 items-baseline gap-2.5", toggle && "rounded-sm outline-none focus-visible:shadow-[var(--focus-ring)]")}>
          <span {...(!step.verb && step.code ? { "data-step-target": "" } : {})} className={cn(step.target ? "shrink-0" : "min-w-0 truncate", !step.verb && step.code && "font-mono text-caption text-foreground",
            running ? "font-semibold text-foreground" : failed ? "text-destructive" : "text-text-secondary")} title={step.target ? undefined : words}>{words}</span>
          {step.target && <span data-step-target="" className="min-w-0 truncate font-mono text-caption text-foreground" title={step.target}>{step.target}</span>}
        </span>
        {step.count && step.count > 1 && <span data-step-count="" className="shrink-0 rounded-sm bg-muted px-1.5 text-caption tabular-nums text-text-secondary">×{step.count}</span>}
        {step.delta && <span data-step-delta="" className="shrink-0 text-caption tabular-nums"><span className="text-done">+{step.delta.added}</span> <span className="text-destructive">−{step.delta.removed}</span></span>}
        {step.meta && <span data-step-meta="" className={cn("shrink-0 text-caption tabular-nums", stateMeta ? "text-warning" : failed ? "text-destructive" : "text-text-secondary")}>{step.meta}</span>}
        {step.action && <span data-step-action={quiet ? "quiet" : ""} className={cn("flex shrink-0", quiet && quietStep)}>{step.action}</span>}
        {step.thought ? (toggle && <ChevronRight aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none", step.expanded && "rotate-90")} />) : (
          <span aria-hidden="true" data-step-state={visual.state} className={cn("flex shrink-0", visual.state === "completed" ? "text-idle" : visual.tone)}>
            <Icon name={markIcon[visual.icon]} size={16} spin={running} />
          </span>
        )}
      </div>
      {step.detail && <div className="min-w-0 px-3 pb-3">{step.detail}</div>}
    </li>
  );
}

const card = "m-0 flex min-w-0 list-none flex-col overflow-hidden rounded-lg border border-border bg-raised p-0 text-label";

/** The card's rows: the latest `limit` steps and every pinned one, in the order given; the rest behind one line at the top that opens them. */
function ActivityCard({ steps, limit, className }: { steps: ToolStep[]; limit: number | undefined; className?: string | undefined }) {
  const [all, setAll] = React.useState(false);
  const key = (step: ToolStep, index: number) => step.id ?? String(index);
  const cut = limit !== undefined && steps.length > limit;
  const shown = cut && !all ? steps.filter((step, index) => index >= steps.length - limit || step.pinned) : steps;
  const hidden = steps.length - shown.length;
  return (
    <ol data-activity-card="" className={cn(card, className)}>
      {cut && (hidden > 0 || all) && (
        <li className="flex min-h-9 items-center border-b border-border px-3 text-caption text-muted-foreground">
          <Button variant="link" className="text-caption" aria-expanded={all} onClick={() => setAll(value => !value)}>
            {all ? `只看最近 ${limit} 步` : `还有 ${hidden} 步未显示 · 全部显示`}
          </Button>
        </li>
      )}
      {shown.map((step, index) => <CardRow key={key(step, index)} step={step} />)}
    </ol>
  );
}

/** Tool calls under one muted line; failures are counted in the summary and marked in the steps. Pinned steps
 *  stay in sight while the list is folded. With `card`, the steps are the drawing's activity card. */
export function ToolSummary({ summary, steps, defaultOpen, open, onOpenChange, status, className, triggerClassName, listClassName, card: asCard, limit }: ToolSummaryProps) {
  const failed = steps.filter(step => step.failed).length;
  const pinned = steps.filter(step => step.pinned);
  const key = (step: ToolStep, index: number) => step.id ?? String(index);
  return (
    <CollapsibleRow
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={onOpenChange}
      className={className}
      triggerClassName={triggerClassName}
      summary={<span>{summary}{status ?? (failed > 0 && <span className="text-destructive">，{failed} 次失败</span>)}</span>}
      folded={pinned.length > 0 && (asCard ? <ActivityCard steps={pinned} limit={undefined} className={listClassName} />
        : <ol className={cn(stepList, "ml-[18px]", listClassName)}>{pinned.map((step, index) => <StepRow key={key(step, index)} step={step} />)}</ol>)}
    >
      {asCard ? <ActivityCard steps={steps} limit={limit} className={cn("-ml-[18px]", listClassName)} /> : <ol className={cn(stepList, listClassName)}>
        {steps.map((step, index) => <StepRow key={key(step, index)} step={step} />)}
      </ol>}
    </CollapsibleRow>
  );
}

export interface NestedActivityProps {
  /** Avatar of the sub-agent, about 18px. */
  avatar?: React.ReactNode | undefined;
  /** For example 子智能体 · 代码审查 · 执行了 2 个指令. */
  summary: string;
  children: React.ReactNode;
  defaultOpen?: boolean | undefined;
  className?: string | undefined;
}

/** Work a sub-agent did, indented under the line that started it. */
export function NestedActivity({ avatar, summary, children, defaultOpen, className }: NestedActivityProps) {
  return (
    <CollapsibleRow defaultOpen={defaultOpen} className={className} summary={<span className="inline-flex items-center gap-2">{avatar}{summary}</span>}>
      <div className="flex flex-col gap-3 border-l-2 border-border py-1 pl-4">{children}</div>
    </CollapsibleRow>
  );
}

export interface LiveStatusLineProps {
  avatar?: React.ReactNode | undefined;
  /** What is happening now, for example 正在运行单元测试. */
  text: string;
  /** For example 1 分 04 秒. */
  elapsed?: string | undefined;
  /** After the text, for example a link to the task this turn works on. */
  children?: React.ReactNode | undefined;
  className?: string | undefined;
}

/** One line at the end of the flow saying what is running right now. The ticking time is not announced. */
export function LiveStatusLine({ avatar, text, elapsed, children, className }: LiveStatusLineProps) {
  return (
    <div role="status" aria-live="polite" className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-label text-text-secondary", className)}>
      {avatar}
      <span className="relative flex size-2 shrink-0" aria-hidden="true">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-running opacity-60 motion-reduce:animate-none" />
        <span className="relative inline-flex size-2 rounded-full bg-running" />
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
      {elapsed && <span aria-hidden="true" className="text-muted-foreground tabular-nums">· {elapsed}</span>}
      {children && <span className="min-w-0">· {children}</span>}
    </div>
  );
}

export interface QuestionOption {
  key: string;
  label: string;
}

export interface QuestionCardProps {
  question: string;
  options: QuestionOption[];
  /** Who may answer and until when, for example 只有项目负责人能回答 · 今天 18:00 前有效. */
  note?: string | undefined;
  /** Set once answered; the card then folds into one line. */
  answer?: string | undefined;
  /** Called with the chosen option's label, or the text written under 其他. */
  onSubmit?: ((answer: string) => void) | undefined;
  className?: string | undefined;
}

/** A question an agent stopped to ask, inside the flow. Choosing and submitting sends the answer as a reply. */
export function QuestionCard({ question, options, note, answer, onSubmit, className }: QuestionCardProps) {
  const [choice, setChoice] = React.useState<string | null>(null);
  const [other, setOther] = React.useState("");
  const groupId = React.useId();
  if (answer !== undefined) {
    return (
      <p className={cn("m-0 flex items-center gap-1.5 text-label text-muted-foreground", className)}>
        <CornerDownRight aria-hidden="true" className="size-3.5" />已回答：{answer}
      </p>
    );
  }
  const otherKey = "__other";
  const value = choice === otherKey ? other.trim() : options.find(option => option.key === choice)?.label ?? "";
  return (
    <section aria-labelledby={`${groupId}-q`} className={cn("flex flex-col gap-2 rounded-xl border border-border bg-raised p-4", className)}>
      <p id={`${groupId}-q`} className="m-0 px-0.5 pb-1 font-semibold text-foreground">{question}</p>
      <div role="radiogroup" aria-labelledby={`${groupId}-q`} className="flex flex-col gap-1.5">
        {[...options, { key: otherKey, label: "其他" }].map((option, index) => {
          const selected = choice === option.key;
          return (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setChoice(option.key)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-md border-0 px-3 py-2.5 text-left text-small outline-none transition-colors duration-150 focus-visible:shadow-[var(--focus-ring)]",
                selected ? "bg-accent text-foreground" : "bg-muted text-text-secondary hover:bg-field",
              )}
            >
              <span aria-hidden="true" className={cn("flex size-[22px] shrink-0 items-center justify-center rounded-sm text-caption font-semibold", selected ? "bg-primary text-primary-foreground" : "bg-field text-text-secondary")}>
                {option.key === otherKey ? String.fromCharCode(65 + index) : option.key}
              </span>
              {option.label}
            </button>
          );
        })}
      </div>
      {choice === otherKey && (
        <textarea
          aria-label="其他回答"
          value={other}
          onChange={event => setOther(event.target.value)}
          placeholder="直接写你的回答"
          className="min-h-16 w-full rounded-md border border-line-strong bg-field px-3 py-2.5 text-small text-foreground outline-none placeholder:text-muted-foreground focus-visible:shadow-[var(--focus-ring)]"
        />
      )}
      <div className="flex items-center gap-2 pt-1">
        {note && <span className="text-caption text-muted-foreground">{note}</span>}
        <Button variant="primary" className="ml-auto" disabled={!value} onClick={() => value && onSubmit?.(value)}>提交</Button>
      </div>
    </section>
  );
}

export type TodoStatus = "done" | "active" | "todo";

export interface TodoItem {
  text: string;
  status: TodoStatus;
}

/** The agent's checklist, pinned above the composer. Folds into one line once everything is done. */
/** `fold`: on a short window the page folds an unfinished checklist to one line (how far, and what runs now) that opens in place. */
export function TodoList({ items, note, className, fold }: { items: TodoItem[]; note?: React.ReactNode | undefined; className?: string | undefined; fold?: boolean | undefined }) {
  const done = items.filter(item => item.status === "done").length;
  const list = (
    <ol className="m-0 flex list-none flex-col gap-2 p-0">
      {items.map((item, index) => (
        <li key={index} className={cn("flex items-center gap-2.5", item.status === "done" ? "text-muted-foreground" : item.status === "active" ? "text-foreground" : "text-text-secondary")}>
          <span
            aria-hidden="true"
            className={cn(
              "flex size-[15px] shrink-0 items-center justify-center rounded-full",
              item.status === "done" && "bg-text-secondary text-background",
              item.status === "active" && "shadow-[inset_0_0_0_1.6px_var(--accent)]",
              item.status === "todo" && "shadow-[inset_0_0_0_1.6px_var(--border-strong)]",
            )}
          >
            {item.status === "done" && <Check className="size-2.5" strokeWidth={3} />}
          </span>
          <span className={cn(item.status === "done" && "line-through")}>
            <span className="sr-only">{item.status === "done" ? "已完成：" : item.status === "active" ? "进行中：" : "待做："}</span>
            {item.text}
          </span>
        </li>
      ))}
    </ol>
  );
  return (
    <section aria-label="待办清单" className={cn("border-t border-border px-0 py-3 text-label", className)}>
      {note && <p className="m-0 mb-2 text-caption text-muted-foreground">{note}</p>}
      {done === items.length && items.length > 0
        ? <CollapsibleRow summary={`待办 ${done} / ${items.length} 已完成`}>{list}</CollapsibleRow>
        : fold && items.length > 1
          ? <CollapsibleRow summary={`待办 ${done} / ${items.length}${items.find(item => item.status === "active") ? ` · 正在：${items.find(item => item.status === "active")!.text}` : ""}`}>{list}</CollapsibleRow>
          : list}
    </section>
  );
}

export interface QueuedMessage {
  id: string;
  /** What the row says (a short summary); the full original goes in `detail`. */
  text: React.ReactNode;
  /** The original text and identifiers, behind “原文与标识”. */
  detail?: React.ReactNode;
}

export interface QueuedMessagesProps {
  items: QueuedMessage[];
  /** What happens to the queued messages, in the page's words (an agent page: messageOutlook's queue note); it promises nothing by default. */
  note?: string | undefined;
  /** How many rows show before the rest fold into “还有 N 条”. */
  visibleCount?: number | undefined;
  onEdit?: ((id: string) => void) | undefined;
  onCancel?: ((id: string) => void) | undefined;
  className?: string | undefined;
}

/**
 * Messages waiting for the next turn; each can be edited or withdrawn until it is delivered. The area is bounded: a few
 * rows show, the rest fold into “还有 N 条”, and opened it scrolls inside its own height, so a long queue never pushes the
 * timeline or the composer out of the page.
 */
export function QueuedMessages({ items, note = "排在这一轮之后", visibleCount = 3, onEdit, onCancel, className }: QueuedMessagesProps) {
  const [open, setOpen] = React.useState(false);
  if (items.length === 0) return null;
  const folded = items.length > visibleCount;
  const shown = folded && !open ? items.slice(0, visibleCount) : items;
  return (
    <section aria-label="排队消息" data-queued-count={items.length} className={cn("flex shrink-0 flex-col gap-2 border-t border-border px-0 py-3", className)}>
      <span className="text-caption text-muted-foreground">排队中 {items.length} 条 · {note}</span>
      <ol data-queued-list="" className="m-0 flex max-h-[min(28dvh,13rem)] min-h-0 list-none flex-col gap-1.5 overflow-y-auto p-0">
        {shown.map((item, index) => (
          <li key={item.id} className="flex items-start gap-2.5 text-small">
            <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-field text-caption text-text-secondary">{index + 1}</span>
            <span className="min-w-0 flex-1 break-words">
              {item.text}
              {item.detail !== undefined && (
                <details className="mt-0.5 text-caption text-muted-foreground">
                  <summary className="w-fit cursor-pointer">原文与标识</summary>
                  <div className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono">{item.detail}</div>
                </details>
              )}
            </span>
            {onEdit && <button type="button" onClick={() => onEdit(item.id)} className="cursor-pointer border-0 bg-transparent p-0 text-caption text-muted-foreground hover:text-foreground">编辑</button>}
            {onCancel && <button type="button" onClick={() => onCancel(item.id)} className="cursor-pointer border-0 bg-transparent p-0 text-caption text-muted-foreground hover:text-destructive">撤回</button>}
          </li>
        ))}
      </ol>
      {folded && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)} className="w-fit cursor-pointer border-0 bg-transparent p-0 text-caption text-primary hover:underline">
          {open ? "收起" : `还有 ${items.length - visibleCount} 条 · 展开`}
        </button>
      )}
    </section>
  );
}

export interface TurnSummaryProps {
  /** What this turn produced, for example 改了 3 个文件. Left out where the round's steps line already says it. */
  produced?: string | undefined;
  delivered?: React.ReactNode;
  /** Who moves next, for example 下一步等你验收. */
  next?: string | undefined;
  /** Ways forward after a turn that did not end well (buttons or links). */
  actions?: React.ReactNode;
  className?: string | undefined;
}

/** One line closing a turn: output, delivery, and who is next. */
export function TurnSummary({ produced, delivered, next, actions, className }: TurnSummaryProps) {
  return (
    <p className={cn("m-0 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border pt-2.5 text-label text-text-secondary", className)}>
      <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
      {produced && <span>本轮：{produced}</span>}
      {delivered && <span>{produced ? "· " : ""}{delivered}</span>}
      {next && <span className="font-medium text-foreground">{produced || delivered ? "· " : ""}{next}</span>}
      {actions && <span className="flex flex-wrap items-center gap-x-3 gap-y-1" data-turn-exits="">{actions}</span>}
    </p>
  );
}
